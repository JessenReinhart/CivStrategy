import { useEffect, useState } from 'react';
import {
  currentGraphicsQualityStatus,
  subscribeGraphicsQualityStatus,
  type GraphicsQualityStatus,
} from '../game/systems/graphicsQuality';

export function useGraphicsQualityStatus(): GraphicsQualityStatus | null {
  const [status, setStatus] = useState(currentGraphicsQualityStatus);
  useEffect(
    () =>
      subscribeGraphicsQualityStatus((next) => {
        setStatus((prev) =>
          prev?.setting === next?.setting
          && prev?.level === next?.level
          && prev?.reason === next?.reason
            ? prev
            : next,
        );
      }),
    [],
  );
  return status;
}
