import React from 'react';
import { RECALL_CONTROL_GROUP_EVENT, type ControlGroupSummary } from '../game/systems/controlGroups';
import {
    formatControlGroupAriaLabel,
    formatControlGroupChipLabel,
    formatControlGroupTooltip,
} from '../utils/controlGroupLabels';

const recallGroup = (slot: number) => {
    window.dispatchEvent(new CustomEvent(RECALL_CONTROL_GROUP_EVENT, { detail: { slot } }));
};

/**
 * Bound control groups, one chip per occupied slot. Clicking a chip recalls the group exactly
 * like pressing its number; double-clicking also jumps the camera (same double-tap rule).
 */
export const ControlGroupBar: React.FC<{ summaries: ControlGroupSummary[] }> = React.memo(({ summaries }) => {
    if (summaries.length === 0) return null;
    return (
        <div
            className="flex flex-wrap gap-1 max-w-[12rem]"
            data-testid="control-group-bar"
            role="group"
            aria-label="Control groups"
        >
            {summaries.map(({ slot, count, leadType }) => (
                <button
                    key={slot}
                    type="button"
                    data-control-group={slot}
                    onClick={() => recallGroup(slot)}
                    title={formatControlGroupTooltip(slot, count, leadType)}
                    aria-label={formatControlGroupAriaLabel(slot, count, leadType)}
                    className="hud-surface relative flex flex-col items-center justify-center w-11 h-11 rounded-md border border-[var(--hud-line)] hover:border-amber-400/60 hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-300/70 transition-colors"
                >
                    <span className="absolute top-0.5 left-1 text-[10px] font-bold text-amber-300 tabular-nums">{slot}</span>
                    <span className="text-sm font-bold text-stone-100 tabular-nums leading-none mt-1.5">{count}</span>
                    <span className="text-[8px] uppercase tracking-wide text-stone-400 leading-none mt-0.5 truncate max-w-[2.5rem]">
                        {formatControlGroupChipLabel(leadType)}
                    </span>
                </button>
            ))}
        </div>
    );
});
ControlGroupBar.displayName = 'ControlGroupBar';
