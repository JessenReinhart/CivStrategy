"""One-shot patch for the gold-miner relay change (#494).

Applied by the throwaway apply-gold-miner-relay workflow, which deletes this
script and itself in the same commit. Kept byte-exact against main ff1026a.
"""
from pathlib import Path
import sys


def patch(path: str, old: str, new: str) -> None:
    p = Path(path)
    text = p.read_text()
    count = text.count(old)
    if count != 1:
        sys.exit(f"{path}: expected 1 match, found {count}")
    p.write_text(text.replace(old, new, 1))


OLD_RELAY = """            } else {
                this.clearJobBuilding(villager);
                villager.carryType = null;
                villager.state = UnitState.IDLE;
            }
            return;
        }

        const def = (bld as Phaser.GameObjects.Image).getData('def') as { type: BuildingType } | undefined;"""

NEW_RELAY = """            } else {
                // An exhausted mine must not strand its miner: relay to the next
                // live node, mirroring how the lumber loop picks the next tree.
                this.clearJobBuilding(villager);
                const next = this.findNearestGoldMine(villager.x, villager.y);
                if (next) {
                    villager.jobBuilding = next;
                    next.setData('assignedWorker', villager);
                    this.beginGoldLoop(villager, next);
                } else {
                    villager.carryType = null;
                    villager.state = UnitState.IDLE;
                }
            }
            return;
        }

        const def = (bld as Phaser.GameObjects.Image).getData('def') as { type: BuildingType } | undefined;"""

NEW_TEST = """    it('relays a miner to the nearest live mine after the assigned mine runs dry', () => {
        const townCenter = makeBuilding(TOWN_CENTER, 0, 0);
        const dryMine = makeGoldMine(10, 0, 1);
        const nextMine = makeGoldMine(60, 0, 40);
        const villager = makeVillager(10, 0);
        const depositResource = vi.fn();
        const findPath = vi.fn((start: { x: number; y: number }, end: { x: number; y: number }) => (
            Math.hypot(end.x - start.x, end.y - start.y) <= 20
                ? [{ x: end.x, y: end.y }]
                : [{ x: start.x, y: start.y }, { x: end.x, y: end.y }]
        ));
        const system = new VillagerSystem(makeScene(findPath, [dryMine, nextMine], depositResource, [townCenter]));

        (system as unknown as { villagers: VillagerData[] }).villagers.push(villager);
        system.assignJob(villager, dryMine as never);

        system.update(0, 2500);
        expect(dryMine.getData('isDepleted')).toBe(true);
        expect(villager.carryAmount).toBe(1);

        // The partial load is delivered, then the worker must keep mining gold
        // at the next live node instead of joining the idle pool.
        system.update(2500, 1);
        expect(depositResource).toHaveBeenCalledWith(0, 'gold', 1, townCenter);
        expect(villager.jobBuilding).toBe(nextMine);
        expect(villager.targetResource).toBe(nextMine);
        expect(villager.carryType).toBe('gold');
        expect(villager.state).toBe(GATHERING);
        expect(dryMine.getData('assignedWorker')).toBeUndefined();
        expect(nextMine.getData('assignedWorker')).toBe(villager);
        expect(system.getIdleVillagers(0)).not.toContain(villager);
    });

"""

patch("game/systems/VillagerSystem.ts", OLD_RELAY, NEW_RELAY)
patch(
    "game/systems/VillagerSystem.test.ts",
    "    it('recovers carried gold when the owning Town Center is destroyed mid-return', () => {",
    NEW_TEST + "    it('recovers carried gold when the owning Town Center is destroyed mid-return', () => {",
)
print("patched")
