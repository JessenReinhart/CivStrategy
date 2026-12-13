import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StressTestOverlay } from './StressTestOverlay';

describe('StressTestOverlay', () => {
  it('renders classic unit stress bar when cityMode is false', () => {
    const html = renderToStaticMarkup(
      <StressTestOverlay unitCount={2500} onQuit={() => undefined} gameInstance={null} />,
    );

    expect(html).toContain('Stress Test');
    expect(html).toContain('2500');
    expect(html).toContain('Individual Paths');
    expect(html).not.toContain('Living City Stress');
  });

  it('renders Living City telemetry chips in peaceful city stress mode', () => {
    const html = renderToStaticMarkup(
      <StressTestOverlay
        unitCount={0}
        onQuit={() => undefined}
        gameInstance={null}
        cityMode
        initialCityTelemetry={{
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
        }}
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

  it('renders combined City Siege Stress telemetry including combat units and fleeing civilians', () => {
    const html = renderToStaticMarkup(
      <StressTestOverlay
        unitCount={160}
        onQuit={() => undefined}
        gameInstance={null}
        cityMode
        enableEnemies
        initialCityTelemetry={{
          density: 'high',
          enableEnemies: true,
          buildings: 34,
          population: 260,
          maxPopulation: 340,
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
    expect(html).toContain('Combined city + siege combat active');
  });
});
