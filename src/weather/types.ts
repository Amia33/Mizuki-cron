export type WeatherApiSource = "onecall" | "free";

export type WeatherCondition = {
  id: number;
  main: string;
  description: string;
  icon: string;
};

export type WeatherSnapshot = {
  source: WeatherApiSource;
  units: "metric";
  location: {
    lat: number;
    lon: number;
    name: string | null;
    country: string | null;
    timezone: string | null;
    timezoneOffset: number | null;
  };
  observedAt: number;
  fetchedAt: number;
  temp: number;
  feelsLike: number;
  tempMin: number | null;
  tempMax: number | null;
  dewPoint: number | null;
  pressure: number;
  humidity: number;
  visibility: number | null;
  uvIndex: number | null;
  clouds: number;
  windSpeed: number;
  windDeg: number | null;
  windGust: number | null;
  rain: number | null;
  snow: number | null;
  sunrise: number | null;
  sunset: number | null;
  condition: WeatherCondition | null;
};
