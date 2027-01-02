import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ControlGroupBar } from './ControlGroupBar';
import {
    formatControlGroupAriaLabel,
    formatControlGroupChipLabel,
    formatControlGroupTooltip,
} from '../utils/controlGroupLabels';

describe('ControlGroupBar', () => {
    it('renders nothing when no control group is bound', () => {
        expect(renderToStaticMarkup(<ControlGroupBar summaries={[]} />)).toBe('');
    });

    it('uses readable chip labels instead of a hard 5-letter cut', () => {
        const html = renderToStaticMarkup(
            <ControlGroupBar
                summaries={[
                    { slot: 1, count: 3, leadType: 'Archer' },
                    { slot: 2, count: 1, leadType: 'Battering Ram' },
                ]}
            />,
        );

        expect(html).toContain('data-control-group="1"');
        expect(html).toContain('data-control-group="2"');
        expect(html).toContain('>Archer</span>');
        expect(html).toContain('>Ram</span>');
        expect(html).not.toContain('>Arche<');
        expect(html).not.toContain('>Batte<');
        expect(html).toContain('role="group"');
    });

    it('gives each chip a tooltip and screen-reader name without invented plurals', () => {
        const html = renderToStaticMarkup(
            <ControlGroupBar summaries={[{ slot: 3, count: 2, leadType: 'Pikesman' }]} />,
        );

        expect(html).toContain('title="Group 3 · 2 × Pikesman · press 3 to select, twice to jump"');
        expect(html).toContain('aria-label="Control group 3: 2 Pikesman units. Select, or press 3 twice to jump the camera."');
        expect(html).not.toContain('Pikesmans');
    });

    it('formats labels for unknown, missing, and single-unit groups', () => {
        expect(formatControlGroupChipLabel('Cavalry')).toBe('Cavalry');
        expect(formatControlGroupChipLabel('Battering Ram')).toBe('Ram');
        expect(formatControlGroupChipLabel('Mystery Beast')).toBe('Myster');
        expect(formatControlGroupChipLabel(null)).toBe('');
        expect(formatControlGroupChipLabel('   ')).toBe('');

        expect(formatControlGroupTooltip(4, 1, null)).toBe('Group 4 · 1 × unit · press 4 to select, twice to jump');
        expect(formatControlGroupAriaLabel(4, 1, null)).toBe('Control group 4: 1 unit. Select, or press 4 twice to jump the camera.');
        expect(formatControlGroupAriaLabel(4, Number.NaN, 'Cavalry')).toContain('0 Cavalry units.');
    });
});
