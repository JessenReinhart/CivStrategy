import React, { useState, useEffect, useCallback } from 'react';
import Phaser from 'phaser';
import { Activity, Building2, LogOut, MapPin, Shield, Target, Zap, Users, Gauge } from 'lucide-react';
import type { CityStressTelemetrySnapshot } from '../game/runtime/CityStressScenarioModel';
import {
  FLOW_FIELD_SELECTION_THRESHOLD,
  areCityStressTelemetryEqual,
  extractSelectedUnitCount,
  normalizeStressOverlayFps,
  resolveFpsBadgeTone,
} from '../utils/stressTestOverlayHelpers';

interface StressTestOverlayProps {
  unitCount: number;
  onQuit: () => void;
  gameInstance: Phaser.Game | null;
  cityMode?: boolean;
  enableEnemies?: boolean;
  initialCityTelemetry?: CityStressTelemetrySnapshot | null;
}

interface MainSceneTelemetryHost {
  getCityStressTelemetry?: () => CityStressTelemetrySnapshot;
}

const FPS_TONE_CLASS = {
  good: 'text-emerald-400',
  warn: 'text-yellow-400',
  low: 'text-red-400',
} as const;

const StressTestOverlayComponent: React.FC<StressTestOverlayProps> = ({
  unitCount,
  onQuit,
  gameInstance,
  cityMode = false,
  enableEnemies = false,
  initialCityTelemetry = null,
}) => {
  const [fps, setFps] = useState(0);
  const [selectedCount, setSelectedCount] = useState(0);
  const [polledCityTelemetry, setPolledCityTelemetry] = useState<CityStressTelemetrySnapshot | null>(null);

  useEffect(() => {
    if (!gameInstance) return;

    const poll = () => {
      const nextFps = normalizeStressOverlayFps(gameInstance.loop?.actualFps);
      setFps((prev) => (prev === nextFps ? prev : nextFps));
      if (cityMode) {
        const scene = gameInstance.scene?.getScene?.('MainScene') as MainSceneTelemetryHost | null;
        const snapshot = scene?.getCityStressTelemetry?.();
        if (snapshot) {
          setPolledCityTelemetry((prev) =>
            areCityStressTelemetryEqual(prev, snapshot) ? prev : snapshot,
          );
        }
      }
    };

    poll();
    const interval = setInterval(poll, 500);

    const selectionHandler = (data: unknown) => {
      const nextCount = extractSelectedUnitCount(data);
      setSelectedCount((prev) => (prev === nextCount ? prev : nextCount));
    };

    gameInstance.events?.on?.('selection-changed', selectionHandler);

    return () => {
      clearInterval(interval);
      gameInstance.events?.off?.('selection-changed', selectionHandler);
    };
  }, [gameInstance, cityMode]);

  const handleCenterCamera = useCallback(() => {
    window.dispatchEvent(new CustomEvent('center-camera-ui'));
  }, []);

  const cityTelemetry = polledCityTelemetry ?? initialCityTelemetry;
  const activeSelectedCount = gameInstance ? selectedCount : 0;
  const usingFlowField = activeSelectedCount >= FLOW_FIELD_SELECTION_THRESHOLD;
  const isSiegeCity = cityMode && (enableEnemies || cityTelemetry?.enableEnemies === true);
  const fpsToneClass = FPS_TONE_CLASS[resolveFpsBadgeTone(fps)];
  const panickingCivilians = cityTelemetry?.panickingCivilians ?? 0;
  const shelteredCivilians = cityTelemetry?.shelteredCivilians ?? 0;

  return (
    <div className="absolute inset-0 pointer-events-none flex flex-col justify-between p-6 overflow-hidden">
      {/* Top Bar */}
      <div className="absolute top-6 left-1/2 -translate-x-1/2 flex items-center gap-1 pointer-events-auto">
        <div
          data-testid="stress-telemetry-bar"
          className="flex items-center gap-5 px-7 py-3 bg-black/65 backdrop-blur-xl rounded-full border border-white/10 shadow-2xl text-stone-100"
        >
          <div className="flex items-center gap-2">
            <Activity size={16} className={isSiegeCity ? 'text-red-400' : 'text-amber-400'} />
            <span className="text-xs font-bold uppercase tracking-wider">
              {cityMode ? (isSiegeCity ? 'City Siege Stress' : 'Living City Stress') : 'Stress Test'}
            </span>
          </div>

          {cityMode ? (
            <>
              <div className="w-px h-6 bg-white/10" />
              <div className="flex items-center gap-1.5" title="Settlement buildings">
                <Building2 size={15} className="text-amber-300" />
                <span className="font-mono font-bold">{cityTelemetry?.buildings ?? 0}</span>
                <span className="text-[10px] text-stone-400">bldgs</span>
              </div>
              <div className="w-px h-6 bg-white/10" />
              <div className="flex items-center gap-1.5" title="Statistical population / pooled ambient citizens">
                <Users size={15} className="text-sky-400" />
                <span className="font-mono font-bold">
                  {cityTelemetry?.population ?? 0}
                  <span className="text-stone-400 font-normal">/{cityTelemetry?.ambientCitizens ?? 0}</span>
                </span>
                <span className="text-[10px] text-stone-400">pop/amb</span>
              </div>
              <div className="w-px h-6 bg-white/10" />
              <div className="flex items-center gap-1.5" title="Emergent districts, contextual props, and active supply carts">
                <MapPin size={15} className="text-emerald-400" />
                <span className="font-mono font-bold">{cityTelemetry?.districts ?? 0}</span>
                <span className="text-[10px] text-stone-400">
                  dist · {cityTelemetry?.props ?? 0} props · {cityTelemetry?.activeCarts ?? 0} carts
                </span>
              </div>
              {isSiegeCity && (
                <>
                  <div className="w-px h-6 bg-white/10" />
                  <div className="flex items-center gap-1.5" title="Active siege combat units, panicking civilians, and sheltered civilians">
                    <Shield size={15} className="text-red-400" />
                    <span className="font-mono font-bold">{cityTelemetry?.combatUnits ?? unitCount}</span>
                    <span className="text-[10px] text-stone-400">
                      combat
                      {panickingCivilians > 0 ? ` · ${panickingCivilians} fleeing` : ''}
                      {shelteredCivilians > 0 ? ` · ${shelteredCivilians} sheltered` : ''}
                    </span>
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              <div className="w-px h-6 bg-white/10" />
              <div className="flex items-center gap-2">
                <Users size={16} className="text-blue-400" />
                <span className="font-mono font-bold">{unitCount}</span>
                <span className="text-[10px] text-stone-400">
                  units{activeSelectedCount > 0 ? ` · ${activeSelectedCount} sel` : ''}
                </span>
              </div>
            </>
          )}

          <div className="w-px h-6 bg-white/10" />
          <div className="flex items-center gap-2">
            <Gauge size={16} className={fpsToneClass} />
            <span className="font-mono font-bold">{fps}</span>
            <span className="text-[10px] text-stone-400">FPS</span>
          </div>

          {!cityMode && (
            <>
              <div className="w-px h-6 bg-white/10" />
              <div className="flex items-center gap-2">
                <Zap size={16} className={usingFlowField ? 'text-amber-400' : 'text-stone-500'} />
                <span className={`text-[10px] font-bold uppercase tracking-wider ${usingFlowField ? 'text-amber-400' : 'text-stone-500'}`}>
                  {usingFlowField ? 'Flow Field Active' : 'Individual Paths'}
                </span>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Top Right Controls */}
      <div className="absolute top-6 right-6 flex flex-col items-end gap-3 pointer-events-auto">
        <div className="flex items-center gap-2 p-2 bg-black/60 backdrop-blur-xl rounded-2xl border border-white/10 shadow-xl">
          <button
            type="button"
            onClick={handleCenterCamera}
            className="p-2 rounded-xl transition-all duration-300 text-stone-400 hover:text-white hover:bg-white/5"
            title="Center Camera"
            aria-label="Center Camera"
          >
            <Target size={20} />
          </button>
          <div className="w-px h-6 bg-white/10 mx-1" />
          <button
            type="button"
            onClick={onQuit}
            className="p-2 rounded-xl transition-all duration-300 text-stone-400 hover:text-red-400 hover:bg-white/5"
            title="Quit to Menu"
            aria-label="Quit to Menu"
          >
            <LogOut size={20} />
          </button>
        </div>
      </div>

      {/* Bottom Center Instructions */}
      <div className="absolute bottom-6 left-1/2 -translate-x-1/2 pointer-events-auto">
        <div className="bg-black/60 backdrop-blur-xl border border-white/10 rounded-2xl px-6 py-3 shadow-2xl">
          <div className="flex items-center gap-4 text-xs text-stone-300">
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
              {cityMode ? 'Scroll to test LOD zoom tiers (street → strategic)' : 'Left-click drag to select units'}
            </span>
            <span className="w-px h-4 bg-white/10" />
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              {cityMode
                ? (isSiegeCity ? 'Combined city + siege combat active — watch civilian panic & districts' : 'Watch emergent roads, carts, props & pooled ambient crowds')
                : 'Right-click to command move (flow field kicks in at 12+)'}
            </span>
            <span className="w-px h-4 bg-white/10" />
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-blue-400" />
              Press <kbd className="px-1.5 py-0.5 bg-white/10 rounded text-[10px] font-mono">F3</kbd> for debug stats
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};

export const StressTestOverlay = React.memo(StressTestOverlayComponent);
StressTestOverlay.displayName = 'StressTestOverlay';
