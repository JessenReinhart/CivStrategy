import { describe, expect, it } from 'vitest';
import { UnitType } from '../../types';
import {
  BATTERING_RAM_STACK_SPEC,
  CART_FOOD_STACK_SPEC,
  CART_GOODS_STACK_SPEC,
  CART_MILITARY_STACK_SPEC,
  CART_WOOD_STACK_SPEC,
  DEFAULT_ISO_FORESHORTEN_Y,
  MAX_SLICE_REPEAT,
  WAR_CHARIOT_STACK_SPEC,
  colorNumberToCssHex,
  computeSliceLayouts,
  computeSliceShadeTint,
  getCartStackSpec,
  getVehicleStackSpecForUnit,
  isoAngleToSlicePlaneAngle,
  normalizeAngle,
  stepIsoAngle,
  worldAngleToIsoAngle,
  worldVectorToIsoAngle,
  type SpriteStackSpec,
} from './SpriteStackModel';

describe('SpriteStackModel', () => {
  it('projects Cartesian world vectors into 2:1 isometric screen angles', () => {
    // Moving +X in world -> isoDx = +1, isoDy = +0.5 -> atan2(0.5, 1)
    expect(worldVectorToIsoAngle(1, 0)).toBeCloseTo(Math.atan2(0.5, 1), 6);
    // Moving +Y in world -> isoDx = -1, isoDy = +0.5 -> atan2(0.5, -1)
    expect(worldVectorToIsoAngle(0, 1)).toBeCloseTo(Math.atan2(0.5, -1), 6);
    // Moving +X, +Y (south on screen) -> isoDx = 0, isoDy = +1 -> +PI/2
    expect(worldVectorToIsoAngle(1, 1)).toBeCloseTo(Math.PI / 2, 6);
    // Moving +X, -Y (east on screen) -> isoDx = +2, isoDy = 0 -> 0
    expect(worldVectorToIsoAngle(1, -1)).toBeCloseTo(0, 6);
    // Degenerate zero vector returns null
    expect(worldVectorToIsoAngle(0, 0)).toBeNull();
    expect(worldVectorToIsoAngle(Number.NaN, 1)).toBeNull();
  });

  it('projects Cartesian formation angles into isometric screen angles', () => {
    expect(worldAngleToIsoAngle(0)).toBeCloseTo(Math.atan2(0.5, 1), 6);
    expect(worldAngleToIsoAngle(Math.PI / 4)).toBeCloseTo(Math.PI / 2, 6);
    expect(worldAngleToIsoAngle(-Math.PI / 4)).toBeCloseTo(0, 6);
  });

  it('normalizes and steps angles along the shortest arc across the -PI/+PI seam', () => {
    expect(normalizeAngle(Math.PI * 1.5)).toBeCloseTo(-Math.PI * 0.5, 6);
    expect(normalizeAngle(-Math.PI * 1.5)).toBeCloseTo(Math.PI * 0.5, 6);

    // Crossing from +170 deg toward -170 deg should step +20 deg (across +PI), not -340 deg
    const start = (170 * Math.PI) / 180;
    const target = (-170 * Math.PI) / 180;
    const stepped = stepIsoAngle(start, target, (10 * Math.PI) / 180);
    expect(Math.abs(normalizeAngle(stepped - Math.PI))).toBeLessThan(0.01);

    // Within maxStep snaps cleanly to target
    expect(stepIsoAngle(0.1, 0.2, 0.5)).toBeCloseTo(0.2, 6);
  });

  it('computes monotonically brighter ambient-occlusion tints from bottom to top', () => {
    const bottom = computeSliceShadeTint(0, 6, 0.75, 1.0);
    const mid = computeSliceShadeTint(3, 6, 0.75, 1.0);
    const top = computeSliceShadeTint(5, 6, 0.75, 1.0);

    expect(bottom & 0xff).toBeLessThan(mid & 0xff);
    expect(mid & 0xff).toBeLessThan(top & 0xff);
    expect(top).toBe(0xffffff);
  });

  it('expands repeated slices with upward offsets and 2:1 isometric foreshortening', () => {
    const wallPreludeSpec: SpriteStackSpec = {
      id: 'stack_wall_stone_segment',
      mode: 'static',
      sliceWidth: 40,
      sliceHeight: 16,
      layerStepY: 2.0,
      isoForeshortenY: DEFAULT_ISO_FORESHORTEN_Y,
      baseScale: 1.0,
      defaultIsoAngle: Math.atan2(0.5, 1),
      slices: [
        { primitives: [{ kind: 'rect', x: -18, y: -6, w: 36, h: 12, fill: '#64748b' }], repeat: 4 },
        { primitives: [{ kind: 'rect', x: -18, y: -6, w: 8, h: 12, fill: '#94a3b8' }] },
      ],
    };

    const layouts = computeSliceLayouts(wallPreludeSpec);
    expect(layouts).toHaveLength(5);
    expect(layouts.map((l) => l.sourceSliceIndex)).toEqual([0, 0, 0, 0, 1]);
    expect(layouts.map((l) => l.offsetY)).toEqual([-0, -2, -4, -6, -8]);
    for (const layer of layouts) {
      expect(layer.scaleX).toBe(1.0);
      expect(layer.scaleY).toBe(0.5);
    }
  });

  it('resolves all vehicle stack specs for carts, battering rams, and war chariots', () => {
    expect(getCartStackSpec('food')).toBe(CART_FOOD_STACK_SPEC);
    expect(getCartStackSpec('wood')).toBe(CART_WOOD_STACK_SPEC);
    expect(getCartStackSpec('goods')).toBe(CART_GOODS_STACK_SPEC);
    expect(getCartStackSpec('military')).toBe(CART_MILITARY_STACK_SPEC);

    expect(getVehicleStackSpecForUnit(UnitType.RAM)).toBe(BATTERING_RAM_STACK_SPEC);
    expect(getVehicleStackSpecForUnit(UnitType.CHARIOT)).toBe(WAR_CHARIOT_STACK_SPEC);
    expect(getVehicleStackSpecForUnit(UnitType.LEGION)).toBeNull();
    expect(getVehicleStackSpecForUnit(UnitType.ARCHER)).toBeNull();

    // Every vehicle spec must expand to multiple vertical slices for genuine pseudo-3D height
    for (const spec of [
      CART_FOOD_STACK_SPEC,
      CART_WOOD_STACK_SPEC,
      CART_GOODS_STACK_SPEC,
      CART_MILITARY_STACK_SPEC,
      BATTERING_RAM_STACK_SPEC,
      WAR_CHARIOT_STACK_SPEC,
    ]) {
      const layouts = computeSliceLayouts(spec);
      expect(layouts.length).toBeGreaterThanOrEqual(7);
      expect(spec.mode).toBe('dynamic');
    }
  });

  it('converts isometric screen angles into un-foreshortened slice-plane angles', () => {
    // World +X -> iso angle atan2(0.5, 1) -> plane angle +45 deg so S(1, 0.5) * R(45deg) yields slope 0.5
    const isoPlusX = worldVectorToIsoAngle(1, 0)!;
    expect(isoAngleToSlicePlaneAngle(isoPlusX, 0.5)).toBeCloseTo(Math.PI / 4, 6);
    // Screen East (0) and South (PI/2) remain invariant
    expect(isoAngleToSlicePlaneAngle(0, 0.5)).toBeCloseTo(0, 6);
    expect(isoAngleToSlicePlaneAngle(Math.PI / 2, 0.5)).toBeCloseTo(Math.PI / 2, 6);
  });

  it('formats numeric RGB colors as padded CSS hex strings and guards non-finite inputs', () => {
    expect(colorNumberToCssHex(0x3b82f6)).toBe('#3b82f6');
    expect(colorNumberToCssHex(0x0000ff)).toBe('#0000ff');
    expect(colorNumberToCssHex(0)).toBe('#000000');
    expect(colorNumberToCssHex(Number.NaN)).toBe('#000000');
    expect(colorNumberToCssHex(Number.POSITIVE_INFINITY)).toBe('#000000');
    expect(colorNumberToCssHex(-50)).toBe('#000000');
    expect(colorNumberToCssHex(0x1ffffff)).toBe('#ffffff');
  });

  it('guards normalizeAngle, worldVectorToIsoAngle, computeSliceShadeTint, and computeSliceLayouts against non-finite/extreme inputs', () => {
    // O(1) wrapping for huge finite angles and exact +/-PI boundary preservation
    const huge = 1e9;
    const wrappedHuge = normalizeAngle(huge);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(-Math.PI);
    expect(wrappedHuge).toBeLessThanOrEqual(Math.PI);
    expect(normalizeAngle(Math.PI)).toBe(Math.PI);
    expect(normalizeAngle(-Math.PI)).toBe(-Math.PI);
    expect(normalizeAngle(Number.NaN)).toBe(0);

    // Invalid epsilon falls back cleanly instead of collapsing valid vectors
    expect(worldVectorToIsoAngle(1, 0, Number.NaN)).toBeCloseTo(Math.atan2(0.5, 1), 6);
    expect(worldVectorToIsoAngle(1, 0, -1)).toBeCloseTo(Math.atan2(0.5, 1), 6);

    // Non-finite shade bounds or indices never produce pitch-black 0x000000
    expect(computeSliceShadeTint(0, 4, Number.NaN, Number.NaN)).toBe(computeSliceShadeTint(0, 4));
    expect(computeSliceShadeTint(Number.NaN, Number.NaN, 0.75, 1.0)).toBe(0xffffff);

    // Non-finite / extreme spec parameters are sanitized and capped against OOM
    const corruptedSpec: SpriteStackSpec = {
      id: 'corrupted_test_stack',
      mode: 'static',
      sliceWidth: 32,
      sliceHeight: 32,
      layerStepY: Number.NaN,
      isoForeshortenY: Number.POSITIVE_INFINITY,
      baseScale: Number.NaN,
      minShade: Number.NaN,
      maxShade: Number.POSITIVE_INFINITY,
      slices: [
        { primitives: [], repeat: Number.POSITIVE_INFINITY },
        { primitives: [], repeat: 9999 },
      ],
    };
    const layouts = computeSliceLayouts(corruptedSpec);
    expect(layouts).toHaveLength(1 + MAX_SLICE_REPEAT);
    for (const layer of layouts) {
      expect(Number.isFinite(layer.offsetY)).toBe(true);
      expect(layer.scaleX).toBe(1);
      expect(layer.scaleY).toBe(DEFAULT_ISO_FORESHORTEN_Y);
      expect(layer.tint).toBeGreaterThan(0);
    }
  });
});
