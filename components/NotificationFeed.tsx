import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Circle,
  Crown,
  Hammer,
  Handshake,
  Landmark,
  MapPin,
  Route,
  Sun,
  Sword,
  User,
  Wheat,
  X,
} from 'lucide-react';
import type { GameStats } from '../types';
import {
  buildNotificationAnnouncement,
  buildNotificationJumpLabel,
  classifyNotificationCategory,
  dismissAllNotifications,
  formatNotificationTimestamp,
  hasNotificationLocation,
  pickNotificationToAnnounce,
  type NotificationCategoryId,
} from '../game/runtime/NotificationFeedModel';

export type GameNotification = GameStats['notifications'][number];

interface NotificationFeedProps {
  notifications: readonly GameNotification[];
  onDismiss?: (id: number) => void;
  onClearAll?: () => void;
  onFocus?: (id: number) => void;
}

const CATEGORY_ICONS: Record<NotificationCategoryId, React.ReactNode> = {
  diplomacy: <Handshake size={19} strokeWidth={1.7} />,
  research: <BookOpen size={19} strokeWidth={1.7} />,
  logistics: <Route size={19} strokeWidth={1.7} />,
  district: <Landmark size={19} strokeWidth={1.7} />,
  realm: <Crown size={19} strokeWidth={1.7} />,
  military: <Sword size={19} strokeWidth={1.7} />,
  season: <Sun size={19} strokeWidth={1.7} />,
  population: <User size={19} strokeWidth={1.7} />,
  construction: <Hammer size={19} strokeWidth={1.7} />,
  economy: <Wheat size={19} strokeWidth={1.7} />,
  event: <Circle size={18} strokeWidth={1.7} />,
};

function formatNotificationAge(timestamp: number): string {
  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (elapsedSeconds < 5) return 'now';
  if (elapsedSeconds < 60) return `${elapsedSeconds}s ago`;
  const minutes = Math.floor(elapsedSeconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ago`;
}

// Note: FeedbackSystem.getNotifications() mutates its backing array in place to avoid 60Hz GC
// churn, so NotificationFeed intentionally avoids reference-equality memoization on `notifications`.
export const NotificationFeed: React.FC<NotificationFeedProps> = ({
  notifications,
  onDismiss,
  onClearAll,
  onFocus,
}) => {
  const list = notifications ?? [];
  const newestNotification = list.length > 0 ? list[list.length - 1] : undefined;
  const newestId = typeof newestNotification?.id === 'number' ? newestNotification.id : null;
  const [announcement, setAnnouncement] = useState('');
  const baselineSetRef = useRef(false);
  const lastAnnouncedIdRef = useRef<number | null>(null);

  // Announce arrivals to screen readers. The first render only records what is already on
  // screen, so loaded saves and remounts do not read old events as new. Age ticks do not
  // change `newestId`, so only new notifications re-run this effect.
  useEffect(() => {
    if (!baselineSetRef.current) {
      baselineSetRef.current = true;
      lastAnnouncedIdRef.current = newestId;
      return;
    }
    const next = pickNotificationToAnnounce(notifications ?? [], lastAnnouncedIdRef.current);
    if (!next || typeof next.id !== 'number') return;
    lastAnnouncedIdRef.current = Math.max(lastAnnouncedIdRef.current ?? next.id, next.id);
    setAnnouncement(buildNotificationAnnouncement(next));
  }, [newestId, notifications]);

  if (list.length === 0) return null;

  const visibleNotifications = list.slice(-5).reverse();
  const canClearAll = visibleNotifications.length >= 2 && Boolean(onClearAll || onDismiss);
  const handleClearAll = () => {
    if (onClearAll) {
      onClearAll();
      return;
    }
    if (!onDismiss) return;
    dismissAllNotifications(list, onDismiss);
  };

  return (
    <div
      className="hud-notification-stack absolute top-16 xl:top-24 right-5 z-20 flex max-h-[calc(100vh-12rem)] w-[min(29rem,calc(100vw-2.5rem))] flex-col gap-2 overflow-y-auto pointer-events-auto"
      role="region"
      aria-label="Recent events"
    >
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="notification-live-region"
        className="sr-only"
      >
        {announcement}
      </div>
      <div className="flex items-center justify-between gap-2 px-4 pb-0.5 text-[10px] font-semibold uppercase tracking-[0.24em] text-stone-500">
        <span>Recent events</span>
        {canClearAll && (
          <button
            type="button"
            onClick={handleClearAll}
            aria-label="Clear all notifications"
            className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-stone-400 transition-colors hover:bg-white/[0.06] hover:text-stone-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/25"
          >
            Clear all
          </button>
        )}
      </div>
      {visibleNotifications.map((notification, index) => {
        const classified = classifyNotificationCategory(notification);
        const isTaunt = !!notification.personality;
        const icon = (notification.personality || notification.senderName)
          ? <Sword size={19} strokeWidth={1.7} />
          : CATEGORY_ICONS[classified.id];
        const isLocated = hasNotificationLocation(notification);

        const body = (
          <>
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-white/[0.06] bg-black/25 text-stone-300">
              {icon}
            </div>

            <div className="min-w-0 flex-1">
              <div className="mb-1 flex items-center gap-2">
                <span className="truncate text-[10px] font-semibold uppercase tracking-[0.2em] text-stone-500">
                  {classified.label}
                </span>
                {notification.severity === 'danger' && (
                  <span className="text-[10px] font-medium uppercase tracking-[0.16em] text-stone-600">
                    Critical
                  </span>
                )}
                {isLocated && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] font-medium uppercase tracking-[0.14em] text-amber-300/80 transition-colors group-hover:text-amber-200">
                    <MapPin size={10} strokeWidth={2} />
                    Focus
                  </span>
                )}
              </div>
              <div className={`text-[14px] font-medium leading-snug text-stone-100 ${isTaunt ? 'italic' : ''}`}>
                {notification.text}
              </div>
            </div>
          </>
        );

        return (
          <article
            key={notification.id}
            className={`hud-notification-card group flex min-h-[72px] items-center gap-3 px-4 py-3 text-stone-100 ${index >= 3 ? 'hidden xl:flex' : ''}`}
            style={{ opacity: Math.max(0.48, 1 - index * 0.12) }}
            data-severity={notification.severity}
            data-category={classified.id}
            data-located={isLocated ? 'true' : 'false'}
          >
            {isLocated ? (
              <button
                type="button"
                onClick={() => onFocus?.(notification.id)}
                aria-label={buildNotificationJumpLabel(notification)}
                title="Click to focus camera on this event"
                className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left transition-colors hover:text-amber-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-300/50"
              >
                {body}
              </button>
            ) : (
              <div className="flex min-w-0 flex-1 items-center gap-3">
                {body}
              </div>
            )}

            <div className="flex shrink-0 self-start items-center gap-1.5 pt-0.5">
              <time
                dateTime={formatNotificationTimestamp(notification.timestamp)}
                className="whitespace-nowrap text-[10px] tabular-nums text-stone-500"
              >
                {formatNotificationAge(notification.timestamp)}
              </time>
              <button
                type="button"
                onClick={() => onDismiss?.(notification.id)}
                className="flex h-7 w-7 items-center justify-center rounded-md text-stone-600 opacity-0 transition-[opacity,color,background-color] group-hover:opacity-100 hover:bg-white/[0.05] hover:text-stone-300 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/20"
                aria-label={`Dismiss notification: ${notification.text}`}
              >
                <X size={14} strokeWidth={1.6} />
              </button>
            </div>
          </article>
        );
      })}
    </div>
  );
};

NotificationFeed.displayName = 'NotificationFeed';
