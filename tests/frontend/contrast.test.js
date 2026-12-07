import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const css = await readFile(new URL('../../public/css/base.css', import.meta.url), 'utf8');
const tokens = Object.fromEntries(
  [...css.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})\b/gi)].map(([, name, hex]) => [name, hex]),
);

/** WCAG 2.2 relative luminance of a #rrggbb colour. */
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio between two tokens. */
function contrast(a, b) {
  const [l1, l2] = [luminance(tokens[a]), luminance(tokens[b])].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

test('text colours meet WCAG AA (4.5:1) on every background they are used on', () => {
  const pairs = [
    ['ink', 'paper'],
    ['ink', 'surface'],
    ['ink', 'code-bg'],
    ['ink', 'accent-soft'],
    ['muted', 'paper'],
    ['muted', 'surface'],
    ['accent', 'paper'],
    ['accent', 'surface'],
    ['accent-ink', 'accent'],
    ['paper', 'ink'],
    ['danger', 'paper'],
    ['danger', 'surface'],
    ['night-ink', 'night'],
    ['night-muted', 'night'],
    ['night-accent', 'night'],
  ];
  for (const [text, background] of pairs) {
    const ratio = contrast(text, background);
    assert.ok(ratio >= 4.5, `${text} on ${background}: ${ratio.toFixed(2)}:1`);
  }
});

test('focus rings and field borders meet the 3:1 non-text minimum', () => {
  for (const [ui, background] of [
    ['accent', 'paper'],
    ['accent', 'surface'],
    ['muted', 'surface'],
    ['field-line', 'surface'],
    ['field-line', 'paper'],
    ['night-accent', 'night'],
  ]) {
    const ratio = contrast(ui, background);
    assert.ok(ratio >= 3, `${ui} on ${background}: ${ratio.toFixed(2)}:1`);
  }
});
