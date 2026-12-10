import type { UnitType } from '../../types';

/**
 * Double-click selection ("all units of this type here").
 *
 * The camera view is the selection boundary. Selecting the same type across the
 * whole map silently pulls distant garrisons into the player's next order, so a
 * unit only joins the selection while its rendered position is on screen.
 */

export interface ScreenSelectionUnit {
  active?: boolean;
  unitType?: UnitType | string;
  x: number;
  y: number;
  getData(key: string): unknown;
  setSelected(selected: boolean): void;
}

/** Camera view rectangle in rendered (iso) world space. */
export interface ScreenSelectionView {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Maps cartesian unit coordinates to the rendered iso point the camera sees. */
export type IsoProjector = (x: number, y: number) => { x: number; y: number };

/** Units store their type on the object, with the scene data key as a fallback. */
export function unitTypeKey(unit: ScreenSelectionUnit): string | null {
  if (typeof unit.unitType === 'string' && unit.unitType.length > 0) return unit.unitType;
  const stored = unit.getData('unitType');
  return typeof stored === 'string' && stored.length > 0 ? stored : null;
}

/**
 * Collects living units of one type and owner whose rendered point is inside the
 * view. A `null` view means the camera is unavailable (lightweight hosts and
 * tests), which keeps the previous whole-map behaviour instead of selecting
 * nothing.
 */
export function collectUnitsOfTypeInView<T extends ScreenSelectionUnit>(
  units: readonly T[],
  type: UnitType | string,
  owner: number,
  view: ScreenSelectionView | null,
  project: IsoProjector,
): T[] {
  const selected: T[] = [];
  for (const unit of units) {
    if (unit.active === false) continue;
    if (unit.getData('owner') !== owner) continue;
    if (unitTypeKey(unit) !== type) continue;
    if (view) {
      const point = project(unit.x, unit.y);
      if (point.x < view.left || point.x > view.right) continue;
      if (point.y < view.top || point.y > view.bottom) continue;
    }
    selected.push(unit);
  }
  return selected;
}
