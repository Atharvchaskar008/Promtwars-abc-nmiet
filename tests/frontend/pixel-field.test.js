import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dotSize, fbm, hash, valueNoise } from '../../public/js/lib/pixel-field.js';

test('noise is repeatable and stays in [0, 1)', () => {
  for (const [x, y] of [
    [0, 0],
    [1.5, 2.25],
    [-3.7, 9.1],
    [120.4, 33.3],
  ]) {
    for (const value of [hash(x, y), valueNoise(x, y), fbm(x, y)]) {
      assert.ok(value >= 0 && value < 1, `${value} at ${x},${y}`);
    }
    assert.equal(valueNoise(x, y), valueNoise(x, y));
  }
});

test('value noise meets the hashed value on whole grid points', () => {
  assert.equal(valueNoise(3, 4), hash(3, 4));
  assert.equal(valueNoise(-2, 7), hash(-2, 7));
});

test('dot sizes come from the four allowed steps', () => {
  const seen = new Set();
  for (let j = 0; j < 40; j += 1) {
    for (let i = 0; i < 80; i += 1) seen.add(dotSize(i, j, { cols: 80, rows: 40, t: 12 }));
  }
  for (const size of seen) assert.ok([0, 0.24, 0.5, 0.74].includes(size), String(size));
  assert.ok(seen.size > 1, 'the field is not blank');
});

const filled = (options) => {
  let count = 0;
  for (let j = 0; j < 30; j += 1) {
    for (let i = 0; i < 60; i += 1) {
      if (dotSize(i, j, { cols: 60, rows: 30, t: 0 }, options)) count += 1;
    }
  }
  return count;
};

test('bias thickens the field and a clear zone empties its centre', () => {
  assert.ok(filled({ bias: 0.1 }) > filled({ bias: -0.1 }));
  const center = (options) => dotSize(30, 15, { cols: 60, rows: 30, t: 0 }, options);
  assert.equal(center({ bias: 0.2, clear: { x: 0.5, y: 0.5 } }), 0);
});

test('a top fade keeps the first rows empty', () => {
  for (let i = 0; i < 60; i += 1) {
    assert.equal(dotSize(i, 0, { cols: 60, rows: 30, t: 0 }, { fade: 0.2 }), 0);
  }
});
