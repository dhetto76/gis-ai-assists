import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { config } from './config.js';

/** The app reports config.version; a release that bumps only package.json leaves machines thinking they are still behind. */
describe('version', () => {
  it('is the same in config.ts, package.json and package-lock.json', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')); const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
    expect(pkg.version).toBe(config.version); expect(lock.version).toBe(config.version); expect(lock.packages[''].version).toBe(config.version);
  });
});
