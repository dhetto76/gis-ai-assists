import { describe, expect, it } from 'vitest';
import { badgeText, tabTitle } from '../src/tab-status.js';

describe('browser tab', () => {
  it('says how many requests wait for you, count first, and only while some do', () => {
    expect(tabTitle(0)).toBe('GIS AI Assist');
    expect(tabTitle(2)).toBe('(2) Waiting for you · GIS AI Assist');
  });

  it('keeps the icon badge short', () => {
    expect(badgeText(9)).toBe('9');
    expect(badgeText(10)).toBe('9+');
  });
});
