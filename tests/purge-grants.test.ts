import { stringify } from "devalue";
import { describe, expect, it } from "vitest";
import {
  buildD1QueryArgs,
  buildDeleteGrantsSql,
  buildKvDeleteArgs,
  buildKvGetArgs,
  buildKvListArgs,
  buildSelectGrantsSql,
  extractD1Rows,
  extractKvKeysPage,
  formatCfError,
  parseArgs,
  purgeGrants,
  validateTarget,
} from "../scripts/purge-grants.mjs";
import { AUTH_DB_ID, SESSION_KV_ID } from "../src/constants.ts";
import { getSessionUserIds, parseSessionMap } from "../src/session-data.ts";

type CfArgs = string[];
type CfResult = { stdout: string; stderr?: string };

const USER_ID = "2161e50a-b03e-46dc-9c4c-14624da18165";
const OTHER_USER_ID = "6a1f7f68-1b0e-4d55-9e3e-1a2b3c4d5e6f";
const KEY = "11111111-1111-4111-8111-111111111111";
const OTHER_KEY = "22222222-2222-4222-8222-222222222222";

function session(userId: string, expires = Date.now() + 3_600_000) {
  return stringify(
    new Map([
      ["userId", { data: userId, expires }],
      ["theme", { data: "dark", expires }],
    ]),
  );
}

function d1Response(rows: unknown[]) {
  return {
    stdout: JSON.stringify({
      success: true,
      errors: [],
      messages: [],
      result: [{ success: true, results: rows, meta: {} }],
    }),
  };
}

function fakeCf(options: {
  grants: Array<Record<string, unknown>>;
  pages?: Array<{
    keys: Array<{ name: string; expiration?: number }>;
    cursor: string | null;
    listComplete?: boolean;
  }>;
  sessions?: Record<string, string>;
}) {
  const calls: CfArgs[] = [];
  const pages = options.pages ?? [
    {
      keys: Object.keys(options.sessions ?? {}).map((name) => ({ name })),
      cursor: null,
      listComplete: true,
    },
  ];
  const runCf = async (args: CfArgs): Promise<CfResult> => {
    calls.push(args);
    if (args[0] === "d1" && args[1] === "query") {
      const sql = args[args.indexOf("--sql") + 1];
      if (sql.startsWith("SELECT")) {
        return d1Response(options.grants);
      }
      return d1Response([]);
    }
    if (args[0] === "kv" && args[1] === "keys" && args[2] === "list") {
      const cursorIndex = args.indexOf("--cursor");
      const cursor = cursorIndex === -1 ? null : args[cursorIndex + 1];
      const page =
        pages.find((candidate, index) => {
          if (cursor === null) {
            return index === 0;
          }
          return index > 0 && pages[index - 1]?.cursor === cursor;
        }) ?? pages[pages.length - 1];
      return {
        stdout: JSON.stringify({
          success: true,
          result: page.keys,
          result_info: {
            cursor: page.cursor ?? undefined,
            list_complete: page.listComplete ?? page.cursor === null,
          },
        }),
      };
    }
    if (args[0] === "kv" && args[1] === "keys" && args[2] === "get") {
      const key = args[3];
      const raw = options.sessions?.[key];
      if (raw === undefined) {
        throw new Error("unexpected kv get");
      }
      return { stdout: raw };
    }
    if (args[0] === "kv" && args[1] === "keys" && args[2] === "delete") {
      return { stdout: "" };
    }
    throw new Error(`unexpected cf args: ${args.join(" ")}`);
  };
  return { calls, runCf };
}

describe("purge-grants arguments", () => {
  it("parses required flags and optional dry-run/force", () => {
    expect(parseArgs(["type", "post"])).toEqual({
      ok: false,
      error: "Unknown argument: type",
    });

    const parsed = parseArgs([
      "--type",
      "gallery",
      "--slug",
      "protected-demo",
      "--dry-run",
      "--force",
    ]);
    expect(parsed).toEqual({
      ok: true,
      value: {
        type: "gallery",
        slug: "protected-demo",
        dryRun: true,
        force: true,
      },
    });

    expect(parseArgs(["--type=post", "--slug=demo"])).toMatchObject({
      ok: true,
      value: { type: "post", slug: "demo" },
    });
  });

  it.each([
    [["--slug", "demo"], "Missing required --type"],
    [["--type", "post"], "Missing required --slug"],
    [["--type", "post", "--slug"], "Missing value for --slug"],
    [["--type", "photo", "--slug", "demo"], "Invalid --type"],
    [["--type", "post", "--slug", "Protected-Demo"], "Invalid --slug"],
  ])("rejects invalid arguments %j", (argv, message) => {
    const parsed = parseArgs(argv);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error).toContain(message);
    }
  });

  it("rejects slugs containing SQL metacharacters", () => {
    for (const slug of [
      "protected-demo'; DROP TABLE unlock_grants; --",
      "demo' OR '1'='1",
      "",
      "a".repeat(129),
      "UPPER",
      "with space",
      "with_underscore",
    ]) {
      expect(validateTarget("post", slug).ok).toBe(false);
      expect(parseArgs(["--type", "post", "--slug", slug]).ok).toBe(false);
    }
    expect(validateTarget("post", "protected-demo").ok).toBe(true);
    expect(validateTarget("gallery", "demo-123").ok).toBe(true);
  });
});

describe("shared session data helpers", () => {
  it("extracts userId from devalue-serialized session maps", () => {
    const map = parseSessionMap(session(USER_ID));
    expect(map).not.toBeNull();
    expect(getSessionUserIds(map!)).toEqual([USER_ID]);
  });

  it("handles the exact Astro devalue session shape", () => {
    const raw = JSON.stringify([
      ["Map", 1, 2],
      "userId",
      { data: 3, expires: 4 },
      USER_ID,
      Date.now() + 3_600_000,
    ]);
    const map = parseSessionMap(raw);
    expect(map).not.toBeNull();
    expect(getSessionUserIds(map!)).toEqual([USER_ID]);
  });

  it("handles mixed entries and userId records", () => {
    const map = parseSessionMap(
      stringify(
        new Map([
          ["userId", { data: USER_ID, expires: 1 }],
          ["theme", { data: "dark", expires: 1 }],
          ["profile", { userId: OTHER_USER_ID }],
        ]),
      ),
    );
    expect(getSessionUserIds(map!).sort()).toEqual(
      [USER_ID, OTHER_USER_ID].sort(),
    );
    expect(getSessionUserIds(new Map([["theme", { data: "dark" }]]))).toEqual(
      [],
    );
  });

  it("returns null for malformed and non-map payloads", () => {
    for (const raw of [
      "not-json",
      "null",
      "42",
      JSON.stringify({ userId: { expires: 1 } }),
      stringify("hello"),
      stringify(new Map()),
    ]) {
      expect(parseSessionMap(raw)).toBeNull();
    }
  });
});

describe("purge-grants command construction", () => {
  it("builds validated SQL and D1 argv arrays without shell interpolation", () => {
    expect(buildSelectGrantsSql("post", "protected-demo")).toBe(
      "SELECT user_id FROM unlock_grants WHERE target_type = 'post' AND slug = 'protected-demo'",
    );
    expect(buildDeleteGrantsSql("gallery", "demo-123")).toBe(
      "DELETE FROM unlock_grants WHERE target_type = 'gallery' AND slug = 'demo-123'",
    );
    expect(() => buildSelectGrantsSql("post", "x'; DROP TABLE")).toThrow();
    expect(() => buildDeleteGrantsSql("other", "demo")).toThrow();

    const sql = buildDeleteGrantsSql("post", "protected-demo");
    expect(buildD1QueryArgs(AUTH_DB_ID, sql)).toEqual([
      "d1",
      "query",
      AUTH_DB_ID,
      "--sql",
      sql,
    ]);
  });

  it("builds KV argv arrays with namespace flags", () => {
    expect(buildKvListArgs(SESSION_KV_ID)).toEqual([
      "kv",
      "keys",
      "list",
      "--namespace-id",
      SESSION_KV_ID,
      "--limit",
      "1000",
    ]);
    expect(buildKvListArgs(SESSION_KV_ID, "next")).toEqual([
      "kv",
      "keys",
      "list",
      "--namespace-id",
      SESSION_KV_ID,
      "--limit",
      "1000",
      "--cursor",
      "next",
    ]);
    expect(buildKvGetArgs(SESSION_KV_ID, KEY)).toEqual([
      "kv",
      "keys",
      "get",
      KEY,
      "--namespace-id",
      SESSION_KV_ID,
      "--text",
    ]);
    expect(buildKvDeleteArgs(SESSION_KV_ID, KEY, true)).toEqual([
      "kv",
      "keys",
      "delete",
      KEY,
      "--namespace-id",
      SESSION_KV_ID,
      "--force",
    ]);
    expect(buildKvDeleteArgs(SESSION_KV_ID, KEY)).toEqual([
      "kv",
      "keys",
      "delete",
      KEY,
      "--namespace-id",
      SESSION_KV_ID,
    ]);
  });

  it("extracts D1 rows and KV pages defensively", () => {
    expect(
      extractD1Rows(
        JSON.stringify({
          result: [{ results: [{ user_id: "a" }, { user_id: "b" }] }],
        }),
      ),
    ).toEqual([{ user_id: "a" }, { user_id: "b" }]);
    expect(
      extractD1Rows(JSON.stringify({ results: [{ user_id: "a" }] })),
    ).toEqual([{ user_id: "a" }]);
    expect(extractD1Rows(JSON.stringify([{ user_id: "a" }]))).toEqual([
      { user_id: "a" },
    ]);
    expect(
      extractKvKeysPage(
        JSON.stringify({
          result: [{ name: "k1" }, { name: "k2", expiration: 123 }],
          result_info: { cursor: "c1", list_complete: false },
        }),
      ),
    ).toEqual({
      keys: [
        { name: "k1", expiration: undefined },
        { name: "k2", expiration: 123 },
      ],
      cursor: "c1",
      listComplete: false,
    });
  });
});

describe("purge-grants execution", () => {
  it("handles zero grants without touching KV", async () => {
    const cf = fakeCf({ grants: [] });
    const summary = await purgeGrants({
      type: "post",
      slug: "protected-demo",
      runCf: cf.runCf,
    });
    expect(summary).toEqual({
      type: "post",
      slug: "protected-demo",
      grantsDeleted: 0,
      sessionsDeleted: 0,
      skipped: 0,
      dryRun: false,
    });
    expect(cf.calls).toHaveLength(1);
    expect(cf.calls[0]?.[0]).toBe("d1");
  });

  it("reports planned deletes in dry-run without mutation commands", async () => {
    const sessions: Record<string, string> = {
      [KEY]: session(USER_ID),
      [OTHER_KEY]: session(OTHER_USER_ID),
      "44444444-4444-4444-8444-444444444444": "not-json",
    };
    const dryCf = fakeCf({
      grants: [{ user_id: USER_ID }],
      sessions,
      pages: [
        {
          keys: [
            { name: KEY },
            { name: OTHER_KEY },
            { name: "not-a-uuid" },
            { name: "33333333-3333-4333-8333-333333333333", expiration: 123 },
            { name: "44444444-4444-4444-8444-444444444444" },
          ],
          cursor: null,
          listComplete: true,
        },
      ],
    });

    const summary = await purgeGrants({
      type: "post",
      slug: "protected-demo",
      dryRun: true,
      runCf: dryCf.runCf,
    });
    expect(summary).toEqual({
      type: "post",
      slug: "protected-demo",
      grantsDeleted: 1,
      sessionsDeleted: 1,
      skipped: 3,
      dryRun: true,
    });
    expect(dryCf.calls.some((args) => args.includes("DELETE"))).toBe(false);
    expect(
      dryCf.calls.some((args) => args[0] === "kv" && args[2] === "delete"),
    ).toBe(false);
  });

  it("deletes matching D1 grants and session keys only", async () => {
    const cf = fakeCf({
      grants: [{ user_id: USER_ID }],
      sessions: {
        [KEY]: session(USER_ID),
        [OTHER_KEY]: session(OTHER_USER_ID),
      },
    });

    const summary = await purgeGrants({
      type: "post",
      slug: "protected-demo",
      force: true,
      runCf: cf.runCf,
    });
    expect(summary).toEqual({
      type: "post",
      slug: "protected-demo",
      grantsDeleted: 1,
      sessionsDeleted: 1,
      skipped: 0,
      dryRun: false,
    });

    expect(
      cf.calls.some(
        (args) =>
          args[0] === "d1" && args[4]?.startsWith("DELETE FROM unlock_grants"),
      ),
    ).toBe(true);
    const deletes = cf.calls.filter(
      (args) => args[0] === "kv" && args[2] === "delete",
    );
    expect(deletes).toEqual([
      ["kv", "keys", "delete", KEY, "--namespace-id", SESSION_KV_ID, "--force"],
    ]);
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain(USER_ID);
    expect(serialized).not.toContain(KEY);
  });

  it("paginates KV listing with cursor", async () => {
    const cf = fakeCf({
      grants: [{ user_id: USER_ID }],
      sessions: {
        [KEY]: session(USER_ID),
        [OTHER_KEY]: session(USER_ID),
      },
      pages: [
        {
          keys: [{ name: KEY }],
          cursor: "page-2",
          listComplete: false,
        },
        {
          keys: [{ name: OTHER_KEY }],
          cursor: null,
          listComplete: true,
        },
      ],
    });
    const summary = await purgeGrants({
      type: "gallery",
      slug: "demo",
      runCf: cf.runCf,
    });
    expect(summary.grantsDeleted).toBe(1);
    expect(summary.sessionsDeleted).toBe(2);
    const listCalls = cf.calls.filter(
      (args) => args[0] === "kv" && args[2] === "list",
    );
    expect(listCalls).toHaveLength(2);
    expect(listCalls[1]).toContain("--cursor");
    expect(listCalls[1]).toContain("page-2");
  });

  it("omits --force from KV delete when not requested", async () => {
    const cf = fakeCf({
      grants: [{ user_id: USER_ID }],
      sessions: { [KEY]: session(USER_ID) },
    });
    await purgeGrants({
      type: "post",
      slug: "protected-demo",
      runCf: cf.runCf,
    });
    const del = cf.calls.find(
      (args) => args[0] === "kv" && args[2] === "delete",
    );
    expect(del).toEqual([
      "kv",
      "keys",
      "delete",
      KEY,
      "--namespace-id",
      SESSION_KV_ID,
    ]);
  });

  it("mentions authentication commands in cf auth failures", () => {
    const error = Object.assign(new Error("Command failed"), {
      stderr: "401 Unauthorized: not logged in",
    });
    const message = formatCfError(error);
    expect(message).toContain("cf auth login");
    expect(message).toContain("CLOUDFLARE_API_TOKEN");
    expect(formatCfError(new Error("network timeout"))).not.toContain(
      "cf auth login",
    );
  });
});
