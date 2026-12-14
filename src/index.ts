import { Hono } from "hono";
import { scheduled } from "./cron.ts";

const app = new Hono<{ Bindings: Env }>();

export default {
  fetch: app.fetch,
  scheduled,
} satisfies ExportedHandler<Env>;
