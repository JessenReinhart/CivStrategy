/**
 * Match-scoped UI click audio for React HUD controls.
 *
 * The Phaser input manager plays its own click and command sounds for canvas
 * clicks, but React HUD controls sit above the canvas and bypass that path.
 * The main menu acknowledges every control with the shared `uiClick`; the
 * in-match HUD must sound the same so clicks, hotkey-driven dock presses and
 * popover buttons feel like one interface.
 *
 * One delegated capture-phase listener covers the whole HUD, so controls added
 * later (drawers, popovers, result overlays) need no per-button wiring. It
 * ignores the canvas, disabled controls, non-primary buttons and clicks that
 * already belong to another handler.
 */

export const HUD_CLICK_CONTROL_SELECTOR = 'button, [role="button"], [role="switch"], a[href]';

export interface HudClickEventLike {
  button?: number;
  defaultPrevented?: boolean;
  target?: unknown;
}

interface ClosestTarget {
  closest(selector: string): unknown;
}

interface ClickableControlLike {
  disabled?: boolean;
  getAttribute?: (name: string) => string | null;
}

/**
 * Returns the interactive HUD control a click belongs to, or null when the
 * target is the game canvas, empty background, or a disabled control.
 */
export function resolveHudClickControl(target: unknown): ClickableControlLike | null {
  if (!target || typeof target !== 'object') return null;
  const closest = (target as ClosestTarget).closest;
  if (typeof closest !== 'function') return null;
  const control = closest.call(target, HUD_CLICK_CONTROL_SELECTOR) as ClickableControlLike | null;
  if (!control || typeof control !== 'object') return null;
  if (control.disabled === true) return null;
  if (control.getAttribute?.('aria-disabled') === 'true') return null;
  return control;
}

/**
 * True when one click event should play the HUD click cue: a primary-button
 * press on an enabled interactive HUD control that no other handler prevented.
 */
export function shouldPlayHudClick(event: HudClickEventLike | null | undefined): boolean {
  if (!event || event.defaultPrevented) return false;
  if (typeof event.button === 'number' && event.button !== 0) return false;
  return resolveHudClickControl(event.target) !== null;
}

export interface HudClickWindow {
  addEventListener(type: string, listener: EventListener, capture?: boolean): void;
  removeEventListener(type: string, listener: EventListener, capture?: boolean): void;
}

export function installHudClickAudio(
  playClick: () => void,
  win: HudClickWindow | null = typeof window === 'undefined' ? null : (window as unknown as HudClickWindow),
): () => void {
  if (!win) return () => undefined;
  const handleClick: EventListener = (event) => {
    if (shouldPlayHudClick(event as unknown as HudClickEventLike)) playClick();
  };
  win.addEventListener('click', handleClick, true);
  return () => win.removeEventListener('click', handleClick, true);
}
