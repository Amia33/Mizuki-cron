import type { WeatherSnapshot } from "./types.ts";

export const ONE_CALL_KEY = "weather.json";
export const FREE_KEY = "weather-free.json";

const CACHE_CONTROL = "public, max-age=600, s-maxage=14400";

export async function storeSnapshot(
  bucket: R2Bucket,
  key: string,
  snapshot: WeatherSnapshot,
): Promise<void> {
  await bucket.put(key, JSON.stringify(snapshot), {
    httpMetadata: {
      contentType: "application/json; charset=utf-8",
      cacheControl: CACHE_CONTROL,
    },
    customMetadata: {
      source: snapshot.source,
      fetchedAt: new Date(snapshot.fetchedAt * 1000).toISOString(),
    },
  });
}
