import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StressTestOverlay } from './StressTestOverlay';
import type { CityStressTelemetrySnapshot } from '../game/runtime/CityStressScenarioModel';
import {
  FLOW_FIELD_SELECTION_THRESHOLD,
  areCityStressTelemetryEqual,
  extractSelectedUnitCount,
  normalizeStressOverlayFps,
  resolveFpsBadgeTone,
} from '../utils/stressTestOverlayHelpers';

const BASE_CITY_TELEMETRY: CityStressTelemetrySnapshot = {
  density: 'high',
  enableEnemies: false,
  buildings: 32,
  population: 260,
  maxPopulation: 340,
  ambientCitizens: 145,
  panickingCivilians: 0,
  shelteredCivilians: 0,
  props: 96,
  activeCarts: 5,
  districts: 4,
  combatUnits: 0,
  roadCells: 88,
};

describe('StressTestOverlay', () => {
  it('is wrapped with React.memo to skip redundant parent re-renders', () => {
    expect((StressTestOverlay as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for('react.memo'));
  });

  it('renders classic unit stress bar when cityMode is false', () => {
    const html = renderToStaticMarkup(
      <StressTestOverlay unitCount={2500} onQuit={() => undefined} gameInstance={null} />,
    );

    expect(html).toContain('Stress Test');
    expect(html).toContain('2500');
    expect(html).toContain('Individual Paths');
    expect(html).not.toContain('Living City Stress');
    expect(html).toContain('aria-label="Center Camera"');
    expect(html).toContain('aria-label="Quit to Menu"');
    expect(html).toContain('type="button"');
  });

  it('renders Living City telemetry chips in peaceful city stress mode', () => {
    const html = renderToStaticMarkup(
      <StressTestOverlay
        unitCount={0}
        onQuit={() => undefined}
        gameInstance={null}
        cityMode
        initialCityTelemetry={BASE_CITY_TELEMETRY}
      />,
    );

    expect(html).toContain('Living City Stress');
    expect(html).toContain('32');
    expect(html).toContain('260');
    expect(html).toContain('/145');
    expect(html).toContain('96 props');
    expect(html).toContain('5 carts');
    expect(html).not.toContain('City Siege Stress');
  });

  it('renders combined City Siege Stress telemetry including combat units, fleeing, and sheltered civilians', () => {
    const html = renderToStaticMarkup(
      <StressTestOverlay
        unitCount={160}
        onQuit={() => undefined}
        gameInstance={null}
        cityMode
        enableEnemies
        initialCityTelemetry={{
          ...BASE_CITY_TELEMETRY,
          enableEnemies: true,
          buildings: 34,
          ambientCitizens: 140,
          panickingCivilians: 18,
          shelteredCivilians: 7,
          props: 92,
          activeCarts: 4,
          districts: 5,
          combatUnits: 160,
          roadCells: 102,
        }}
      />,
    );

    expect(html).toContain('City Siege Stress');
    expect(html).toContain('160');
    expect(html).toContain('18 fleeing');
    expect(html).toContain('7 sheltered');
    expect(html).toContain('Combined city + siege combat active');
  });
});

describe('stressTestOverlayHelpers', () => {
  it('normalizes valid and invalid FPS samples safely', () => {
    expect(normalizeStressOverlayFps(59.6)).toBe(60);
    expect(normalizeStressOverlayFps(0)).toBe(0);
    expect(normalizeStressOverlayFps(-5)).toBe(0);
    expect(normalizeStressOverlayFps(Number.NaN)).toBe(0);
    expect(normalizeStressOverlayFps(Number.POSITIVE_INFINITY)).toBe(0);
    expect(normalizeStressOverlayFps(undefined)).toBe(0);
    expect(normalizeStressOverlayFps('60')).toBe(0);
  });

  it('extracts sanitized selected unit counts from numeric, object, and malformed payloads', () => {
    expect(extractSelectedUnitCount(FLOW_FIELD_SELECTION_THRESHOLD)).toBe(12);
    expect(extractSelectedUnitCount({ count: 24.9, counts: { knight: 24 } })).toBe(24);
    expect(extractSelectedUnitCount(-3)).toBe(0);
    expect(extractSelectedUnitCount({ count: Number.NaN })).toBe(0);
    expect(extractSelectedUnitCount(null)).toBe(0);
    expect(extractSelectedUnitCount(undefined)).toBe(0);
  });

  it('compares CityStressTelemetrySnapshot values across all tracked fields', () => {
    const clone = { ...BASE_CITY_TELEMETRY };
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, BASE_CITY_TELEMETRY)).toBe(true);
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, clone)).toBe(true);
    expect(areCityStressTelemetryEqual(null, null)).toBe(true);
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, null)).toBe(false);
    expect(areCityStressTelemetryEqual(null, BASE_CITY_TELEMETRY)).toBe(false);

    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, { ...clone, density: 'low' })).toBe(false);
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, { ...clone, enableEnemies: true })).toBe(false);
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, { ...clone, buildings: 33 })).toBe(false);
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, { ...clone, population: 261 })).toBe(false);
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, { ...clone, maxPopulation: 350 })).toBe(false);
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, { ...clone, ambientCitizens: 146 })).toBe(false);
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, { ...clone, panickingCivilians: 1 })).toBe(false);
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, { ...clone, shelteredCivilians: 2 })).toBe(false);
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, { ...clone, props: 97 })).toBe(false);
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, { ...clone, activeCarts: 6 })).toBe(false);
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, { ...clone, districts: 5 })).toBe(false);
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, { ...clone, combatUnits: 10 })).toBe(false);
    expect(areCityStressTelemetryEqual(BASE_CITY_TELEMETRY, { ...clone, roadCells: 89 })).toBe(false);
  });

  it('resolves FPS badge tone thresholds accurately', () => {
    expect(resolveFpsBadgeTone(60)).toBe('good');
    expect(resolveFpsBadgeTone(55)).toBe('good');
    expect(resolveFpsBadgeTone(54)).toBe('warn');
    expect(resolveFpsBadgeTone(30)).toBe('warn');
    expect(resolveFpsBadgeTone(29)).toBe('low');
    expect(resolveFpsBadgeTone(0)).toBe('low');
  });
});
