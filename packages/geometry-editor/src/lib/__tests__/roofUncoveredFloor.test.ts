// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A fitted roof whose outline leaves some of the storey's floor under no roof (`roofUncoveredWarnings`): the outline put a step
// under 0.3 m on the roof's own line. The roof shows a warning that names the strip, its walls and the fix; the fix, done
// as the assessor does it, clears it. A strip no wider on average than a corner the outline drops (2 cm), or under the
// 0.01 m² the warning shows, is no strip. The Elements row shows the fix alone (`shortFix`), so the fix names its walls.

import { describe, expect, it } from 'vitest';
import { dismissUndoToast } from '../undoToast';
import { refitRoof } from '../hemieBundles';
import { drawRoofPart, roofParameters, roofUncoveredWarnings, type RoofParameters } from '../roofPart';
import { createGeometryStore } from '../../stores/geometryStore';
import { shortFix } from '../../components/canvas/elementsZonesPanelModel';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

type XY = [number, number];
type Store = ReturnType<typeof createGeometryStore>;
const turn = (deg: number, places: number) => ([x, y]: XY): XY => {
  const [c, s, k] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180), 10 ** places];
  return [Math.round((x * c - y * s) * k) / k, Math.round((x * s + y * c) * k) / k];
};
const sweep = [0, 17, 33, 90, 229].flatMap((deg) => [2, 3].map((places) => ({ deg, places })));

/** A store with a wall along each pair of `corners` (turned by `to`) and a fitted roof over them, its point `at`. */
function roofed(corners: Array<[string, XY]>, at: XY, to: (p: XY) => XY, edges: RoofParameters['edges'] = {}): Store {
  const s = createGeometryStore();
  s.getState().addZone({ name: 'Zone 1', floorArea: 60, height: 2.5, volume: 150 });
  const zoneId = s.getState().zones[0]!.id;
  s.getState().addElements(corners.map(([name, a], i) => {
    const [p, q] = [to(a), to(corners[(i + 1) % corners.length]![1])];
    return { name, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ x: p[0], y: p[1], z: 0 }, { x: q[0], y: q[1], z: 0 }],
      width: Math.hypot(q[0] - p[0], q[1] - p[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0 };
  }) as never);
  const [x, y] = to(at);
  const drawn = drawRoofPart(s.getState(), { level: 0, at: { x, y }, edges } as RoofParameters);
  if ('problem' in drawn) throw new Error(drawn.problem);
  s.getState().saveToHistory();
  dismissUndoToast();
  return s;
}
const anchorOf = (s: Store) => Object.values(s.getState().elementsById).find((e) => roofParameters(e))!;
/** The roof's warnings, as the Elements panel lists them. */
/** The roof's floor warnings, as the Elements panel lists them: a strip, or the check that could not run (`polygonClipFailures`). */
const warnings = (s: Store) => s.getState().validateElement(anchorOf(s)).warnings.map((w) => w.message).filter((m) => /does not cover .* of floor|covers the floor/.test(m))
  .map((m) => m.slice(Math.max(0, m.indexOf("'Roof 1' does not cover"))));
const named = (s: Store, name: string) => Object.values(s.getState().elementsById).find((e) => e.name === name)!;
/** The fix as the assessor does it: each wall in `moves` moved to its new ends (turned by `to`), `removes` deleted, then Refit. */
function moveWalls(s: Store, to: (p: XY) => XY, moves: Record<string, [XY, XY]>, removes: string[]) {
  for (const [name, ends] of Object.entries(moves)) {
    const wall = named(s, name);
    s.getState().updateElement(wall.id, { coordinates: ends.map((q, i) => ({ ...wall.coordinates[i]!, x: to(q)[0], y: to(q)[1] })) } as never);
  }
  s.getState().removeElements(removes.map((name) => named(s, name).id));
  const drawn = refitRoof(s, anchorOf(s).id, false);
  if ('problem' in drawn) throw new Error(drawn.problem);
}

describe('a roof that leaves some of the floor under no roof', () => {
  // An 8 × 6 house, its front 0.25 m in for its last 3 m. Front a's line would run the roof 0.25 m past Front b, so the
  // front goes on Front b's line: by hand, 5 × 0.25 = 1.25 m² of floor by Front a has no roof over it.
  const house: Array<[string, XY]> = [['Front a', [0, 0]], ['Step', [5, 0]], ['Front b', [5, 0.25]], ['East', [8, 0.25]], ['Rear', [8, 6]], ['West', [0, 6]]];

  it('names the strip, the walls and the fix, at each bearing', () => {
    for (const { deg, places } of sweep) {
      // A turned plan rounded to 1 cm moves the strip's sides by up to 5 mm each, along its 5 m: 1.25 ± 0.05 m².
      const said = warnings(roofed(house, [4, 3], turn(deg, places)));
      const what = `${deg}° to ${places} places`;
      expect(said, what).toHaveLength(1);
      const [, area] = said[0]!.match(/^'Roof 1' does not cover ([\d.]+) m² of floor beside Front a\. Put Front a in line with Front b, delete Step, then refit the roof, or draw the roof planes\.$/) ?? [];
      expect(Math.abs(Number(area) - 1.25), `${what}: ${said[0]}`).toBeLessThan(0.051);
    }
  });

  it('the fix: Front a moved onto the line of Front b, Step deleted and the roof refitted, leaves no warning', () => {
    const s = roofed(house, [4, 3], (p) => p);
    // Front a, and West's end at it, moved 0.25 m in; Step, now no length, deleted; then Refit, as the roof editor offers it.
    const [frontA, west, step] = [named(s, 'Front a'), named(s, 'West'), named(s, 'Step')];
    s.getState().updateElement(frontA.id, { coordinates: frontA.coordinates.map((q) => ({ ...q, y: 0.25 })) } as never);
    s.getState().updateElement(west.id, { coordinates: [west.coordinates[0]!, { ...west.coordinates[1]!, y: 0.25 }] } as never);
    s.getState().removeElements([step.id]);
    const drawn = refitRoof(s, anchorOf(s).id, false);
    if ('problem' in drawn) throw new Error(drawn.problem);
    expect(warnings(s)).toEqual([]);
    // By hand: the roof covers the floor, 8 × 5.75 = 46 m².
    const outline = roofParameters(anchorOf(s))!.outline!;
    expect(Math.abs(outline.reduce((sum, q, i) => sum + q.x * outline[(i + 1) % outline.length]!.y - outline[(i + 1) % outline.length]!.x * q.y, 0)) / 2).toBeCloseTo(46, 2);
  });

  it('the fix at a turned bearing: Front a moved onto the line of Front b, Step deleted and the roof refitted, leaves no warning', () => {
    const to = turn(33, 2);
    const s = roofed(house, [4, 3], to);
    expect(warnings(s)).toHaveLength(1);
    moveWalls(s, to, { 'Front a': [[0, 0.25], [5, 0.25]], West: [[0, 6], [0, 0.25]] }, ['Step']);
    expect(warnings(s)).toEqual([]);
  });

  it('a stair of three 0.1 m steps: one strip by the walls the roof is not on', () => {
    // By hand: the front on the line of Front 1 or of Front 4 by the order the steps merge in. On Front 4's (0.3 m in):
    // 2 × 0.3 + 2 × 0.2 + 2 × 0.1 = 1.2 m² by Front 1, Front 2 and Front 3. On Front 1's line the roof would run 0.3 m
    // past Front 4, which the outline does not take.
    const stair: Array<[string, XY]> = [['Front 1', [0, 0]], ['Step 1', [2, 0]], ['Front 2', [2, 0.1]], ['Step 2', [4, 0.1]], ['Front 3', [4, 0.2]], ['Step 3', [6, 0.2]],
      ['Front 4', [6, 0.3]], ['East', [10, 0.3]], ['Rear', [10, 6]], ['West', [0, 6]]];
    expect(warnings(roofed(stair, [5, 3], (p) => p, { East: 'gable', West: 'gable' }))).toEqual([
      "'Roof 1' does not cover 1.20 m² of floor beside Front 1, Front 2 and Front 3. Put Front 1, Front 2 and Front 3 in line with Front 4, delete Step 1, Step 2 and Step 3, then refit the roof, or draw the roof planes.",
    ]);
    // The fix: Front 1, Front 2 and Front 3, and West's end, moved onto Front 4's line; the steps deleted; Refit.
    const s = roofed(stair, [5, 3], (p) => p, { East: 'gable', West: 'gable' });
    moveWalls(s, (p) => p, { 'Front 1': [[0, 0.3], [2, 0.3]], 'Front 2': [[2, 0.3], [4, 0.3]], 'Front 3': [[4, 0.3], [6, 0.3]], West: [[0, 6], [0, 0.3]] }, ['Step 1', 'Step 2', 'Step 3']);
    expect(warnings(s)).toEqual([]);
  });

  it('a strip no wider on average than 2 cm is no strip: a front drawn in two walls 1.5 cm off line', () => {
    // The outline drops the corner between them (within 2 cm of its neighbours' line): by hand it leaves a sliver of
    // 10 × 0.015 / 2 = 0.075 m², on average 0.0075 m wide, under no roof. Read against the plan's 1 mm, it would be a strip.
    const kinked: Array<[string, XY]> = [['Front a', [0, 0]], ['Front b', [5, 0.015]], ['East', [10, 0]], ['Rear', [10, 6]], ['West', [0, 6]]];
    expect(warnings(roofed(kinked, [5, 3], (p) => p))).toEqual([]);
    // A step of 0.06 m in, past the 0.05 m the roof may run past a wall, goes on Front b's line: a strip 0.06 m wide,
    // 7 × 0.06 = 0.42 m² by hand.
    const step: Array<[string, XY]> = [['Front a', [0, 0]], ['Step', [7, 0]], ['Front b', [7, 0.06]], ['East', [10, 0.06]], ['Rear', [10, 6]], ['West', [0, 6]]];
    expect(warnings(roofed(step, [5, 3], (p) => p))).toEqual([
      "'Roof 1' does not cover 0.42 m² of floor beside Front a. Put Front a in line with Front b, delete Step, then refit the roof, or draw the roof planes.",
    ]);
  });

  it('a short wall across an inside corner, which the outline takes into the corner, by the same rule', () => {
    // An L plan, its inside corner cut by Cut, 0.21 m each way (0.297 m long): the outline takes the corner of Rear A and
    // Side B, so by hand 0.21 × 0.21 / 2 = 0.02 m² by Cut has no roof over it, on average 0.06 m wide. Cut, under 0.3 m,
    // is no wall to put in line: the fix is the roof planes.
    const cut = (d: number): Array<[string, XY]> => [['Front', [0, 0]], ['East', [8, 0]], ['Rear A', [8, 3]], ['Cut', [5 + d, 3]], ['Side B', [5, 3 + d]], ['Rear B', [5, 6]], ['West', [0, 6]]];
    expect(warnings(roofed(cut(0.21), [2, 2], (p) => p))).toEqual(["'Roof 1' does not cover 0.02 m² of floor beside Cut. Draw the roof planes."]);
    // Cut 0.099 m each way: by hand 0.0049 m², which shows as 0.00 m², so no warning.
    expect(warnings(roofed(cut(0.099), [2, 2], (p) => p))).toEqual([]);
  });

  it('a roof that covers the floor shows no warning: a step out goes on the outer line, a step of 0.3 m stays', () => {
    for (const house of [
      [['Front a', [0, 0]], ['Step', [7, 0]], ['Front b', [7, 0.04]], ['East', [10, 0.04]], ['Rear', [10, 6]], ['West', [0, 6]]],
      [['Front a', [0, 0]], ['Step', [7, 0]], ['Front b', [7, 0.3]], ['East', [10, 0.3]], ['Rear', [10, 6]], ['West', [0, 6]]],
    ] as Array<Array<[string, XY]>>) expect(warnings(roofed(house, [5, 3], (p) => p))).toEqual([]);
  });

  it('two strips: a warning each, its fix whole in the Elements row', () => {
    // Two steps out, 0.25 m each, at the two ends of the front: the roof goes on Front b's line, so by hand
    // 2 × 0.25 = 0.50 m² beside Front a, and the same beside Front c, have no roof over them. Each is its own warning.
    const two: Array<[string, XY]> = [['Front a', [0, 0]], ['Step a', [2, 0]], ['Front b', [2, 0.25]], ['Step c', [8, 0.25]], ['Front c', [8, 0]], ['East', [10, 0]], ['Rear', [10, 6]], ['West', [0, 6]]];
    const s = roofed(two, [5, 3], (p) => p);
    expect(roofUncoveredWarnings(anchorOf(s), s.getState().elementsById)).toEqual([
      "'Roof 1' does not cover 0.50 m² of floor beside Front a. Put Front a in line with Front b, delete Step a, then refit the roof, or draw the roof planes.",
      "'Roof 1' does not cover 0.50 m² of floor beside Front c. Put Front c in line with Front b, delete Step c, then refit the roof, or draw the roof planes.",
    ]);
    // The roof's row shows both, each with its own fix, which names its walls.
    expect(warnings(s).map((said) => shortFix(said, anchorOf(s)))).toEqual([
      'Put Front a in line with Front b, delete Step a, then refit the roof, or draw the roof planes',
      'Put Front c in line with Front b, delete Step c, then refit the roof, or draw the roof planes',
    ]);
  });
});
