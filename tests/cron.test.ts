import { createTestServer } from "@cloudflare/test-server";
import type { TestServer } from "@cloudflare/test-server";
import { bindings } from "cf/config";
import { stringify } from "devalue";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

type StoredR2Object = {
  httpMetadata?: { contentType?: string; cacheControl?: string };
  customMetadata?: Record<string, string>;
  json<T = unknown>(): Promise<T>;
};

type TestEnv = {
  AUTH_DB: {
    prepare(query: string): {
      bind(...values: unknown[]): {
        run(): Promise<{ meta?: { changes?: number } }>;
        all(): Promise<{ results: unknown[] }>;
      };
      run(): Promise<{ meta?: { changes?: number } }>;
      all(): Promise<{ results: unknown[] }>;
    };
  };
  SESSION: {
    get(key: string, type?: "text"): Promise<string | null>;
    put(
      key: string,
      value: string,
      options?: { expirationTtl?: number },
    ): Promise<void>;
    list(options?: {
      limit?: number;
    }): Promise<{ keys: Array<{ name: string; expiration?: number }> }>;
    delete(key: string): Promise<void>;
  };
  R2_BUCKET: {
    put(key: string, value: string, options?: unknown): Promise<unknown>;
    get(key: string): Promise<StoredR2Object | null>;
    head(key: string): Promise<unknown | null>;
  };
};

type JsonObject = Record<string, string | number | boolean | null>;

type ServerOptions = {
  location?: JsonObject;
  types?: JsonObject;
};

const TEST_API_KEY = "test-api-key";
const TEST_LOCATION = { name: "Test Location", lat: 43.33, lon: 145.58 };
const BOTH_TYPES = { free: true, onecall: true };
const CACHE_CONTROL = "public, max-age=14400, stale-while-revalidate=600";

const FREE_CURRENT_FIXTURE = {
  coord: { lon: TEST_LOCATION.lon, lat: TEST_LOCATION.lat },
  weather: [{ id: 800, main: "Clear", description: "clear sky", icon: "01d" }],
  base: "stations",
  main: {
    temp: 5.2,
    feels_like: 2.1,
    temp_min: 4.1,
    temp_max: 6.3,
    pressure: 1012,
    humidity: 61,
  },
  visibility: 10000,
  wind: { speed: 3.1, deg: 210, gust: 12.65 },
  clouds: { all: 0 },
  dt: 1798967332,
  sys: { country: "JP", sunrise: 1798950000, sunset: 1798980000 },
  timezone: 32400,
  id: 2129211,
  name: "Nemuro",
  cod: 200,
};

const ONECALL_CURRENT_FIXTURE = {
  lat: TEST_LOCATION.lat,
  lon: TEST_LOCATION.lon,
  timezone: "Asia/Tokyo",
  timezone_offset: 32400,
  data: [
    {
      dt: 1798967332,
      sunrise: 1798950000,
      sunset: 1798980000,
      temp: 5.2,
      feels_like: 2.1,
      pressure: 1012,
      humidity: 61,
      dew_point: 2.3,
      uvi: 0.4,
      clouds: 0,
      visibility: 10000,
      wind_speed: 3.1,
      wind_deg: 210,
      wind_gust: 12.65,
      weather: [
        { id: 800, main: "Clear", description: "clear sky", icon: "01d" },
      ],
      alerts: ["test-alert-id"],
    },
  ],
};

const NORMALIZED_FREE_CURRENT = {
  location: TEST_LOCATION.name,
  timezone_offset: 32400,
  dt: 1798967332,
  weather_name: "clear sky",
  weather_icon: "01d",
  sunrise: 1798950000,
  sunset: 1798980000,
  temp: 5.2,
  feels_like: 2.1,
  pressure: 1012,
  humidity: 61,
  dew_point: null,
  uvi: null,
  clouds: 0,
  visibility: 10000,
  wind_speed: 3.1,
  wind_deg: 210,
  wind_gust: 12.65,
  rain: null,
  snow: null,
};

const NORMALIZED_ONECALL_CURRENT = {
  location: TEST_LOCATION.name,
  timezone_offset: 32400,
  dt: 1798967332,
  weather_name: "clear sky",
  weather_icon: "01d",
  sunrise: 1798950000,
  sunset: 1798980000,
  temp: 5.2,
  feels_like: 2.1,
  pressure: 1012,
  humidity: 61,
  dew_point: 2.3,
  uvi: 0.4,
  clouds: 0,
  visibility: 10000,
  wind_speed: 3.1,
  wind_deg: 210,
  wind_gust: 12.65,
  rain: null,
  snow: null,
};

const CREATE_GRANTS_TABLE = `CREATE TABLE IF NOT EXISTS unlock_grants (
  user_id TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('post', 'gallery')),
  slug TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, target_type, slug)
)`;

const CREATE_GRANTS_INDEX = `CREATE INDEX IF NOT EXISTS idx_unlock_grants_expires_at
  ON unlock_grants (expires_at)`;

const mockApiKeyWorker = {
  miniflareConfig: {
    name: "mock-openweather-apikey",
    compatibilityDate: "2025-01-01",
    manifest: {
      mainModule: "index.mjs",
      modules: {
        "index.mjs": {
          type: "esm" as const,
          contents: `import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  async get() {
    return ${JSON.stringify(TEST_API_KEY)};
  }
}`,
        },
      },
    },
  },
};

let requests: URL[] = [];

function defaultWeatherResponse(url: URL): Response {
  if (url.pathname === "/data/2.5/weather") {
    return Response.json(FREE_CURRENT_FIXTURE);
  }
  if (url.pathname === "/data/4.0/onecall/current") {
    return Response.json(ONECALL_CURRENT_FIXTURE);
  }
  return new Response("not found", { status: 404 });
}

function mockOpenWeather(
  handler: (url: URL) => Response | Error = defaultWeatherResponse,
) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(rawUrl);
    if (url.hostname !== "api.openweathermap.org") {
      throw new Error(`Unexpected fetch host: ${url.hostname}`);
    }
    requests.push(url);
    const result = handler(url);
    if (!(result instanceof Response)) {
      throw result;
    }
    return result;
  });
}

function makeServer(options: ServerOptions = {}) {
  const envOverrides = {
    AUTH_DB: bindings.d1(),
    SESSION: bindings.kv(),
    R2_BUCKET: bindings.r2({ name: "mizuki-blog" }),
    LOCATION: bindings.json(options.location ?? TEST_LOCATION),
    OPENWEATHER_TYPE: bindings.json(options.types ?? BOTH_TYPES),
    OPENWEATHER_APIKEY: bindings.worker({ worker: "mock-openweather-apikey" }),
  };
  return createTestServer({
    workers: [{ projectDir: ".", envOverrides }, mockApiKeyWorker],
    remoteBindings: false,
  });
}

async function withLocalServer(
  options: ServerOptions,
  fn: (local: TestServer) => Promise<void>,
): Promise<void> {
  const local = makeServer(options);
  await local.listen();
  try {
    await fn(local);
  } finally {
    await local.close();
  }
}

async function getStored(targetEnv: TestEnv, key: string) {
  const object = await targetEnv.R2_BUCKET.get(key);
  if (!object) {
    return null;
  }
  const body = await object.json<Record<string, unknown>>();
  return { object, body };
}

async function seedGrant(
  targetEnv: TestEnv,
  userId: string,
  slug: string,
  expiresAt: number,
) {
  await targetEnv.AUTH_DB.prepare(
    "INSERT INTO unlock_grants (user_id, target_type, slug, expires_at, created_at) VALUES (?, 'post', ?, ?, ?)",
  )
    .bind(userId, slug, expiresAt, Date.now())
    .run();
}

async function selectGrants(targetEnv: TestEnv) {
  const result = await targetEnv.AUTH_DB.prepare(
    "SELECT user_id, slug, expires_at FROM unlock_grants ORDER BY slug",
  ).all();
  return result.results as Array<{
    user_id: string;
    slug: string;
    expires_at: number;
  }>;
}

function singleSession(expires: number, data = "secret-session-data") {
  return stringify(new Map([["userId", { data, expires }]]));
}

function scheduledTime() {
  return new Date();
}

const server = makeServer();
const worker = server.getWorker("mizuki-cron");
let env: TestEnv;

describe("mizuki-cron worker", () => {
  beforeAll(async () => {
    await server.listen();
  });

  beforeEach(async () => {
    await server.reset();
    await server.listen();
    env = await worker.getEnv<TestEnv>();
    await env.AUTH_DB.prepare(CREATE_GRANTS_TABLE).run();
    await env.AUTH_DB.prepare(CREATE_GRANTS_INDEX).run();
    requests = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await server.close();
  });

  describe("weather sync", () => {
    it("writes both weather payloads with location name and cache metadata", async () => {
      mockOpenWeather();
      await worker.scheduled({
        cron: "5/10 * * * *",
        scheduledTime: scheduledTime(),
      });

      expect(requests.map((url) => url.pathname)).toEqual([
        "/data/2.5/weather",
        "/data/4.0/onecall/current",
      ]);
      for (const url of requests) {
        expect(url.searchParams.get("lat")).toBe(String(TEST_LOCATION.lat));
        expect(url.searchParams.get("lon")).toBe(String(TEST_LOCATION.lon));
        expect(url.searchParams.get("appid")).toBe(TEST_API_KEY);
        expect(url.searchParams.get("units")).toBe("metric");
        expect(url.searchParams.get("lang")).toBe("ja");
      }

      const current = await getStored(env, "weather/current.json");
      expect(current).not.toBeNull();
      expect(current?.object.httpMetadata?.contentType).toBe(
        "application/json; charset=utf-8",
      );
      expect(current?.object.httpMetadata?.cacheControl).toBe(CACHE_CONTROL);
      expect(current?.object.customMetadata).toMatchObject({
        provider: "OpenWeather",
        endpoint: "current",
        locationName: TEST_LOCATION.name,
      });
      expect(current?.body).toEqual(NORMALIZED_FREE_CURRENT);

      const onecall = await getStored(env, "weather/onecall.json");
      expect(onecall).not.toBeNull();
      expect(onecall?.object.httpMetadata?.contentType).toBe(
        "application/json; charset=utf-8",
      );
      expect(onecall?.object.httpMetadata?.cacheControl).toBe(CACHE_CONTROL);
      expect(onecall?.body).toEqual(NORMALIZED_ONECALL_CURRENT);
      expect(onecall?.body).not.toHaveProperty("alerts");

      const logs = JSON.stringify(server.getLogs());
      expect(logs).toContain("weather");
      expect(logs).not.toContain(TEST_API_KEY);
      expect(logs).not.toContain("appid=");
    });

    it("flattens hourly rain and snow values and defaults missing values to null", async () => {
      const [onecallCurrent] = ONECALL_CURRENT_FIXTURE.data;
      mockOpenWeather((url) => {
        if (url.pathname === "/data/2.5/weather") {
          return Response.json({
            ...FREE_CURRENT_FIXTURE,
            rain: { "1h": 1.2 },
          });
        }
        if (url.pathname === "/data/4.0/onecall/current") {
          return Response.json({
            ...ONECALL_CURRENT_FIXTURE,
            data: [
              {
                ...onecallCurrent,
                rain: { "1h": 1.2 },
                snow: { "1h": 0.3 },
              },
            ],
          });
        }
        return new Response("not found", { status: 404 });
      });
      await worker.scheduled({
        cron: "5/10 * * * *",
        scheduledTime: scheduledTime(),
      });

      const current = await getStored(env, "weather/current.json");
      expect(current?.body).toEqual({
        ...NORMALIZED_FREE_CURRENT,
        rain: 1.2,
      });
      const onecall = await getStored(env, "weather/onecall.json");
      expect(onecall?.body).toEqual({
        ...NORMALIZED_ONECALL_CURRENT,
        rain: 1.2,
        snow: 0.3,
      });
    });

    it("fetches only the free current API when onecall is disabled", async () => {
      await withLocalServer(
        { types: { free: true, onecall: false } },
        async (local) => {
          mockOpenWeather();
          const localWorker = local.getWorker("mizuki-cron");
          await localWorker.scheduled({
            cron: "5/10 * * * *",
            scheduledTime: scheduledTime(),
          });
          const localEnv = await localWorker.getEnv<TestEnv>();
          expect(requests.map((url) => url.pathname)).toEqual([
            "/data/2.5/weather",
          ]);
          expect(
            await localEnv.R2_BUCKET.head("weather/current.json"),
          ).not.toBeNull();
          expect(
            await localEnv.R2_BUCKET.head("weather/onecall.json"),
          ).toBeNull();
        },
      );
    });

    it("fetches only the One Call API when free current is disabled", async () => {
      await withLocalServer(
        { types: { free: false, onecall: true } },
        async (local) => {
          mockOpenWeather();
          const localWorker = local.getWorker("mizuki-cron");
          await localWorker.scheduled({
            cron: "5/10 * * * *",
            scheduledTime: scheduledTime(),
          });
          const localEnv = await localWorker.getEnv<TestEnv>();
          expect(requests.map((url) => url.pathname)).toEqual([
            "/data/4.0/onecall/current",
          ]);
          expect(
            await localEnv.R2_BUCKET.head("weather/current.json"),
          ).toBeNull();
          expect(
            await localEnv.R2_BUCKET.head("weather/onecall.json"),
          ).not.toBeNull();
        },
      );
    });

    it("skips weather when all endpoint types are disabled", async () => {
      await withLocalServer(
        { types: { free: false, onecall: false } },
        async (local) => {
          mockOpenWeather(() => new Response("unexpected", { status: 500 }));
          const localWorker = local.getWorker("mizuki-cron");
          await localWorker.scheduled({
            cron: "5/10 * * * *",
            scheduledTime: scheduledTime(),
          });
          const localEnv = await localWorker.getEnv<TestEnv>();
          expect(requests).toHaveLength(0);
          expect(
            await localEnv.R2_BUCKET.head("weather/current.json"),
          ).toBeNull();
          expect(
            await localEnv.R2_BUCKET.head("weather/onecall.json"),
          ).toBeNull();
          expect(JSON.stringify(local.getLogs())).toContain("weather skipped");
        },
      );
    });

    it.each([
      { name: "", lat: 43.33, lon: 145.58 },
      { name: "Bad", lat: 91, lon: 145.58 },
      { name: "Bad", lat: 43.33, lon: -181 },
      { lat: 43.33, lon: 145.58 },
    ] as JsonObject[])(
      "rejects invalid LOCATION %o without fetching",
      async (location) => {
        await withLocalServer({ location }, async (local) => {
          mockOpenWeather(() => new Response("unexpected", { status: 500 }));
          const localWorker = local.getWorker("mizuki-cron");
          await localWorker.scheduled({
            cron: "5/10 * * * *",
            scheduledTime: scheduledTime(),
          });
          const localEnv = await localWorker.getEnv<TestEnv>();
          expect(requests).toHaveLength(0);
          expect(
            await localEnv.R2_BUCKET.head("weather/current.json"),
          ).toBeNull();
          expect(
            await localEnv.R2_BUCKET.head("weather/onecall.json"),
          ).toBeNull();
          const logs = JSON.stringify(local.getLogs());
          expect(logs).toContain("weather config error");
          expect(logs).not.toContain(TEST_API_KEY);
        });
      },
    );

    it("keeps the previous object on HTTP 500 and continues to the next endpoint", async () => {
      await env.R2_BUCKET.put(
        "weather/current.json",
        JSON.stringify({ marker: "previous" }),
        {
          httpMetadata: {
            contentType: "application/json; charset=utf-8",
            cacheControl: CACHE_CONTROL,
          },
        },
      );
      mockOpenWeather((url) =>
        url.pathname === "/data/2.5/weather"
          ? new Response("upstream failed", { status: 500 })
          : defaultWeatherResponse(url),
      );
      await worker.scheduled({
        cron: "5/10 * * * *",
        scheduledTime: scheduledTime(),
      });

      expect(requests.map((url) => url.pathname)).toEqual([
        "/data/2.5/weather",
        "/data/4.0/onecall/current",
      ]);
      const current = await getStored(env, "weather/current.json");
      expect(current?.body).toEqual({ marker: "previous" });
      expect(current?.object.httpMetadata?.cacheControl).toBe(CACHE_CONTROL);
      const onecall = await getStored(env, "weather/onecall.json");
      expect(onecall?.body).toEqual(NORMALIZED_ONECALL_CURRENT);
    });

    it.each([401, 429])(
      "stops remaining calls on HTTP %i without retrying",
      async (status) => {
        await env.R2_BUCKET.put(
          "weather/current.json",
          JSON.stringify({ marker: "previous" }),
        );
        mockOpenWeather(() => new Response("quota", { status }));
        await worker.scheduled({
          cron: "5/10 * * * *",
          scheduledTime: scheduledTime(),
        });

        expect(requests).toHaveLength(1);
        expect(requests[0]?.pathname).toBe("/data/2.5/weather");
        const current = await getStored(env, "weather/current.json");
        expect(current?.body).toEqual({ marker: "previous" });
        expect(await env.R2_BUCKET.head("weather/onecall.json")).toBeNull();
        expect(JSON.stringify(server.getLogs())).not.toContain(TEST_API_KEY);
      },
    );

    it("keeps the previous object when the upstream body is malformed JSON", async () => {
      await env.R2_BUCKET.put(
        "weather/current.json",
        JSON.stringify({ marker: "previous" }),
      );
      mockOpenWeather((url) =>
        url.pathname === "/data/2.5/weather"
          ? new Response("not-json", {
              status: 200,
              headers: { "content-type": "application/json" },
            })
          : defaultWeatherResponse(url),
      );
      await worker.scheduled({
        cron: "5/10 * * * *",
        scheduledTime: scheduledTime(),
      });

      const current = await getStored(env, "weather/current.json");
      expect(current?.body).toEqual({ marker: "previous" });
      expect(await getStored(env, "weather/onecall.json")).not.toBeNull();
    });

    it("keeps the previous object when the upstream shape is invalid", async () => {
      await env.R2_BUCKET.put(
        "weather/current.json",
        JSON.stringify({ marker: "previous" }),
      );
      mockOpenWeather((url) =>
        url.pathname === "/data/2.5/weather"
          ? Response.json({ cod: 500, weather: [] })
          : defaultWeatherResponse(url),
      );
      await worker.scheduled({
        cron: "5/10 * * * *",
        scheduledTime: scheduledTime(),
      });

      const current = await getStored(env, "weather/current.json");
      expect(current?.body).toEqual({ marker: "previous" });
      expect(await getStored(env, "weather/onecall.json")).not.toBeNull();
      expect(JSON.stringify(server.getLogs())).toContain(
        "weather invalid response",
      );
    });

    it("keeps the previous object when the outbound fetch throws", async () => {
      await env.R2_BUCKET.put(
        "weather/current.json",
        JSON.stringify({ marker: "previous" }),
      );
      mockOpenWeather((url) =>
        url.pathname === "/data/2.5/weather"
          ? Object.assign(new Error("The operation was aborted."), {
              name: "TimeoutError",
            })
          : defaultWeatherResponse(url),
      );
      await worker.scheduled({
        cron: "5/10 * * * *",
        scheduledTime: scheduledTime(),
      });

      const current = await getStored(env, "weather/current.json");
      expect(current?.body).toEqual({ marker: "previous" });
      expect(await getStored(env, "weather/onecall.json")).not.toBeNull();
      expect(JSON.stringify(server.getLogs())).not.toContain(TEST_API_KEY);
    });
  });

  describe("daily cleanup", () => {
    it("deletes expired D1 grants and expired session keys in one daily run", async () => {
      const now = Date.now();
      await seedGrant(env, "secret-expired-user", "expired-post", now - 60_000);
      await seedGrant(
        env,
        "secret-active-user",
        "active-post",
        now + 3_600_000,
      );
      const expiredKey = crypto.randomUUID();
      const activeKey = crypto.randomUUID();
      await env.SESSION.put(
        expiredKey,
        singleSession(now - 10 * 60_000, "secret-expired-data"),
      );
      await env.SESSION.put(
        activeKey,
        singleSession(now + 3_600_000, "secret-active-data"),
      );

      await worker.scheduled({
        cron: "0 3 * * *",
        scheduledTime: scheduledTime(),
      });

      expect(await selectGrants(env)).toEqual([
        {
          user_id: "secret-active-user",
          slug: "active-post",
          expires_at: now + 3_600_000,
        },
      ]);
      expect(await env.SESSION.get(expiredKey, "text")).toBeNull();
      expect(await env.SESSION.get(activeKey, "text")).not.toBeNull();

      const logs = JSON.stringify(server.getLogs());
      expect(logs).toContain("d1-cleanup");
      expect(logs).toContain("session-kv-cleanup");
      for (const secret of [
        "secret-expired-user",
        "secret-active-user",
        "secret-expired-data",
        "secret-active-data",
        "expired-post",
        "active-post",
        expiredKey,
        activeKey,
      ]) {
        expect(logs).not.toContain(secret);
      }
    });

    it("keeps active, missing, and non-numeric expiry values and skips malformed values", async () => {
      const now = Date.now();
      const activeKey = crypto.randomUUID();
      const missingExpiresKey = crypto.randomUUID();
      const stringExpiresKey = crypto.randomUUID();
      const mixedKey = crypto.randomUUID();
      const malformedJsonKey = crypto.randomUUID();
      const nonMapKey = crypto.randomUUID();
      const emptyMapKey = crypto.randomUUID();
      const plainObjectKey = crypto.randomUUID();
      const nonUuidKey = "not-a-uuid-key";
      const expirationKey = crypto.randomUUID();

      await env.SESSION.put(activeKey, singleSession(now + 3_600_000));
      await env.SESSION.put(
        missingExpiresKey,
        stringify(new Map([["userId", { data: "missing-expires" }]])),
      );
      await env.SESSION.put(
        stringExpiresKey,
        stringify(
          new Map([["userId", { data: "string-expires", expires: "soon" }]]),
        ),
      );
      await env.SESSION.put(
        mixedKey,
        stringify(
          new Map([
            ["a", { data: "expired-entry", expires: now - 10 * 60_000 }],
            ["b", { data: "active-entry", expires: now + 3_600_000 }],
          ]),
        ),
      );
      await env.SESSION.put(malformedJsonKey, "not-json");
      await env.SESSION.put(nonMapKey, stringify("hello"));
      await env.SESSION.put(emptyMapKey, stringify(new Map()));
      await env.SESSION.put(
        plainObjectKey,
        JSON.stringify({ userId: { expires: now - 10 * 60_000 } }),
      );
      await env.SESSION.put(nonUuidKey, singleSession(now - 10 * 60_000));
      await env.SESSION.put(expirationKey, singleSession(now - 10 * 60_000), {
        expirationTtl: 3600,
      });

      await worker.scheduled({
        cron: "0 3 * * *",
        scheduledTime: scheduledTime(),
      });

      for (const key of [
        activeKey,
        missingExpiresKey,
        stringExpiresKey,
        mixedKey,
        malformedJsonKey,
        nonMapKey,
        emptyMapKey,
        plainObjectKey,
        nonUuidKey,
        expirationKey,
      ]) {
        expect(await env.SESSION.get(key, "text")).not.toBeNull();
      }
      const logs = JSON.stringify(server.getLogs());
      for (const secret of [
        activeKey,
        missingExpiresKey,
        stringExpiresKey,
        mixedKey,
        malformedJsonKey,
        nonMapKey,
        emptyMapKey,
        plainObjectKey,
        nonUuidKey,
        expirationKey,
        "missing-expires",
        "string-expires",
        "expired-entry",
        "active-entry",
      ]) {
        expect(logs).not.toContain(secret);
      }
    });

    it("handles the exact Astro devalue session shape with dynamic expiry", async () => {
      const now = Date.now();
      const base = [
        ["Map", 1, 2],
        "userId",
        { data: 3, expires: 4 },
        "2161e50a-b03e-46dc-9c4c-14624da18165",
        0,
      ];
      const expiredKey = crypto.randomUUID();
      const activeKey = crypto.randomUUID();
      await env.SESSION.put(
        expiredKey,
        JSON.stringify([...base.slice(0, 4), now - 10 * 60_000]),
      );
      await env.SESSION.put(
        activeKey,
        JSON.stringify([...base.slice(0, 4), now + 3_600_000]),
      );

      await worker.scheduled({
        cron: "0 3 * * *",
        scheduledTime: scheduledTime(),
      });

      expect(await env.SESSION.get(expiredKey, "text")).toBeNull();
      expect(await env.SESSION.get(activeKey, "text")).not.toBeNull();
    });

    it("caps session cleanup at 40 keys per daily run", async () => {
      const expired = singleSession(Date.now() - 10 * 60_000);
      const keys = Array.from({ length: 45 }, () => crypto.randomUUID());
      for (const key of keys) {
        await env.SESSION.put(key, expired);
      }

      await worker.scheduled({
        cron: "0 3 * * *",
        scheduledTime: scheduledTime(),
      });
      expect((await env.SESSION.list()).keys).toHaveLength(5);

      await worker.scheduled({
        cron: "0 3 * * *",
        scheduledTime: scheduledTime(),
      });
      expect((await env.SESSION.list()).keys).toHaveLength(0);
    });

    it("logs a D1 failure but still cleans expired session keys", async () => {
      await env.AUTH_DB.prepare("DROP TABLE unlock_grants").run();
      const expiredKey = crypto.randomUUID();
      await env.SESSION.put(
        expiredKey,
        singleSession(Date.now() - 10 * 60_000, "secret-cleanup-data"),
      );

      await worker.scheduled({
        cron: "0 3 * * *",
        scheduledTime: scheduledTime(),
      });

      expect(await env.SESSION.get(expiredKey, "text")).toBeNull();
      const logs = JSON.stringify(server.getLogs());
      expect(logs).toContain("d1-cleanup failed");
      expect(logs).toContain("session-kv-cleanup");
      expect(logs).not.toContain(expiredKey);
      expect(logs).not.toContain("secret-cleanup-data");
    });

    it("warns on an unknown cron schedule without side effects", async () => {
      await seedGrant(
        env,
        "active-user",
        "active-post",
        Date.now() + 3_600_000,
      );
      await worker.scheduled({
        cron: "0 5 * * *",
        scheduledTime: scheduledTime(),
      });

      const logs = JSON.stringify(server.getLogs());
      expect(logs).toContain("Unknown cron schedule");
      expect(requests).toHaveLength(0);
      expect(await getStored(env, "weather/current.json")).toBeNull();
      expect(await getStored(env, "weather/onecall.json")).toBeNull();
      expect(await selectGrants(env)).toHaveLength(1);
    });
  });

  it("does not expose a health route", async () => {
    const response = await server.fetch("/");
    expect(response.status).toBe(404);
  });
});
