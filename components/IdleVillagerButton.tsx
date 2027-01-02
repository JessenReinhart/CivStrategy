import React, { useEffect, useState } from 'react';
import {
    SELECT_IDLE_VILLAGER_EVENT,
    currentIdleVillagerCount,
    subscribeIdleVillagerCount,
} from '../game/systems/idleVillagers';
import { useControlGroupSummaries } from './useControlGroupSummaries';

const dispatchSelectIdleVillager = () => {
    window.dispatchEvent(new CustomEvent(SELECT_IDLE_VILLAGER_EVENT));
};

/**
 * Appears only while villagers are idle; each click selects and focuses the next one.
 * The 2 hotkey only finds idle villagers until the player binds control group 2, so the
 * hint drops the key once that slot is taken.
 */
export const IdleVillagerButton: React.FC = React.memo(() => {
    const [count, setCount] = useState(currentIdleVillagerCount);
    const controlGroups = useControlGroupSummaries();
    useEffect(() => subscribeIdleVillagerCount(setCount), []);
    if (count <= 0) return null;
    const groupTwoBound = controlGroups.some((group) => group.slot === 2);
    const hint = groupTwoBound
        ? 'click to select the next (2 is bound to control group 2)'
        : 'click or press 2 to select the next';
    return (
        <button
            type="button"
            data-testid="idle-villager-button"
            onClick={dispatchSelectIdleVillager}
            title={`${count} idle villager${count === 1 ? '' : 's'} · ${hint}`}
            aria-label={`Select next idle villager (${count} idle)`}
            className="hud-surface flex items-center gap-2 px-2.5 h-9 rounded-md border border-amber-500/60 hover:bg-amber-500/15 transition-colors animate-pulse"
        >
            <span aria-hidden>🧑‍🌾</span>
            <span className="text-sm font-bold text-amber-300 tabular-nums">{count}</span>
            <span className="text-[10px] uppercase tracking-wide text-stone-300">Idle</span>
        </button>
    );
});
IdleVillagerButton.displayName = 'IdleVillagerButton';
