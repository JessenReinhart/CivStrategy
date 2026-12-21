import Phaser from 'phaser';
import { Season } from '../../types';
import type { MainScene } from '../MainScene';
import type { GameContext } from '../runtime/GameContext';
import { normalizeGameContext } from '../runtime/normalizeGameContext';
import {
  computeTreeSwayPhaseIndex,
  computeTreeSwayRotation,
  resolveTreeSeasonalTint,
} from '../runtime/SeasonalFoliageModel';
import { toIsoElev } from '../utils/iso';

/** Tree logic entity with optional pooled visual (set by this system). */
type TreeEntity = Phaser.GameObjects.Image & {
  visual?: TreeVisual;
};

/** Pooled tree sprite with optional in-flight fade tween. */
type TreeVisual = Phaser.GameObjects.Image & {
  fadeTween?: Phaser.Tweens.Tween;
};

/** Unit/squad visual that can fade on cull. */
type Fadeable = Phaser.GameObjects.GameObject &
  Phaser.GameObjects.Components.Visible &
  Phaser.GameObjects.Components.Alpha &
  Phaser.GameObjects.Components.Transform & {
    fadeTween?: Phaser.Tweens.Tween;
    fadeState?: 'in' | 'out';
  };

type UnitEntity = Phaser.GameObjects.GameObject & {
  visual?: Fadeable;
};

type BuildingVisual = {
  x: number;
  y: number;
  visible: boolean;
  setVisible: (value: boolean) => unknown;
};

type BuildingEntity = Phaser.GameObjects.GameObject & {
  visual?: BuildingVisual;
};

const FADE_IN_MS = 280;
const FADE_OUT_MS = 180;
const SWAY_TABLE_SIZE = 256;
// Generous padding for tall keeps, roofs, banners, and shadows so buildings never pop at edges.
const BUILDING_CULL_PADDING = 260;
// Above this unit count, hard-toggle unit/squad visibility instead of spawning fade tween storms on pan.
const TWEEN_STORM_UNIT_THRESHOLD = 120;

export class CullingSystem {
  private readonly context: GameContext<MainScene>;
  private get scene(): MainScene {
    return this.context.scene;
  }
  private visibleTrees: Set<Phaser.GameObjects.GameObject> = new Set();
  // Subset of visibleTrees that are living canopy trees (excludes stumps, mines, rocks from 60Hz sway).
  private swayingTrees: Set<TreeEntity> = new Set();
  // Reusable scratch set for per-pass tree visibility (avoids Set allocation every camera pan).
  private treesInView: Set<Phaser.GameObjects.GameObject> = new Set();
  // Reusable scratch array for SpatialHash.queryInto() tree queries (avoids per-pass array allocation).
  private readonly treeQueryScratch: TreeEntity[] = [];
  // Static elevated isometric coordinates cached per tree entity across pan exit/re-entry cycles.
  private readonly treeIsoCache = new WeakMap<TreeEntity, { x: number; y: number }>();
  private cullTimer = 0;
  private lastScrollX = 0;
  private lastScrollY = 0;
  private lastZoom = 0;
  private lastAppliedSeason: Season | undefined;
  private destroyed = false;
  // R14: reusable view frustum / far cull / building cull bounds (no per-tick Rectangle allocation).
  private viewBounds = new Phaser.Geom.Rectangle();
  private farBounds = new Phaser.Geom.Rectangle();
  private buildingBounds = new Phaser.Geom.Rectangle();
  // R21: precomputed sway phase table (single lookup per visible tree per frame).
  private swayPhases = new Float32Array(SWAY_TABLE_SIZE);

  private readonly handleSceneShutdown = (): void => {
    this.destroy();
  };

  constructor(ctx: GameContext<MainScene> | MainScene) {
    this.context = normalizeGameContext(ctx);
    this.lastAppliedSeason = this.getActiveSeason();
    for (let i = 0; i < SWAY_TABLE_SIZE; i++) {
      this.swayPhases[i] = Math.sin(i * 0.0245436926) * 0.05;
    }
    this.scene.events?.once?.('shutdown', this.handleSceneShutdown);
  }

  private getActiveSeason(): Season | undefined {
    return this.context.state.getSnapshot().currentSeason ?? this.scene.currentSeason;
  }

  private resolveVisualTint(tree: TreeEntity, season: Season | undefined): number {
    return resolveTreeSeasonalTint({
      season,
      x: tree.x,
      y: tree.y,
      visualTexture: tree.getData('visualTexture') || 'tree',
      baseTint: tree.getData('visualTint'),
      isChopped: Boolean(tree.getData('isChopped')),
    });
  }

  private getTreeIsoPosition(tree: TreeEntity): { x: number; y: number } {
    let cached = this.treeIsoCache.get(tree);
    if (!cached) {
      const rawElev = this.scene.terrainSystem?.getHeightAt?.(tree.x, tree.y);
      const elev = typeof rawElev === 'number' && Number.isFinite(rawElev) ? rawElev : 0;
      cached = toIsoElev(tree.x, tree.y, elev);
      this.treeIsoCache.set(tree, cached);
    }
    return cached;
  }

  private trackSwayEligibility(tree: TreeEntity): void {
    const texture = tree.getData('visualTexture') || 'tree';
    if (texture === 'tree' && !tree.getData('isChopped')) {
      this.swayingTrees.add(tree);
    } else {
      this.swayingTrees.delete(tree);
    }
  }

  private refreshVisibleTreeTints(season: Season | undefined): void {
    for (const treeObj of this.visibleTrees) {
      const tree = treeObj as TreeEntity;
      const visual = tree.visual;
      if (!visual || !visual.active) continue;
      visual.setTint(this.resolveVisualTint(tree, season));
    }
  }

  update(time: number, delta: number) {
    if (this.destroyed) return;

    const activeSeason = this.getActiveSeason();
    const seasonChanged = activeSeason !== this.lastAppliedSeason;
    if (seasonChanged) {
      this.lastAppliedSeason = activeSeason;
      this.refreshVisibleTreeTints(activeSeason);
    }

    // Skip expensive culling in stress test mode (all units visible)
    if (this.scene.stressTestConfig) {
      // Only do tree animations
      this.animateTrees(time);
      return;
    }

    // R12: cull on camera movement (scroll/zoom) instead of only the 200ms timer.
    const cam = this.scene.cameras?.main;
    if (!cam) {
      this.animateTrees(time);
      return;
    }
    const camScrollValid =
      Number.isFinite(cam.scrollX) &&
      Number.isFinite(cam.scrollY) &&
      Number.isFinite(cam.zoom);
    const cameraMoved =
      camScrollValid && (
        Math.abs(cam.scrollX - this.lastScrollX) > 1 ||
        Math.abs(cam.scrollY - this.lastScrollY) > 1 ||
        Math.abs(cam.zoom - this.lastZoom) > 0.001
      );

    if (Number.isFinite(delta) && delta > 0) {
      this.cullTimer += delta;
    }
    if (cameraMoved || this.cullTimer > 200) {
      this.cullObjects();
      this.cullTimer = 0;
      if (camScrollValid) {
        this.lastScrollX = cam.scrollX;
        this.lastScrollY = cam.scrollY;
        this.lastZoom = cam.zoom;
      }
    }

    this.animateTrees(time);
  }

  private stopFade(visual: { fadeTween?: Phaser.Tweens.Tween }) {
    if (visual.fadeTween) {
      visual.fadeTween.stop();
      visual.fadeTween = undefined;
      this.scene.tweens.killTweensOf(visual);
    }
  }

  private fadeInTree(visual: TreeVisual) {
    this.stopFade(visual);
    visual.setAlpha(0);
    visual.setVisible(true);
    visual.setActive(true);
    visual.fadeTween = this.scene.tweens.add({
      targets: visual,
      alpha: 1,
      duration: FADE_IN_MS,
      ease: 'Sine.easeOut',
      onComplete: () => {
        visual.fadeTween = undefined;
      },
    });
  }

  private fadeOutAndRelease(tree: TreeEntity, visual: TreeVisual) {
    this.stopFade(visual);
    // R13: release the pooled visual immediately on leave; no fade-hold slot.
    if (tree.visual === visual) {
      tree.visual = undefined;
    }
    visual.fadeTween = undefined;
    visual.setVisible(false);
    visual.setActive(false);
    visual.setAlpha(1);
    visual.setRotation(0);
    this.scene.treeVisuals.killAndHide(visual);
  }

  private isFadeable(obj: unknown): obj is Fadeable {
    if (!obj || typeof obj !== 'object') return false;
    const v = obj as Partial<Fadeable>;
    return typeof v.setVisible === 'function'
      && typeof v.setAlpha === 'function'
      && typeof v.x === 'number'
      && Number.isFinite(v.x)
      && typeof v.y === 'number'
      && Number.isFinite(v.y);
  }

  private fadeToggle(obj: unknown, shouldShow: boolean, instant = false) {
    if (!this.isFadeable(obj)) return;
    const visual = obj;

    const fadeState = visual.fadeState;
    const fadingOut = fadeState === 'out';
    const fadingIn = fadeState === 'in';
    const currentlyShown = visual.visible && visual.alpha > 0.05 && !fadingOut;

    if (shouldShow === currentlyShown && !fadingOut && !fadingIn) {
      if (shouldShow && !visual.visible) visual.setVisible(true);
      return;
    }

    if (instant) {
      if (visual.fadeTween || fadeState) {
        this.stopFade(visual);
        visual.fadeState = undefined;
      }
      if (visual.alpha !== 1) visual.setAlpha(1);
      if (visual.visible !== shouldShow) visual.setVisible(shouldShow);
      return;
    }

    this.stopFade(visual);

    if (shouldShow) {
      visual.fadeState = 'in';
      if (!visual.visible || visual.alpha < 0.05) {
        visual.setAlpha(0);
        visual.setVisible(true);
      }
      visual.fadeTween = this.scene.tweens.add({
        targets: visual,
        alpha: 1,
        duration: FADE_IN_MS,
        ease: 'Sine.easeOut',
        onComplete: () => {
          visual.fadeTween = undefined;
          visual.fadeState = undefined;
        },
      });
    } else {
      visual.fadeState = 'out';
      visual.fadeTween = this.scene.tweens.add({
        targets: visual,
        alpha: 0,
        duration: FADE_OUT_MS,
        ease: 'Sine.easeIn',
        onComplete: () => {
          visual.fadeTween = undefined;
          visual.fadeState = undefined;
          visual.setVisible(false);
          visual.setAlpha(1);
        },
      });
    }
  }

  private cullObjects() {
    const cam = this.scene.cameras?.main;
    const view = cam?.worldView;
    if (
      !view ||
      !Number.isFinite(view.x) ||
      !Number.isFinite(view.y) ||
      !Number.isFinite(view.width) ||
      !Number.isFinite(view.height) ||
      !Number.isFinite(view.right) ||
      !Number.isFinite(view.bottom)
    ) {
      return;
    }
    const padding = 100;

    const isoTopLeftX = view.x - padding;
    const isoTopLeftY = view.y - padding;
    const isoBottomRightX = view.right + padding;
    const isoBottomRightY = view.bottom + padding;

    const halfLeftX = isoTopLeftX * 0.5;
    const halfRightX = isoBottomRightX * 0.5;
    const c1x = isoTopLeftY + halfLeftX;
    const c1y = isoTopLeftY - halfLeftX;
    const c2x = isoBottomRightY + halfRightX;
    const c2y = isoBottomRightY - halfRightX;
    const c3x = isoTopLeftY + halfRightX;
    const c3y = isoTopLeftY - halfRightX;
    const c4x = isoBottomRightY + halfLeftX;
    const c4y = isoBottomRightY - halfLeftX;

    this.viewBounds.setTo(
      view.x - padding,
      view.y - padding,
      view.width + padding * 2,
      view.height + padding * 2,
    );
    const cullBounds = this.viewBounds;

    const minX = Math.min(c1x, c2x, c3x, c4x);
    const maxX = Math.max(c1x, c2x, c3x, c4x);
    const minY = Math.min(c1y, c2y, c3y, c4y);
    const maxY = Math.max(c1y, c2y, c3y, c4y);

    const midX = (minX + maxX) * 0.5;
    const midY = (minY + maxY) * 0.5;
    const searchRadius = Math.max(maxX - minX, maxY - minY) * 0.5;

    const treeHash = this.scene.treeSpatialHash;
    const useScratch = typeof treeHash.queryInto === 'function';
    const candidates = useScratch
      ? treeHash.queryInto<TreeEntity>(midX, midY, searchRadius, this.treeQueryScratch)
      : (treeHash.query(midX, midY, searchRadius) as TreeEntity[]);
    const activeSeason = this.lastAppliedSeason;

    const treesInView = this.treesInView;
    treesInView.clear();
    for (let i = 0; i < candidates.length; i++) {
      const tree = candidates[i] as TreeEntity | undefined;
      if (!tree || !Number.isFinite(tree.x) || !Number.isFinite(tree.y)) continue;
      const isoX = tree.x - tree.y;
      const isoY = (tree.x + tree.y) * 0.5;
      if (cullBounds.contains(isoX, isoY)) {
        treesInView.add(tree);
      }
    }
    if (useScratch) {
      this.treeQueryScratch.length = 0;
    }

    // Exiting: release pooled visual immediately
    for (const treeObj of this.visibleTrees) {
      if (!treesInView.has(treeObj)) {
        const tree = treeObj as TreeEntity;
        if (tree.visual) {
          this.fadeOutAndRelease(tree, tree.visual);
        }
        this.visibleTrees.delete(treeObj);
        this.swayingTrees.delete(tree);
      }
    }

    // Entering: acquire + fade in
    for (const treeObj of treesInView) {
      if (this.visibleTrees.has(treeObj)) continue;

      const tree = treeObj as TreeEntity;

      // Re-entering while fade-out still running — reverse it
      if (tree.visual && tree.visual.active) {
        this.stopFade(tree.visual);
        tree.visual.setTint(this.resolveVisualTint(tree, activeSeason));
        this.fadeInTree(tree.visual);
        this.visibleTrees.add(treeObj);
        this.trackSwayEligibility(tree);
        continue;
      }

      let visual = this.scene.treeVisuals.getFirstDead(false) as TreeVisual | null;
      if (!visual) {
        visual = this.scene.treeVisuals.create(0, 0, 'tree') as TreeVisual;
        if (this.scene.uiCamera) this.scene.uiCamera.ignore(visual);
        if (this.scene.worldLayer) this.scene.worldLayer.add(visual);
      }

      const iso = this.getTreeIsoPosition(tree);
      visual.setPosition(iso.x, iso.y);
      visual.setDepth(iso.y);
      visual.setTexture(tree.getData('visualTexture') || 'tree');
      visual.setScale(tree.getData('visualScale') || 0.08);
      visual.setOrigin(0.5, tree.getData('visualOriginY') || 0.95);
      visual.setRotation(0);
      visual.setTint(this.resolveVisualTint(tree, activeSeason));

      tree.visual = visual;
      this.fadeInTree(visual);
      this.visibleTrees.add(treeObj);
      this.trackSwayEligibility(tree);
    }

    // Buildings: viewport frustum culling with generous padding for tall roofs and shadows.
    // Only toggles `visible` (preserving construction alpha / damage visuals).
    const buildingGroup = this.scene.buildings;
    if (buildingGroup && typeof buildingGroup.getChildren === 'function') {
      this.buildingBounds.setTo(
        view.x - BUILDING_CULL_PADDING,
        view.y - BUILDING_CULL_PADDING,
        view.width + BUILDING_CULL_PADDING * 2,
        view.height + BUILDING_CULL_PADDING * 2,
      );
      const buildingBounds = this.buildingBounds;
      const buildings = buildingGroup.getChildren();
      for (let i = 0; i < buildings.length; i++) {
        const visual = (buildings[i] as BuildingEntity | undefined)?.visual;
        if (
          !visual ||
          typeof visual.setVisible !== 'function' ||
          typeof visual.x !== 'number' ||
          !Number.isFinite(visual.x) ||
          typeof visual.y !== 'number' ||
          !Number.isFinite(visual.y)
        ) {
          continue;
        }
        const inView = buildingBounds.contains(visual.x, visual.y);
        if (visual.visible !== inView) {
          visual.setVisible(inView);
        }
      }
    }

    // Units / squads: fade for small armies; instant toggle above TWEEN_STORM_UNIT_THRESHOLD
    // to eliminate tween storms and O(T) killTweensOf scans when panning over large battles.
    const farPad = 800; // extra padding for "definitely out" check
    this.farBounds.setTo(
      view.x - farPad, view.y - farPad,
      view.width + farPad * 2, view.height + farPad * 2
    );
    const farBounds = this.farBounds;
    const units = this.scene.units.getChildren();
    const instantUnitCull = units.length > TWEEN_STORM_UNIT_THRESHOLD;
    for (let i = 0; i < units.length; i++) {
      const uObj = units[i];
      const unit = uObj as UnitEntity;
      const rawSquad = uObj.getData('squadContainer');
      const squad = this.isFadeable(rawSquad) ? rawSquad : null;
      const visual = this.isFadeable(unit.visual) ? unit.visual : null;

      // Skip if both are already hidden and finite position is far from viewport
      if (!(squad && squad.visible) && !(visual && visual.visible)) {
        const ux = uObj.getData('isoX') ?? (uObj as unknown as Phaser.GameObjects.Components.Transform).x;
        const uy = uObj.getData('isoY') ?? (uObj as unknown as Phaser.GameObjects.Components.Transform).y;
        if (
          typeof ux === 'number'
          && Number.isFinite(ux)
          && typeof uy === 'number'
          && Number.isFinite(uy)
          && !farBounds.contains(ux, uy)
        ) {
          continue;
        }
      }

      if (visual) {
        this.fadeToggle(visual, cullBounds.contains(visual.x, visual.y), instantUnitCull);
      }
      if (squad) {
        this.fadeToggle(squad, cullBounds.contains(squad.x, squad.y), instantUnitCull);
      }
    }
  }

  private animateTrees(time: number) {
    if (this.swayingTrees.size === 0 || !Number.isFinite(time)) return;

    const rawWind = this.scene.atmosphericSystem?.getSeasonalWindMultiplier?.();
    const windMult =
      typeof rawWind === 'number' && Number.isFinite(rawWind) && rawWind >= 0 ? rawWind : 1;
    const base = Math.sin(time * 0.0005);
    const gust = Math.sin(time * 0.002 * windMult) * (0.3 * windMult);
    const frameSway = (base + gust) * 0.05 * (0.7 + 0.3 * windMult);

    for (const tree of this.swayingTrees) {
      if (tree.getData('isChopped')) {
        this.swayingTrees.delete(tree);
        continue;
      }
      const visual = tree.visual;
      if (visual && visual.visible) {
        const idx = computeTreeSwayPhaseIndex(tree.x, tree.y, time, windMult, SWAY_TABLE_SIZE);
        visual.setRotation(computeTreeSwayRotation(frameSway, this.swayPhases[idx], windMult));
      }
    }
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.scene.events?.off?.('shutdown', this.handleSceneShutdown);
    for (const treeObj of this.visibleTrees) {
      const tree = treeObj as TreeEntity;
      if (tree.visual) {
        this.stopFade(tree.visual);
      }
    }
    this.visibleTrees.clear();
    this.swayingTrees.clear();
    this.treesInView.clear();
    this.treeQueryScratch.length = 0;
  }
}
