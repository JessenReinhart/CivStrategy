import React, { useCallback, useEffect, useState } from 'react';
import Phaser from 'phaser';
import { Bell, BellRing } from 'lucide-react';

import type { BuildingType } from '../types';
import {
  isStrongholdShelter,
  TOWN_BELL_EVENTS,
  type TownBellSnapshot,
} from '../game/runtime/VillagerShelterModel';

interface TownBellControlProps {
  gameInstance: Phaser.Game;
  selectedBuildingType: BuildingType | null;
  selectedBuildingOwner?: number | null;
}

const DEFAULT_SNAPSHOT: TownBellSnapshot = {
  active: false,
  shelteredCount: 0,
  hasStronghold: true,
};

export interface TownBellBadgeViewProps {
  snapshot: TownBellSnapshot;
  isPlayerStrongholdSelected: boolean;
  onToggle: () => void;
}

/**
 * Pure presentation view for the Living City Town Bell civic alarm control.
 * Visible whenever the player selects a stronghold (Town Center or Castle),
 * while the alarm is actively ringing, or while villagers are sheltering.
 */
export const TownBellBadgeView: React.FC<TownBellBadgeViewProps> = React.memo(({
  snapshot,
  isPlayerStrongholdSelected,
  onToggle,
}) => {
  const shouldRender =
    isPlayerStrongholdSelected || snapshot.active || snapshot.shelteredCount > 0;
  if (!shouldRender) return null;

  const isActive = snapshot.active;
  const shelteredCount = Math.max(0, snapshot.shelteredCount);

  return (
    <div
      data-testid="town-bell-control"
      className="pointer-events-auto fixed bottom-[174px] left-1/2 z-30 -translate-x-1/2"
    >
      <button
        type="button"
        onClick={onToggle}
        title={
          isActive
            ? 'Sound All Clear: return sheltered villagers to their previous jobs'
            : 'Ring Town Bell: recall villagers to nearby Town Centers, Castles, or Houses'
        }
        className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-bold tracking-wide shadow-lg backdrop-blur-md transition-all ${
          isActive
            ? 'border-red-500/70 bg-red-950/85 text-red-100 hover:bg-red-900/90'
            : 'border-amber-500/45 bg-[#1b1611]/90 text-amber-200 hover:border-amber-400/75 hover:bg-[#2a2118]/95'
        }`}
      >
        {isActive ? (
          <BellRing size={15} className="text-red-300" />
        ) : (
          <Bell size={15} className="text-amber-300" />
        )}
        <span className="uppercase tracking-[0.12em]">
          {isActive ? 'All Clear' : 'Town Bell'}
        </span>
        {(isActive || shelteredCount > 0) && (
          <span
            className={`rounded px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
              isActive
                ? 'bg-red-900/80 text-red-200 ring-1 ring-red-400/40'
                : 'bg-amber-950/80 text-amber-300 ring-1 ring-amber-500/35'
            }`}
          >
            {isActive
              ? `Alarm Active · ${shelteredCount} Sheltered`
              : `${shelteredCount} Sheltered`}
          </span>
        )}
      </button>
    </div>
  );
});
TownBellBadgeView.displayName = 'TownBellBadgeView';

export const TownBellControl: React.FC<TownBellControlProps> = React.memo(({
  gameInstance,
  selectedBuildingType,
  selectedBuildingOwner,
}) => {
  const [snapshot, setSnapshot] = useState<TownBellSnapshot>(DEFAULT_SNAPSHOT);

  useEffect(() => {
    const handleSnapshot = (next: TownBellSnapshot) => {
      if (!next) return;
      setSnapshot((prev) =>
        prev.active === next.active
        && prev.shelteredCount === next.shelteredCount
        && prev.hasStronghold === next.hasStronghold
          ? prev
          : next,
      );
    };

    gameInstance.events.on(TOWN_BELL_EVENTS.SNAPSHOT, handleSnapshot);
    gameInstance.events.emit(TOWN_BELL_EVENTS.REQUEST_SNAPSHOT);

    return () => {
      gameInstance.events.off(TOWN_BELL_EVENTS.SNAPSHOT, handleSnapshot);
    };
  }, [gameInstance]);

  const isPlayerStrongholdSelected =
    selectedBuildingOwner === 0 && isStrongholdShelter(selectedBuildingType ?? undefined);

  const handleToggle = useCallback(() => {
    gameInstance.events.emit(TOWN_BELL_EVENTS.TOGGLE, { owner: 0 });
  }, [gameInstance]);

  return (
    <TownBellBadgeView
      snapshot={snapshot}
      isPlayerStrongholdSelected={isPlayerStrongholdSelected}
      onToggle={handleToggle}
    />
  );
});
TownBellControl.displayName = 'TownBellControl';
