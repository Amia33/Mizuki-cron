import { Hono } from "hono";
import { runDailyCleanup } from "./crons/daily-cleanup.ts";
import { syncWeather } from "./crons/weather.ts";

const app = new Hono<{ Bindings: Env }>();

export default {
  fetch: app.fetch,
  async scheduled(controller, env) {
    if (controller.cron === "5/10 * * * *") {
      return syncWeather(env);
    }
    if (controller.cron === "0 3 * * *") {
      return runDailyCleanup(env);
    }
    console.warn("Unknown cron schedule", controller.cron);
  },
} satisfies ExportedHandler<Env>;
