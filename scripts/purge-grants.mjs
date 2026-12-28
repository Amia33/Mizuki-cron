#!/usr/bin/env node
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AUTH_DB_ID, SESSION_KV_ID } from "../src/constants.ts";
import {
  getSessionUserIds,
  parseSessionMap,
  SESSION_KEY_UUID_REGEX,
} from "../src/session-data.ts";

const TARGET_TYPES = ["post", "gallery"];
const SLUG_REGEX = /^[a-z0-9-]{1,128}$/;
const USAGE = `Usage: pnpm purge-grants -- --type <post|gallery> --slug <slug> [--dry-run] [--force]

Deletes unlock_grants rows for one protected target from D1 and matching
Astro session KV entries. Requires Cloudflare authentication: run
\`cf auth login\` or set CLOUDFLARE_API_TOKEN.`;

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {string} type
 * @param {string} slug
 * @returns {{ ok: true; value: { type: string; slug: string } } | { ok: false; error: string }}
 */
export function validateTarget(type, slug) {
  if (!TARGET_TYPES.includes(type)) {
    return {
      ok: false,
      error: `Invalid --type: expected one of ${TARGET_TYPES.join(", ")}`,
    };
  }
  if (typeof slug !== "string" || !SLUG_REGEX.test(slug)) {
    return {
      ok: false,
      error: "Invalid --slug: expected 1-128 lowercase letters, digits, or -",
    };
  }
  return { ok: true, value: { type, slug } };
}

/**
 * @param {string[]} argv
 * @returns {{ ok: true; value: { type: string; slug: string; dryRun: boolean; force: boolean } } | { ok: false; error: string }}
 */
export function parseArgs(argv) {
  const value = {
    type: undefined,
    slug: undefined,
    dryRun: false,
    force: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") {
      value.dryRun = true;
    } else if (arg === "--force") {
      value.force = true;
    } else if (arg === "--type" || arg === "--slug") {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) {
        return { ok: false, error: `Missing value for ${arg}` };
      }
      value[arg.slice(2)] = next;
      index += 1;
    } else if (arg.startsWith("--type=") || arg.startsWith("--slug=")) {
      const [key, ...rest] = arg.slice(2).split("=");
      value[key] = rest.join("=");
    } else {
      return { ok: false, error: `Unknown argument: ${arg}` };
    }
  }
  if (value.type === undefined) {
    return { ok: false, error: "Missing required --type" };
  }
  if (value.slug === undefined) {
    return { ok: false, error: "Missing required --slug" };
  }
  const validated = validateTarget(value.type, value.slug);
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }
  return { ok: true, value };
}

export function buildSelectGrantsSql(type, slug) {
  const validated = validateTarget(type, slug);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  return `SELECT user_id FROM unlock_grants WHERE target_type = '${type}' AND slug = '${slug}'`;
}

export function buildDeleteGrantsSql(type, slug) {
  const validated = validateTarget(type, slug);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  return `DELETE FROM unlock_grants WHERE target_type = '${type}' AND slug = '${slug}'`;
}

export function buildD1QueryArgs(databaseId, sql) {
  return ["d1", "query", databaseId, "--sql", sql];
}

export function buildKvListArgs(namespaceId, cursor) {
  const args = [
    "kv",
    "keys",
    "list",
    "--namespace-id",
    namespaceId,
    "--limit",
    "1000",
  ];
  if (cursor) {
    args.push("--cursor", cursor);
  }
  return args;
}

export function buildKvGetArgs(namespaceId, key) {
  return ["kv", "keys", "get", key, "--namespace-id", namespaceId, "--text"];
}

export function buildKvDeleteArgs(namespaceId, key, force = false) {
  const args = ["kv", "keys", "delete", key, "--namespace-id", namespaceId];
  if (force) {
    args.push("--force");
  }
  return args;
}

function parseJsonOutput(stdout, label) {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error(`Unexpected non-JSON output from cf ${label}`);
  }
}

export function extractD1Rows(stdout) {
  const parsed = parseJsonOutput(stdout, "d1 query");
  const rows = [];
  const visit = (node) => {
    if (node === undefined || node === null) {
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        if (isRecord(item) && Array.isArray(item.results)) {
          for (const row of item.results) {
            if (isRecord(row)) {
              rows.push(row);
            }
          }
        } else if (isRecord(item) && "user_id" in item) {
          rows.push(item);
        }
      }
      return;
    }
    if (!isRecord(node)) {
      return;
    }
    if (Array.isArray(node.results)) {
      for (const row of node.results) {
        if (isRecord(row)) {
          rows.push(row);
        }
      }
      return;
    }
    if (node.result !== undefined) {
      visit(node.result);
    }
  };
  visit(
    isRecord(parsed) && parsed.result !== undefined ? parsed.result : parsed,
  );
  return rows;
}

export function extractKvKeysPage(stdout) {
  const parsed = parseJsonOutput(stdout, "kv keys list");
  const rawKeys = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.result)
      ? parsed.result
      : Array.isArray(parsed?.keys)
        ? parsed.keys
        : [];
  const keys = [];
  for (const item of rawKeys) {
    if (!isRecord(item) || typeof item.name !== "string" || !item.name) {
      continue;
    }
    keys.push({
      name: item.name,
      expiration:
        typeof item.expiration === "number" ? item.expiration : undefined,
    });
  }
  const cursor = parsed?.result_info?.cursor ?? parsed?.cursor ?? null;
  const listComplete =
    parsed?.result_info?.list_complete ?? parsed?.list_complete ?? undefined;
  return {
    keys,
    cursor: typeof cursor === "string" && cursor.length > 0 ? cursor : null,
    listComplete: typeof listComplete === "boolean" ? listComplete : undefined,
  };
}

async function listSessionKeys(runCf) {
  const keys = [];
  const seenCursors = new Set();
  let cursor = null;
  for (;;) {
    const { stdout } = await runCf(buildKvListArgs(SESSION_KV_ID, cursor));
    const page = extractKvKeysPage(stdout);
    keys.push(...page.keys);
    if (
      page.listComplete === true ||
      !page.cursor ||
      seenCursors.has(page.cursor)
    ) {
      break;
    }
    seenCursors.add(page.cursor);
    cursor = page.cursor;
  }
  return keys;
}

export async function purgeGrants(options) {
  const { type, slug, dryRun = false, force = false, runCf } = options;
  const validated = validateTarget(type, slug);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  if (typeof runCf !== "function") {
    throw new Error("runCf is required");
  }

  const selectResult = await runCf(
    buildD1QueryArgs(AUTH_DB_ID, buildSelectGrantsSql(type, slug)),
  );
  const rows = extractD1Rows(selectResult.stdout);
  const userIds = new Set();
  for (const row of rows) {
    if (typeof row.user_id === "string" && row.user_id.length > 0) {
      userIds.add(row.user_id);
    }
  }

  if (!dryRun && rows.length > 0) {
    await runCf(buildD1QueryArgs(AUTH_DB_ID, buildDeleteGrantsSql(type, slug)));
  }

  let sessionsDeleted = 0;
  let skipped = 0;
  if (userIds.size > 0) {
    const keys = await listSessionKeys(runCf);
    for (const key of keys) {
      if (
        key.expiration !== undefined ||
        !SESSION_KEY_UUID_REGEX.test(key.name)
      ) {
        skipped += 1;
        continue;
      }
      const { stdout } = await runCf(buildKvGetArgs(SESSION_KV_ID, key.name));
      const session = parseSessionMap(stdout);
      if (!session) {
        skipped += 1;
        continue;
      }
      const matched = getSessionUserIds(session).some((id) => userIds.has(id));
      if (!matched) {
        continue;
      }
      if (!dryRun) {
        await runCf(buildKvDeleteArgs(SESSION_KV_ID, key.name, force));
      }
      sessionsDeleted += 1;
    }
  }

  return {
    type,
    slug,
    grantsDeleted: rows.length,
    sessionsDeleted,
    skipped,
    dryRun,
  };
}

function resolveCfBinary() {
  const projectRoot = fileURLToPath(new URL("..", import.meta.url));
  const binName = process.platform === "win32" ? "cf.cmd" : "cf";
  const local = path.join(projectRoot, "node_modules", ".bin", binName);
  return existsSync(local) ? local : "cf";
}

export function createCfRunner(cfBinary = resolveCfBinary()) {
  return (args) =>
    new Promise((resolve, reject) => {
      execFile(
        cfBinary,
        args,
        { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error) {
            const wrapped = new Error(error.message);
            wrapped.stderr = stderr;
            wrapped.code = error.code;
            reject(wrapped);
            return;
          }
          resolve({ stdout, stderr });
        },
      );
    });
}

export function formatCfError(error) {
  const details = (
    (typeof error?.stderr === "string" && error.stderr.trim()) ||
    (error instanceof Error ? error.message : String(error))
  ).trim();
  const authHint = /auth|401|403|token|login|unauthorized|forbidden/i.test(
    details,
  )
    ? "\nAuthentication with Cloudflare failed. Run `cf auth login` or set CLOUDFLARE_API_TOKEN, then retry."
    : "";
  return `cf command failed: ${details}${authHint}`;
}

export async function main(
  argv = process.argv.slice(2),
  runCf = createCfRunner(),
) {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    console.error(parsed.error);
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const { type, slug, dryRun, force } = parsed.value;
  try {
    if (dryRun) {
      console.error(
        `dry-run: planned D1 delete: ${buildDeleteGrantsSql(type, slug)}`,
      );
    }
    const summary = await purgeGrants({ type, slug, dryRun, force, runCf });
    console.log(JSON.stringify(summary));
  } catch (error) {
    console.error(formatCfError(error));
    console.error(USAGE);
    process.exitCode = 1;
  }
}

function isMainModule() {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return (
      realpathSync(fileURLToPath(import.meta.url)) ===
      realpathSync(process.argv[1])
    );
  } catch {
    return false;
  }
}

if (isMainModule()) {
  await main();
}
