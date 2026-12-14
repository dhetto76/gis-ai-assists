import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const css = readFileSync(fileURLToPath(new URL('../src/styles.css', import.meta.url)), 'utf8');
const app = readFileSync(fileURLToPath(new URL('../src/App.tsx', import.meta.url)), 'utf8');

/** The last value given to a custom property (later :root blocks win). */
const token = (name: string) => { const all = [...css.matchAll(new RegExp(`--${name}:(#[0-9a-f]{3,6})[;}]`, 'gi'))]; return all[all.length - 1]?.[1]; };
const rgb = (hex: string) => { const h = hex.slice(1); const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h; return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255); };
const lum = (hex: string) => { const [r, g, b] = rgb(hex).map((c) => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

describe('dark theme', () => {
  it('defines the colours once as custom properties and switches the page to dark', () => {
    expect(css).toMatch(/:root\{color-scheme:dark;--bg:#111;--panel:#1a1a1a/);
    for (const name of ['bg', 'panel', 'line', 'text', 'muted', 'ok', 'bad', 'warn', 'btn', 'btn2']) expect(token(name), name).toBeDefined();
  });

  it('keeps text readable (WCAG AA, 4.5:1) on the page and on panels', () => {
    for (const text of ['text', 'soft', 'muted', 'ok', 'bad', 'warn', 'info', 'violet']) for (const back of ['bg', 'panel', 'panel2']) {
      expect(contrast(token(text)!, token(back)!), `${text} on ${back}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(token('btn-ink')!, token('btn')!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('btn2-ink')!, token('btn2')!)).toBeGreaterThanOrEqual(4.5);
  });

  it('shows the state filter as tabs and adds no sidebar item', () => {
    expect(app).toMatch(/className="tabs" role="tablist"/);
    expect(app).not.toMatch(/<option value="waiting-ai">/);
    expect(app.match(/<nav>[\s\S]*?<\/nav>/)?.[0].match(/<button/g)).toHaveLength(1);
  });
});
