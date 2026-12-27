import { Hono } from "hono";
import { runHourlyCleanup } from "./crons/hourly-cleanup.ts";
import { syncWeather } from "./crons/weather.ts";

const app = new Hono<{ Bindings: Env }>();

export default {
  fetch: app.fetch,
  async scheduled(controller, env) {
    if (controller.cron === "5/10 * * * *") {
      return syncWeather(env);
    }
    if (controller.cron === "0 * * * *") {
      return runHourlyCleanup(env);
    }
    console.warn("Unknown cron schedule", controller.cron);
  },
} satisfies ExportedHandler<Env>;
