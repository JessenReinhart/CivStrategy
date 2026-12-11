"""Apply the ability-readiness slice to UnitSystem.ts on the published branch.

Runs in CI through a temporary workflow, then removes itself. Boundary-anchored
replacements make a stale base fail loudly instead of half-patching.
"""
from pathlib import Path

path = Path("game/systems/UnitSystem.ts")
text = path.read_text(encoding="utf-8")


def replace_once(old: str, new: str, label: str) -> None:
    global text
    count = text.count(old)
    if count != 1:
        raise SystemExit(f"{label}: expected exactly 1 match, found {count}")
    text = text.replace(old, new)


replace_once(
    "import { SoldierState } from './SquadSystem';\n"
    "import { FormationSystem } from './FormationSystem';\n",
    "import { SoldierState } from './SquadSystem';\n"
    "import { FormationSystem } from './FormationSystem';\n"
    "import { evaluateAbilityReadiness } from './abilityActivation';\n",
    "import",
)

METHOD_START = "    public activateAbility(unit: GameUnit): boolean {\n"
COOLDOWN_STAMP = "        unit.setData('abilityCooldown', now);\n"

start = text.find(METHOD_START)
if start < 0:
    raise SystemExit("ability head: method not found")
end = text.find(COOLDOWN_STAMP, start)
if end < 0:
    raise SystemExit("ability head: cooldown stamp not found")
end += len(COOLDOWN_STAMP)

new_head = (
    "    /** One blocked-ability line per window, so a multi-unit Q press explains itself once. */\n"
    "    private lastAbilityBlockedFeedbackAt = Number.NEGATIVE_INFINITY;\n"
    "    private static readonly ABILITY_BLOCKED_FEEDBACK_MS = 1500;\n"
    "\n"
    "    /** Enemies inside the volley area centred on the unit's current target (or itself). */\n"
    "    private collectVolleyTargets(unit: GameUnit): GameUnit[] {\n"
    "        const targetX = unit.target ? unit.target.x : unit.x;\n"
    "        const targetY = unit.target ? unit.target.y : unit.y;\n"
    "        const owner = unit.getData('owner') as number;\n"
    "        const areaRadius = 100;\n"
    "        return this.context.entities.getUnits().getChildren().filter((e) => {\n"
    "            if (e.getData('owner') === owner) return false;\n"
    "            const img = e as Phaser.GameObjects.Image;\n"
    "            const dx = img.x - targetX;\n"
    "            const dy = img.y - targetY;\n"
    "            return Math.sqrt(dx * dx + dy * dy) <= areaRadius;\n"
    "        }) as unknown as GameUnit[];\n"
    "    }\n"
    "\n"
    "    private warnAbilityBlocked(unit: GameUnit, message: string): void {\n"
    "        const now = this.context.scene.time?.now ?? 0;\n"
    "        if (now - this.lastAbilityBlockedFeedbackAt < UnitSystem.ABILITY_BLOCKED_FEEDBACK_MS) return;\n"
    "        this.lastAbilityBlockedFeedbackAt = now;\n"
    "        this.context.systems.getFeedbackSystem?.()?.showFloatingText?.(unit.x, unit.y - 40, message, '#fca5a5');\n"
    "    }\n"
    "\n"
    "    public activateAbility(unit: GameUnit): boolean {\n"
    "        const ability = UNIT_ABILITIES[unit.unitType];\n"
    "        if (!ability) return false;\n"
    "\n"
    "        const now = this.context.state.getSnapshot().gameTime;\n"
    "        const lastUsed = unit.getData('abilityCooldown') as number | undefined;\n"
    "        const config = ABILITY_CONFIG[ability];\n"
    "        const volleyTargets = ability === UnitAbility.RAIN_FIRE ? this.collectVolleyTargets(unit) : null;\n"
    "        const readiness = evaluateAbilityReadiness(ability, {\n"
    "            now,\n"
    "            // No stamp means the ability was never used, so it is ready at once.\n"
    "            lastUsedAt: typeof lastUsed === 'number' ? lastUsed : null,\n"
    "            hasTargets: volleyTargets === null || volleyTargets.length > 0,\n"
    "        });\n"
    "        // A refused press must not spend the cooldown the player is waiting on.\n"
    "        if (!readiness.ok) {\n"
    "            this.warnAbilityBlocked(unit, readiness.message ?? 'Ability not ready');\n"
    "            return false;\n"
    "        }\n"
    "\n"
    "        unit.setData('abilityCooldown', now);\n"
)
text = text[:start] + new_head + text[end:]

replace_once(
    "            case UnitAbility.RAIN_FIRE: {\n"
    "                // Area volley: hit all enemies within 100px of unit's target or position\n"
    "                const targetX = unit.target ? unit.target.x : unit.x;\n"
    "                const targetY = unit.target ? unit.target.y : unit.y;\n"
    "                const owner = unit.getData('owner') as number;\n"
    "                const areaRadius = 100;\n"
    "\n"
    "                // Find enemies in area\n"
    "                const enemies = this.context.entities.getUnits().getChildren().filter((e) => {\n"
    "                    if (e.getData('owner') === owner) return false;\n"
    "                    const img = e as Phaser.GameObjects.Image;\n"
    "                    const dx = img.x - targetX;\n"
    "                    const dy = img.y - targetY;\n"
    "                    return Math.sqrt(dx * dx + dy * dy) <= areaRadius;\n"
    "                }) as unknown as GameUnit[];\n"
    "\n"
    "                if (enemies.length === 0) return false;\n",
    "            case UnitAbility.RAIN_FIRE: {\n"
    "                // Area volley: hit all enemies within 100px of unit's target or position.\n"
    "                // The readiness check above already proved the area is not empty.\n"
    "                const enemies = volleyTargets ?? [];\n",
    "rain fire",
)

path.write_text(text, encoding="utf-8")
print("patched", path)
