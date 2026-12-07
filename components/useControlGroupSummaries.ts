import { useEffect, useState } from 'react';
import {
  currentControlGroupSummaries,
  subscribeControlGroupSummaries,
  type ControlGroupSummary,
} from '../game/systems/controlGroups';

export function useControlGroupSummaries(): ControlGroupSummary[] {
  const [summaries, setSummaries] = useState(currentControlGroupSummaries);
  useEffect(() => subscribeControlGroupSummaries(setSummaries), []);
  return summaries;
}
