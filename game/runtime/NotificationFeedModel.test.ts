import { describe, expect, it } from 'vitest';
import {
  buildNotificationJumpLabel,
  classifyNotificationCategory,
  hasNotificationLocation,
  normalizeNotificationLocation,
} from './NotificationFeedModel';

describe('NotificationFeedModel', () => {
  it('validates finite world coordinates and rejects missing or non-finite values', () => {
    expect(normalizeNotificationLocation(640, 820)).toEqual({ x: 640, y: 820 });
    expect(normalizeNotificationLocation(0, -120)).toEqual({ x: 0, y: -120 });
    expect(normalizeNotificationLocation(undefined, 100)).toBeUndefined();
    expect(normalizeNotificationLocation(100, Number.NaN)).toBeUndefined();
    expect(normalizeNotificationLocation(Number.POSITIVE_INFINITY, 100)).toBeUndefined();

    expect(hasNotificationLocation({ x: 400, y: 500 })).toBe(true);
    expect(hasNotificationLocation({ x: 400 })).toBe(false);
    expect(hasNotificationLocation({})).toBe(false);
    expect(hasNotificationLocation(null)).toBe(false);
  });

  it('classifies Living City notifications into District, Realm, Logistics, and Season categories', () => {
    expect(classifyNotificationCategory({ text: 'New district formed: Market Quarter' })).toEqual({
      id: 'district',
      label: 'District',
    });
    expect(classifyNotificationCategory({ text: 'Market Quarter is thriving — +15% trade active!' })).toEqual({
      id: 'district',
      label: 'District',
    });
    expect(classifyNotificationCategory({ text: 'Paved Plaza formed in Civic Quarter — bustling streets now shine with Roman cobblestones.' })).toEqual({
      id: 'district',
      label: 'District',
    });
    expect(classifyNotificationCategory({ text: 'New settlement founded: River Outpost' })).toEqual({
      id: 'realm',
      label: 'Realm',
    });
    expect(classifyNotificationCategory({ text: '⚠️ Dominance: 30 seconds until victory!' })).toEqual({
      id: 'realm',
      label: 'Realm',
    });
    expect(classifyNotificationCategory({ text: 'Enemy raiders spotted moving to intercept a supply convoy!' })).toEqual({
      id: 'logistics',
      label: 'Logistics',
    });
    expect(classifyNotificationCategory({ text: 'Supply route to Timber Camp raided!' })).toEqual({
      id: 'logistics',
      label: 'Logistics',
    });
    expect(classifyNotificationCategory({ text: 'Provisions supply chain restored' })).toEqual({
      id: 'logistics',
      label: 'Logistics',
    });
    expect(classifyNotificationCategory({ text: 'Busy foot traffic has worn your first Dirt Road — carts and troops move faster along streets.' })).toEqual({
      id: 'logistics',
      label: 'Logistics',
    });
    expect(classifyNotificationCategory({ text: 'Cobblestone Avenue paved — paved roads boost trade chain yields and military march speed!' })).toEqual({
      id: 'logistics',
      label: 'Logistics',
    });
    expect(classifyNotificationCategory({ text: 'Settlement streets now form a connected urban road network.' })).toEqual({
      id: 'logistics',
      label: 'Logistics',
    });
    expect(classifyNotificationCategory({ text: 'Winter arrives — stockpiles and shelter tested' })).toEqual({
      id: 'season',
      label: 'Season',
    });
  });

  it('preserves core RTS categories and AI diplomacy sender labels', () => {
    expect(classifyNotificationCategory({ text: '💬 Bow before Rome!', personality: 'aggressor', senderName: 'Caesar' })).toEqual({
      id: 'diplomacy',
      label: 'Caesar',
    });
    expect(classifyNotificationCategory({ text: 'Research complete: Iron Working' })).toEqual({
      id: 'research',
      label: 'Research',
    });
    expect(classifyNotificationCategory({ text: 'River Outpost is under attack!' })).toEqual({
      id: 'military',
      label: 'Military',
    });
    expect(classifyNotificationCategory({ text: 'Farm repaired in Green Vale' })).toEqual({
      id: 'construction',
      label: 'Construction',
    });
    expect(classifyNotificationCategory({ text: 'Happiness critically low — revolt risk!' })).toEqual({
      id: 'population',
      label: 'Population',
    });
    expect(classifyNotificationCategory({ text: 'Gold mine depleted' })).toEqual({
      id: 'economy',
      label: 'Economy',
    });
    expect(classifyNotificationCategory({ text: '💾 Game saved' })).toEqual({
      id: 'event',
      label: 'Event',
    });
  });

  it('builds accessible jump labels for located notifications', () => {
    expect(buildNotificationJumpLabel({ text: 'Supply route to River Outpost raided!' })).toBe(
      'Jump camera to event: Supply route to River Outpost raided!',
    );
    expect(buildNotificationJumpLabel({ text: '   ' })).toBe('Jump camera to event location');
  });
});
