import { describe, expect, it, vi } from 'vitest';
import { HEALTH_BAR_CRITICAL_RATIO, syncHealthBar } from './healthBar';

function createEntity(hp: unknown, maxHp: unknown, isSelected = false) {
    const fill = { scaleX: 1, fillColor: 0x22c55e };
    const setVisible = vi.fn();
    const hpBar = {
        getByName: (name: string) => (name === 'barFill' ? fill : null),
        setVisible,
    };
    const data: Record<string, unknown> = { hp, maxHp };
    return {
        entity: {
            isSelected,
            getData: (key: string) => data[key],
            visual: {
                getData: (key: string) => (key === 'hpBar' ? hpBar : undefined),
            },
        },
        fill,
        setVisible,
    };
}

describe('syncHealthBar', () => {
    it('renders green and hides the bar at full HP when unselected', () => {
        const { entity, fill, setVisible } = createEntity(200, 200, false);
        syncHealthBar(entity);
        expect(fill.scaleX).toBe(1);
        expect(fill.fillColor).toBe(0x22c55e);
        expect(setVisible).toHaveBeenCalledWith(false);
    });

    it('renders red and shows the bar when HP drops below the critical ratio', () => {
        const criticalHp = Math.floor(200 * HEALTH_BAR_CRITICAL_RATIO) - 1;
        const { entity, fill, setVisible } = createEntity(criticalHp, 200, false);
        syncHealthBar(entity);
        expect(fill.scaleX).toBeCloseTo(criticalHp / 200, 5);
        expect(fill.fillColor).toBe(0xef4444);
        expect(setVisible).toHaveBeenCalledWith(true);
    });

    it('falls back to full green bar when maxHp is Infinity or NaN instead of collapsing to 0% red', () => {
        const inf = createEntity(100, Number.POSITIVE_INFINITY, false);
        syncHealthBar(inf.entity);
        expect(inf.fill.scaleX).toBe(1);
        expect(inf.fill.fillColor).toBe(0x22c55e);
        expect(inf.setVisible).toHaveBeenCalledWith(false);

        const nan = createEntity(Number.NaN, 200, true);
        syncHealthBar(nan.entity);
        expect(nan.fill.scaleX).toBe(1);
        expect(nan.fill.fillColor).toBe(0x22c55e);
        expect(nan.setVisible).toHaveBeenCalledWith(true);
    });
});
