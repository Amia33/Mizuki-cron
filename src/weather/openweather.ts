import type { WeatherCondition, WeatherSnapshot } from "./types.ts";

const API_BASE = "https://api.openweathermap.org";

type WeatherLocation = {
  lat: number;
  long: number;
};

type OpenWeatherCondition = {
  id: number;
  main: string;
  description: string;
  icon: string;
};

type Precipitation = {
  "1h"?: number;
};

type FreeWeatherResponse = {
  coord: { lon: number; lat: number };
  weather: OpenWeatherCondition[];
  main: {
    temp: number;
    feels_like: number;
    temp_min?: number;
    temp_max?: number;
    pressure: number;
    humidity: number;
  };
  visibility?: number;
  wind?: { speed: number; deg?: number; gust?: number };
  rain?: Precipitation;
  snow?: Precipitation;
  clouds?: { all: number };
  dt: number;
  sys: { country?: string; sunrise?: number; sunset?: number };
  timezone?: number;
  name?: string;
};

type OneCallCurrentResponse = {
  lat: number;
  lon: number;
  timezone?: string;
  timezone_offset?: number;
  data: Array<{
    dt: number;
    sunrise?: number;
    sunset?: number;
    temp: number;
    feels_like: number;
    pressure: number;
    humidity: number;
    dew_point: number;
    uvi?: number;
    clouds: number;
    visibility?: number;
    wind_speed: number;
    wind_deg?: number;
    wind_gust?: number;
    weather?: OpenWeatherCondition[];
    rain?: Precipitation;
    snow?: Precipitation;
  }>;
};

function pickCondition(
  conditions: OpenWeatherCondition[] | undefined,
): WeatherCondition | null {
  const condition = conditions?.[0];
  if (!condition) {
    return null;
  }

  return {
    id: condition.id,
    main: condition.main,
    description: condition.description,
    icon: condition.icon,
  };
}

async function fetchJson<T>(url: URL): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    const details = await response.text();
    throw new Error(
      `OpenWeather request failed with ${response.status}: ${details.slice(0, 500)}`,
    );
  }

  return response.json<T>();
}

export async function fetchFreeWeather(
  apiKey: string,
  location: WeatherLocation,
  fetchedAt = Math.floor(Date.now() / 1000),
): Promise<WeatherSnapshot> {
  const url = new URL("/data/2.5/weather", API_BASE);
  url.searchParams.set("lat", String(location.lat));
  url.searchParams.set("lon", String(location.long));
  url.searchParams.set("units", "metric");
  url.searchParams.set("appid", apiKey);

  const data = await fetchJson<FreeWeatherResponse>(url);

  return {
    source: "free",
    units: "metric",
    location: {
      lat: data.coord.lat,
      lon: data.coord.lon,
      name: data.name ?? null,
      country: data.sys.country ?? null,
      timezone: null,
      timezoneOffset: data.timezone ?? null,
    },
    observedAt: data.dt,
    fetchedAt,
    temp: data.main.temp,
    feelsLike: data.main.feels_like,
    tempMin: data.main.temp_min ?? null,
    tempMax: data.main.temp_max ?? null,
    dewPoint: null,
    pressure: data.main.pressure,
    humidity: data.main.humidity,
    visibility: data.visibility ?? null,
    uvIndex: null,
    clouds: data.clouds?.all ?? 0,
    windSpeed: data.wind?.speed ?? 0,
    windDeg: data.wind?.deg ?? null,
    windGust: data.wind?.gust ?? null,
    rain: data.rain?.["1h"] ?? null,
    snow: data.snow?.["1h"] ?? null,
    sunrise: data.sys.sunrise ?? null,
    sunset: data.sys.sunset ?? null,
    condition: pickCondition(data.weather),
  };
}

export async function fetchOneCallWeather(
  apiKey: string,
  location: WeatherLocation,
  fetchedAt = Math.floor(Date.now() / 1000),
): Promise<WeatherSnapshot> {
  const url = new URL("/data/4.0/onecall/current", API_BASE);
  url.searchParams.set("lat", String(location.lat));
  url.searchParams.set("lon", String(location.long));
  url.searchParams.set("units", "metric");
  url.searchParams.set("appid", apiKey);

  const data = await fetchJson<OneCallCurrentResponse>(url);
  const current = data.data[0];
  if (!current) {
    throw new Error(
      "OpenWeather One Call response did not include current data",
    );
  }

  return {
    source: "onecall",
    units: "metric",
    location: {
      lat: data.lat,
      lon: data.lon,
      name: null,
      country: null,
      timezone: data.timezone ?? null,
      timezoneOffset: data.timezone_offset ?? null,
    },
    observedAt: current.dt,
    fetchedAt,
    temp: current.temp,
    feelsLike: current.feels_like,
    tempMin: null,
    tempMax: null,
    dewPoint: current.dew_point,
    pressure: current.pressure,
    humidity: current.humidity,
    visibility: current.visibility ?? null,
    uvIndex: current.uvi ?? null,
    clouds: current.clouds,
    windSpeed: current.wind_speed,
    windDeg: current.wind_deg ?? null,
    windGust: current.wind_gust ?? null,
    rain: current.rain?.["1h"] ?? null,
    snow: current.snow?.["1h"] ?? null,
    sunrise: current.sunrise ?? null,
    sunset: current.sunset ?? null,
    condition: pickCondition(current.weather),
  };
}
