import React, { useCallback, useEffect, useState } from 'react';
import {
    describeMatchOutcome,
    subscribeMatchSummary,
    subscribeMatchSummaryCleared,
    type MatchSummary,
} from '../game/runtime/matchSummary';
import { formatMatchDuration } from '../utils/matchTimeFormat';

function SummaryRow({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex items-baseline justify-between gap-4 py-1.5 border-b border-amber-500/10 last:border-b-0">
            <span className="text-[11px] uppercase tracking-[0.18em] text-stone-400">{label}</span>
            <span className="text-sm font-semibold text-parchment tabular-nums">{value}</span>
        </div>
    );
}

export const MatchSummaryCard: React.FC<{ summary: MatchSummary; onDismiss?: () => void }> = ({ summary, onDismiss }) => {
    const outcome = describeMatchOutcome(summary.result, summary.victoryType);
    return (
    <article
        aria-label="Match report"
        className="pointer-events-auto w-[280px] rounded-xl border border-amber-500/40 p-5 shadow-[0_0_40px_rgba(0,0,0,0.55)]"
        style={{
            background: 'linear-gradient(160deg, rgba(38,31,24,0.96) 0%, rgba(20,17,14,0.96) 100%)',
            backdropFilter: 'blur(10px)',
            fontFamily: 'Cinzel, serif',
        }}
    >
        <div className="flex items-start justify-between gap-3 mb-3">
            <div>
                <div className="text-[11px] uppercase tracking-[0.28em] text-amber-400/80">Final report</div>
                <h2 className="text-lg font-bold tracking-wider text-dust-white">Match Summary</h2>
            </div>
            {onDismiss && (
                <button
                    type="button"
                    onClick={onDismiss}
                    aria-label="Dismiss match report"
                    className="text-stone-400 hover:text-dust-white transition-colors duration-150 leading-none text-base"
                >
                    ✕
                </button>
            )}
        </div>
        {outcome && (
            <div data-testid="match-report-outcome" className="mb-3">
                <div className={`text-sm font-bold tracking-[0.2em] uppercase ${outcome.label === 'Victory' ? 'text-emerald-400' : 'text-red-400'}`}>
                    {outcome.label}
                </div>
                <div className="text-[11px] text-stone-400">{outcome.detail}</div>
            </div>
        )}
        <div className="flex flex-col">
            <SummaryRow label="Match time" value={formatMatchDuration(summary.matchTimeSeconds)} />
            <SummaryRow label="Age reached" value={summary.age} />
            <SummaryRow label="Population" value={`${summary.population} / ${summary.maxPopulation}`} />
            <SummaryRow label="Buildings" value={String(summary.buildings)} />
            <SummaryRow label="Army" value={String(summary.army)} />
            <SummaryRow label="Villagers" value={String(summary.villagers)} />
            {summary.territoryPercent !== null && (
                <SummaryRow label="Territory" value={`${Math.round(summary.territoryPercent * 100)}%`} />
            )}
        </div>
    </article>
    );
};

/**
 * Listens for the summary the simulation publishes when a match ends. The game
 * HUD owns the victory/defeat banner, so this panel only adds the report beside
 * it and never blocks the rest of the screen. It outlives the match inside the
 * React root, so it drops the report when the match session ends.
 */
export const MatchSummaryOverlay: React.FC = () => {
    const [summary, setSummary] = useState<MatchSummary | null>(null);

    useEffect(() => {
        const unsubscribeSummary = subscribeMatchSummary(setSummary);
        const unsubscribeCleared = subscribeMatchSummaryCleared(() => setSummary(null));
        return () => {
            unsubscribeSummary();
            unsubscribeCleared();
        };
    }, []);

    const dismiss = useCallback(() => setSummary(null), []);

    if (!summary) return null;

    return (
        <div className="fixed inset-0 z-[60] pointer-events-none flex items-center justify-end p-6">
            <MatchSummaryCard summary={summary} onDismiss={dismiss} />
        </div>
    );
};
