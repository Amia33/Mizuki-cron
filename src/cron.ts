import { updateWeather } from "./weather/update.ts";

export const WEATHER_CRON = "3/10 * * * *";

export async function scheduled(
  controller: ScheduledController,
  env: Env,
): Promise<void> {
  if (controller.cron !== WEATHER_CRON) {
    return;
  }

  await updateWeather(env);
}
