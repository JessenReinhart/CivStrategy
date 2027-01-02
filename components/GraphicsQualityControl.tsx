import React, { useCallback, useRef } from 'react';
import {
  describeGraphicsQuality,
  GRAPHICS_QUALITY_SETTINGS,
  SET_GRAPHICS_QUALITY_EVENT,
  type GraphicsQualitySetting,
  type GraphicsQualityStatus,
} from '../game/systems/graphicsQuality';
import {
  getGraphicsQualityTabIndex,
  resolveGraphicsQualityRadioKey,
} from '../utils/graphicsQualityRadio';

const LABELS: Record<GraphicsQualitySetting, string> = { auto: 'Auto', high: 'High', low: 'Low' };

const dispatchGraphicsQuality = (setting: GraphicsQualitySetting): void => {
  window.dispatchEvent(new CustomEvent(SET_GRAPHICS_QUALITY_EVENT, { detail: setting }));
};

export const GraphicsQualityControl: React.FC<{ status: GraphicsQualityStatus | null }> = React.memo(({ status }) => {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    const move = resolveGraphicsQualityRadioKey(event, currentIndex);
    if (!move) return;
    // Arrow keys would otherwise pan the camera behind the open menu.
    event.preventDefault();
    event.stopPropagation();
    buttonRefs.current[move.index]?.focus();
    dispatchGraphicsQuality(move.setting);
  }, []);

  if (!status) return null;
  return (
    <div className="px-2 py-1" data-testid="graphics-quality">
      <div className="flex justify-between items-center mb-2">
        <span className="hud-kicker">Graphics</span>
      </div>
      <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Graphics quality">
        {GRAPHICS_QUALITY_SETTINGS.map((setting, index) => {
          const active = status.setting === setting;
          return (
            <button
              key={setting}
              ref={(node) => { buttonRefs.current[index] = node; }}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={getGraphicsQualityTabIndex(setting, status.setting)}
              onClick={() => dispatchGraphicsQuality(setting)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              className={`py-1 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                active ? 'bg-amber-600 text-white' : 'bg-stone-800 text-stone-300 hover:text-white hover:bg-stone-700'
              }`}
            >
              {LABELS[setting]}
            </button>
          );
        })}
      </div>
      <p className="mt-1.5 text-[10px] text-stone-400" data-testid="graphics-quality-detail">
        {describeGraphicsQuality(status)}
      </p>
    </div>
  );
});
GraphicsQualityControl.displayName = 'GraphicsQualityControl';
