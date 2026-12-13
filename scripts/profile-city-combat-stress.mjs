#!/usr/bin/env node

import { chromium } from 'playwright';
import fs from 'fs';
import { join } from 'path';

const DENSITY = process.env.CITY_STRESS_DENSITY || 'high';
const ENABLE_ENEMIES = process.env.CITY_STRESS_ENEMIES !== 'false';
const COMBAT_UNITS = process.env.CITY_STRESS_UNITS || '160';
const BASE_URL = process.env.STRESS_BASE_URL || 'http://localhost:5173';
const STRESS_URL = `${BASE_URL}/?stress=city&density=${encodeURIComponent(DENSITY)}${ENABLE_ENEMIES ? `&enemies=true&units=${encodeURIComponent(COMBAT_UNITS)}` : ''}`;
const VIEWPORT_W = 1440;
const VIEWPORT_H = 810;
const WARMUP_MS = 6000;
const CAPTURE_MS = 15000;
const REPORT_PATH = join(process.cwd(), 'profile-city-combat-results.json');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, idx)];
}

(async () => {
  let browser;
  const consoleErrors = [];

  try {
    console.log(`[profile-city-combat-stress] launching Chromium ${VIEWPORT_W}x${VIEWPORT_H} -> ${STRESS_URL}`);
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-gpu'] });
    const context = await browser.newContext({ viewport: { width: VIEWPORT_W, height: VIEWPORT_H } });
    const page = await context.newPage();

    page.on('console', (msg) => {
      const text = msg.text();
      if (msg.type() === 'error') consoleErrors.push(text);
      if (text.includes('[CITY STRESS]')) console.log(text);
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await page.goto(STRESS_URL, { waitUntil: 'networkidle', timeout: 60000 });

    await page.waitForFunction(
      () => {
        const game = window.gameInstance;
        const scene = game?.scene?.getScene?.('MainScene');
        if (!scene || typeof scene.getCityStressTelemetry !== 'function') return false;
        const telemetry = scene.getCityStressTelemetry();
        return telemetry.buildings >= 10 && telemetry.ambientCitizens > 0;
      },
      { timeout: 60000 },
    );

    await sleep(WARMUP_MS);

    const frameTimes = [];
    const telemetrySamples = [];
    const start = Date.now();
    let prevTime = start;

    while (Date.now() - start < CAPTURE_MS) {
      const sample = await page.evaluate(() => {
        const game = window.gameInstance;
        const scene = game?.scene?.getScene?.('MainScene');
        return {
          fps: Math.round(game?.loop?.actualFps ?? 0),
          telemetry: scene?.getCityStressTelemetry?.() ?? null,
        };
      });
      const now = Date.now();
      frameTimes.push(now - prevTime);
      prevTime = now;
      if (sample.telemetry) telemetrySamples.push(sample);
      await sleep(250);
    }

    const fpsValues = telemetrySamples.map((s) => s.fps).sort((a, b) => a - b);
    const lastTelemetry = telemetrySamples[telemetrySamples.length - 1]?.telemetry ?? null;
    const peakPanic = telemetrySamples.reduce(
      (max, s) => Math.max(max, (s.telemetry?.panickingCivilians ?? 0) + (s.telemetry?.shelteredCivilians ?? 0)),
      0,
    );

    const report = {
      url: STRESS_URL,
      density: DENSITY,
      enableEnemies: ENABLE_ENEMIES,
      samples: telemetrySamples.length,
      fps: {
        p10: percentile(fpsValues, 10),
        p50: percentile(fpsValues, 50),
        p90: percentile(fpsValues, 90),
      },
      peakPanickingOrShelteredCivilians: peakPanic,
      finalTelemetry: lastTelemetry,
      consoleErrors,
    };

    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
    console.log(`[profile-city-combat-stress] wrote ${REPORT_PATH}`);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (browser) await browser.close();
  }
})();
