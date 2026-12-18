import {
  GRAPHICS_QUALITY_PROFILES,
  LowFrameRateWatch,
  isGraphicsQualitySetting,
  publishGraphicsQualityStatus,
  resolveGraphicsQuality,
  saveGraphicsQualitySetting,
  type GraphicsQualitySetting,
  type GraphicsQualityStatus,
} from './graphicsQuality';

export interface GraphicsQualityTarget {
  setPostFXEnabled(enabled: boolean): void;
  setWaterSurfaceEnabled(enabled: boolean): void;
  notify(text: string): void;
}

/**
 * Applies the player's graphics setting to the live scene and runs the `auto`
 * low-frame-rate step-down. Owns no Phaser objects; the scene supplies the
 * render toggles so this stays testable without a WebGL context.
 */
export class GraphicsQualityController {
  private status: GraphicsQualityStatus;
  private readonly watch = new LowFrameRateWatch();

  constructor(
    private readonly target: GraphicsQualityTarget,
    private readonly rendererName: string | null,
    setting: GraphicsQualitySetting,
  ) {
    this.status = resolveGraphicsQuality(setting, rendererName);
    this.apply();
  }

  getStatus(): GraphicsQualityStatus {
    return this.status;
  }

  getRendererName(): string | null {
    return this.rendererName;
  }

  /** Player picked a setting in the HUD; persisted for future sessions. */
  setSetting(setting: GraphicsQualitySetting): void {
    if (!isGraphicsQualitySetting(setting)) return;
    saveGraphicsQualitySetting(setting);
    const nextStatus = resolveGraphicsQuality(setting, this.rendererName);
    this.watch.rearm();
    const unchanged = this.status.setting === nextStatus.setting
      && this.status.level === nextStatus.level
      && this.status.reason === nextStatus.reason;
    this.status = nextStatus;
    if (!unchanged) {
      this.apply();
    }
  }

  /** Per rendered frame (wall clock, not game time — game time is what collapses). */
  update(now: number, hidden: boolean): void {
    if (this.status.setting !== 'auto' || this.status.level === 'low') return;
    if (!this.watch.sample(now, hidden)) return;
    this.status = { setting: 'auto', level: 'low', reason: 'low-frame-rate' };
    this.apply();
    this.target.notify('Graphics lowered to keep the game smooth (Menu → Graphics)');
  }

  private apply(): void {
    const profile = GRAPHICS_QUALITY_PROFILES[this.status.level];
    this.target.setPostFXEnabled(profile.postFX);
    this.target.setWaterSurfaceEnabled(profile.waterSurface);
    publishGraphicsQualityStatus(this.status);
  }
}

/** Unmasked WebGL renderer string, or null when Phaser is on the Canvas renderer. */
export function detectRendererName(renderer: unknown): string | null {
  const gl = (renderer as { gl?: WebGLRenderingContext } | null)?.gl;
  if (!gl || typeof gl.getParameter !== 'function') return null;
  try {
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    return typeof name === 'string' ? name : '';
  } catch {
    return '';
  }
}
