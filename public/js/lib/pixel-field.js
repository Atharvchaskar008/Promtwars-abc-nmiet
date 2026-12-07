// Decorative pixel field: square dots on a grid whose sizes follow slowly drifting value noise,
// like ink settling on paper. The canvas is aria-hidden; text never sits on it without a clear
// zone. It redraws at most every 80 ms, only while on screen, and is still under reduced motion.

const fract = (n) => n - Math.floor(n);
const smooth = (t) => t * t * (3 - 2 * t);

/** Repeatable pseudo-random value in [0, 1) for a grid point. */
export const hash = (x, y) => fract(Math.sin(x * 127.1 + y * 311.7) * 43758.5453);

/** Smoothly interpolated value noise in [0, 1). */
export function valueNoise(x, y) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const sx = smooth(x - xi);
  const sy = smooth(y - yi);
  const a = hash(xi, yi);
  const b = hash(xi + 1, yi);
  const c = hash(xi, yi + 1);
  const d = hash(xi + 1, yi + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/** Three octaves of value noise, weighted 0.55 / 0.3 / 0.15, still in [0, 1). */
export const fbm = (x, y) =>
  valueNoise(x, y) * 0.55 +
  valueNoise(x * 2.1, y * 2.1) * 0.3 +
  valueNoise(x * 4.3, y * 4.3) * 0.15;

/**
 * Dot size for one cell, as a share of the cell (0, 0.24, 0.5 or 0.74).
 * @param {number} i column
 * @param {number} j row
 * @param {number} cols
 * @param {number} rows
 * @param {number} t seconds since start
 * @param {{ seed?: number, bias?: number, fade?: number, clear?: { x: number, y: number } | null }} [options]
 *   bias thickens (+) or thins (-) the field, fade empties the top edge, clear keeps a calm zone
 */
export function dotSize(
  i,
  j,
  cols,
  rows,
  t,
  { seed = 3.7, bias = 0, fade = 0, clear = null } = {},
) {
  const u = i / cols;
  const v = j / rows;
  const x = i * 0.045 + seed;
  const y = j * 0.06 + seed * 0.5;
  const wx = fbm(x * 0.6 + 5.2 + t * 0.02, y * 0.6 + 1.3);
  const wy = fbm(x * 0.6 + 1.7, y * 0.6 + 9.2 - t * 0.015);
  let d = fbm(x + wx * 1.6 + t * 0.012, y + wy * 1.6);
  d += (u - 0.4) * 0.3 - (v - 0.45) * 0.18 + bias - Math.max(0, fade - v) * 3;
  if (clear) d -= Math.max(0, 0.42 - Math.hypot(u - clear.x, v - clear.y) * 2.2);
  if (d > 0.68) return 0.74;
  if (d > 0.62) return 0.5;
  if (d > 0.57) return 0.24;
  return 0;
}

/**
 * Draws and animates a field on `canvas` in the canvas's CSS `color`.
 * @param {HTMLCanvasElement} canvas
 * @param {Parameters<typeof dotSize>[5]} [options]
 */
export function initPixelField(canvas, options = {}) {
  const ctx = canvas?.getContext?.('2d');
  if (!ctx) return;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const start = performance.now();
  let visible = true;
  let last = -Infinity;

  const draw = (now) => {
    const box = canvas.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(box.width * ratio);
    const height = Math.round(box.height * ratio);
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const cell = (box.width < 640 ? 8 : 10) * ratio;
    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);
    const t = reduced ? 0 : (now - start) / 1000;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = window.getComputedStyle(canvas).color;
    for (let j = 0; j < rows; j += 1) {
      for (let i = 0; i < cols; i += 1) {
        const size = dotSize(i, j, cols, rows, t, options) * cell;
        if (size)
          ctx.fillRect(i * cell + (cell - size) / 2, j * cell + (cell - size) / 2, size, size);
      }
    }
  };

  if (reduced) {
    draw(start);
    window.addEventListener('resize', () => draw(start));
    return;
  }
  if (typeof IntersectionObserver !== 'undefined') {
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
    }).observe(canvas);
  }
  const loop = (now) => {
    window.requestAnimationFrame(loop);
    if (!visible || now - last < 80) return;
    last = now;
    draw(now);
  };
  window.requestAnimationFrame(loop);
}
