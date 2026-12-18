import type React from 'react';

import { resolveRealmAlertBadge } from '../game/runtime/RealmPanelSummaryModel';
import type { DistrictSnapshot } from '../game/systems/EmergentDistrictSystem';

/**
 * Returns true only when a snapshot change affects the collapsed Realm chip
 * (quarter count, satellite count, or raid/ambush alert badge). Used to skip
 * React re-renders while the drawer is closed during routine prosperity ticks.
 */
export function hasDistrictChipChanged(
  prev: DistrictSnapshot,
  next: DistrictSnapshot,
): boolean {
  if (prev === next) return false;
  if (prev.districts.length !== next.districts.length) return true;
  if ((prev.realm?.satelliteCount ?? 0) !== (next.realm?.satelliteCount ?? 0)) return true;

  const prevAlert = resolveRealmAlertBadge(prev.districts, prev.realm, prev.convoySecurity);
  const nextAlert = resolveRealmAlertBadge(next.districts, next.realm, next.convoySecurity);
  return (
    prevAlert.kind !== nextAlert.kind ||
    prevAlert.label !== nextAlert.label ||
    prevAlert.title !== nextAlert.title
  );
}

/**
 * Cancels inline district/settlement rename on Escape and stops propagation so
 * global HUD/Phaser Escape handlers (e.g. cancel build mode / deselect) do not
 * also fire for the same keypress.
 */
export function handleRenameInputKeyDown(
  event: Pick<React.KeyboardEvent<HTMLInputElement>, 'key' | 'preventDefault' | 'stopPropagation'>,
  onCancel?: () => void,
): boolean {
  if (event.key !== 'Escape') return false;
  event.preventDefault();
  event.stopPropagation();
  onCancel?.();
  return true;
}
