export type NotificationCategoryId =
  | 'diplomacy'
  | 'research'
  | 'logistics'
  | 'district'
  | 'realm'
  | 'military'
  | 'season'
  | 'population'
  | 'construction'
  | 'economy'
  | 'event';

export interface NotificationLocation {
  readonly x: number;
  readonly y: number;
}

export interface NotificationLike {
  readonly id?: number;
  readonly text: string;
  readonly severity?: 'info' | 'warning' | 'danger' | 'success';
  readonly personality?: string;
  readonly senderName?: string;
  readonly x?: number;
  readonly y?: number;
}

export interface NotificationCategoryDescriptor {
  readonly id: NotificationCategoryId;
  readonly label: string;
}

/**
 * Dismisses each notification once. Snapshot IDs first: the live feed array is
 * mutated in place by FeedbackSystem.dismissNotification, so iterating it while
 * dismissing would skip entries and leave about half of them on screen.
 */
export function dismissAllNotifications(
  notifications: readonly Pick<NotificationLike, 'id'>[],
  onDismiss: (id: number) => void,
): void {
  const ids: number[] = [];
  for (let i = 0; i < notifications.length; i++) {
    const id = notifications[i].id;
    if (typeof id === 'number') ids.push(id);
  }
  for (let i = 0; i < ids.length; i++) {
    onDismiss(ids[i]);
  }
}

/**
 * Returns a sanitized world-space location when both coordinates are finite numbers,
 * or undefined otherwise.
 */
export function normalizeNotificationLocation(
  x?: number,
  y?: number,
): NotificationLocation | undefined {
  if (typeof x !== 'number' || typeof y !== 'number') return undefined;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  return { x, y };
}

/**
 * True when a notification carries finite world coordinates that the camera can jump to.
 */
export function hasNotificationLocation(
  notification: Pick<NotificationLike, 'x' | 'y'> | null | undefined,
): notification is NotificationLocation {
  return normalizeNotificationLocation(notification?.x, notification?.y) !== undefined;
}

/**
 * Classifies a HUD notification into a semantic category, including Living City
 * domains (Logistics, District, Realm, Season) alongside core RTS categories.
 */
export function classifyNotificationCategory(
  notification: NotificationLike,
): NotificationCategoryDescriptor {
  if (notification.personality || notification.senderName) {
    return { id: 'diplomacy', label: notification.senderName ?? 'Diplomacy' };
  }

  const text = notification.text.toLowerCase();

  if (text.includes('research') || text.includes('technology') || text.includes('tech ')) {
    return { id: 'research', label: 'Research' };
  }
  if (text.includes('treaty') || text.includes('peace') || text.includes('diplom')) {
    return { id: 'diplomacy', label: 'Diplomacy' };
  }
  if (
    text.includes('convoy')
    || text.includes('supply route')
    || text.includes('supply chain')
    || text.includes('caravan')
    || text.includes('dirt road')
    || text.includes('cobblestone avenue')
    || text.includes('paved avenue')
    || text.includes('road network')
  ) {
    return { id: 'logistics', label: 'Logistics' };
  }
  if (
    text.includes('district formed')
    || text.includes('is thriving')
    || text.includes('paved plaza')
    || text.includes('district')
  ) {
    return { id: 'district', label: 'District' };
  }
  if (text.includes('settlement founded') || text.includes('dominance')) {
    return { id: 'realm', label: 'Realm' };
  }
  if (
    text.includes('enemy')
    || text.includes('attack')
    || text.includes('destroyed')
    || text.includes('lost')
    || text.includes('raider')
  ) {
    return { id: 'military', label: 'Military' };
  }
  if (
    text.includes('spring')
    || text.includes('summer')
    || text.includes('autumn')
    || text.includes('winter')
    || text.includes('season')
  ) {
    return { id: 'season', label: 'Season' };
  }
  if (
    text.includes('villager')
    || text.includes('population')
    || text.includes('happiness')
    || text.includes('peasant')
    || text.includes('hearth')
    || text.includes('migration')
  ) {
    return { id: 'population', label: 'Population' };
  }
  if (
    text.includes('built')
    || text.includes('building')
    || text.includes('construction')
    || text.includes('repaired')
    || text.includes('damaged')
  ) {
    return { id: 'construction', label: 'Construction' };
  }
  if (
    text.includes('food')
    || text.includes('wood')
    || text.includes('gold')
    || text.includes('resource')
    || text.includes('tax')
    || text.includes('depleted')
  ) {
    return { id: 'economy', label: 'Economy' };
  }

  return { id: 'event', label: 'Event' };
}

/**
 * Accessible label for clickable located notification cards.
 */
export function buildNotificationJumpLabel(notification: Pick<NotificationLike, 'text'>): string {
  const cleanText = notification.text.trim();
  return cleanText.length > 0 ? `Jump camera to event: ${cleanText}` : 'Jump camera to event location';
}

/**
 * Spoken text for a new HUD notification: severity word, category, and event text.
 */
export function buildNotificationAnnouncement(notification: NotificationLike): string {
  const classified = classifyNotificationCategory(notification);
  const cleanText = notification.text.trim();
  const body = cleanText.length > 0 ? cleanText : 'New event';
  const prefix = notification.severity === 'danger' ? 'Critical' : 'New';
  return `${prefix} ${classified.label}: ${body}`;
}

/**
 * Machine-readable timestamp for the `<time>` element, or undefined for invalid values.
 */
export function formatNotificationTimestamp(timestamp: number): string | undefined {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return undefined;
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * Picks the oldest notification that has not been announced yet, or null.
 * Notification ids increase over time, so an id above `lastAnnouncedId` is new.
 * A null baseline (feed mounted empty) announces the first event that arrives.
 * Dismissing newer cards never makes an older notification look new again.
 */
export function pickNotificationToAnnounce<T extends NotificationLike>(
  notifications: readonly T[],
  lastAnnouncedId: number | null,
): T | null {
  for (let i = 0; i < notifications.length; i++) {
    const id = notifications[i].id;
    if (typeof id !== 'number') continue;
    if (lastAnnouncedId === null || id > lastAnnouncedId) return notifications[i];
  }
  return null;
}
