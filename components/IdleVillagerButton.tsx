import React, { useEffect, useState } from 'react';
import {
    SELECT_IDLE_VILLAGER_EVENT,
    currentIdleVillagerCount,
    subscribeIdleVillagerCount,
} from '../game/systems/idleVillagers';

const dispatchSelectIdleVillager = () => {
    window.dispatchEvent(new CustomEvent(SELECT_IDLE_VILLAGER_EVENT));
};

/** Appears only while villagers are idle; each click selects and focuses the next one (hotkey 2). */
export const IdleVillagerButton: React.FC = React.memo(() => {
    const [count, setCount] = useState(currentIdleVillagerCount);
    useEffect(() => subscribeIdleVillagerCount(setCount), []);
    if (count <= 0) return null;
    return (
        <button
            type="button"
            data-testid="idle-villager-button"
            onClick={dispatchSelectIdleVillager}
            title={`${count} idle villager${count === 1 ? '' : 's'} · click or press 2 to select the next`}
            className="hud-surface flex items-center gap-2 px-2.5 h-9 rounded-md border border-amber-500/60 hover:bg-amber-500/15 transition-colors animate-pulse"
        >
            <span aria-hidden>🧑‍🌾</span>
            <span className="text-sm font-bold text-amber-300 tabular-nums">{count}</span>
            <span className="text-[10px] uppercase tracking-wide text-stone-300">Idle</span>
        </button>
    );
});
IdleVillagerButton.displayName = 'IdleVillagerButton';
