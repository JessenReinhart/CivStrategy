import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createGameLoadFailureDetail, normalizeGameLoadProgress } from '../utils/gameLoading';
import { LOADING_TIPS, pickLoadingTip } from './loadingTips';
import { LoadingScreen } from './LoadingScreen';
import {
    formatLoadingTipPosition,
    resolveLoadingTipKeyAction,
    stepLoadingTipIndex,
    wrapLoadingTipIndex,
} from './loadingTipPaging';

describe('LoadingScreen world bootstrap state', () => {
    it('renders a terminal failure with the original detail and a clean menu recovery route', () => {
        const status = normalizeGameLoadProgress(
            createGameLoadFailureDetail(new Error('Terrain allocation failed')),
        );
        const html = renderToStaticMarkup(<LoadingScreen status={status} />);

        expect(status.failed).toBe(true);
        expect(html).toContain('Realm generation failed');
        expect(html).toContain('Terrain allocation failed');
        expect(html).toContain('World generation stopped');
        expect(html).toContain('Return to main menu');
        expect(html).toContain('href="./"');
        expect(html).toContain('role="alert"');
        expect(html).not.toContain('Live world generation');
    });

    it('keeps successful in-progress loading visually distinct from terminal failure', () => {
        const status = normalizeGameLoadProgress({
            progress: 0.63,
            phase: 'Growing forests',
            detail: 'Placing tree clusters',
            processed: 63,
            total: 100,
        });
        const html = renderToStaticMarkup(<LoadingScreen status={status} />);

        expect(status.failed).toBeUndefined();
        expect(html).toContain('Forging Realm');
        expect(html).toContain('63%');
        expect(html).toContain('Live world generation');
        expect(html).not.toContain('Return to main menu');
    });
});

describe('LoadingScreen first-run command tips', () => {
    it('teaches one command tip with its keycaps while the realm loads', () => {
        const status = normalizeGameLoadProgress({ progress: 0.1, phase: 'Carving terrain', detail: 'Raising hills' });
        const html = renderToStaticMarkup(<LoadingScreen status={status} />);
        const firstTip = LOADING_TIPS[0];

        expect(html).toContain('data-testid="loading-tip"');
        expect(html).toContain(firstTip.title);
        expect(html).toContain(firstTip.body);
        expect(firstTip.keys.length).toBeGreaterThan(0);
        for (const key of firstTip.keys) expect(html).toContain(`>${key}</kbd>`);

        // Right-click is the first thing a new player needs and the only pointer command taught here.
        expect(firstTip.body).toContain('Right-click');
    });

    it('describes only the right-click actions the input layer performs', () => {
        const firstTip = LOADING_TIPS[0];
        // Right-click moves on open ground, runs on a double click, attacks enemies,
        // and garrisons into an own Castle. It never gathers from a tree or building,
        // and the game has no berry bushes.
        expect(firstTip.id).toBe('move-attack');
        expect(firstTip.body).toContain('Right-click the ground to move');
        expect(firstTip.body).toContain('Double right-click the ground to run');
        expect(firstTip.body).toContain('enemy to attack');
        expect(firstTip.body).toContain('own Castle to garrison');
        expect(firstTip.body).not.toMatch(/berry|bush|tree|to work/i);
    });

    it('drops the tips from the failure panel so recovery is the only call to action', () => {
        const status = normalizeGameLoadProgress(createGameLoadFailureDetail(new Error('No memory')));
        const html = renderToStaticMarkup(<LoadingScreen status={status} />);

        expect(html).not.toContain('data-testid="loading-tip"');
        expect(html).not.toContain('Commander');
        expect(html).toContain('Return to main menu');
    });

    it('rotates through the whole table and wraps both directions', () => {
        expect(pickLoadingTip(0).id).toBe(LOADING_TIPS[0].id);
        expect(pickLoadingTip(LOADING_TIPS.length).id).toBe(LOADING_TIPS[0].id);
        expect(pickLoadingTip(-1).id).toBe(LOADING_TIPS[LOADING_TIPS.length - 1].id);
        expect(pickLoadingTip(2.7).id).toBe(LOADING_TIPS[2].id);
        expect(new Set(LOADING_TIPS.map((tip) => tip.id)).size).toBe(LOADING_TIPS.length);
    });

    it('only advertises keys the input layer binds and never clashes with WASD camera pan', () => {
        // Bindings registered in InputManager.setupInputs, Living City HUD panels, plus pointer/zoom commands.
        const boundKeys = new Set([
            'F', 'X', 'H', 'Q', 'B', 'Space', 'Backspace', 'F1', 'F2',
            'Ctrl', '1', '2', '3', '4', '5', '6', '7', '8', '9',
            'Left-click', 'Right-click', 'V', 'N', 'Esc',
        ]);
        const wasdPanKeys = new Set(['W', 'A', 'S', 'D']);
        for (const tip of LOADING_TIPS) {
            for (const key of tip.keys) {
                expect(boundKeys.has(key)).toBe(true);
                expect(wasdPanKeys.has(key)).toBe(false);
            }
            expect(tip.body.length).toBeGreaterThan(0);
        }
    });

    it('includes Living City (V, N), Attack-move (F), and Whole Army (F2) tips in the rotation', () => {
        const byId = new Map(LOADING_TIPS.map((tip) => [tip.id, tip]));
        expect(byId.get('attack-move')?.keys).toEqual(['F', 'Left-click']);
        expect(byId.get('workforce')?.keys).toEqual(['V']);
        expect(byId.get('realm-districts')?.keys).toEqual(['N']);
        expect(byId.get('realm-districts')?.body).toContain('emergent districts');
        expect(byId.get('whole-army')?.keys).toEqual(['F2']);
    });
});

describe('LoadingScreen tip paging', () => {
    it('shows paging controls and a position counter while loading', () => {
        const status = normalizeGameLoadProgress({ progress: 0.2, phase: 'Carving terrain', detail: 'Raising hills' });
        const html = renderToStaticMarkup(<LoadingScreen status={status} />);

        expect(html).toContain(`Tip 1 of ${LOADING_TIPS.length}`);
        expect(html).toContain('aria-label="Previous tip"');
        expect(html).toContain('aria-label="Next tip"');
        expect(html).toContain('aria-live="off"');
        // Progress percent ticks must not be a live region; the tip card owns announcements.
        const progressbarTag = html.match(/<div role="progressbar"[^>]*>/)?.[0] ?? '';
        expect(progressbarTag).toContain('aria-valuenow="20"');
        expect(progressbarTag).not.toContain('aria-live');
    });

    it('hides the paging controls with the tips on failure', () => {
        const status = normalizeGameLoadProgress(createGameLoadFailureDetail(new Error('No memory')));
        const html = renderToStaticMarkup(<LoadingScreen status={status} />);

        expect(html).not.toContain('Previous tip');
        expect(html).not.toContain('Next tip');
        expect(html).not.toContain('Tip 1 of');
    });

    it('steps and wraps tip positions in both directions with a readable counter', () => {
        const count = LOADING_TIPS.length;
        expect(stepLoadingTipIndex(0, 1, count)).toBe(1);
        expect(stepLoadingTipIndex(count - 1, 1, count)).toBe(0);
        expect(stepLoadingTipIndex(0, -1, count)).toBe(count - 1);
        expect(wrapLoadingTipIndex(-1, count)).toBe(count - 1);
        expect(wrapLoadingTipIndex(count + 2, count)).toBe(2);
        expect(wrapLoadingTipIndex(Number.NaN, count)).toBe(0);
        expect(formatLoadingTipPosition(0, count)).toBe(`Tip 1 of ${count}`);
        expect(formatLoadingTipPosition(count - 1, count)).toBe(`Tip ${count} of ${count}`);
        expect(formatLoadingTipPosition(0, 0)).toBe('');
    });

    it('maps only bare Left/Right arrows to paging', () => {
        expect(resolveLoadingTipKeyAction('ArrowLeft')).toBe('prev');
        expect(resolveLoadingTipKeyAction('ArrowRight')).toBe('next');
        expect(resolveLoadingTipKeyAction('ArrowUp')).toBeNull();
        expect(resolveLoadingTipKeyAction('Enter')).toBeNull();
        expect(resolveLoadingTipKeyAction('a')).toBeNull();
    });
});
