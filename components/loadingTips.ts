/**
 * First-run guidance shown while the realm is generating.
 *
 * Every key listed here mirrors a live binding registered in `InputManager.setupInputs`
 * or the Living City HUD panels (`WorkerManagementPanel`, `DistrictPanel`) — if a binding
 * is removed or re-keyed there, the matching tip must change in the same commit.
 * The load screen is the only place a brand-new player is guaranteed to look, so the text stays
 * one command per tip: what to press, and what it does to the world.
 */
export interface LoadingTip {
  id: string;
  /** Keycaps rendered as <kbd> chips, in press order. */
  keys: string[];
  title: string;
  body: string;
}

export const LOADING_TIP_INTERVAL_MS = 4_000;

export const LOADING_TIPS: readonly LoadingTip[] = [
  {
    id: 'move-attack',
    keys: ['Right-click'],
    title: 'Move, run and fight',
    body: 'Right-click the ground to move your selection, or an enemy to attack it. Double right-click the ground to run. Right-click your own Castle to garrison troops inside.',
  },
  {
    id: 'attack-move',
    keys: ['F', 'Left-click'],
    title: 'Attack-move',
    body: 'Press F, then left-click a point: units march there and engage anything they meet on the way.',
  },
  {
    id: 'control-groups',
    keys: ['Ctrl', '1'],
    title: 'Control groups',
    body: 'Ctrl+1 stores the selection as group 1. Tap 1 to recall it, tap 1 twice to jump the camera to it.',
  },
  {
    id: 'whole-army',
    keys: ['F2'],
    title: 'Rally the whole army',
    body: 'Press F2 to select every soldier you own; tap F2 again to snap the camera straight to your army.',
  },
  {
    id: 'workforce',
    keys: ['V'],
    title: 'Workforce',
    body: 'V opens worker management: open or close slots in a workplace and workers fill them automatically.',
  },
  {
    id: 'realm-districts',
    keys: ['N'],
    title: 'Realm & Districts',
    body: 'Press N to inspect emergent districts, satellite settlements, and regional supply routes across your realm.',
  },
  {
    id: 'pause',
    keys: ['Space'],
    title: 'Pause and speed',
    body: 'Space pauses the simulation. The top bar sets 0.5x to 3x, so you can look around while nothing moves.',
  },
  {
    id: 'alerts',
    keys: ['Backspace'],
    title: 'Under attack',
    body: 'Backspace jumps the camera to the last under-attack alert, so a raid never goes unnoticed.',
  },
];

/** Wraps an ever-growing rotation index (including negatives) onto the tip table. */
export function pickLoadingTip(index: number): LoadingTip {
  const count = LOADING_TIPS.length;
  const normalized = ((Math.trunc(index) % count) + count) % count;
  return LOADING_TIPS[normalized];
}
