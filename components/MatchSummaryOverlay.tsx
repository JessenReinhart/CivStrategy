import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GameResult } from '../types';
import {
    describeMatchOutcome,
    subscribeMatchSummary,
    subscribeMatchSummaryCleared,
    type LivingCityMatchSummary,
    type MatchSummary,
} from '../game/runtime/matchSummary';
import { formatMatchDuration } from '../utils/matchTimeFormat';
import { installResultScreenKeyboardGuard } from '../utils/resultScreenKeyboardGuard';
import { uiMatchOutcome } from '../game/utils/uiAudio';

function SummaryRow({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex items-baseline justify-between gap-4 py-1.5 border-b border-amber-500/10 last:border-b-0">
            <span className="text-[11px] uppercase tracking-[0.18em] text-stone-400">{label}</span>
            <span className="text-sm font-semibold text-parchment tabular-nums">{value}</span>
        </div>
    );
}

function formatDistrictsValue(lc: LivingCityMatchSummary): string {
    return lc.thrivingDistricts > 0
        ? `${lc.districts} (${lc.thrivingDistricts} thriving)`
        : String(lc.districts);
}

function formatSatellitesValue(lc: LivingCityMatchSummary): string {
    return `${lc.connectedSatellites} / ${lc.satellites} linked`;
}

function formatRoadsValue(lc: LivingCityMatchSummary): string {
    return lc.pavedRoadTiles > 0
        ? `${lc.roadTiles} (${lc.pavedRoadTiles} paved)`
        : String(lc.roadTiles);
}

function formatConvoysValue(lc: LivingCityMatchSummary): string {
    const parts = [`${lc.convoyDeliveries} delivered`];
    if (lc.convoyRaids > 0) {
        parts.push(`${lc.convoyRaids} raided`);
    }
    return parts.join(' · ');
}

export const MatchSummaryCard: React.FC<{ summary: MatchSummary; onDismiss?: () => void }> = ({ summary, onDismiss }) => {
    const outcome = describeMatchOutcome(summary.result, summary.victoryType);
    const livingCity = summary.livingCity;
    return (
    <article
        aria-label="Match report"
        className="pointer-events-auto w-[300px] rounded-xl border border-amber-500/40 p-5 shadow-[0_0_40px_rgba(0,0,0,0.55)]"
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
                    aria-keyshortcuts="Escape"
                    title="Dismiss match report (Esc)"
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
        {livingCity && (
            <div data-testid="match-report-living-city" className="mt-3 pt-3 border-t border-amber-500/20">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-[10px] font-bold uppercase tracking-[0.22em] text-amber-300/90">
                        Living City &amp; Realm
                    </span>
                    {livingCity.topDistrictName && (
                        <span className="truncate text-[10px] font-semibold text-amber-200/85" title={livingCity.topDistrictName}>
                            ✦ {livingCity.topDistrictName}
                        </span>
                    )}
                </div>
                <div className="flex flex-col">
                    {livingCity.districts > 0 && (
                        <SummaryRow label="Districts" value={formatDistrictsValue(livingCity)} />
                    )}
                    {livingCity.satellites > 0 && (
                        <SummaryRow label="Satellites" value={formatSatellitesValue(livingCity)} />
                    )}
                    {livingCity.roadTiles > 0 && (
                        <SummaryRow label="Road tiles" value={formatRoadsValue(livingCity)} />
                    )}
                    {(livingCity.convoyDeliveries > 0 || livingCity.convoyRaids > 0) && (
                        <SummaryRow label="Convoys" value={formatConvoysValue(livingCity)} />
                    )}
                    {livingCity.escortSaves > 0 && (
                        <SummaryRow label="Escort saves" value={String(livingCity.escortSaves)} />
                    )}
                </div>
            </div>
        )}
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
    // True from the first result report until the match session ends, even after
    // the player dismisses the report card: the victory/defeat banner stays.
    const [matchOver, setMatchOver] = useState(false);
    const reportVisibleRef = useRef(false);
    const playedMatchEndCueRef = useRef(false);

    useEffect(() => {
        const unsubscribeSummary = subscribeMatchSummary((next) => {
            if (next?.result === GameResult.WON || next?.result === GameResult.LOST) {
                reportVisibleRef.current = true;
                setMatchOver(true);
            }
            setSummary(next);
        });
        const unsubscribeCleared = subscribeMatchSummaryCleared(() => {
            reportVisibleRef.current = false;
            playedMatchEndCueRef.current = false;
            setSummary(null);
            setMatchOver(false);
        });
        return () => {
            unsubscribeSummary();
            unsubscribeCleared();
        };
    }, []);

    const dismiss = useCallback(() => {
        reportVisibleRef.current = false;
        setSummary(null);
    }, []);

    // The finished match stays mounted behind the result screen, so close its
    // hotkeys for as long as the result is on screen.
    useEffect(() => {
        if (!matchOver) return;
        return installResultScreenKeyboardGuard({
            isReportVisible: () => reportVisibleRef.current,
            onDismissReport: dismiss,
        });
    }, [matchOver, dismiss]);

    // Play the match-end cue once per match; the result guard above continues
    // to own Escape handling and keeps the rest of the finished HUD inactive.
    useEffect(() => {
        if (!summary || playedMatchEndCueRef.current) return;
        if (summary.result === GameResult.WON || summary.result === GameResult.LOST) {
            playedMatchEndCueRef.current = true;
            uiMatchOutcome(summary.result);
        }
    }, [summary]);

    if (!summary) return null;

    return (
        <div className="fixed inset-0 z-[60] pointer-events-none flex items-center justify-end p-6">
            <MatchSummaryCard summary={summary} onDismiss={dismiss} />
        </div>
    );
};
