
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { dateKeyForTimeZone, generateWeatherSlot, processRevertIfDue, showAlternateContent } from "./daily.mjs";
import { parseOpenMeteo } from "./weather.mjs";

const timeZone = "Asia/Jerusalem";
const now = new Date("2026-12-02T22:30:00Z");
const date = "2026-12-03";
const context = { locationName: "חולון", timeZone, now };

function fixture(date) {
  const days = Array.from({ length: 5 }, (_, i) => {
    const value = new Date(`${date}T00:00:00Z`);
    value.setUTCDate(value.getUTCDate() + i);
    return value.toISOString().slice(0, 10);
  });
  const time = days.flatMap(day => Array.from({ length: 24 }, (_, i) => `${day}T${String(i).padStart(2, "0")}:00`));
  return {
    daily: {
      time: days,
      weather_code: [80, 1, 3, 2, 0],
      temperature_2m_min: [13, 12, 14, 15, 16],
      temperature_2m_max: [22, 18, 20, 21, 22],
      sunrise: days.map(day => `${day}T06:25:00`),
      sunset: days.map(day => `${day}T16:36`),
      wind_speed_10m_max: days.map(() => 11)
    },
    hourly: {
      time, weather_code: time.map((_, i) => i < 24 ? 80 : 0),
      temperature_2m: time.map((_, i) => i < 24 ? 10 + Math.floor(i / 6) * 3 : 99),
      relative_humidity_2m: time.map((_, i) => i < 24 ? 72 : 1)
    }
  };
}

test("uses Israel local clock, date and today's hours, independent of the runner zone", () => {
  const data = fixture(date);
  const args = ["--input-type=module", "-e", `
    import { parseOpenMeteo } from './scripts/weather.mjs';
    const json = JSON.parse(process.argv[1]);
    const context = JSON.parse(process.argv[2]);
    context.now = new Date(context.now);
    console.log(JSON.stringify(parseOpenMeteo(json, context)));
  `, JSON.stringify(data), JSON.stringify(context)];
  const utc = execFileSync(process.execPath, args, { env: { ...process.env, TZ: "UTC", FORECAST_AHEAD_DAYS: "3" } });
  const local = execFileSync(process.execPath, args, { env: { ...process.env, TZ: timeZone, FORECAST_AHEAD_DAYS: "3" } });
  assert.deepEqual(utc, local);
  const weather = JSON.parse(utc);
  assert.equal(weather.hero.sunrise, "06:25");
  assert.equal(weather.hero.sunset, "16:36");
  assert.equal(weather.today.humidity, 72);
  assert.deepEqual(weather.today.periods.map(period => period.temp), [13, 16, 19]);
  assert.deepEqual(weather.ahead.map(day => day.high), [18, 20, 21]);
  assert.deepEqual(weather.ahead.map(day => day.dayLabel), ["יום שישי", "יום שבת", "יום ראשון"]);
  delete data.hourly.relative_humidity_2m;
  assert.equal(parseOpenMeteo(data, context).today.humidity, null);
  data.daily.temperature_2m_max[0] = null;
  assert.throws(() => parseOpenMeteo(data, context), /missing maximum temperature/);
  assert.throws(() => parseOpenMeteo(fixture("2026-12-04"), context), /missing forecast for 2026-12-03/);
});

async function snapshot(dir) {
  const values = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const filename = path.join(entry.parentPath ?? entry.path, entry.name);
    values[path.relative(dir, filename)] = await readFile(filename);
  }
  return values;
}

test("real Chromium PNG + exact-byte retention on forecast and render failures; alternate returns to the old forecast", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "weather-publish-"));
  const publicDir = path.join(root, "public");
  const historyDirName = path.join(root, "history");
  const config = { ...context, publicDir, historyDirName, daysDirName: "days", lat: 32, lon: 34, alternateMinutes: 5 };
  const originalFetch = globalThis.fetch;
  const oldBackground = process.env.BACKGROUND_PROVIDER;
  const oldChrome = process.env.CHROME_PATH;
  const oldImageModel = process.env.BACKGROUND_OPENAI_MODEL;
  const oldImageKey = process.env.OPENAI_API_KEY;
  process.env.BACKGROUND_PROVIDER = "gradient";
  try {
    globalThis.fetch = async () => Response.json(fixture(date));
    await generateWeatherSlot("morning", { config, now });
    const old = await snapshot(root);
    const png = old["public/current.png"];
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    assert.equal(png.readUInt32BE(16), 800);
    assert.equal(png.readUInt32BE(20), 480);
    assert.equal(JSON.parse(old["public/current.json"]).generatedAt, now.toISOString());
    assert.match(old["public/current.html"].toString(), /לחות ממוצעת 72%/);

    const next = new Date("2026-12-04T08:00:00Z");
    const nextDate = dateKeyForTimeZone(timeZone, next);
    globalThis.fetch = async () => new Response("upstream offline", { status: 503 });
    await assert.rejects(generateWeatherSlot("morning", { config, now: next }), /HTTP 503/);
    assert.deepEqual(await snapshot(root), old);

    globalThis.fetch = async () => Response.json(fixture(nextDate));
    const badChrome = path.join(root, "bad-chrome");
    await mkdir(badChrome);
    const oldWithBadChrome = await snapshot(root);
    process.env.CHROME_PATH = badChrome;
    await assert.rejects(generateWeatherSlot("evening", { config, now: next }));
    assert.deepEqual(await snapshot(root), oldWithBadChrome);
    if (oldChrome == null) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = oldChrome;

    await showAlternateContent({ html: "<h1>News</h1>" }, { config, now: next });
    await processRevertIfDue({ config, now: new Date(next.getTime() + 6 * 60000) });
    assert.deepEqual(await readFile(path.join(publicDir, "current.json")), old["public/current.json"]);
    assert.deepEqual(await readFile(path.join(publicDir, "current.html")), old["public/current.html"]);
    assert.equal(JSON.parse(await readFile(path.join(publicDir, "display-state.json"))).date, date);

    // Also exercise the new image model / rainy art path without any external
    // calls or credentials. The images API returns a local fixture as JPEG.
    const imageBytes = Buffer.from(
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AU//Z",
      "base64"
    );
    process.env.BACKGROUND_PROVIDER = "openai";
    process.env.BACKGROUND_OPENAI_MODEL = "gpt-image-2.6-flare";
    process.env.OPENAI_API_KEY = "fixture-no-network";
    let imageRequest = null;
    globalThis.fetch = async (url, options) => {
      const origin = new URL(url).origin;
      if (origin === "https://api.open-meteo.com") return Response.json(fixture(nextDate));
      assert.equal(origin, "https://api.openai.com");
      imageRequest = JSON.parse(options.body);
      return Response.json({ data: [{ b64_json: imageBytes.toString("base64") }] });
    };

    await generateWeatherSlot("morning", { config, now: next });
    const fresh = await snapshot(root);
    assert.equal(imageRequest.model, "gpt-image-2.6-flare");
    assert.match(imageRequest.prompt, /falling rain/i);
    assert.deepEqual(fresh["public/current-bg.jpg"], imageBytes);
    assert.deepEqual(fresh[`public/days/${nextDate}/morning/bg.jpg`], imageBytes);
    assert.equal(JSON.parse(fresh["public/current.json"]).background.theme, "rain");
    assert.match(fresh["public/current.html"].toString(), /\.\/current-bg\.jpg/);
    assert.equal(JSON.parse(fresh["public/current.json"]).date, nextDate);
    assert.ok(fresh[`history/days/${date}/morning/index.html`]);
    assert.ok(fresh[`public/days/${nextDate}/morning/data.json`]);
  } finally {
    globalThis.fetch = originalFetch;
    if (oldBackground == null) delete process.env.BACKGROUND_PROVIDER;
    else process.env.BACKGROUND_PROVIDER = oldBackground;
    if (oldChrome == null) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = oldChrome;
    if (oldImageModel == null) delete process.env.BACKGROUND_OPENAI_MODEL;
    else process.env.BACKGROUND_OPENAI_MODEL = oldImageModel;
    if (oldImageKey == null) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldImageKey;
    await rm(root, { recursive: true, force: true });
  }
});


test("schedule follows the local cron trigger instead of guessing the slot from UTC", async () => {
  const yaml = await readFile(".github/workflows/publish-weather.yml", "utf8");
  assert.match(yaml, /if: github.ref == 'refs\/heads\/main'/);
  assert.equal(yaml.match(/timezone: 'Asia\/Jerusalem'/g).length, 2);
  const body = yaml.split("      - name: Publish weather\n")[1].split("        env:\n")[0]
    .split("        run: |\n")[1].split("\n").map(line => line.slice(10)).join("\n");
  function run(hour, schedule, event = "schedule", requestedSlot = "auto") {
    return execFileSync("bash", ["-c", `
      date() { printf '%s\\n' "$TEST_HOUR"; }
      npm() { printf 'npm %s\\n' "$*"; }
      ${body}
    `], { encoding: "utf8", env: {
      ...process.env, TEST_HOUR: hour, SCHEDULE: schedule, EVENT_NAME: event, REQUESTED_SLOT: requestedSlot
    } });
  }
  assert.match(run("16", "7 4 * * *"), /npm run publish:morning/);
  assert.match(run("19", "7 18 * * *"), /npm run publish:evening/);
  assert.doesNotMatch(run("18", "7 4 * * *"), /npm run/);
  // A Friday evening run delayed until Saturday 00:57 must not publish or generate an image.
  assert.doesNotMatch(run("00", "7 18 * * *"), /npm run/);
  assert.doesNotMatch(run("01", "7 18 * * *"), /npm run/);
  assert.match(run("20", "", "workflow_dispatch", "morning"), /npm run publish:morning/);
  assert.match(run("17", "", "workflow_dispatch"), /npm run publish:morning/);
  assert.match(run("18", "", "workflow_dispatch"), /npm run publish:evening/);
});
