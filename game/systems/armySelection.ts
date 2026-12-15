import { UnitType } from '../../types';

/**
 * Whole-army selection (AoE/SC style): one key or HUD click selects every player combat unit on the
 * map, and pressing it again while the army is already selected jumps the camera to the army.
 */
export const SELECT_ARMY_EVENT = 'select-army-ui';

/** HUD count refresh cadence; army size changes slowly relative to frames. */
export const ARMY_COUNT_PUBLISH_INTERVAL_MS = 250;

/** Player units that fight. Villagers and animals are never part of "the army". */
export const MILITARY_UNIT_TYPES: readonly UnitType[] = [
    UnitType.PIKESMAN, UnitType.ARCHER, UnitType.CAVALRY, UnitType.LEGION, UnitType.SLINGER,
    UnitType.AXEMAN, UnitType.HOPLITE, UnitType.CHARIOT, UnitType.RAM,
];

const MILITARY_UNIT_TYPE_SET: ReadonlySet<string> = new Set<string>(MILITARY_UNIT_TYPES);

export function isMilitaryUnitType(type: UnitType | string | undefined): boolean {
    return type !== undefined && MILITARY_UNIT_TYPE_SET.has(type);
}

/** True when every army member is already selected (so the next press should focus the camera). */
export function isWholeArmySelected(selected: readonly unknown[], army: readonly unknown[]): boolean {
    if (army.length === 0) return false;
    const selectedSet = new Set(selected);
    return army.every((unit) => selectedSet.has(unit));
}

type CountListener = (count: number) => void;
let currentCount = 0;
const listeners = new Set<CountListener>();

export function publishArmyCount(count: number): void {
    if (count === currentCount) return;
    currentCount = count;
    listeners.forEach((listener) => listener(count));
}

export function currentArmyCount(): number {
    return currentCount;
}

export function subscribeArmyCount(listener: CountListener): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
