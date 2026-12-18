import { describe, expect, it, vi } from 'vitest';
import { UnitType } from '../../types';
import { collectUnitsOfTypeInView, unitTypeKey, type ScreenSelectionUnit } from './screenUnitSelection';

function unit(
  x: number,
  y: number,
  owner: number,
  type: UnitType | string | undefined,
  extra: Record<string, unknown> = {},
): ScreenSelectionUnit & { setSelected: ReturnType<typeof vi.fn> } {
  const data: Record<string, unknown> = { owner, unitType: type, ...extra };
  return {
    x,
    y,
    unitType: type,
    setSelected: vi.fn(),
    getData: (key: string) => data[key],
  };
}

const VIEW = { left: 0, right: 800, top: 0, bottom: 600 };
const identityProject = (x: number, y: number) => ({ x, y });

describe('double-click same-type selection', () => {
  it('selects only units of that type and owner inside the camera view', () => {
    const nearA = unit(100, 120, 0, UnitType.PIKESMAN);
    const nearB = unit(600, 400, 0, UnitType.PIKESMAN);
    const farGarrison = unit(2400, 2400, 0, UnitType.PIKESMAN);
    const enemyNear = unit(200, 200, 1, UnitType.PIKESMAN);
    const otherType = unit(150, 150, 0, UnitType.ARCHER);

    const selected = collectUnitsOfTypeInView(
      [nearA, nearB, farGarrison, enemyNear, otherType],
      UnitType.PIKESMAN,
      0,
      VIEW,
      identityProject,
    );

    expect(selected).toEqual([nearA, nearB]);
  });

  it('reads the unit type from scene data when the object field is missing', () => {
    const storedOnly = unit(220, 180, 0, undefined, { unitType: UnitType.CAVALRY });

    expect(unitTypeKey(storedOnly)).toBe(UnitType.CAVALRY);
    expect(
      collectUnitsOfTypeInView([storedOnly], UnitType.CAVALRY, 0, VIEW, identityProject),
    ).toEqual([storedOnly]);
  });

  it('ignores dead units', () => {
    const dead = { ...unit(100, 100, 0, UnitType.AXEMAN), active: false };
    const alive = unit(120, 140, 0, UnitType.AXEMAN);

    expect(collectUnitsOfTypeInView([dead, alive], UnitType.AXEMAN, 0, VIEW, identityProject))
      .toEqual([alive]);
  });

  it('filters on the projected iso point, not the cartesian coordinates', () => {
    const cartesianFar = unit(5000, 5000, 0, UnitType.ARCHER);
    const onScreen = (x: number, y: number) => ({ x: x / 10, y: y / 10 });

    expect(collectUnitsOfTypeInView([cartesianFar], UnitType.ARCHER, 0, VIEW, onScreen))
      .toEqual([cartesianFar]);
  });

  it('keeps the whole-map fallback when no camera view is available', () => {
    const near = unit(100, 100, 0, UnitType.SLINGER);
    const far = unit(9000, 9000, 0, UnitType.SLINGER);

    expect(collectUnitsOfTypeInView([near, far], UnitType.SLINGER, 0, null, identityProject))
      .toEqual([near, far]);
  });

  it('rejects non-finite unit coordinates, projected points, and view bounds, and normalizes inverted views', () => {
    const valid = unit(150, 150, 0, UnitType.PIKESMAN);
    const nanPos = unit(Number.NaN, 150, 0, UnitType.PIKESMAN);
    const infPos = unit(150, Number.POSITIVE_INFINITY, 0, UnitType.PIKESMAN);

    expect(
      collectUnitsOfTypeInView([valid, nanPos, infPos], UnitType.PIKESMAN, 0, VIEW, identityProject),
    ).toEqual([valid]);

    // Inverted camera bounds still select units inside the normalized rectangle
    const invertedView = { left: 800, right: 0, top: 600, bottom: 0 };
    expect(
      collectUnitsOfTypeInView([valid], UnitType.PIKESMAN, 0, invertedView, identityProject),
    ).toEqual([valid]);

    // Non-finite camera view bounds select nothing instead of passing NaN comparisons
    expect(
      collectUnitsOfTypeInView([valid], UnitType.PIKESMAN, 0, { ...VIEW, left: Number.NaN }, identityProject),
    ).toEqual([]);

    // Non-finite projected points are rejected
    expect(
      collectUnitsOfTypeInView([valid], UnitType.PIKESMAN, 0, VIEW, () => ({ x: Number.NaN, y: 100 })),
    ).toEqual([]);
  });
});
