import { parseLocation, parseWeatherTypes } from "../weather-config.ts";
import type { WeatherLocation } from "../weather-config.ts";

const FREE_CURRENT_URL = "https://api.openweathermap.org/data/2.5/weather";
const ONECALL_CURRENT_URL =
  "https://api.openweathermap.org/data/4.0/onecall/current";
const WEATHER_UNITS = "metric";
const WEATHER_LANG = "en";
const CURRENT_KEY = "weather/current.json";
const ONECALL_KEY = "weather/onecall.json";
const WEATHER_CONTENT_TYPE = "application/json; charset=utf-8";
const WEATHER_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=60";
const FETCH_TIMEOUT_MS = 10_000;

type EndpointName = "current" | "onecall";

interface EndpointConfig {
  name: EndpointName;
  key: string;
  baseUrl: string;
  validate: (data: unknown) => boolean;
}

type FetchResult =
  | { status: "ok"; data: unknown }
  | { status: "http"; httpStatus: number }
  | { status: "error" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonEmptyArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.length > 0;
}

function errorClassName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

function validateFreeCurrent(data: unknown): boolean {
  if (!isRecord(data)) {
    return false;
  }
  return (
    data.cod === 200 &&
    isNonEmptyArray(data.weather) &&
    isRecord(data.weather[0]) &&
    isRecord(data.main) &&
    isFiniteNumber(data.dt) &&
    isRecord(data.coord)
  );
}

function validateOneCallCurrent(data: unknown): boolean {
  if (!isRecord(data)) {
    return false;
  }
  if (
    !isFiniteNumber(data.lat) ||
    !isFiniteNumber(data.lon) ||
    typeof data.timezone !== "string" ||
    !isNonEmptyArray(data.data)
  ) {
    return false;
  }
  const current = data.data[0];
  return (
    isRecord(current) &&
    isFiniteNumber(current.dt) &&
    isFiniteNumber(current.temp) &&
    isFiniteNumber(current.humidity) &&
    isNonEmptyArray(current.weather) &&
    isRecord(current.weather[0])
  );
}

async function fetchEndpoint(
  endpoint: EndpointConfig,
  location: WeatherLocation,
  apiKey: string,
): Promise<FetchResult> {
  const url = new URL(endpoint.baseUrl);
  url.searchParams.set("lat", String(location.lat));
  url.searchParams.set("lon", String(location.lon));
  url.searchParams.set("appid", apiKey);
  url.searchParams.set("units", WEATHER_UNITS);
  url.searchParams.set("lang", WEATHER_LANG);

  let response: Response;
  try {
    response = await fetch(url.toString(), {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    console.error("weather fetch error", {
      endpoint: endpoint.name,
      location: location.name,
      error: errorClassName(error),
    });
    return { status: "error" };
  }

  if (!response.ok) {
    console.error("weather http error", {
      endpoint: endpoint.name,
      location: location.name,
      status: response.status,
    });
    return { status: "http", httpStatus: response.status };
  }

  try {
    const data: unknown = await response.json();
    return { status: "ok", data };
  } catch (error) {
    console.error("weather parse error", {
      endpoint: endpoint.name,
      location: location.name,
      error: errorClassName(error),
    });
    return { status: "error" };
  }
}

export async function syncWeather(env: Env): Promise<void> {
  const locationResult = parseLocation(env.LOCATION);
  if (!locationResult.ok) {
    console.error("weather config error", {
      field: "LOCATION",
      reason: locationResult.error,
    });
    return;
  }
  const typesResult = parseWeatherTypes(env.OPENWEATHER_TYPE);
  if (!typesResult.ok) {
    console.error("weather config error", {
      field: "OPENWEATHER_TYPE",
      reason: typesResult.error,
    });
    return;
  }

  const location = locationResult.value;
  const types = typesResult.value;
  const endpoints: EndpointConfig[] = [];
  if (types.free) {
    endpoints.push({
      name: "current",
      key: CURRENT_KEY,
      baseUrl: FREE_CURRENT_URL,
      validate: validateFreeCurrent,
    });
  }
  if (types.onecall) {
    endpoints.push({
      name: "onecall",
      key: ONECALL_KEY,
      baseUrl: ONECALL_CURRENT_URL,
      validate: validateOneCallCurrent,
    });
  }
  if (endpoints.length === 0) {
    console.log("weather skipped", { reason: "no endpoint enabled" });
    return;
  }

  let apiKey: string;
  try {
    apiKey = await env.OPENWEATHER_APIKEY.get();
  } catch (error) {
    console.error("weather config error", {
      field: "OPENWEATHER_APIKEY",
      reason: errorClassName(error),
    });
    return;
  }
  if (!apiKey) {
    console.error("weather config error", {
      field: "OPENWEATHER_APIKEY",
      reason: "missing",
    });
    return;
  }

  const summary = {
    fetched: 0,
    written: 0,
    skipped: 0,
    failed: 0,
    endpoints: endpoints.map((endpoint) => endpoint.name),
  };

  for (const endpoint of endpoints) {
    const result = await fetchEndpoint(endpoint, location, apiKey);
    if (result.status === "error") {
      summary.failed += 1;
      continue;
    }
    if (result.status === "http") {
      summary.failed += 1;
      if (result.httpStatus === 401 || result.httpStatus === 429) {
        break;
      }
      continue;
    }
    summary.fetched += 1;
    if (!endpoint.validate(result.data)) {
      summary.skipped += 1;
      console.error("weather invalid response", {
        endpoint: endpoint.name,
        location: location.name,
      });
      continue;
    }

    const fetchedAt = new Date().toISOString();
    const payload = {
      provider: "OpenWeather",
      endpoint: endpoint.name,
      fetchedAt,
      location,
      units: WEATHER_UNITS,
      lang: WEATHER_LANG,
      data: result.data,
    };

    try {
      await env.R2_BUCKET.put(endpoint.key, JSON.stringify(payload), {
        httpMetadata: {
          contentType: WEATHER_CONTENT_TYPE,
          cacheControl: WEATHER_CACHE_CONTROL,
        },
        customMetadata: {
          provider: "OpenWeather",
          endpoint: endpoint.name,
          fetchedAt,
          locationName: location.name,
        },
      });
      summary.written += 1;
    } catch (error) {
      summary.failed += 1;
      console.error("weather r2 put error", {
        endpoint: endpoint.name,
        location: location.name,
        error: errorClassName(error),
      });
    }
  }

  console.log("weather", summary);
}
