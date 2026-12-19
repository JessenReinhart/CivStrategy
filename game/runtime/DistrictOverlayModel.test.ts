import { describe, expect, it } from 'vitest';
import {
  needsOverlayPulse,
  projectWorldRadiusToIsoEllipse,
  resolveDistrictRingStyle,
  resolveOverlayZoomOpacity,
  resolveRegionalRouteStyle,
  resolveSettlementControlRingStyle,
  sampleDashedIsoPolyline,
} from './DistrictOverlayModel';

describe('DistrictOverlayModel', () => {
  it('projects world radii into accurate 2:1 isometric ellipse semi-axes with safe clamping', () => {
    const std = projectWorldRadiusToIsoEllipse(200);
    expect(std.isoRadiusX).toBeCloseTo(200 * Math.SQRT2, 5);
    expect(std.isoRadiusY).toBeCloseTo(200 * Math.SQRT2 * 0.5, 5);
    expect(std.isoRadiusX / std.isoRadiusY).toBeCloseTo(2, 5);

    const tiny = projectWorldRadiusToIsoEllipse(5);
    expect(tiny.isoRadiusX).toBeCloseTo(48 * Math.SQRT2, 5);

    const huge = projectWorldRadiusToIsoEllipse(5000);
    expect(huge.isoRadiusX).toBeCloseTo(900 * Math.SQRT2, 5);

    const fallback = projectWorldRadiusToIsoEllipse(Number.NaN);
    expect(fallback.isoRadiusX).toBeCloseTo(140 * Math.SQRT2, 5);
  });

  it('scales overlay opacity smoothly across strategic, standard, and close micro zoom levels', () => {
    expect(resolveOverlayZoomOpacity(0.6, false)).toBe(0);
    expect(resolveOverlayZoomOpacity(0.6, true)).toBeCloseTo(0.95, 4);
    expect(resolveOverlayZoomOpacity(0.96, true)).toBeGreaterThan(0.58);
    expect(resolveOverlayZoomOpacity(0.96, true)).toBeLessThan(0.95);
    expect(resolveOverlayZoomOpacity(1.2, true)).toBeCloseTo(0.58, 4);
    expect(resolveOverlayZoomOpacity(1.7, true)).toBeCloseTo(0.14, 4);
  });

  it('distinguishes thriving, stable, damaged, and under_attack district ring styles', () => {
    const thrivingLow = resolveDistrictRingStyle(
      { archetype: 'market', status: 'thriving', radius: 180, prosperity: 76 },
      0,
    );
    const thriving = resolveDistrictRingStyle(
      { archetype: 'market', status: 'thriving', radius: 180, prosperity: 90 },
      0,
    );
    const thrivingPeak = resolveDistrictRingStyle(
      { archetype: 'market', status: 'thriving', radius: 180, prosperity: 100 },
      0,
    );
    const stable = resolveDistrictRingStyle(
      { archetype: 'farmlands', status: 'stable', radius: 180, prosperity: 60 },
      0,
    );
    const damaged = resolveDistrictRingStyle(
      { archetype: 'residential', status: 'damaged', radius: 180, prosperity: 30 },
      Math.PI / 2,
    );
    const attackLow = resolveDistrictRingStyle(
      { archetype: 'civic', status: 'under_attack', radius: 180, prosperity: 40 },
      -Math.PI / 2,
    );
    const attackHigh = resolveDistrictRingStyle(
      { archetype: 'civic', status: 'under_attack', radius: 180, prosperity: 40 },
      Math.PI / 2,
    );

    expect(thriving.accentInnerRing).toBe(true);
    expect(thriving.strokeAlpha).toBeGreaterThan(stable.strokeAlpha);
    expect(thrivingPeak.strokeAlpha).toBeGreaterThan(thrivingLow.strokeAlpha);
    expect(thrivingLow.strokeAlpha).toBeGreaterThan(0.44);
    expect(thrivingPeak.strokeAlpha).toBeCloseTo(0.5, 5);
    expect(thriving.strokeAlpha).toBeGreaterThan(thrivingLow.strokeAlpha);
    expect(thriving.strokeAlpha).toBeLessThan(thrivingPeak.strokeAlpha);
    expect(stable.accentInnerRing).toBe(false);
    expect(damaged.strokeColor).toBe(0xf97316);
    expect(attackHigh.strokeColor).toBe(0xef4444);
    expect(attackHigh.strokeAlpha).toBeGreaterThan(attackLow.strokeAlpha);
    expect(attackHigh.lineWidth).toBeGreaterThan(stable.lineWidth);
  });

  it('resolves satellite settlement control rings and inter-settlement supply route styles', () => {
    const fortConnected = resolveSettlementControlRingStyle(
      { role: 'fort', status: 'connected', radius: 260 },
      0,
    );
    const portRaided = resolveSettlementControlRingStyle(
      { role: 'port', status: 'raided', radius: 260 },
      Math.PI / 2,
    );
    const villageIsolated = resolveSettlementControlRingStyle(
      { role: 'satellite_village', status: 'isolated', radius: 220 },
      0,
    );

    expect(fortConnected.strokeColor).toBe(0x93c5fd);
    expect(portRaided.strokeColor).toBe(0xf97316);
    expect(portRaided.strokeAlpha).toBeGreaterThan(fortConnected.strokeAlpha);
    expect(villageIsolated.strokeAlpha).toBeLessThan(fortConnected.strokeAlpha);

    const foodRoute = resolveRegionalRouteStyle({ cargo: 'food', disrupted: false }, 0);
    const raidedRoute = resolveRegionalRouteStyle({ cargo: 'food', disrupted: true }, Math.PI / 2);

    expect(foodRoute.disrupted).toBe(false);
    expect(raidedRoute.disrupted).toBe(true);
    expect(raidedRoute.strokeColor).toBe(0xef4444);
    expect(raidedRoute.strokeAlpha).toBeGreaterThan(foodRoute.strokeAlpha);
    expect(raidedRoute.lineWidth).toBeGreaterThan(foodRoute.lineWidth);
  });

  it('gates pulse animation strictly to active combat, damage, or route disruption and samples dashed routes', () => {
    expect(
      needsOverlayPulse(
        [{ status: 'thriving' }, { status: 'stable' }],
        {
          settlements: [
            { role: 'capital', status: 'under_attack' } as never,
            { role: 'fort', status: 'connected' } as never,
          ],
          regionalRoutes: [{ disrupted: false } as never],
        },
      ),
    ).toBe(false);

    expect(
      needsOverlayPulse(
        [{ status: 'under_attack' }],
        { settlements: [], regionalRoutes: [] },
      ),
    ).toBe(true);

    expect(
      needsOverlayPulse(
        [{ status: 'stable' }],
        { settlements: [], regionalRoutes: [{ disrupted: true } as never] },
      ),
    ).toBe(true);

    const segments = sampleDashedIsoPolyline(0, 0, 100, 0, 14, 10, 0);
    expect(segments.length).toBeGreaterThanOrEqual(4);
    expect(segments[0].x1).toBeCloseTo(0, 4);
    expect(segments[0].x2).toBeCloseTo(14, 4);
    expect(segments[1].x1).toBeCloseTo(24, 4);

    // Degenerate or invalid inputs safely return empty list
    expect(sampleDashedIsoPolyline(10, 10, 10, 10, 14, 10)).toEqual([]);
    expect(sampleDashedIsoPolyline(0, 0, 100, 0, 0, 10)).toEqual([]);
  });
});
