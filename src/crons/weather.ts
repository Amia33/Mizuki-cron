import { parseLocation, parseWeatherTypes } from "../weather-config.ts";
import type { WeatherLocation } from "../weather-config.ts";

const FREE_CURRENT_URL = "https://api.openweathermap.org/data/2.5/weather";
const ONECALL_CURRENT_URL =
  "https://api.openweathermap.org/data/4.0/onecall/current";
const WEATHER_UNITS = "metric";
const WEATHER_LANG = "ja";
const CURRENT_KEY = "weather/current.json";
const ONECALL_KEY = "weather/onecall.json";
const WEATHER_CONTENT_TYPE = "application/json; charset=utf-8";
const WEATHER_CACHE_CONTROL =
  "public, max-age=14400, stale-while-revalidate=600";
const FETCH_TIMEOUT_MS = 10_000;

type EndpointName = "current" | "onecall";

interface NormalizedWeather {
  location: string;
  timezone_offset: number;
  dt: number;
  weather_name: string;
  weather_icon: string;
  sunrise: number | null;
  sunset: number | null;
  temp: number;
  feels_like: number;
  pressure: number;
  humidity: number;
  dew_point: number | null;
  uvi: number | null;
  clouds: number;
  visibility: number | null;
  wind_speed: number;
  wind_deg: number;
  wind_gust: number | null;
  rain: number | null;
  snow: number | null;
}

interface EndpointConfig {
  name: EndpointName;
  key: string;
  baseUrl: string;
  normalize: (data: unknown, locationName: string) => NormalizedWeather | null;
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

function finiteNumberOrNull(value: unknown): number | null {
  return isFiniteNumber(value) ? value : null;
}

function isNonEmptyArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.length > 0;
}

function errorClassName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

function extractHourlyPrecipitation(value: unknown): number | null {
  if (!isRecord(value)) {
    return null;
  }
  return finiteNumberOrNull(value["1h"]);
}

function normalizeFreeCurrent(
  data: unknown,
  locationName: string,
): NormalizedWeather | null {
  if (!isRecord(data) || data.cod !== 200) {
    return null;
  }
  const weather = data.weather;
  const main = data.main;
  const sys = data.sys;
  const wind = data.wind;
  const clouds = data.clouds;
  const weatherEntry = isNonEmptyArray(weather) ? weather[0] : undefined;
  if (
    !isRecord(weatherEntry) ||
    !isRecord(main) ||
    !isRecord(sys) ||
    !isRecord(wind) ||
    !isRecord(clouds)
  ) {
    return null;
  }
  const weatherName = weatherEntry.description;
  const weatherIcon = weatherEntry.icon;
  if (typeof weatherName !== "string" || typeof weatherIcon !== "string") {
    return null;
  }

  const timezoneOffset = data.timezone;
  const dt = data.dt;
  const temp = main.temp;
  const feelsLike = main.feels_like;
  const pressure = main.pressure;
  const humidity = main.humidity;
  const cloudPercent = clouds.all;
  const windSpeed = wind.speed;
  const windDeg = wind.deg;
  if (
    !isFiniteNumber(timezoneOffset) ||
    !isFiniteNumber(dt) ||
    !isFiniteNumber(temp) ||
    !isFiniteNumber(feelsLike) ||
    !isFiniteNumber(pressure) ||
    !isFiniteNumber(humidity) ||
    !isFiniteNumber(cloudPercent) ||
    !isFiniteNumber(windSpeed) ||
    !isFiniteNumber(windDeg)
  ) {
    return null;
  }

  const normalized: NormalizedWeather = {
    location: locationName,
    timezone_offset: timezoneOffset,
    dt,
    weather_name: weatherName,
    weather_icon: weatherIcon,
    sunrise: finiteNumberOrNull(sys.sunrise),
    sunset: finiteNumberOrNull(sys.sunset),
    temp,
    feels_like: feelsLike,
    pressure,
    humidity,
    dew_point: null,
    uvi: null,
    clouds: cloudPercent,
    visibility: finiteNumberOrNull(data.visibility),
    wind_speed: windSpeed,
    wind_deg: windDeg,
    wind_gust: finiteNumberOrNull(wind.gust),
    rain: extractHourlyPrecipitation(data.rain),
    snow: extractHourlyPrecipitation(data.snow),
  };
  return normalized;
}

function normalizeOneCallCurrent(
  data: unknown,
  locationName: string,
): NormalizedWeather | null {
  if (!isRecord(data)) {
    return null;
  }
  if (
    !isFiniteNumber(data.lat) ||
    !isFiniteNumber(data.lon) ||
    typeof data.timezone !== "string" ||
    !isNonEmptyArray(data.data)
  ) {
    return null;
  }
  const current = data.data[0];
  if (!isRecord(current)) {
    return null;
  }
  const weatherEntry = isNonEmptyArray(current.weather)
    ? current.weather[0]
    : undefined;
  if (!isRecord(weatherEntry)) {
    return null;
  }
  const weatherName = weatherEntry.description;
  const weatherIcon = weatherEntry.icon;
  if (typeof weatherName !== "string" || typeof weatherIcon !== "string") {
    return null;
  }

  const timezoneOffset = data.timezone_offset;
  const dt = current.dt;
  const temp = current.temp;
  const feelsLike = current.feels_like;
  const pressure = current.pressure;
  const humidity = current.humidity;
  const cloudPercent = current.clouds;
  const windSpeed = current.wind_speed;
  const windDeg = current.wind_deg;
  if (
    !isFiniteNumber(timezoneOffset) ||
    !isFiniteNumber(dt) ||
    !isFiniteNumber(temp) ||
    !isFiniteNumber(feelsLike) ||
    !isFiniteNumber(pressure) ||
    !isFiniteNumber(humidity) ||
    !isFiniteNumber(cloudPercent) ||
    !isFiniteNumber(windSpeed) ||
    !isFiniteNumber(windDeg)
  ) {
    return null;
  }

  const normalized: NormalizedWeather = {
    location: locationName,
    timezone_offset: timezoneOffset,
    dt,
    weather_name: weatherName,
    weather_icon: weatherIcon,
    sunrise: finiteNumberOrNull(current.sunrise),
    sunset: finiteNumberOrNull(current.sunset),
    temp,
    feels_like: feelsLike,
    pressure,
    humidity,
    dew_point: finiteNumberOrNull(current.dew_point),
    uvi: finiteNumberOrNull(current.uvi),
    clouds: cloudPercent,
    visibility: finiteNumberOrNull(current.visibility),
    wind_speed: windSpeed,
    wind_deg: windDeg,
    wind_gust: finiteNumberOrNull(current.wind_gust),
    rain: extractHourlyPrecipitation(current.rain),
    snow: extractHourlyPrecipitation(current.snow),
  };
  return normalized;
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
      normalize: normalizeFreeCurrent,
    });
  }
  if (types.onecall) {
    endpoints.push({
      name: "onecall",
      key: ONECALL_KEY,
      baseUrl: ONECALL_CURRENT_URL,
      normalize: normalizeOneCallCurrent,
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
    const normalized = endpoint.normalize(result.data, location.name);
    if (!normalized) {
      summary.skipped += 1;
      console.error("weather invalid response", {
        endpoint: endpoint.name,
        location: location.name,
      });
      continue;
    }

    const fetchedAt = new Date().toISOString();
    const payload = normalized;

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
