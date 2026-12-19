/**
 * Graphics quality: a per-device render setting, never part of a save.
 *
 * The world is drawn as several overlapping full-screen layers (terrain, water,
 * world layer with bloom/vignette/colour-grade PostFX, clouds, fog). On a
 * software rasteriser (SwiftShader, llvmpipe) or a weak iGPU the cost scales
 * with pixel count, and below Phaser's 5 fps floor its TimeStep substitutes a
 * ~16 ms delta for each slow frame — the simulation then crawls at a few
 * percent of real time while every unit looks "stuck". `low` strips the
 * optional full-screen passes so those machines stay playable; `auto` picks
 * `low` for known software renderers and steps down once if the frame rate
 * stays poor during play.
 */

export type GraphicsQualitySetting = 'auto' | 'high' | 'low';
export type GraphicsQualityLevel = 'high' | 'low';

export type GraphicsQualityReason =
  | 'player-choice'
  | 'default'
  | 'software-renderer'
  | 'low-frame-rate';

export interface GraphicsQualityProfile {
  /** Bloom, vignette and colour grade on the world layer (one full-screen pass each). */
  postFX: boolean;
  /** Map-sized animated foam overlay on water (a full extra layer of fill). */
  waterSurface: boolean;
}

export const GRAPHICS_QUALITY_PROFILES: Readonly<Record<GraphicsQualityLevel, Readonly<GraphicsQualityProfile>>> = {
  high: { postFX: true, waterSurface: true },
  low: { postFX: false, waterSurface: false },
};

export interface GraphicsQualityStatus {
  setting: GraphicsQualitySetting;
  level: GraphicsQualityLevel;
  reason: GraphicsQualityReason;
}

export const GRAPHICS_QUALITY_STORAGE_KEY = 'civstrategy-graphics-quality';
export const GRAPHICS_QUALITY_SETTINGS: readonly GraphicsQualitySetting[] = ['auto', 'high', 'low'];

export function isGraphicsQualitySetting(value: unknown): value is GraphicsQualitySetting {
  return typeof value === 'string' && (GRAPHICS_QUALITY_SETTINGS as readonly string[]).includes(value);
}

const SOFTWARE_RENDERER_PATTERN = /swiftshader|llvmpipe|softpipe|lavapipe|software|microsoft basic render/i;

/** `rendererName` is the unmasked WebGL renderer string; `null` means Phaser fell back to Canvas. */
export function isSoftwareRenderer(rendererName: string | null): boolean {
  if (rendererName === null) return true;
  return SOFTWARE_RENDERER_PATTERN.test(rendererName);
}

export function resolveGraphicsQuality(
  setting: GraphicsQualitySetting,
  rendererName: string | null,
): GraphicsQualityStatus {
  if (setting === 'high' || setting === 'low') {
    return { setting, level: setting, reason: 'player-choice' };
  }
  if (isSoftwareRenderer(rendererName)) {
    return { setting, level: 'low', reason: 'software-renderer' };
  }
  return { setting, level: 'high', reason: 'default' };
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** A `?graphics=high|low|auto` URL override wins over the stored choice (tests, support). */
export function loadGraphicsQualitySetting(
  storage: StorageLike | null = defaultStorage(),
  search: string = typeof location === 'undefined' ? '' : location.search,
): GraphicsQualitySetting {
  try {
    const override = new URLSearchParams(search).get('graphics');
    if (isGraphicsQualitySetting(override)) return override;
  } catch { /* malformed query: fall through */ }
  try {
    const stored = storage?.getItem(GRAPHICS_QUALITY_STORAGE_KEY);
    if (isGraphicsQualitySetting(stored)) return stored;
  } catch { /* storage blocked (private mode, sandboxed iframe) */ }
  return 'auto';
}

export function saveGraphicsQualitySetting(
  setting: GraphicsQualitySetting,
  storage: StorageLike | null = defaultStorage(),
): void {
  try {
    storage?.setItem(GRAPHICS_QUALITY_STORAGE_KEY, setting);
  } catch { /* best effort: the choice still applies to this session */ }
}

/**
 * Watches wall-clock frame rate during play and reports once when it has been
 * poor for long enough that a one-off hitch (loading, GC, a big battle starting)
 * is ruled out. Hidden tabs are ignored because browsers throttle rAF there.
 */
export class LowFrameRateWatch {
  static readonly WINDOW_MS = 2000;
  static readonly FPS_THRESHOLD = 20;
  static readonly POOR_WINDOWS_TO_TRIGGER = 3;
  static readonly GRACE_MS = 5000;

  private startedAt: number | null = null;
  private windowStart: number | null = null;
  private windowFrames = 0;
  private poorWindows = 0;
  private triggered = false;

  /** Clears the active measurement window without clearing a prior downgrade trigger. */
  reset(): void {
    this.windowStart = null;
    this.windowFrames = 0;
    this.poorWindows = 0;
  }

  /** Fully rearms the watch (e.g., when the player switches quality settings back to Auto). */
  rearm(): void {
    this.triggered = false;
    this.startedAt = null;
    this.reset();
  }

  /** Call once per rendered frame. Returns true exactly once, when sustained low FPS is detected. */
  sample(now: number, hidden = false): boolean {
    if (this.triggered) return false;
    if (!Number.isFinite(now)) return false;
    if (hidden) {
      this.reset();
      return false;
    }
    if (this.startedAt === null || now < this.startedAt) {
      this.startedAt = now;
      this.reset();
      return false;
    }
    if (now - this.startedAt < LowFrameRateWatch.GRACE_MS) return false;

    if (this.windowStart === null || now < this.windowStart) {
      if (this.windowStart !== null && now < this.windowStart) {
        this.poorWindows = 0;
      }
      this.windowStart = now;
      this.windowFrames = 0;
      return false;
    }
    this.windowFrames++;
    const elapsed = now - this.windowStart;
    if (elapsed < LowFrameRateWatch.WINDOW_MS) return false;

    const fps = (this.windowFrames * 1000) / elapsed;
    this.poorWindows = fps < LowFrameRateWatch.FPS_THRESHOLD ? this.poorWindows + 1 : 0;
    this.windowStart = now;
    this.windowFrames = 0;

    if (this.poorWindows >= LowFrameRateWatch.POOR_WINDOWS_TO_TRIGGER) {
      this.triggered = true;
      return true;
    }
    return false;
  }
}

type StatusListener = (status: GraphicsQualityStatus) => void;
const statusListeners = new Set<StatusListener>();
let lastStatus: GraphicsQualityStatus | null = null;

function sameGraphicsQualityStatus(
  a: GraphicsQualityStatus | null,
  b: GraphicsQualityStatus,
): boolean {
  return a !== null
    && a.setting === b.setting
    && a.level === b.level
    && a.reason === b.reason;
}

/** Scene → HUD channel. A device setting, so it bypasses GameStats/save state. */
export function publishGraphicsQualityStatus(status: GraphicsQualityStatus): void {
  if (sameGraphicsQualityStatus(lastStatus, status)) return;
  lastStatus = status;
  statusListeners.forEach((listener) => listener(status));
}

export function currentGraphicsQualityStatus(): GraphicsQualityStatus | null {
  return lastStatus;
}

export function subscribeGraphicsQualityStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  return () => { statusListeners.delete(listener); };
}

export const SET_GRAPHICS_QUALITY_EVENT = 'set-graphics-quality-ui';

/** One-line HUD explanation of what the game is actually rendering and why. */
export function describeGraphicsQuality(status: GraphicsQualityStatus): string {
  if (status.setting !== 'auto') return status.level === 'low' ? 'Low: effects off for speed' : 'High: full effects';
  switch (status.reason) {
    case 'software-renderer': return 'Auto → Low: no GPU acceleration detected';
    case 'low-frame-rate': return 'Auto → Low: lowered after sustained low FPS';
    default: return 'Auto → High';
  }
}
