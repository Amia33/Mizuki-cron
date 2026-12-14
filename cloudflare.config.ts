import { defineConfig, triggers, bindings } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "mizuki-cron",
    compatibilityDate: "2026-12-10",
    entrypoint,
    observability: {
      enabled: true,
      logs: { enabled: true, destinations: ["grafana-logs"] },
      traces: { enabled: true, destinations: ["grafana-traces"] },
      issues: { enabled: true },
    },
    placement: { mode: "smart" },
    triggers: [
      triggers.scheduled({ schedule: "3/10 * * * *" }),
      triggers.scheduled({ schedule: "27 20 * * *" }),
    ],
    workersDev: false,
    env: {
      WEATHER_LOCATION: bindings.json({ lat: 43.3302, long: 145.5834 }),
      OPENWEATHER_API: bindings.json({ free: true, onecall: true, lang: "ja" }),
      DB: bindings.d1({
        id: "0cb7487d-ad12-4818-9a76-67d33b105f4f",
        name: "mizuki-blog",
      }),
      WEATHER_BUCKET: bindings.r2({ name: "mizuki-blog" }),
      OPENWEATHER_APIKEY: bindings.secretsStoreSecret({
        storeId: "c5b03c1fc22547d0bb1ee70629d4b6dd",
        secretName: "OPENWEATHER_APIKEY",
      }),
    },
  },
});
