#!/usr/bin/env python3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def patch(path, old, new):
    file = ROOT / path
    text = file.read_text()
    if text.count(old) != 1:
        raise SystemExit(f"anchor count {text.count(old)} != 1 in {path}")
    file.write_text(text.replace(old, new, 1))


BM = "game/systems/BuildingManager.ts"

patch(BM,
      "import { computeRepairTick, REPAIR_DURATION_MS } from '../buildingRepair';",
      "import { computeRepairTick, getRepairShortfall, REPAIR_DURATION_MS, REPAIR_STALL_FEEDBACK_INTERVAL_MS } from '../buildingRepair';")

patch(BM,
      """                this.context.systems.getEntityFactory?.()?.syncBuildingDamageVisual?.(building);
            }

            if (result.complete) {
                building.setData('repairing', false);
                building.setData('_healthWarned', false);
""",
      """                this.context.systems.getEntityFactory?.()?.syncBuildingDamageVisual?.(building);
            } else if (result.resourceStarved) {
                this.warnRepairStalled(building, def);
            }

            if (result.complete) {
                building.setData('repairing', false);
                building.setData('_healthWarned', false);
                building.setData('repairStallWarnedAt', undefined);
""")

patch(BM,
      "    private handleDemolishSelected() {",
      """    /**
     * A repair that cannot afford its next tick otherwise sits on \"Repairing…\"
     * with no HP movement and no explanation. Say what is missing, throttled so
     * a permanently starved building does not flood the floating-text layer.
     */
    private warnRepairStalled(building: Phaser.GameObjects.GameObject, def: BuildingDef): void {
        const gameTime = this.context.state.getSnapshot().gameTime;
        const lastWarnedAt = building.getData('repairStallWarnedAt') as number | undefined;
        if (typeof lastWarnedAt === 'number' && gameTime - lastWarnedAt < REPAIR_STALL_FEEDBACK_INTERVAL_MS) return;

        const shortfall = getRepairShortfall({
            hp: building.getData('hp') as number,
            maxHp: building.getData('maxHp') as number,
            cost: def.cost,
            resources: this.context.state.getSnapshot().resources,
        });
        if (!shortfall) return;

        building.setData('repairStallWarnedAt', gameTime);
        const pos = building as Phaser.GameObjects.Rectangle;
        this.context.systems.getFeedbackSystem()?.showFloatingText(pos.x, pos.y - 30, `Repair: ${shortfall.message}`, '#facc15');
    }

    private handleDemolishSelected() {""")

TEST = "game/systems/BuildingManager.repair.test.ts"

patch(TEST,
      "import { REPAIR_DURATION_MS } from '../buildingRepair';",
      "import { getRepairShortfall, REPAIR_DURATION_MS, REPAIR_STALL_FEEDBACK_INTERVAL_MS } from '../buildingRepair';")

patch(TEST,
      """    const scene = {
        gameTime,
        resources,
        buildings: { getChildren: () => [building] },
        feedbackSystem: { notifyBuildingRepaired: vi.fn() },
    } as unknown as MainScene;
    const manager = Object.create(BuildingManager.prototype) as BuildingManager;
    Object.assign(manager as unknown as Record<string, unknown>, { scene });
    return { manager, scene };
""",
      """    const showFloatingText = vi.fn();
    const scene = {
        gameTime,
        resources,
        buildings: { getChildren: () => [building] },
        feedbackSystem: { notifyBuildingRepaired: vi.fn(), showFloatingText },
    } as unknown as MainScene;
    const manager = Object.create(BuildingManager.prototype) as BuildingManager;
    Object.assign(manager as unknown as Record<string, unknown>, { scene });
    return { manager, scene, showFloatingText };
""")

patch(TEST,
      "    it('steps down and clears damage smoke and tint as repair restores HP past 25% and 50%', () => {",
      """    it('names the missing resources when a repair cannot afford its next tick, instead of stalling silently', () => {
        const building = makeBuilding({ hp: 100, maxHp: 200, repairing: true, repairLastTick: 0 });
        const { manager, scene, showFloatingText } = makeManager(building, REPAIR_DURATION_MS);
        scene.resources.wood = 10;
        scene.resources.food = 0;
        scene.resources.gold = 0;

        (manager as unknown as { updateRepairs(): void }).updateRepairs();

        expect(building.getData('hp')).toBe(100);
        expect(building.getData('repairing')).toBe(true);
        // Half the House is missing: 50 wood and 25 gold of its build cost.
        expect(showFloatingText).toHaveBeenCalledTimes(1);
        expect(showFloatingText.mock.calls[0][2]).toBe('Repair: Need 40 wood and 25 gold more');
    });

    it('throttles the repair shortfall warning so a starved building cannot flood the screen', () => {
        const building = makeBuilding({ hp: 100, maxHp: 200, repairing: true, repairLastTick: 0 });
        const { manager, scene, showFloatingText } = makeManager(building, REPAIR_DURATION_MS);
        scene.resources.wood = 0;
        scene.resources.gold = 0;

        (manager as unknown as { updateRepairs(): void }).updateRepairs();
        scene.gameTime = REPAIR_DURATION_MS + REPAIR_STALL_FEEDBACK_INTERVAL_MS - 1;
        (manager as unknown as { updateRepairs(): void }).updateRepairs();
        expect(showFloatingText).toHaveBeenCalledTimes(1);

        scene.gameTime = REPAIR_DURATION_MS + REPAIR_STALL_FEEDBACK_INTERVAL_MS;
        (manager as unknown as { updateRepairs(): void }).updateRepairs();
        expect(showFloatingText).toHaveBeenCalledTimes(2);
    });

    it('resumes a starved repair once resources arrive and warns again after it completes', () => {
        const building = makeBuilding({ hp: 190, maxHp: 200, repairing: true, repairLastTick: 0 });
        const { manager, scene, showFloatingText } = makeManager(building, REPAIR_DURATION_MS);
        scene.resources.wood = 0;
        scene.resources.gold = 0;

        (manager as unknown as { updateRepairs(): void }).updateRepairs();
        expect(building.getData('hp')).toBe(190);
        expect(showFloatingText).toHaveBeenCalledTimes(1);

        scene.resources.wood = 1000;
        scene.resources.gold = 1000;
        scene.gameTime = REPAIR_DURATION_MS * 2;
        (manager as unknown as { updateRepairs(): void }).updateRepairs();
        expect(building.getData('hp')).toBe(200);
        expect(building.getData('repairing')).toBe(false);
        expect(building.getData('repairStallWarnedAt')).toBeUndefined();
        expect(showFloatingText).toHaveBeenCalledTimes(1);
    });

    it('prices the repair shortfall against the whole outstanding damage', () => {
        expect(getRepairShortfall({
            hp: 100, maxHp: 200, cost: { wood: 100, food: 0, gold: 50 },
            resources: { wood: 30, food: 0, gold: 50 },
        })?.message).toBe('Need 20 wood more');
        expect(getRepairShortfall({
            hp: 200, maxHp: 200, cost: { wood: 100, food: 0, gold: 50 },
            resources: { wood: 0, food: 0, gold: 0 },
        })).toBeNull();
        expect(getRepairShortfall({
            hp: 150, maxHp: 200, cost: { wood: 100, food: 20, gold: 50 },
            resources: { wood: 100, food: 0, gold: 100 },
        })?.message).toBe('Need 5 food more');
    });

    it('steps down and clears damage smoke and tint as repair restores HP past 25% and 50%', () => {""")

print("repair-shortfall patch applied")
