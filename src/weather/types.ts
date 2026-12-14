export type WeatherApiSource = "onecall" | "free";

export type WeatherCondition = {
  description: string;
  icon: string;
};

export type WeatherSnapshot = {
  source: WeatherApiSource;
  location: string | null;
  timezoneOffset: number | null;
  observedAt: number;
  temp: number;
  feelsLike: number;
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
