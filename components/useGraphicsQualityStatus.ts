import { useEffect, useState } from 'react';
import {
  currentGraphicsQualityStatus,
  subscribeGraphicsQualityStatus,
  type GraphicsQualityStatus,
} from '../game/systems/graphicsQuality';

export function useGraphicsQualityStatus(): GraphicsQualityStatus | null {
  const [status, setStatus] = useState(currentGraphicsQualityStatus);
  useEffect(() => subscribeGraphicsQualityStatus(setStatus), []);
  return status;
}
