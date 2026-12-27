export interface WeatherLocation {
  name: string;
  lat: number;
  lon: number;
}

export interface WeatherTypes {
  free: boolean;
  onecall: boolean;
}

export type ParseResult<T> =
  { ok: true; value: T } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseLocation(value: unknown): ParseResult<WeatherLocation> {
  if (!isRecord(value)) {
    return { ok: false, error: "LOCATION must be a JSON object" };
  }
  const { name, lat, lon } = value;
  if (typeof name !== "string" || name.trim().length === 0) {
    return { ok: false, error: "LOCATION.name must be a non-empty string" };
  }
  if (
    typeof lat !== "number" ||
    !Number.isFinite(lat) ||
    lat < -90 ||
    lat > 90
  ) {
    return {
      ok: false,
      error: "LOCATION.lat must be a finite number in [-90, 90]",
    };
  }
  if (
    typeof lon !== "number" ||
    !Number.isFinite(lon) ||
    lon < -180 ||
    lon > 180
  ) {
    return {
      ok: false,
      error: "LOCATION.lon must be a finite number in [-180, 180]",
    };
  }
  return { ok: true, value: { name: name.trim(), lat, lon } };
}

export function parseWeatherTypes(value: unknown): ParseResult<WeatherTypes> {
  if (!isRecord(value)) {
    return { ok: false, error: "OPENWEATHER_TYPE must be a JSON object" };
  }
  const free = value.free;
  const onecall = value.onecall;
  if (free !== undefined && typeof free !== "boolean") {
    return { ok: false, error: "OPENWEATHER_TYPE.free must be a boolean" };
  }
  if (onecall !== undefined && typeof onecall !== "boolean") {
    return { ok: false, error: "OPENWEATHER_TYPE.onecall must be a boolean" };
  }
  return {
    ok: true,
    value: { free: free ?? false, onecall: onecall ?? false },
  };
}
