/** Below this HP fraction the bar turns red (shared by combat, repair and load). */
export const HEALTH_BAR_CRITICAL_RATIO = 0.3;
/** At or below this HP fraction a player building raises its one-shot damage warning. */
export const BUILDING_DAMAGE_WARNING_RATIO = 0.5;

const HEALTH_BAR_GREEN = 0x22c55e;
const HEALTH_BAR_RED = 0xef4444;

interface HealthBarFill { scaleX: number; fillColor: number }
interface HealthBarContainer {
    getByName(name: string): unknown;
    setVisible(visible: boolean): unknown;
}
interface DataEntity {
    getData(key: string): unknown;
    visual?: { getData(key: string): unknown };
}

/**
 * Redraws an entity's HP bar from its authoritative `hp`/`maxHp` data.
 *
 * The bar is a projection of data, not state of its own: every path that
 * writes HP (combat damage, repair ticks, save/load restore) must call this,
 * otherwise a reloaded damaged building shows a full (or hidden) bar until
 * it is next hit. Visibility is only forced on when the entity is damaged;
 * units additionally refresh visibility per frame in UnitSystem.
 */
export function syncHealthBar(entity: DataEntity): void {
    const hpBar = entity.visual?.getData('hpBar') as HealthBarContainer | undefined;
    if (!hpBar) return;
    const fill = hpBar.getByName('barFill') as HealthBarFill | null;
    const hp = Number(entity.getData('hp'));
    const maxHp = Number(entity.getData('maxHp'));
    const ratio =
        Number.isFinite(maxHp) && maxHp > 0 && Number.isFinite(hp)
            ? Math.max(0, Math.min(1, hp / maxHp))
            : 1;
    if (fill) {
        fill.scaleX = ratio;
        fill.fillColor = ratio < HEALTH_BAR_CRITICAL_RATIO ? HEALTH_BAR_RED : HEALTH_BAR_GREEN;
    }
    const selected = Boolean((entity as { isSelected?: boolean }).isSelected);
    hpBar.setVisible(selected || ratio < 1);
}
