const weatherCodeMap = new Map([
  [0, ["clear", "שמיים בהירים"]],
  [1, ["clear", "בהיר ברובו"]],
  [2, ["cloudy", "מעונן חלקית"]],
  [3, ["cloudy", "מעונן"]],
  [45, ["fog", "ערפל"]],
  [48, ["fog", "ערפל קפוא"]],
  [51, ["rain", "טפטוף קל"]],
  [53, ["rain", "טפטוף"]],
  [55, ["rain", "טפטוף כבד"]],
  [56, ["rain", "טפטוף קופא"]],
  [57, ["rain", "טפטוף קופא"]],
  [61, ["rain", "גשם קל"]],
  [63, ["rain", "גשם"]],
  [65, ["rain", "גשם כבד"]],
  [66, ["rain", "גשם קופא"]],
  [67, ["rain", "גשם קופא"]],
  [71, ["snow", "שלג קל"]],
  [73, ["snow", "שלג"]],
  [75, ["snow", "שלג כבד"]],
  [77, ["snow", "גרגרי שלג"]],
  [80, ["rain", "ממטרים"]],
  [81, ["rain", "ממטרים"]],
  [82, ["rain", "ממטרים כבדים"]],
  [85, ["snow", "ממטרי שלג"]],
  [86, ["snow", "ממטרי שלג כבדים"]],
  [95, ["storm", "סופת רעמים"]],
  [96, ["storm", "סופת רעמים וברד"]],
  [99, ["storm", "סופת רעמים וברד"]]
]);

const PERIOD_NAMES = ["בוקר", "צהריים", "ערב"];
const PERIOD_HOURS = [[6, 7, 8, 9, 10, 11], [12, 13, 14, 15, 16, 17], [18, 19, 20, 21, 22]];

export function getForecastAheadDays() {
  const n = Number(process.env.FORECAST_AHEAD_DAYS || 3);
  return Math.min(4, Math.max(3, Number.isFinite(n) ? Math.trunc(n) : 3));
}

function iconForTheme(theme) {
  if (theme === "clear") return "sun";
  if (theme === "cloudy" || theme === "fog") return "partly";
  if (theme === "rain" || theme === "storm") return "rain";
  if (theme === "snow") return "snow";
  return "partly";
}

function mapCode(code) {
  const entry = weatherCodeMap.get(code);
  if (entry) return { theme: entry[0], label: entry[1] };
  throw new Error(`open-meteo: unknown weather code ${code}`);
}

// These are provider wall-clock strings, not UTC instants.
function localClock(value, expectedDate) {
  const match = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d)?$/.exec(value);
  if (!match || match[1] !== expectedDate) {
    throw new Error(`open-meteo: missing or invalid local time for ${expectedDate}`);
  }
  return match[2];
}

function requireNumber(value, label) {
  if (!Number.isFinite(value)) throw new Error(`open-meteo: missing ${label}`);
  return value;
}

function nextDate(dateKey, days) {
  const date = new Date(`${dateKey}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function average(values) {
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

export function parseOpenMeteo(data, { locationName, timeZone, now = new Date() }) {
  const dateKey = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit"
  }).format(now);
  const daily = data?.daily;
  const hourly = data?.hourly;
  const days = Array.from({ length: getForecastAheadDays() + 1 }, (_, offset) => {
    const day = nextDate(dateKey, offset);
    const i = daily?.time?.indexOf(day) ?? -1;
    if (i < 0) throw new Error(`open-meteo: missing forecast for ${day}`);
    const { theme, label } = mapCode(daily.weather_code?.[i]);
    const high = Math.round(requireNumber(daily.temperature_2m_max?.[i], "maximum temperature"));
    const low = Math.round(requireNumber(daily.temperature_2m_min?.[i], "minimum temperature"));
    if (low > high) throw new Error("open-meteo: inverted temperature range");
    return {
      dayLabel: new Intl.DateTimeFormat("he-IL", { weekday: "long", timeZone: "UTC" })
        .format(new Date(`${day}T12:00:00Z`)),
      high, low, label, icon: iconForTheme(theme), i
    };
  });
  const [day, ...following] = days;
  const ahead = following.map(({ i, ...entry }) => entry);
  const samples = (hourly?.time || []).flatMap((timestamp, i) => {
    if (!timestamp.startsWith(`${dateKey}T`)) return [];
    return [{
      hour: Number(localClock(timestamp, dateKey).slice(0, 2)),
      code: hourly.weather_code?.[i],
      temp: hourly.temperature_2m?.[i],
      humidity: hourly.relative_humidity_2m?.[i]
    }];
  });
  const periods = PERIOD_NAMES.map((name, index) => {
    const samplesForPeriod = samples.filter(sample => PERIOD_HOURS[index].includes(sample.hour));
    if (!samplesForPeriod.length) throw new Error(`open-meteo: missing hourly data for ${name}`);
    const temperatures = samplesForPeriod.map(sample => requireNumber(sample.temp, "hourly temperature"));
    const { label, theme } = mapCode(samplesForPeriod[Math.floor(samplesForPeriod.length / 2)].code);
    return { name, label, icon: iconForTheme(theme), temp: average(temperatures) };
  });
  const humiditySamples = samples.map(sample => sample.humidity);
  const humidity = humiditySamples.length >= 23 && humiditySamples.every(value =>
    Number.isFinite(value) && value >= 0 && value <= 100
  ) ? average(humiditySamples) : null;
  const windSpeed = Math.round(requireNumber(daily.wind_speed_10m_max?.[day.i], "wind speed"));
  const windLabel = windSpeed < 8 ? "רוח קלה" : windSpeed < 20 ? "רוח מתונה" : "רוח חזקה";
  const diff = ahead[0].high - day.high;
  const trend = diff >= 2 ? `מחר חם יותר (+${diff}°)`
    : diff <= -2 ? `מחר קריר יותר (${diff}°)`
      : "מחר מזג דומה";

  return {
    source: "open-meteo",
    locationLine: `${locationName}, ישראל`,
    dateLine: new Intl.DateTimeFormat("he-IL", {
      weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone
    }).format(now),
    today: { summary: day.label, tempRange: `${day.low}-${day.high}`, humidity, periods },
    ahead,
    hero: {
      icon: day.icon, summary: day.label, tempHigh: day.high,
      sunrise: localClock(daily.sunrise?.[day.i], dateKey),
      sunset: localClock(daily.sunset?.[day.i], dateKey),
      wind: windSpeed > 0 ? `${windLabel} · ${windSpeed} קמ״ש` : windLabel,
      trend
    }
  };
}

export async function fetchWeather({ lat, lon, locationName, timeZone, now = new Date() }) {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(lat));
  url.searchParams.set("longitude", String(lon));
  url.searchParams.set("daily", "temperature_2m_max,temperature_2m_min,weather_code,sunrise,sunset,wind_speed_10m_max");
  url.searchParams.set("hourly", "weather_code,temperature_2m,relative_humidity_2m");
  url.searchParams.set("forecast_days", String(1 + getForecastAheadDays()));
  url.searchParams.set("timezone", timeZone);

  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`open-meteo HTTP ${response.status}`);
  return parseOpenMeteo(await response.json(), { locationName, timeZone, now });
}
