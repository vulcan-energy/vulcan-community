// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The outline rule `onWallLines` promises, checked on what it returns, and seeded plans that try to break it.

import type { FitRoofInput, RoofEdgeType } from '../../fitRoof';
import { MIN_WALL_M, MOVE_M, type Outline } from '../../roofLines';

type Pt = { x: number; y: number };
const d = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

const o = (a: Pt, b: Pt, c: Pt) => { const v = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x); return Math.abs(v) <= 1e-12 * Math.max(1, d(a, b) * d(a, c)) ? 0 : Math.sign(v); };
/** Two walls `a`-`b` and `c`-`e` that are not neighbours cross, or lie along each other. */
function cross2([a, b]: [Pt, Pt], [c, e]: [Pt, Pt], next: boolean): boolean {
  if (d(a, b) <= 1e-9 || d(c, e) <= 1e-9) return false;
  const [s1, s2, s3, s4] = [o(c, e, a), o(c, e, b), o(a, b, c), o(a, b, e)];
  if (s1 || s2 || s3 || s4) return !next && s1 * s2 < 0 && s3 * s4 < 0;
  const t = (q: Pt) => (q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y);
  return Math.min(t(b), Math.max(t(c), t(e))) - Math.max(0, Math.min(t(c), t(e))) > 1e-9 * t(b);
}

/**
 * Each part of the outline rule that `out` (`onWallLines(drawn, …)`) breaks: a wall of a line of walls off it; a wall
 * shorter than `MIN_WALL_M` the way it was drawn; a corner more than `MOVE_M` from a drawn corner it stands for; two walls
 * that cross where their walls as drawn do not. (A wall that leaves its line is a wall alone, though it may be in line with
 * another line of walls: the rule does not promise the most walls on a line.) No
 * outline (`null`) breaks nothing: the fit refuses it.
 */
export function outlineRuleBroken(drawn: Pt[], out: Outline | null): string[] {
  if (!out) return [];
  const n = drawn.length;
  const { ring, kept, lineOf, through } = out;
  const m = ring.length;
  const broken: string[] = [];
  const groups = new Map<number, number[]>();
  lineOf.forEach((l, j) => groups.set(l, [...(groups.get(l) ?? []), j]));
  for (const [l, js] of groups) {
    if (js.length < 2) continue;
    const [a, b] = through[l]!;
    for (const j of js) for (const q of [ring[j]!, ring[(j + 1) % m]!]) {
      const off = Math.abs((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x)) / d(a, b);
      if (off > 1e-9) broken.push(`wall ${kept[j]} is ${off} m off its line`);
    }
  }
  kept.forEach((k, j) => {
    const [p, q, a, b] = [ring[j]!, ring[(j + 1) % m]!, drawn[k]!, drawn[(k + 1) % n]!];
    const run = ((q.x - p.x) * (b.x - a.x) + (q.y - p.y) * (b.y - a.y)) / d(a, b);
    if (!(run >= MIN_WALL_M)) broken.push(`wall ${k} runs ${run} m`);
    const before = kept[(j + m - 1) % m]!;
    for (let c = (before + 1) % n; ; c = (c + 1) % n) {
      if (d(drawn[c]!, ring[j]!) > MOVE_M + 1e-9) broken.push(`corner ${c} moves ${d(drawn[c]!, ring[j]!)} m`);
      if (c === k) break;
    }
  });
  const wall = (j: number): [Pt, Pt] => [ring[j]!, ring[(j + 1) % m]!];
  const asDrawn = (j: number): [Pt, Pt] => [drawn[kept[j]!]!, drawn[(kept[j]! + 1) % n]!];
  for (let i = 0; i < m; i += 1) for (let j = i + 1; j < m; j += 1) {
    const next = j === i + 1 || (i === 0 && j === m - 1);
    if (m >= 3 && cross2(wall(i), wall(j), next) && !cross2(asDrawn(i), asDrawn(j), next)) broken.push(`walls ${kept[i]},${kept[j]} cross`);
  }
  return broken;
}

/** A seeded random number in [0, 1). */
export const rng = (seed: number) => { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; };
type Rnd = () => number;
const TYPES: RoofEdgeType[] = ['eaves', 'eaves', 'eaves', 'gable', 'half-hip', 'abuts'];

/** Corners at a random bearing, on a random grid (none, 1 mm, 1 cm), with random edge types. */
function place(pts: number[][], rnd: Rnd): FitRoofInput {
  const b = rnd() < 0.2 ? 0 : rnd() * 2 * Math.PI;
  const [c, s] = [Math.cos(b), Math.sin(b)];
  const g = [0.001, 0.01, 0.001, 0][Math.floor(rnd() * 4)]!;
  const r = (v: number) => (g ? Math.round(v / g) * g : v);
  const ring = pts.map(([x, y]) => ({ x: r(x! * c - y! * s), y: r(x! * s + y! * c) }));
  const all = rnd() < 0.4;
  const edges = ring.map(() => (all ? 'eaves' : TYPES[Math.floor(rnd() * TYPES.length)]!));
  if (!edges.includes('eaves')) edges[0] = 'eaves';
  return { ring, edges, pitch: [30, 35, 45][Math.floor(rnd() * 3)]!, ...(rnd() < 0.3 ? { halfHipHeight: 1.2 } : {}) };
}

/** A rectangle or an L, each side in pieces; between two pieces a jog, a steep short wall or a bend, each corner pushed off its line. */
function sides(rnd: Rnd, { jog, off, steep, corner }: { jog: (r: Rnd) => number; off: number; steep: number; corner: (r: Rnd) => [number, number] }): number[][] {
  const w = 4 + rnd() * 10, h = 4 + rnd() * 6;
  const L = rnd() < 0.4;
  const a = 1.5 + rnd() * (w - 3), dd = 1.5 + rnd() * (h - 3);
  const C = L ? [[0, 0], [w, 0], [w, dd], [a, dd], [a, h], [0, h]] : [[0, 0], [w, 0], [w, h], [0, h]];
  const pts: number[][] = [];
  C.forEach(([x0, y0], s) => {
    const [x1, y1] = C[(s + 1) % C.length]!;
    const len = Math.hypot(x1! - x0!, y1! - y0!);
    const [ux, uy] = [(x1! - x0!) / len, (y1! - y0!) / len];
    const k = Math.floor(rnd() * 4);
    const cuts = [0, ...Array.from({ length: k }, () => 0.1 + rnd() * 0.8).sort((p, q) => p - q), 1];
    let o = (rnd() * 2 - 1) * off;
    for (let i = 0; i + 1 < cuts.length; i += 1) {
      const at = (u: number, oo: number) => [x0! + u * len * ux - oo * uy, y0! + u * len * uy + oo * ux];
      if (i === 0) { const cc = corner(rnd); pts.push(at(cuts[0]! + cc[0] / len, o + cc[1])); }
      const next = o + (rnd() * 2 - 1) * jog(rnd);
      if (i + 2 < cuts.length) {
        const kind = rnd();
        if (kind < 0.5) pts.push(at(cuts[i + 1]!, o), at(cuts[i + 1]!, next));
        else if (kind < 0.8) { const run = (rnd() * 2 - 1) * steep; pts.push(at(cuts[i + 1]!, o), at(cuts[i + 1]! + run / len, next)); }
        else pts.push(at(cuts[i + 1]!, (o + next) / 2));
      }
      o = next;
    }
  });
  return pts;
}

/** Generators of plans that try to break the outline rule, each from a seeded `rng`. */
export const outlineGenerators: Record<string, (rnd: Rnd) => FitRoofInput> = {
  // jogs of 0 to 3 cm, corners up to 3 cm from where their lines meet
  jogs: (rnd) => place(sides(rnd, { jog: (r) => r() * 0.03, off: 0.02, steep: 0.03, corner: (r) => [(r() * 2 - 1) * 0.03, (r() * 2 - 1) * 0.03] }), rnd),
  // millimetre jogs (most under ON_LINE_M: the lines join)
  small: (rnd) => place(sides(rnd, { jog: (r) => r() * 0.012, off: 0.008, steep: 0.02, corner: (r) => [(r() * 2 - 1) * 0.01, (r() * 2 - 1) * 0.01] }), rnd),
  // square corners whose lines meet near 2 cm away
  square: (rnd) => place(sides(rnd, { jog: (r) => r() * 0.004, off: 0.004, steep: 0.01, corner: (r) => [(r() < 0.5 ? -1 : 1) * (0.012 + r() * 0.004), (r() < 0.5 ? -1 : 1) * (0.012 + r() * 0.004)] }), rnd),
  // steep short walls, 0.2 to 6 cm long at any angle
  steep: (rnd) => place(sides(rnd, { jog: (r) => r() * 0.02, off: 0.01, steep: 0.06, corner: () => [0, 0] }), rnd),
  // a wall that curves: an arc of 6 to 40 chords on one side of a rectangle
  curve: (rnd) => {
    const w = 6 + rnd() * 8, h = 4 + rnd() * 5, sag = (rnd() < 0.5 ? -1 : 1) * (0.05 + rnd() * 1.5), m = 6 + Math.floor(rnd() * 35), skew = rnd() < 0.5 ? 0 : 0.2 + rnd();
    const pts = [[0, 0]];
    for (let i = 1; i < m; i += 1) { const u = i / m; pts.push([u * w, -sag * 4 * u * (1 - u) * (1 + skew * u)]); }
    pts.push([w, 0], [w, h], [0, h]);
    return place(pts, rnd);
  },
  // long walls with bends of 0.02 to 2 degrees
  bends: (rnd) => {
    const pts = [[0, 0]];
    let [x, y, a] = [0, 0, 0];
    const m = 2 + Math.floor(rnd() * 5);
    for (let i = 0; i < m; i += 1) { const l = 0.3 + rnd() * 5; x += l * Math.cos(a); y += l * Math.sin(a); pts.push([x, y]); a += ((rnd() * 2 - 1) * (rnd() < 0.5 ? 0.2 : 2) * Math.PI) / 180; }
    const top = Math.max(...pts.map((p) => p[1]!)) + 4 + rnd() * 4;
    pts.push([x, top], [0, top]);
    return place(pts, rnd);
  },
  // any polygon about a centre, with corners drawn twice, walls under a millimetre and spikes
  wild: (rnd) => {
    const m = 4 + Math.floor(rnd() * 12);
    const pts: number[][] = [];
    for (let i = 0; i < m; i += 1) {
      const t = ((i + rnd() * 0.8) / m) * 2 * Math.PI, r = 3 + rnd() * 4;
      const p = [r * Math.cos(t), r * Math.sin(t)];
      pts.push(p);
      const k = rnd();
      if (k < 0.15) pts.push([...p]);
      else if (k < 0.3) pts.push([p[0]! + (rnd() - 0.5) * 0.0008, p[1]! + (rnd() - 0.5) * 0.0008]);
      else if (k < 0.45) pts.push([p[0]! + (rnd() - 0.5) * 0.05, p[1]! + (rnd() - 0.5) * 0.05]);
      else if (k < 0.5) pts.push([p[0]! * 1.3, p[1]! * 1.3], [p[0]! * 1.001 + 0.005, p[1]! * 1.001]);
    }
    return place(pts, rnd);
  },
  // corners drawn as clusters of 1 to 8 points within 0.5 to 6 cm, the side's pieces up to 5 cm out of line (review round 6)
  clusters: (rnd) => {
    const [spread, jog] = [[0.005, 0.01], [0.02, 0.02], [0.04, 0.03], [0.06, 0.05]][Math.floor(rnd() * 4)]!;
    const w = 3 + rnd() * 10, h = 3 + rnd() * 6, a = 1 + rnd() * (w - 2), dd = 1 + rnd() * (h - 2);
    const C = rnd() < 0.4 ? [[0, 0], [w, 0], [w, dd], [a, dd], [a, h], [0, h]] : [[0, 0], [w, 0], [w, h], [0, h]];
    const pts: number[][] = [];
    C.forEach(([x0, y0], s) => {
      const [x1, y1] = C[(s + 1) % C.length]!;
      const l = Math.hypot(x1! - x0!, y1! - y0!), [nx, ny] = [-(y1! - y0!) / l, (x1! - x0!) / l];
      for (const u of [0, ...Array.from({ length: Math.floor(rnd() * 5) }, () => rnd()).sort((p, q) => p - q)]) {
        const o = (rnd() * 2 - 1) * jog, many = 1 + Math.floor(rnd() * (rnd() < 0.2 ? 8 : 2));
        for (let i = 0; i < many; i += 1) pts.push([x0! + u * (x1! - x0!) + nx * o + (rnd() * 2 - 1) * spread, y0! + u * (y1! - y0!) + ny * o + (rnd() * 2 - 1) * spread]);
      }
    });
    return place(pts, rnd);
  },
  // an outline a few centimetres across
  tiny: (rnd) => { const m = 3 + Math.floor(rnd() * 5); return place(Array.from({ length: m }, (_, i) => { const t = (i / m) * 2 * Math.PI, r = 0.005 + rnd() * 0.06; return [r * Math.cos(t), r * Math.sin(t)]; }), rnd); },
};
