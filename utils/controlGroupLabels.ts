/**
 * Player-facing text for the HUD control group chips.
 *
 * The chip is narrow (44px), so known unit types get a plain short word instead
 * of a hard mid-word cut. Tooltips and screen-reader names put the count first
 * (`3 × Archer`) so irregular unit names such as Cavalry never get an invented
 * plural.
 */

const CHIP_TYPE_LABELS: Readonly<Record<string, string>> = {
    Pikesman: 'Pikes',
    Archer: 'Archer',
    Slinger: 'Sling',
    Legion: 'Legion',
    Cavalry: 'Cavalry',
    Axeman: 'Axeman',
    Hoplite: 'Hoplite',
    Chariot: 'Chariot',
    'Battering Ram': 'Ram',
    Ram: 'Ram',
};

function cleanType(leadType: string | null | undefined): string | null {
    if (typeof leadType !== 'string') return null;
    const trimmed = leadType.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function safeCount(count: number): number {
    return Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
}

/** Chip caption for the leading unit type, never cut mid-word for known units. */
export function formatControlGroupChipLabel(leadType: string | null | undefined): string {
    const type = cleanType(leadType);
    if (!type) return '';
    if (Object.prototype.hasOwnProperty.call(CHIP_TYPE_LABELS, type)) {
        return CHIP_TYPE_LABELS[type];
    }
    return type.slice(0, 6);
}

/** Hover text with the count first, so irregular unit names need no invented plural. */
export function formatControlGroupTooltip(slot: number, count: number, leadType: string | null | undefined): string {
    const type = cleanType(leadType) ?? 'unit';
    return `Group ${slot} · ${safeCount(count)} × ${type} · press ${slot} to select, twice to jump`;
}

/** Screen-reader name that names the group, its size, and both actions. */
export function formatControlGroupAriaLabel(slot: number, count: number, leadType: string | null | undefined): string {
    const type = cleanType(leadType);
    const total = safeCount(count);
    const body = type ? `${total} ${type} ${total === 1 ? 'unit' : 'units'}` : `${total} ${total === 1 ? 'unit' : 'units'}`;
    return `Control group ${slot}: ${body}. Select, or press ${slot} twice to jump the camera.`;
}
