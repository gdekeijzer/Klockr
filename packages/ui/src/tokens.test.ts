import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { colorVar, tokensCss, tokenVariables } from './tokens';

describe('design tokens from docs/design/tokens.json', () => {
  const json = readFileSync(new URL('../../../docs/design/tokens.json', import.meta.url), 'utf8');

  it('exposes every token value from tokens.json and nothing hand-copied', () => {
    const values = [...json.matchAll(/"\$value":\s*"([^"]+)"/g)].map((m) => m[1]);
    expect([...tokenVariables.values()].sort()).toEqual([...values].sort());
  });

  it('maps semantic names used by the UI', () => {
    expect(tokenVariables.get('--k-background-canvas')).toBe('#07090D');
    expect(tokenVariables.get('--k-text-primary')).toBe('#F5F7FA');
    expect(tokenVariables.get('--k-state-ok')).toBe('#22C55E');
    expect(tokenVariables.get('--k-radius-control')).toBe('6px');
    expect(tokensCss()).toContain('--k-state-critical: #EF4444;');
    expect(colorVar('state-warning')).toBe('var(--k-state-warning)');
  });

  it('every semantic color referenced by colorVar exists', () => {
    for (const name of [
      'background-canvas',
      'background-surface',
      'text-secondary',
      'accent-blue',
      'state-warning',
      'state-critical',
      'state-offline',
    ]) {
      expect(tokenVariables.has(`--k-${name}`)).toBe(true);
    }
  });

  it('keeps text tokens at WCAG AA contrast (4.5:1) on the dark backgrounds (M7)', () => {
    const value = (name: string) => tokenVariables.get(name) ?? '';
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: string, b: string) => {
      const [hi, lo] = [luminance(value(a)), luminance(value(b))].sort((x, y) => y - x) as [
        number,
        number,
      ];
      return (hi + 0.05) / (lo + 0.05);
    };
    const backgrounds = [
      '--k-background-canvas',
      '--k-background-chrome',
      '--k-background-surface',
      '--k-background-surface-raised',
      '--k-background-control',
    ];
    for (const text of ['--k-text-primary', '--k-text-secondary', '--k-text-muted']) {
      for (const bg of backgrounds) expect(contrast(text, bg)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast('--k-text-primary', '--k-accent-blue-action')).toBeGreaterThanOrEqual(4.5);
  });
});
