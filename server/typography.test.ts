import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const css = readFileSync(fileURLToPath(new URL('../src/styles.css', import.meta.url)), 'utf8');

/** Every pixel size used for text: `font-size:Npx` and the size in `font:<weight> Npx ...` shorthands. */
const textSizes = () => [
  ...[...css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1])),
  ...[...css.matchAll(/font:\s*\d{3}\s+(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1])),
];

describe('typography', () => {
  it('uses the system UI stack (Inter / Segoe UI) everywhere, with no web-font download', () => {
    expect(css).toMatch(/:root\{--font:"Inter","Segoe UI",system-ui,-apple-system,Roboto,Arial,sans-serif;font-family:var\(--font\)/);
    expect(css).not.toMatch(/Manrope|DM Sans|fonts\.googleapis/);
  });

  it('has no text smaller than 11px', () => {
    const sizes = textSizes();
    expect(sizes.length).toBeGreaterThan(50);
    expect(sizes.filter((s) => s < 11)).toEqual([]);
  });

  it('body text, form fields and the page title are the larger sizes', () => {
    expect(css).toMatch(/\.message>p\{font-size:13px/);
    expect(css).toMatch(/\.modal input,\.modal textarea,\.modal select\{[^}]*font-size:13px/);
    expect(css).toMatch(/\.modal label\{font-size:12px/);
    expect(css).toMatch(/header h1\{font:700 26px var\(--font\)/);
  });
});
