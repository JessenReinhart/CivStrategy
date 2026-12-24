import {
  GRAPHICS_QUALITY_SETTINGS,
  type GraphicsQualitySetting,
} from '../game/systems/graphicsQuality';

/**
 * Keyboard model for the Graphics quality selector, which renders as an ARIA
 * radiogroup. Arrow keys (and Home/End) move the selection with wrap-around
 * and the focus follows it, so a keyboard player can change quality without
 * tabbing through every option or leaving the menu.
 */
export interface GraphicsQualityRadioKeyEvent {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
}

export interface GraphicsQualityRadioMove {
  index: number;
  setting: GraphicsQualitySetting;
}

function normalizeIndex(index: number): number {
  const count = GRAPHICS_QUALITY_SETTINGS.length;
  if (!Number.isFinite(index)) return 0;
  const truncated = Math.trunc(index);
  return ((truncated % count) + count) % count;
}

/** Resolves an arrow/Home/End key into the radio that should become selected. */
export function resolveGraphicsQualityRadioKey(
  event: GraphicsQualityRadioKeyEvent,
  currentIndex: number,
): GraphicsQualityRadioMove | null {
  if (
    event.defaultPrevented
    || event.altKey
    || event.ctrlKey
    || event.metaKey
    || event.shiftKey
  ) {
    return null;
  }

  const count = GRAPHICS_QUALITY_SETTINGS.length;
  const current = normalizeIndex(currentIndex);

  let index: number;
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      index = (current + 1) % count;
      break;
    case 'ArrowLeft':
    case 'ArrowUp':
      index = (current - 1 + count) % count;
      break;
    case 'Home':
      index = 0;
      break;
    case 'End':
      index = count - 1;
      break;
    default:
      return null;
  }

  return { index, setting: GRAPHICS_QUALITY_SETTINGS[index] };
}

/** Roving tabindex: only the selected radio is a tab stop for the group. */
export function getGraphicsQualityTabIndex(
  setting: GraphicsQualitySetting,
  activeSetting: GraphicsQualitySetting,
): 0 | -1 {
  return setting === activeSetting ? 0 : -1;
}
