import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NotificationFeed } from './NotificationFeed';
import { dismissAllNotifications } from '../game/runtime/NotificationFeedModel';

describe('NotificationFeed', () => {
  it('renders nothing when there are no notifications', () => {
    const html = renderToStaticMarkup(<NotificationFeed notifications={[]} />);
    expect(html).toBe('');
  });

  it('renders Living City event categories and clickable focus buttons only for located notifications', () => {
    const now = Date.now();
    const html = renderToStaticMarkup(
      <NotificationFeed
        notifications={[
          {
            id: 101,
            text: 'New district formed: Market Quarter',
            severity: 'info',
            timestamp: now,
            duration: 4500,
            x: 640,
            y: 820,
          },
          {
            id: 102,
            text: 'Supply route to River Outpost raided!',
            severity: 'warning',
            timestamp: now,
            duration: 4500,
            x: 1600,
            y: 1600,
          },
          {
            id: 103,
            text: 'New settlement founded: East Border Fort',
            severity: 'info',
            timestamp: now,
            duration: 4500,
            x: 1500,
            y: 400,
          },
          {
            id: 104,
            text: 'Winter has arrived — farms lie fallow and hearths burn brighter.',
            severity: 'info',
            timestamp: now,
            duration: 4000,
          },
        ]}
      />,
    );

    expect(html).toContain('data-category="district"');
    expect(html).toContain('data-category="logistics"');
    expect(html).toContain('data-category="realm"');
    expect(html).toContain('data-category="season"');
    expect(html).toContain('data-located="true"');
    expect(html).toContain('data-located="false"');
    expect(html).toContain('aria-label="Jump camera to event: New district formed: Market Quarter"');
    expect(html).toContain('aria-label="Jump camera to event: Supply route to River Outpost raided!"');
    expect(html).toContain('aria-label="Jump camera to event: New settlement founded: East Border Fort"');
    expect(html).not.toContain('aria-label="Jump camera to event: Winter has arrived');
    expect(html).toContain('aria-label="Dismiss notification: Supply route to River Outpost raided!"');
  });

  it('shows Clear all button only when 2+ notifications are visible and a dismiss/clear handler is provided', () => {
    const now = Date.now();
    const singleHtml = renderToStaticMarkup(
      <NotificationFeed
        notifications={[
          { id: 1, text: 'Single event', severity: 'info', timestamp: now, duration: 4000 },
        ]}
        onDismiss={() => undefined}
      />,
    );
    expect(singleHtml).not.toContain('Clear all');

    const multiWithoutHandlerHtml = renderToStaticMarkup(
      <NotificationFeed
        notifications={[
          { id: 1, text: 'First event', severity: 'info', timestamp: now, duration: 4000 },
          { id: 2, text: 'Second event', severity: 'info', timestamp: now, duration: 4000 },
        ]}
      />,
    );
    expect(multiWithoutHandlerHtml).not.toContain('Clear all');

    const multiWithHandlerHtml = renderToStaticMarkup(
      <NotificationFeed
        notifications={[
          { id: 1, text: 'First event', severity: 'info', timestamp: now, duration: 4000 },
          { id: 2, text: 'Second event', severity: 'info', timestamp: now, duration: 4000 },
        ]}
        onDismiss={() => undefined}
      />,
    );
    expect(multiWithHandlerHtml).toContain('aria-label="Clear all notifications"');
    expect(multiWithHandlerHtml).toContain('Clear all');
    expect(NotificationFeed.displayName).toBe('NotificationFeed');
  });

  it('exposes a polite live region for new alerts and machine-readable event times', () => {
    const timestamp = Date.UTC(2026, 11, 25, 12, 0, 0);
    const html = renderToStaticMarkup(
      <NotificationFeed
        notifications={[
          { id: 1, text: 'River Outpost is under attack!', severity: 'danger', timestamp, duration: 4000 },
        ]}
      />,
    );

    expect(html).toContain('role="region"');
    expect(html).toContain('data-testid="notification-live-region"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-atomic="true"');
    expect(html).toContain('dateTime="2026-12-25T12:00:00.000Z"');
  });

  it('dismisses every notification even when each dismiss mutates the shared feed array', () => {
    const liveNotifications = [1, 2, 3, 4].map((id) => ({
      id,
      text: `Event ${id}`,
      severity: 'info' as const,
      timestamp: Date.now(),
      duration: 4000,
    }));
    const dismissedIds: number[] = [];
    const onDismiss = (id: number) => {
      dismissedIds.push(id);
      const index = liveNotifications.findIndex((notification) => notification.id === id);
      if (index !== -1) liveNotifications.splice(index, 1);
    };

    dismissAllNotifications(liveNotifications, onDismiss);

    expect(dismissedIds).toEqual([1, 2, 3, 4]);
    expect(liveNotifications).toEqual([]);
  });
});
