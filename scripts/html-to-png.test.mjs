import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getChromeExecutablePath, renderHtmlToPng } from "./html-to-png.mjs";

const chromePath = getChromeExecutablePath();
assert.ok(chromePath, "Expected a local Chrome executable to be available");

const tempDir = await mkdtemp(path.join(os.tmpdir(), "reterminal-html-to-png-"));

await writeFile(
  path.join(tempDir, "current.html"),
  `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <style>
        html, body { margin: 0; width: 800px; height: 480px; }
        body { display: grid; place-items: center; background: linear-gradient(135deg, #88c7ff, #ffe7a3); font: 700 48px system-ui, sans-serif; }
      </style>
    </head>
    <body>PNG</body>
  </html>`,
  "utf8"
);

await renderHtmlToPng({ rootDir: tempDir, env: process.env.CHROME_PATH ? { CHROME_PATH: process.env.CHROME_PATH } : {} });
assert.ok(existsSync(path.join(tempDir, "current.png")), "Expected screenshot PNG to exist");

await rm(tempDir, { recursive: true, force: true });

// Relative background paths must survive the file-based screenshot renderer.
const bgDir = await mkdtemp(path.join(os.tmpdir(), 'reterminal-background-'));
try {
  await writeFile(path.join(bgDir, 'current-bg.jpg'), Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AU//Z', 'base64'));
  await writeFile(path.join(bgDir, 'current.html'), '<style>html,body { margin:0; width:800px; height:480px; background-image:url(\'./current-bg.jpg\'); }</style>');
  await renderHtmlToPng({ rootDir: bgDir });
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: chromePath, headless: true });
  try {
    const page = await browser.newPage();
    const png = await (await import('node:fs/promises')).readFile(path.join(bgDir, 'current.png'));
    const pixel = await page.evaluate(async data => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
      return [...ctx.getImageData(100, 100, 1, 1).data];
    }, png.toString('base64'));
    assert.ok(pixel.slice(0, 3).some(value => value < 230), 'rendered PNG contains the background image');
  } finally { await browser.close(); }
} finally { await rm(bgDir, { recursive: true, force: true }); }
