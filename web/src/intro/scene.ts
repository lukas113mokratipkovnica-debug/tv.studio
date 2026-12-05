/**
 * The intro scene: four metal letters thrown from the viewer's position onto dark glass,
 * then STUDIOS revealed underneath. Requested only on a first visit (see lib/intro.ts,
 * which owns the lock, the deadline and the cleanup). Silent, no 3D engine, no video:
 * the letters are SVG artwork generated here, animated with transforms and opacity
 * (plus a short blur for motion) in scene.css.
 *
 * Letter geometry: straight-edged slab letters on a 100-unit cap height. Each outline is
 * inset to build a polished chamfer whose facets are shaded from one studio light
 * (upper left), so every letter is lit the same way.
 */
import type { IntroSceneOptions } from '../lib/intro';
import './scene.css';

type Point = readonly [number, number];

interface LetterSpec {
  key: 'm' | 'i' | 'l' | 'f';
  width: number;
  outline: Point[];
}

const LETTERS: LetterSpec[] = [
  {
    key: 'm',
    width: 90,
    outline: [
      [0, 100], [0, 0], [26, 0], [45, 47], [64, 0], [90, 0], [90, 100],
      [65, 100], [65, 45], [51, 80], [39, 80], [25, 45], [25, 100],
    ],
  },
  { key: 'i', width: 26, outline: [[0, 0], [26, 0], [26, 100], [0, 100]] },
  { key: 'l', width: 64, outline: [[0, 0], [26, 0], [26, 77], [64, 77], [64, 100], [0, 100]] },
  {
    key: 'f',
    width: 66,
    outline: [
      [0, 0], [66, 0], [66, 22], [26, 22], [26, 40], [56, 40], [56, 61], [26, 61], [26, 100], [0, 100],
    ],
  },
];

const BEVEL = 3.4;
/** Direction towards the studio light (upper left), in SVG coordinates (y down). */
const LIGHT: Point = normalize([-0.55, -0.84]);

function normalize([x, y]: Point): Point {
  const length = Math.hypot(x, y) || 1;
  return [x / length, y / length];
}

function signedArea(points: Point[]): number {
  let sum = 0;
  points.forEach(([x1, y1], i) => {
    const [x2, y2] = points[(i + 1) % points.length];
    sum += x1 * y2 - x2 * y1;
  });
  return sum / 2;
}

/** Offsets every edge inwards by `d` and intersects neighbouring edges. */
function inset(points: Point[], d: number): Point[] {
  const sign = signedArea(points) > 0 ? 1 : -1;
  const n = points.length;
  const inward = (a: Point, b: Point): Point => {
    const [dx, dy] = normalize([b[0] - a[0], b[1] - a[1]]);
    return [-dy * sign, dx * sign];
  };
  return points.map((p, i) => {
    const prev = points[(i - 1 + n) % n];
    const next = points[(i + 1) % n];
    const n1 = inward(prev, p);
    const n2 = inward(p, next);
    const a1: Point = [prev[0] + n1[0] * d, prev[1] + n1[1] * d];
    const d1: Point = [p[0] - prev[0], p[1] - prev[1]];
    const a2: Point = [p[0] + n2[0] * d, p[1] + n2[1] * d];
    const d2: Point = [next[0] - p[0], next[1] - p[1]];
    const det = d1[0] * d2[1] - d1[1] * d2[0];
    if (Math.abs(det) < 1e-9) return [p[0] + n1[0] * d, p[1] + n1[1] * d] as Point;
    const t = ((a2[0] - a1[0]) * d2[1] - (a2[1] - a1[1]) * d2[0]) / det;
    return [a1[0] + d1[0] * t, a1[1] + d1[1] * t] as Point;
  });
}

const mix = (a: number, b: number, t: number) => Math.round(a + (b - a) * t);

/** Facet colour: bright where the chamfer faces the light, cool steel where it does not. */
function facetColor(outward: Point): string {
  const lit = outward[0] * LIGHT[0] + outward[1] * LIGHT[1]; // -1 (away) .. 1 (towards)
  if (lit >= 0) {
    const t = lit;
    return `rgb(${mix(176, 252, t)},${mix(188, 254, t)},${mix(198, 255, t)})`;
  }
  // Shadowed facets pick up a restrained ice-blue edge light.
  const t = -lit;
  return `rgb(${mix(104, 52, t)},${mix(122, 92, t)},${mix(138, 116, t)})`;
}

const path = (points: Point[]) => `M${points.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join('L')}Z`;

function letterSvg(spec: LetterSpec): string {
  const id = `ms-intro-${spec.key}`;
  const outer = spec.outline;
  const inner = inset(outer, BEVEL);
  const sign = signedArea(outer) > 0 ? 1 : -1;
  const facets = outer
    .map((p, i) => {
      const q = outer[(i + 1) % outer.length];
      const [dx, dy] = normalize([q[0] - p[0], q[1] - p[1]]);
      const outward: Point = [dy * sign, -dx * sign];
      return `<path d="${path([p, q, inner[(i + 1) % inner.length], inner[i]])}" fill="${facetColor(outward)}"/>`;
    })
    .join('');
  const pad = 2;
  return (
    `<svg class="intro-letter__art" viewBox="${-pad} ${-pad} ${spec.width + pad * 2} ${100 + pad * 2}" ` +
    `preserveAspectRatio="xMidYMid meet" focusable="false">` +
    `<defs>` +
    // Brushed silver: a cool vertical falloff with a soft band of reflected light.
    `<linearGradient id="${id}-face" x1="0" y1="0" x2="0.35" y2="1">` +
    `<stop offset="0" stop-color="#f3f8fc"/><stop offset="0.34" stop-color="#cdd7e0"/>` +
    `<stop offset="0.5" stop-color="#97a5b2"/><stop offset="0.62" stop-color="#dde6ed"/>` +
    `<stop offset="1" stop-color="#9aa8b5"/></linearGradient>` +
    // Fine horizontal brushing.
    `<linearGradient id="${id}-brush" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="1.6" spreadMethod="repeat">` +
    `<stop offset="0" stop-color="#ffffff" stop-opacity="0.16"/><stop offset="0.45" stop-color="#ffffff" stop-opacity="0"/>` +
    `<stop offset="0.7" stop-color="#1b2733" stop-opacity="0.1"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/>` +
    `</linearGradient>` +
    `<linearGradient id="${id}-shine" x1="0" y1="0.2" x2="1" y2="0.8">` +
    `<stop offset="0" stop-color="#ffffff" stop-opacity="0"/><stop offset="0.5" stop-color="#ffffff" stop-opacity="0.85"/>` +
    `<stop offset="1" stop-color="#ffffff" stop-opacity="0"/></linearGradient>` +
    `<clipPath id="${id}-clip"><path d="${path(inner)}"/></clipPath>` +
    `</defs>` +
    `<path d="${path(outer)}" fill="#1a2632"/>` +
    facets +
    `<path d="${path(inner)}" fill="url(#${id}-face)"/>` +
    `<g clip-path="url(#${id}-clip)">` +
    `<rect x="-10" y="-10" width="${spec.width + 20}" height="120" fill="url(#${id}-brush)"/>` +
    `<rect class="intro-letter__shine" x="-70" y="-20" width="46" height="140" fill="url(#${id}-shine)"/>` +
    `</g>` +
    `<path d="${path(outer)}" fill="none" stroke="#8edfff" stroke-opacity="0.5" stroke-width="0.7" stroke-linejoin="miter"/>` +
    `</svg>`
  );
}

function silhouetteSvg(spec: LetterSpec): string {
  return (
    `<svg class="intro-letter__shadow" viewBox="-2 -2 ${spec.width + 4} 104" preserveAspectRatio="xMidYMid meet" focusable="false">` +
    `<path d="${path(spec.outline)}" fill="#000"/></svg>`
  );
}

function el(tag: string, className: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

export function mountScene(container: HTMLElement, { reduced, startedAt }: IntroSceneOptions): () => void {
  const scene = el('div', `intro-scene${reduced ? ' intro-scene--still' : ''}`);
  const word = el('div', 'intro-scene__word');
  const row = el('div', 'intro-scene__milf');
  for (const spec of LETTERS) {
    const slot = el('div', `intro-letter intro-letter--${spec.key}`);
    slot.style.setProperty('--w', String((spec.width + 4) / 104));
    slot.setAttribute('data-letter', spec.key.toUpperCase());
    const glint = el('div', 'intro-letter__glint');
    const body = el('div', 'intro-letter__body');
    body.innerHTML = letterSvg(spec);
    slot.innerHTML = silhouetteSvg(spec);
    slot.append(glint, body);
    row.append(slot);
  }
  const studios = el('div', 'intro-scene__studios');
  for (const char of 'STUDIOS') {
    const span = el('span', 'intro-scene__char');
    span.textContent = char;
    studios.append(span);
  }
  const sweep = el('div', 'intro-scene__sweep');
  studios.append(sweep);
  word.append(row, studios);
  // Studio credits: lower left, revealed during the 5.80-8.40 s hold, faded with the scene.
  const credits = el('div', 'intro-credits');
  credits.setAttribute('data-testid', 'intro-credits');
  for (const [i, text] of ['Developed by Lucas', 'Special credits to MILF Community'].entries()) {
    const line = el('p', `intro-credits__line intro-credits__line--${i + 1}`);
    line.textContent = text;
    credits.append(line);
  }
  scene.append(word, credits);
  container.append(scene);

  // Shared vanishing point: the centre of the screen, slightly above the middle.
  const aim = () => {
    const vx = window.innerWidth / 2;
    const vy = window.innerHeight * 0.46;
    for (const slot of row.children) {
      const box = slot.getBoundingClientRect();
      (slot as HTMLElement).style.setProperty('--vx', `${(vx - box.left).toFixed(1)}px`);
      (slot as HTMLElement).style.setProperty('--vy', `${(vy - box.top).toFixed(1)}px`);
    }
  };
  aim();
  window.addEventListener('resize', aim);

  // Align the CSS timeline with the gate's clock: the chunk may arrive a little after the
  // glass went up, and every keyframe is placed on absolute seconds from that moment.
  const elapsed = Math.max(0, performance.now() - startedAt);
  if (typeof scene.getAnimations === 'function') {
    for (const animation of scene.getAnimations({ subtree: true })) {
      animation.currentTime = elapsed;
    }
  }

  return () => {
    window.removeEventListener('resize', aim);
    for (const animation of scene.getAnimations?.({ subtree: true }) ?? []) animation.cancel();
    scene.remove();
  };
}
