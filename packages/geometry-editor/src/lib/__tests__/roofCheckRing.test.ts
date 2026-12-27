// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The rule: `checkRoof`'s faults come from the outline as a ring and the roof's faces. They are the same from whichever
// corner the outline's list starts, and whichever way round it runs. On these plans they are also the same for the plan
// and its mirror image.
import { describe, expect, it } from 'vitest';
import { fitRoof, type FitRoofInput, type RoofFitFace } from '../fitRoof';
import { outlineOf } from '../roofLines';
import { checkRoof } from '../roofValid';
import { COMMON_ROOFS, NO_VALID_CANDIDATE } from './support/roofFitChoicePlans';

/** The outline the fit draws on, with the roof it draws, in the outline's own wall numbers. */
function fitted(input: FitRoofInput): { outline: FitRoofInput; faces: RoofFitFace[] } {
  const fit = fitRoof(input);
  if ('problem' in fit) throw new Error(fit.problem);
  const o = outlineOf(input)!;
  const outline = { ...input, ring: o.ring, edges: o.kept.map((k) => input.edges[k]!), ...(input.edgePitch ? { edgePitch: o.kept.map((k) => input.edgePitch![k]) } : {}) };
  return { outline, faces: fit.faces.map((f) => ({ ...f, edge: o.kept.indexOf(f.edge) })) };
}

/** The faults of `faces` over `outline`, read from each corner of it and both ways round, each in the outline's own wall numbers. */
function readingsOf(outline: FitRoofInput, faces: RoofFitFace[]): string[] {
  const n = outline.ring.length;
  const out: string[] = [];
  for (const back of [false, true]) {
    for (let s = 0; s < n; s += 1) {
      const corner = outline.ring.map((_, i) => (back ? s - i + 2 * n : s + i) % n);
      const wall = corner.map((c) => (back ? (c + n - 1) % n : c));
      const read = { ...outline, ring: corner.map((c) => outline.ring[c]!), edges: wall.map((k) => outline.edges[k]!), ...(outline.edgePitch ? { edgePitch: wall.map((k) => outline.edgePitch![k]) } : {}) };
      const faults = checkRoof(read, faces.map((f) => ({ ...f, edge: wall.indexOf(f.edge) })));
      out.push(JSON.stringify(faults.map((f) => ({ ...f, edge: f.edge === undefined ? null : wall[f.edge], wall: f.wall === undefined ? null : wall[f.wall] }))));
    }
  }
  return out;
}
/** `readingsOf` the roof the fit draws on `input`. */
function readings(input: FitRoofInput): string[] {
  const { outline, faces } = fitted(input);
  return readingsOf(outline, faces);
}

// Each plan gave two verdicts before: one from some corners, another from the rest. `kinds`: its faults.
const TWO_VERDICTS: Array<{ name: string; kinds: string[]; input: FitRoofInput }> = [
  { name: "a lean-to turned 45\u00b0 on the end of the gable wall: two part lines cross in front of the wing's eaves wall (the zone is cut where they cross)", kinds: [], input: {"ring": [{"x": 0, "y": 0}, {"x": 8, "y": 0}, {"x": 8, "y": 3}, {"x": 11.18, "y": 6.18}, {"x": 9.77, "y": 7.6}, {"x": 7.17, "y": 5}, {"x": 0, "y": 5}], "edges": ["eaves", "gable", "eaves", "gable", "gable", "gable", "gable"], "pitch": 21.54097591853844} },
  { name: "two eaves walls in line with a wing between them: the house cut into triangles has one edge along both, and its middle is on one wall or the other by where the list starts", kinds: ['step'], input: {"ring": [{"x": 0, "y": 0}, {"x": -6.62, "y": 5.72}, {"x": -7.27, "y": 4.97}, {"x": -10.12, "y": 8.64}, {"x": -11.98, "y": 7.2}, {"x": -9.09, "y": 2.87}, {"x": -10.58, "y": 1.15}, {"x": -3.96, "y": -4.58}], "edges": ["gable", "eaves", "eaves", "gable", "gable", "eaves", "eaves", "eaves"], "pitch": 22.5} },
  { name: "a gable wall in line with the eaves wall after it: a point just past the corner on the gable's line is on the outline, and is inside it or not by where the list starts", kinds: ['gable', 'step'], input: {"ring": [{"x": 0.002, "y": 0.014}, {"x": -0.014, "y": 0.021}, {"x": -8.443, "y": 2.346}, {"x": -8.753, "y": 1.332}, {"x": -8.779, "y": 1.305}, {"x": -9.713000000000001, "y": -2.189}, {"x": -8.829, "y": -2.398}, {"x": -8.841, "y": -2.404}, {"x": -5.376, "y": -3.387}, {"x": -4.282, "y": -3.698}, {"x": -5.239, "y": -7.1290000000000004}, {"x": -5.247, "y": -7.144}, {"x": -3.082, "y": -7.759}, {"x": -2.228, "y": -7.976}], "edges": ["gable", "eaves", "eaves", "eaves", "gable", "eaves", "gable", "eaves", "eaves", "gable", "eaves", "eaves", "gable", "eaves"], "pitch": 35} },
  { name: "a strip exactly 6 cm across between two zones: it does not hold the 6 cm disc", kinds: ['gable'], input: {"ring": [{"x": -0.04, "y": -0.01}, {"x": -1, "y": -11.26}, {"x": -0.9500000000000001, "y": -11.26}, {"x": 0.93, "y": -11.42}, {"x": 2.58, "y": -11.55}, {"x": 2.7800000000000002, "y": -8.97}, {"x": 3.33, "y": -9.06}, {"x": 3.33, "y": -9.07}, {"x": 3.63, "y": -9.05}, {"x": 3.94, "y": -9.09}, {"x": 4.07, "y": -7.55}, {"x": 4.08, "y": -7.54}, {"x": 4.63, "y": -0.43}, {"x": 4.65, "y": -0.41000000000000003}, {"x": 2.38, "y": -0.23}], "edges": ["gable", "eaves", "eaves", "gable", "gable", "eaves", "eaves", "eaves", "eaves", "gable", "eaves", "eaves", "eaves", "eaves", "eaves"], "pitch": 35} },
];

describe('checkRoof reads the outline as a ring', () => {
  it.each(TWO_VERDICTS)('gives one list of faults from every corner and both ways round: $name', ({ input, kinds }) => {
    const lists = [...new Set(readings(input))];
    expect(lists).toHaveLength(1);
    expect((JSON.parse(lists[0]!) as Array<{ kind: string }>).map((f) => f.kind)).toEqual(kinds);
  });

  it('gives one list from every corner of a plan that reads the same from two corners: the corner least in x, then y, is first', () => {
    // An S-shaped plan, the same turned half way round, fitted with walls 0 and 4 as gables and judged with them as eaves:
    // the roof has the same fault at each of the two, and the list names one. Which one is not by where the list starts.
    const ring = [[4.35, 0], [4.35, 1.7], [5.8, 1.7], [5.8, 5], [1.45, 5], [1.45, 3.3], [0, 3.3], [0, 0]].map(([x, y]) => ({ x: x!, y: y! }));
    const half = ['gable', 'eaves', 'eaves', 'eaves'] as const;
    const { outline, faces } = fitted({ ring, edges: [...half, ...half], pitch: 35 });
    expect(outline.ring).toHaveLength(8);
    const lists = [...new Set(readingsOf({ ...outline, edges: outline.edges.map((e) => (e === 'gable' ? 'eaves' as const : e)) }, faces))];
    expect(lists).toHaveLength(1);
    expect((JSON.parse(lists[0]!) as Array<{ kind: string }>).map((f) => f.kind)).toContain('past');
  });

  it('gives a plan and its mirror image the same faults, on the four plans and the fit\'s plans', () => {
    // Mirrored, the same corners in the same order run the other way round, so each wall keeps its number.
    for (const { name, input } of [...TWO_VERDICTS, ...NO_VALID_CANDIDATE, ...COMMON_ROOFS]) {
      const { outline, faces } = fitted(input);
      const kinds = (o: FitRoofInput, fs: RoofFitFace[]) => checkRoof(o, fs).map((f) => `${f.kind} ${f.edge ?? ''} ${f.wall ?? ''}`);
      const mirrored = kinds({ ...outline, ring: outline.ring.map((p) => ({ x: -p.x, y: p.y })) }, faces.map((f) => ({ ...f, ring: f.ring.map((p) => ({ ...p, x: -p.x })) })));
      expect([name, mirrored]).toEqual([name, kinds(outline, faces)]);
    }
  });

  it('gives one list of faults from every corner and both ways round on the fit\'s plans', () => {
    for (const { name, input } of [...NO_VALID_CANDIDATE, ...COMMON_ROOFS]) expect([name, new Set(readings(input)).size]).toEqual([name, 1]);
  });

  it('does not read the main part\'s own slope, behind its gable wall\'s line, as past the wing\'s ridge', () => {
    // The lean-to turned 45 degrees: the wing's eaves wall governs the house in front of it as far as the main part's gable
    // line; the main part's slope is behind that line. The same plan at 23 degrees is the same roof.
    expect(JSON.parse(readings(TWO_VERDICTS[0]!.input)[0]!)).toEqual([]);
    const at23 = NO_VALID_CANDIDATE.find((p) => p.name === 'gable end end 45 8,5 4.5,2 23 lean-to WHOLE')!;
    expect(JSON.parse(readings(at23.input)[0]!)).toEqual([]);
  });
});
