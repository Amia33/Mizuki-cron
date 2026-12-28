import { defineConfig, bindings, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { AUTH_DB_ID, SESSION_KV_ID } from "./src/constants.ts";

export default defineConfig({
  worker: {
    name: "mizuki-cron",
    compatibilityDate: "2026-12-22",
    entrypoint,
    workersDev: false,
    env: {
      LOCATION: bindings.json({
        name: "根室市",
        lat: 43.3301518,
        lon: 145.5833876,
      }),
      OPENWEATHER_TYPE: bindings.json({ free: true, onecall: true }),
      R2_BUCKET: bindings.r2({ name: "mizuki-blog" }),
      OPENWEATHER_APIKEY: bindings.secretsStoreSecret({
        storeId: "c5b03c1fc22547d0bb1ee70629d4b6dd",
        secretName: "OPENWEATHER_APIKEY",
      }),
      AUTH_DB: bindings.d1({ id: AUTH_DB_ID }),
      SESSION: bindings.kv({ id: SESSION_KV_ID }),
    },
    triggers: [
      triggers.scheduled({ schedule: "5/10 * * * *" }),
      triggers.scheduled({ schedule: "0 3 * * *" }),
    ],
    placement: { mode: "smart" },
    observability: {
      enabled: true,
      issues: { enabled: true },
      logs: { enabled: true, destinations: ["grafana-logs"] },
      traces: { enabled: true, destinations: ["grafana-traces"] },
    },
  },
});
