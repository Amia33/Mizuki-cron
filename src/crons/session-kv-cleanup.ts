import { unflatten } from "devalue";

const MAX_KEYS_PER_RUN = 40;
const GRACE_MS = 300_000;
const MAX_LIST_PAGES = 5;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorClassName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

function evaluateSession(
  raw: string,
  cutoff: number,
): "expired" | "active" | "invalid" {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "invalid";
  }
  if (typeof parsed !== "number" && !Array.isArray(parsed)) {
    return "invalid";
  }
  let value: unknown;
  try {
    value = unflatten(parsed, { URL: (href: string) => new URL(href) });
  } catch {
    return "invalid";
  }
  if (!(value instanceof Map) || value.size === 0) {
    return "invalid";
  }
  for (const entry of value.values()) {
    if (!isRecord(entry)) {
      return "active";
    }
    const expires = entry.expires;
    if (
      typeof expires !== "number" ||
      !Number.isFinite(expires) ||
      expires > cutoff
    ) {
      return "active";
    }
  }
  return "expired";
}

export async function cleanupExpiredSessions(env: Env): Promise<void> {
  const session = env.SESSION;
  if (!session) {
    console.error("session-kv-cleanup config error", { reason: "missing" });
    return;
  }

  const cutoff = Date.now() - GRACE_MS;
  const summary = {
    listed: 0,
    read: 0,
    kept: 0,
    deleted: 0,
    skipped: 0,
    invalid: 0,
    errors: 0,
  };
  let cursor: string | undefined;
  let pages = 0;

  while (pages < MAX_LIST_PAGES && summary.read < MAX_KEYS_PER_RUN) {
    pages += 1;
    let page: KVNamespaceListResult<unknown, string>;
    try {
      page = await session.list({ limit: 1000, cursor });
    } catch (error) {
      summary.errors += 1;
      console.error("session-kv-cleanup list error", {
        error: errorClassName(error),
      });
      break;
    }
    summary.listed += page.keys.length;

    for (const key of page.keys) {
      if (summary.read >= MAX_KEYS_PER_RUN) {
        break;
      }
      if (key.expiration !== undefined || !UUID_REGEX.test(key.name)) {
        summary.skipped += 1;
        continue;
      }
      summary.read += 1;
      let raw: string | null;
      try {
        raw = await session.get(key.name, "text");
      } catch (error) {
        summary.errors += 1;
        console.error("session-kv-cleanup read error", {
          error: errorClassName(error),
        });
        continue;
      }
      if (raw === null) {
        summary.skipped += 1;
        continue;
      }
      const verdict = evaluateSession(raw, cutoff);
      if (verdict === "invalid") {
        summary.invalid += 1;
        continue;
      }
      if (verdict === "active") {
        summary.kept += 1;
        continue;
      }
      try {
        await session.delete(key.name);
        summary.deleted += 1;
      } catch (error) {
        summary.errors += 1;
        console.error("session-kv-cleanup delete error", {
          error: errorClassName(error),
        });
      }
    }

    if (page.list_complete || summary.read >= MAX_KEYS_PER_RUN) {
      break;
    }
    cursor = page.cursor;
    if (!cursor) {
      break;
    }
  }

  console.log("session-kv-cleanup", summary);
}
