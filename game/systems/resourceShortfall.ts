export interface ResourceCost {
  wood?: number;
  food?: number;
  gold?: number;
}

export interface ResourceStockpile {
  wood?: number;
  food?: number;
  gold?: number;
}

export interface ResourceShortfall {
  wood: number;
  food: number;
  gold: number;
  message: string;
}

/**
 * Computes how far short a stockpile is from a spend cost across wood, food,
 * and gold, formatting a single player-facing shortfall message (e.g.
 * "Need 30 wood and 10 gold more"). Returns null when affordable.
 */
export function getResourceShortfall(
  cost: ResourceCost,
  resources: ResourceStockpile,
): ResourceShortfall | null {
  const wood = Math.max(0, (cost.wood ?? 0) - (resources.wood ?? 0));
  const food = Math.max(0, (cost.food ?? 0) - (resources.food ?? 0));
  const gold = Math.max(0, (cost.gold ?? 0) - (resources.gold ?? 0));
  if (wood === 0 && food === 0 && gold === 0) return null;

  const parts: string[] = [];
  if (wood > 0) parts.push(`${Math.ceil(wood)} wood`);
  if (food > 0) parts.push(`${Math.ceil(food)} food`);
  if (gold > 0) parts.push(`${Math.ceil(gold)} gold`);

  const joined = parts.length <= 2
    ? parts.join(' and ')
    : `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`;

  return { wood, food, gold, message: `Need ${joined} more` };
}
