import type { WeatherSnapshot } from "./types.ts";

export const ONE_CALL_KEY = "weather.json";
export const FREE_KEY = "weather-free.json";

export async function storeSnapshot(
  bucket: R2Bucket,
  key: string,
  snapshot: WeatherSnapshot,
): Promise<void> {
  await bucket.put(key, JSON.stringify(snapshot), {
    httpMetadata: {
      contentType: "application/json; charset=utf-8",
    },
  });
}
