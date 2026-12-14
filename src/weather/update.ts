import {
  fetchFreeWeather,
  fetchLocationName,
  fetchOneCallWeather,
} from "./openweather.ts";
import { FREE_KEY, ONE_CALL_KEY, storeSnapshot } from "./store.ts";
import type { WeatherApiSource, WeatherSnapshot } from "./types.ts";

async function updateSource(
  bucket: R2Bucket,
  key: string,
  source: WeatherApiSource,
  fetchSnapshot: () => Promise<WeatherSnapshot>,
): Promise<void> {
  const snapshot = await fetchSnapshot();
  await storeSnapshot(bucket, key, snapshot);

  console.log("weather snapshot stored", {
    source,
    key,
    observedAt: snapshot.observedAt,
  });
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function updateWeather(env: Env): Promise<void> {
  const { free, onecall, lang } = env.OPENWEATHER_API;

  if (!free && !onecall) {
    console.warn("weather update skipped: no API enabled in OPENWEATHER_API");
    return;
  }

  const apiKey = await env.OPENWEATHER_APIKEY.get();
  const location = env.WEATHER_LOCATION;
  const bucket = env.WEATHER_BUCKET;

  let locationName: string | null = null;
  try {
    locationName = await fetchLocationName(apiKey, location, lang);
  } catch (error) {
    console.warn("reverse geocoding failed", {
      error: describeError(error),
    });
  }

  const jobs: Array<{ source: WeatherApiSource; promise: Promise<void> }> = [];

  if (onecall) {
    jobs.push({
      source: "onecall",
      promise: updateSource(bucket, ONE_CALL_KEY, "onecall", () =>
        fetchOneCallWeather(apiKey, location, lang, locationName),
      ),
    });
  }

  if (free) {
    jobs.push({
      source: "free",
      promise: updateSource(bucket, FREE_KEY, "free", () =>
        fetchFreeWeather(apiKey, location, lang, locationName),
      ),
    });
  }

  const results = await Promise.allSettled(jobs.map((job) => job.promise));
  const failures = results.flatMap((result, index) =>
    result.status === "rejected"
      ? [{ source: jobs[index].source, reason: result.reason }]
      : [],
  );

  for (const failure of failures) {
    console.error("weather update failed", {
      source: failure.source,
      error: describeError(failure.reason),
    });
  }

  if (failures.length > 0) {
    throw new AggregateError(
      failures.map((failure) => failure.reason),
      `weather update failed for ${failures
        .map((failure) => failure.source)
        .join(", ")}`,
    );
  }
}
