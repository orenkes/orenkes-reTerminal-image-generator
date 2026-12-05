import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { buildHtml } from './render.mjs';
import { getChromeExecutablePath } from './html-to-png.mjs';

test('weather details stay aligned to the right when they wrap', async () => {
  const payload = JSON.parse(await readFile('public/current.json', 'utf8'));
  const browser = await chromium.launch({ executablePath: getChromeExecutablePath(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 480 } });
    await page.setContent(buildHtml(payload));
    const positions = await page.locator('.hero-details').evaluate(el => ({
      right: el.getBoundingClientRect().right,
      sunrise: el.querySelector('span').getBoundingClientRect().right,
      wind: el.querySelector('span:last-child').getBoundingClientRect().right
    }));
    assert.ok(Math.abs(positions.right - positions.sunrise) < 2, 'sunrise starts at the right edge');
    assert.ok(Math.abs(positions.right - positions.wind) < 2, 'wrapped wind starts at the right edge');
  } finally { await browser.close(); }
});
