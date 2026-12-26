import React, { useEffect, useState } from 'react';
import {
    SELECT_ARMY_EVENT,
    currentArmyCount,
    formatArmyButtonLabel,
    subscribeArmyCount,
} from '../game/systems/armySelection';

const dispatchSelectArmy = () => {
    window.dispatchEvent(new CustomEvent(SELECT_ARMY_EVENT));
};

/** Appears once the player owns combat units; click (or F2) selects the whole army, again to focus it. */
export const ArmyButton: React.FC = React.memo(() => {
    const [count, setCount] = useState(currentArmyCount);
    useEffect(() => subscribeArmyCount(setCount), []);
    if (count <= 0) return null;
    return (
        <button
            type="button"
            data-testid="army-button"
            onClick={dispatchSelectArmy}
            aria-label={formatArmyButtonLabel(count)}
            aria-keyshortcuts="F2"
            title={`${count} military unit${count === 1 ? '' : 's'} · click or press F2 to select the whole army, again to jump to it`}
            className="hud-surface flex items-center gap-2 px-2.5 h-9 rounded-md border border-red-500/50 hover:bg-red-500/15 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
        >
            <span aria-hidden>⚔️</span>
            <span className="text-sm font-bold text-red-300 tabular-nums">{count}</span>
            <span className="text-[10px] uppercase tracking-wide text-stone-300">Army</span>
        </button>
    );
});
ArmyButton.displayName = 'ArmyButton';
