import { describe, expect, it } from 'vitest';
import { sameDeck, sameDeckId } from './deck.ts';

describe('sameDeckId', () => {
  it('matches identical ids', () => {
    expect(sameDeckId('amazing-grace', 'amazing-grace')).toBe(true);
  });

  it('matches a UUID whatever its case', () => {
    expect(sameDeckId('3C39C433-5C17-4D2F-A5A2-2E2E0B0F8C11', '3c39c433-5c17-4d2f-a5a2-2e2e0b0f8c11')).toBe(
      true,
    );
  });

  it('tells different UUIDs apart', () => {
    expect(sameDeckId('3C39C433-5C17-4D2F-A5A2-2E2E0B0F8C11', '3c39c433-5c17-4d2f-a5a2-2e2e0b0f8c12')).toBe(
      false,
    );
  });

  it('compares ids that are not UUIDs exactly: their case can carry meaning', () => {
    expect(sameDeckId('V1StGXR8_Z5jdHi6B', 'v1stgxr8_z5jdhi6b')).toBe(false);
    expect(sameDeckId('Amazing Grace', 'amazing grace')).toBe(false);
  });

  it('does not treat a UUID and something UUID-like as the same', () => {
    expect(sameDeckId('3c39c433-5c17-4d2f-a5a2-2e2e0b0f8c11', '3C39C433-5C17-4D2F-A5A2-2E2E0B0F8C11 ')).toBe(
      false,
    );
  });
});

describe('sameDeck', () => {
  const upper = { driver: 'propresenter', id: '3C39C433-5C17-4D2F-A5A2-2E2E0B0F8C11', name: 'Amazing Grace' };
  const lower = { driver: 'propresenter', id: '3c39c433-5c17-4d2f-a5a2-2e2e0b0f8c11' };

  it('matches references to the same deck', () => {
    expect(sameDeck(upper, lower)).toBe(true);
  });

  it('never matches a missing reference', () => {
    expect(sameDeck(upper, null)).toBe(false);
    expect(sameDeck(undefined, lower)).toBe(false);
    expect(sameDeck(null, undefined)).toBe(false);
  });
});
