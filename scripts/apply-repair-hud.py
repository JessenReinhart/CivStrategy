#!/usr/bin/env python3
"""Applies the repair-HUD slice to files that are too large to paste through the
contents API. Runs once from the temporary workflow, then deletes itself."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def patch(path, old, new):
    file = ROOT / path
    text = file.read_text()
    if text.count(old) != 1:
        raise SystemExit(f"anchor count {text.count(old)} != 1 in {path}")
    file.write_text(text.replace(old, new, 1))


patch(
    "constants.ts",
    "  REQUEST_REPAIR: 'request-repair',",
    "  REQUEST_REPAIR: 'request-repair',\n  CANCEL_REPAIR: 'cancel-repair',",
)

patch(
    "App.tsx",
    "                onRequestRepair={() => gameInstance?.events.emit(EVENTS.REQUEST_REPAIR)}",
    "                onRequestRepair={() => gameInstance?.events.emit(EVENTS.REQUEST_REPAIR)}\n"
    "                onCancelRepair={() => gameInstance?.events.emit(EVENTS.CANCEL_REPAIR)}",
)

GUI = "components/GameUI.tsx"

patch(
    GUI,
    "import { BUILDINGS, AGE_CONFIGS, TECH_DEFS, UNIT_DAMAGE, UNIT_STATS, UNIT_ARMOR, DOMINANCE_HOLD_TIME_MS, UNIT_ABILITIES, ABILITY_CONFIG, BUILDING_UPKEEP, MARKET_TRADE_AMOUNT, MARKET_BUY_PRICES, MARKET_SELL_PRICES } from '../constants';",
    "import { BUILDINGS, AGE_CONFIGS, TECH_DEFS, UNIT_DAMAGE, UNIT_STATS, UNIT_ARMOR, DOMINANCE_HOLD_TIME_MS, UNIT_ABILITIES, ABILITY_CONFIG, BUILDING_UPKEEP, MARKET_TRADE_AMOUNT, MARKET_BUY_PRICES, MARKET_SELL_PRICES } from '../constants';\n"
    "import { getRepairShortfall } from '../game/buildingRepair';",
)

patch(
    GUI,
    "    onRequestRepair?: () => void;\n    onFilterSelection?",
    "    onRequestRepair?: () => void;\n    onCancelRepair?: () => void;\n    onFilterSelection?",
)

patch(
    GUI,
    "selectedBuildingType, onDemolishSelected, onRequestRepair, onFilterSelection,",
    "selectedBuildingType, onDemolishSelected, onRequestRepair, onCancelRepair, onFilterSelection,",
)

patch(
    GUI,
    "    // Bloom and tilt-shift are PostFX passes; Low graphics removes them entirely.\n"
    "    const effectsDisabled = graphicsQuality?.level === 'low';",
    "    // Bloom and tilt-shift are PostFX passes; Low graphics removes them entirely.\n"
    "    const effectsDisabled = graphicsQuality?.level === 'low';\n"
    "    // Repair is paid per tick, so the panel prices the rest of the active job\n"
    "    // from the authoritative stockpile without owning any repair state.\n"
    "    const repairShortfall = stats.selectedBuildingInfo?.isRepairing && selectedBuildingType\n"
    "        ? getRepairShortfall({\n"
    "            hp: stats.selectedBuildingInfo.hp,\n"
    "            maxHp: stats.selectedBuildingInfo.maxHp,\n"
    "            cost: BUILDINGS[selectedBuildingType].cost,\n"
    "            resources: stats.resources,\n"
    "        })\n"
    "        : null;",
)

OLD_BLOCK = """                                {/* Repair Action (Only for player buildings below full HP) */}
                                {isPlayerBuildingSelected && selectedBuildingType && onRequestRepair
                                    && stats.selectedBuildingInfo && stats.selectedBuildingInfo.hp < stats.selectedBuildingInfo.maxHp && (
                                    <ActionButton
                                        onClick={onRequestRepair}
                                        icon={<Wrench size={18} />}
                                        label={stats.selectedBuildingInfo.isRepairing ? 'Repairing…' : 'Repair'}
                                        color={stats.selectedBuildingInfo.isRepairing ? 'text-emerald-400' : 'text-sky-400'}
                                    />
                                )}"""

NEW_BLOCK = """                                {/* Repair Action (Only for player buildings below full HP) */}
                                {isPlayerBuildingSelected && selectedBuildingType && stats.selectedBuildingInfo
                                    && stats.selectedBuildingInfo.hp < stats.selectedBuildingInfo.maxHp && (
                                    stats.selectedBuildingInfo.isRepairing ? (
                                        <div className="flex flex-col items-end gap-1">
                                            <ActionButton
                                                onClick={onCancelRepair ?? onRequestRepair ?? (() => {})}
                                                icon={<Wrench size={18} />}
                                                label="Stop repair"
                                                color="text-amber-400"
                                            />
                                            {repairShortfall && (
                                                <span className="text-[10px] leading-tight text-amber-300/90 text-right max-w-[168px]">
                                                    {repairShortfall.message}
                                                </span>
                                            )}
                                        </div>
                                    ) : onRequestRepair && (
                                        <ActionButton
                                            onClick={onRequestRepair}
                                            icon={<Wrench size={18} />}
                                            label="Repair"
                                            color="text-sky-400"
                                        />
                                    )
                                )}"""

patch(GUI, OLD_BLOCK, NEW_BLOCK)

patch(
    "game/bootstrap/WorldBootstrap.ts",
    "import { installLegacyVillagerSpawnBridge } from './VillagerSpawnBridge';",
    "import { installLegacyVillagerSpawnBridge } from './VillagerSpawnBridge';\n"
    "import { installRepairCommandBridge } from './RepairCommandBridge';",
)

patch(
    "game/bootstrap/WorldBootstrap.ts",
    "    scene.inputManager = new InputManager(ctx);",
    "    scene.inputManager = new InputManager(ctx);\n    installRepairCommandBridge(scene);",
)

print("repair-hud slice applied")
