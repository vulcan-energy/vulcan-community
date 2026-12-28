// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A mono (one-slope) roof over a stepped plan is one wing: one plane covers the whole outline, so
// the fit does not cut it into wings (`fitRoof`). A room under it takes a length, a run-on joins
// it to the roof behind, it has no junction to swap, and its room covers the whole plan. A model an
// earlier fit saved with Room over naming one of the wings it cut opens with Room over set to Whole
// roof (`monoWingsOnOpen`).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { fitRoof, type RoofEdgeType, type RoofFit } from '../fitRoof';
import { getHemieBundle } from '../hemieBundles';
import { drawRoofPart, fitRoofPart, roofFaultIssue, roofParameters, roofRoom, roofSpan, roofWings, shapeEdges, type RoofParameters } from '../roofPart';
import { roofPartSpaces } from '../roofPartSpace';
import { createGeometryStore } from '../../stores/geometryStore';
import { roofOutline, storeyOutline } from './drawnOutline';
import { registerFakeFabricPresets } from './fakeFabricPresets';
import { planStore, turnedPlan, type LowerPlan } from './lowerPlans';
import { asOlderWriter } from './olderWriter';

registerFakeFabricPresets();

type P = { x: number; y: number };
const ok = (fit: RoofFit | { problem: string }): RoofFit => {
  if ('problem' in fit) throw new Error(fit.problem);
  return fit;
};
const planArea = (ring: P[]) => Math.abs(ring.reduce((s, p, i) => s + p.x * ring[(i + 1) % ring.length]!.y - ring[(i + 1) % ring.length]!.x * p.y, 0)) / 2;
/** Turned `deg` about the origin and stored to the centimetre, as a map or the address estimate draws it. */
const turned = (ring: P[], deg: number) => ring.map(({ x, y }) => {
  const t = (deg * Math.PI) / 180;
  return { x: Math.round((x * Math.cos(t) - y * Math.sin(t)) * 100) / 100, y: Math.round((x * Math.sin(t) + y * Math.cos(t)) * 100) / 100 };
});
const fixture = (name: string) => readFileSync(resolve(__dirname, `../../../../../crates/vulcan-model-transform/tests/fixtures/rooms_per_part/${name}.csv`), 'utf8');
const opened = (csv: string) => {
  const store = createGeometryStore();
  const { notices, warnings } = store.getState().loadFromCSV(csv);
  return { store, notices, warnings };
};
/** A store with one zone and a storey of 2.5 m walls round `corners`, each wall named and running to the next corner. */
const wallsStore = (corners: Array<[string, [number, number]]>) => {
  const s = createGeometryStore();
  s.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
  const zoneId = s.getState().zones[0]!.id;
  s.getState().addElements(corners.map(([name, a], i) => {
    const b = corners[(i + 1) % corners.length]![1];
    return { name, type: 'BuildingElementOpaque', parent_element: null, zoneId, coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
      width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0 };
  }) as never);
  return s;
};
/** The plan area of the roof's drawn slopes (m²). */
const slopeArea = (store: ReturnType<typeof createGeometryStore>) => Object.values(store.getState().elementsById)
  .filter((e) => getHemieBundle(e)?.kind === 'roof' && getHemieBundle(e)!.role.split(':')[0] === 'slope' && (e.coordinates?.length ?? 0) >= 3)
  .reduce((sum, e) => sum + planArea(e.coordinates as P[]), 0);
/** The roof's anchor: the element that holds its parameters. */
const roofAnchor = (store: ReturnType<typeof createGeometryStore>) => Object.values(store.getState().elementsById).find((e) => roofParameters(e))!;
const roomAnchor = (store: ReturnType<typeof createGeometryStore>) => {
  const all = Object.values(store.getState().elementsById);
  return all.find((e) => roofParameters(e)?.use === 'room')!;
};

describe('a mono roof over a stepped plan is one wing', () => {
  // 8 × 4 m, low along the front, its high side 0.5 m deeper over its west 5 m.
  const lean: P[] = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 4 }, { x: 5, y: 4 }, { x: 5, y: 4.5 }, { x: 0, y: 4.5 }];
  const edges: RoofEdgeType[] = ['eaves', 'gable', 'gable', 'gable', 'gable', 'gable'];

  // The same with its front 1.5 cm out over its east 3 m: within the fit's own tolerance, the front is one line of eaves.
  const jogged: P[] = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: -0.015 }, { x: 8, y: -0.015 }, { x: 8, y: 4 }, { x: 5, y: 4 }, { x: 5, y: 4.5 }, { x: 0, y: 4.5 }];
  const joggedEdges: RoofEdgeType[] = ['eaves', 'gable', 'eaves', 'gable', 'gable', 'gable', 'gable', 'gable'];

  it('one wing, no junction, no wings for Room over; one face over the whole plan, at every bearing', () => {
    for (const deg of [0, 23, 229]) {
      const jog = turned(jogged, deg);
      expect([deg, ok(fitRoof({ ring: jog, edges: joggedEdges, pitch: 30 })).wings.length]).toEqual([deg, 1]);
      const ring = turned(lean, deg);
      for (const junction of [undefined, 0, 1]) {
        const fit = ok(fitRoof({ ring, edges, pitch: 30, junction }));
        expect([deg, junction, fit.wings.length, fit.junctionAt, roofWings(fit)]).toEqual([deg, junction, 1, null, []]);
        expect(fit.faces).toHaveLength(1);
        expect(planArea(fit.faces[0]!.ring)).toBeCloseTo(planArea(ring), 2);
        // Its ridge and section are the 8 × 4 m part's, as the cut drew them.
        // A junction the roof holds does not count: the cut, ridge and section are the fit's own.
        expect([deg, junction, roofSpan(fit).w, roofSpan(fit).length]).toEqual([deg, junction, expect.closeTo(4, 1), expect.closeTo(8, 1)]);
        expect(fit.section).toEqual(ok(fitRoof({ ring, edges, pitch: 30 })).section);
      }
    }
  });

  it('an L with a slope on each side keeps its two wings', () => {
    const fit = ok(fitRoof({ ring: lean, edges: ['eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable'], pitch: 30 }));
    expect(fit.wings.length).toBeGreaterThan(1);
  });

  it('Gable, Hipped and Half-hip picked on a mono roof over an L put the ends of each arm where they are on any L', () => {
    // 8 × 4 m, with a 3 × 6 m arm out at the back of its west end; mono, low along West, the longest wall.
    let n = 0;
    const wall = (name: string, a: [number, number], b: [number, number]) => ({
      id: `w${(n += 1)}`, name, type: 'BuildingElementOpaque', parent_element: null,
      coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
      width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
    }) as unknown as Element;
    const corners: Array<[string, [number, number]]> = [['Front', [0, 0]], ['East', [8, 0]], ['RearA', [8, 4]], ['ArmE', [3, 4]], ['ArmN', [3, 10]], ['West', [0, 10]]];
    const outline = storeyOutline(corners.map(([name, a], i) => wall(name, a, corners[(i + 1) % corners.length]![1])), 0, { x: 4, y: 2 })!;
    const at = { level: 0, at: { x: 4, y: 2 } };
    const mono = shapeEdges(outline, null, 'mono');
    expect(mono.West).toBe('eaves');
    const fit = ok(fitRoofPart(outline, { ...at, edges: mono }));
    expect(fit.wings).toHaveLength(1);
    const ends = { Front: 'eaves', East: 'gable', RearA: 'eaves', ArmE: 'eaves', ArmN: 'gable', West: 'eaves' };
    expect(shapeEdges(outline, fit, 'gable')).toEqual(ends);
    expect(shapeEdges(outline, fit, 'half-hip')).toEqual({ ...ends, East: 'half-hip', ArmN: 'half-hip' });
    expect(shapeEdges(outline, fit, 'hipped')).toEqual(Object.fromEntries(corners.map(([name]) => [name, 'eaves'])));
  });

  it('an arm no slope reaches is refused, and the problem names the wall to set to eaves; set so, the roof draws over all of the plan', () => {
    // 8 × 4 m, low along the front, with a 2 × 3 m arm out in front whose walls are all gables: no slope is over the arm.
    const s = wallsStore([['FrontW', [0, 0]], ['ArmW', [3, 0]], ['ArmS', [3, -3]], ['ArmE', [5, -3]], ['FrontE', [5, 0]], ['East', [8, 0]], ['Rear', [8, 4]], ['West', [0, 4]]]);
    const p = { level: 0, at: { x: 4, y: 2 }, edges: { FrontW: 'eaves', ArmW: 'gable', ArmS: 'gable', ArmE: 'gable', FrontE: 'eaves', East: 'gable', Rear: 'gable', West: 'gable' } } as RoofParameters;
    const refused = drawRoofPart(s.getState(), p);
    // The arm's two side walls are alike: the fit names the first it reads from its first corner (`firstCorner`).
    expect('problem' in refused && refused.problem).toBe('No slope covers the part of the roof beside ArmW. Set ArmW to eaves, or draw the roof planes.');
    // As the assessor does it: ArmW set to eaves, and the roof drawn.
    const drawn = drawRoofPart(s.getState(), { ...p, edges: { ...p.edges, ArmW: 'eaves' } });
    expect('problem' in drawn ? drawn.problem : null).toBeNull();
    expect(slopeArea(s)).toBeCloseTo(38, 2);
  });

  it('an arm with only gables out from one of two sides with eaves is refused, and no one wall set to eaves draws it sound; a saved model with such a roof opens with it kept and the problem named', () => {
    // 10 × 6 m, eaves front and rear, with a 3 × 3 m arm out in front whose walls are all gables. Run on
    // over the arm, the rear slope would rise past the ridge (1.73 m) to 5.20 m.
    const corners: Array<[string, [number, number]]> = [['FrontW', [0, 0]], ['ArmW', [3, 0]], ['ArmS', [3, -3]], ['ArmE', [6, -3]], ['FrontE', [6, 0]], ['East', [10, 0]], ['Rear', [10, 6]], ['West', [0, 6]]];
    const edges = { FrontW: 'eaves', ArmW: 'gable', ArmS: 'gable', ArmE: 'gable', FrontE: 'eaves', East: 'gable', Rear: 'eaves', West: 'gable' } as RoofParameters['edges'];
    const p = { level: 0, at: { x: 5, y: 3 }, edges } as RoofParameters;
    const problem = 'The slope from Rear rises past the ridge. Draw the roof planes.';
    const s = wallsStore(corners);
    const refused = drawRoofPart(s.getState(), p);
    expect('problem' in refused && refused.problem).toBe(problem);
    // No arm wall set to eaves draws a sound roof: ArmW or ArmE gives a slope that rises to a step and stops, and ArmS
    // takes the front slope off FrontE's eaves, so it drops to them inside the house. The step's row names the other side.
    const row = (set: RoofParameters['edges']) => {
      const each = wallsStore(corners);
      const drawn = drawRoofPart(each.getState(), { ...p, edges: { ...edges, ...set } });
      return 'problem' in drawn ? drawn.problem : roofFaultIssue(roofAnchor(each), Object.values(each.getState().elementsById), each.getState());
    };
    expect(['ArmW', 'ArmS', 'ArmE'].map((arm) => [arm, row({ [arm]: 'eaves' })])).toEqual([
      ['ArmW', 'The slope from ArmW steps up from the roof beside it with no wall under the step. Set ArmE to eaves, or change the roof planes.'],
      ['ArmS', 'The slope from FrontE drops to its eaves inside the house. Change the roof planes.'],
      ['ArmE', 'The slope from ArmE steps up from the roof beside it with no wall under the step. Set ArmW to eaves, or change the roof planes.'],
    ]);
    // The fix the step's row names: ArmW and ArmE both eaves draw a sound roof.
    expect(row({ ArmW: 'eaves', ArmE: 'eaves' })).toBeNull();
    // An earlier refusal named ArmS: the roof it draws over all of the plan, as a model saved then holds it.
    const drawn = drawRoofPart(s.getState(), { ...p, edges: { ...edges, ArmS: 'eaves' } });
    if ('problem' in drawn) throw new Error(drawn.problem);
    expect(slopeArea(s)).toBeCloseTo(69, 2);

    // A model an earlier fit saved with the arm's walls all gables (its planes are kept as saved): it
    // opens with the roof kept and the problem in the open's warnings; the model is not blocked.
    const anchor = s.getState().elementsById[drawn.anchorId]!;
    const tag = getHemieBundle(anchor)!;
    s.getState().writeAs('derived', () => s.getState().updateElement(anchor.id, {
      extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, edges } } },
    } as Partial<Element>));
    const { store, warnings } = opened(asOlderWriter(s.getState().generateCSV({ allowUnresolvedMigration: true })));
    expect(warnings).toContain(`Vulcan could not draw ${tag.bundle_name} again, so the roof keeps its saved planes. ${problem}`);
    expect(slopeArea(store)).toBeCloseTo(69, 2);
    // The fix it names starts as the assessor starts it: a plane edit saves the roof as drawn, and the model opens with no
    // warning. The kept planes are then read as drawn: the row names what is wrong with them (planes moved to a sound
    // roof's clear such a row: roofFaults.test.ts, "planes the assessor drew are read as drawn").
    const reopened = roofAnchor(store);
    store.getState().updateElement(reopened.id, { extra_json: { ...reopened.extra_json, hemie_bundle: { ...getHemieBundle(reopened)!, parameters: { ...roofParameters(reopened)!, drawn: true } } } } as Partial<Element>);
    const saved = opened(store.getState().generateCSV());
    expect(saved.warnings).toEqual([]);
    const rows = Object.values(saved.store.getState().elementsById).flatMap((e) => saved.store.getState().validateElement(e).issues.map((i) => i.message)).filter((m) => /roof planes\.$/.test(m));
    expect([...new Set(rows)]).toEqual(["Roof 1 FrontE slope (BuildingElementOpaque): 'Roof 1 FrontE slope' drops to its eaves over an opening in the walls. Draw a wall under its eaves, or change the roof planes."]);
  });

  it('Mono on a plus-shaped plan sets an arm end low, so its one slope covers all of the plan', () => {
    // Five 3 × 3 m squares: a centre and four arms. Every wall is 3 m.
    const plus: Array<[number, number]> = [[3, 0], [6, 0], [6, 3], [9, 3], [9, 6], [6, 6], [6, 9], [3, 9], [3, 6], [0, 6], [0, 3], [3, 3]];
    for (const deg of [0, 229]) {
      const pts = turned(plus.map(([x, y]) => ({ x, y })), deg);
      const s = wallsStore(pts.map((q, i) => [`W${i}`, [q.x, q.y]]));
      const at = turned([{ x: 4.5, y: 4.5 }], deg)[0]!;
      const outline = storeyOutline(Object.values(s.getState().elementsById), 0, at)!;
      const edges = shapeEdges(outline, null, 'mono');
      // One eaves, at the end of an arm (W0, W3, W6 or W9; at a bearing, the one the centimetres make longest).
      const low = Object.entries(edges).filter(([, t]) => t === 'eaves').map(([w]) => w);
      expect([deg, low.length, ['W0', 'W3', 'W6', 'W9'].includes(low[0]!)]).toEqual([deg, 1, true]);
      const drawn = drawRoofPart(s.getState(), { level: 0, at, edges } as RoofParameters);
      expect([deg, 'problem' in drawn ? drawn.problem : null]).toEqual([deg, null]);
      expect(slopeArea(s)).toBeCloseTo(45, 1);
    }
  });

  it('Gable on an H whose link is shorter than it is wide keeps the link\'s walls eaves, so the link has a roof', () => {
    // Two 3 × 9 m bars joined at their middles by a link 2 m long and 3 m wide; at a bearing, out by up to 3 cm, as a map draws it.
    const h: Array<[number, number]> = [[0, 0], [3, 0], [3, 3], [5, 3], [5, 0], [8, 0], [8, 9], [5, 9], [5, 6], [3, 6], [3, 9], [0, 9]];
    const jitter = [0.03, -0.02, 0.01, -0.03, 0.02, 0, -0.01, 0.03, -0.02, 0.01, 0.02, -0.03];
    const pts = turned(h.map(([x, y], i) => ({ x: x + jitter[i]!, y: y - jitter[(i + 5) % 12]! })), 229);
    const at = turned([{ x: 1.5, y: 4.5 }], 229)[0]!;
    for (const shape of ['gable', 'half-hip'] as const) {
      const s = wallsStore(pts.map((q, i) => [`W${i}`, [q.x, q.y]]));
      const outline = storeyOutline(Object.values(s.getState().elementsById), 0, at)!;
      const edges = shapeEdges(outline, ok(fitRoofPart(outline, { level: 0, at })), shape);
      expect([shape, edges.W2, edges.W8]).toEqual([shape, 'eaves', 'eaves']);
      const drawn = drawRoofPart(s.getState(), { level: 0, at, edges } as RoofParameters);
      expect([shape, 'problem' in drawn ? drawn.problem : null]).toEqual([shape, null]);
      expect(slopeArea(s)).toBeCloseTo(planArea(pts), 1);
    }
  });

  it('a room under the roof with a 0.5 m step takes a length of 2 m', () => {
    const { store } = opened(fixture('lean_to_step_500_mm'));
    const anchor = roomAnchor(store);
    const p = { ...roofParameters(anchor)!, roomLength: 2 } as RoofParameters;
    const outline = roofOutline(Object.values(store.getState().elementsById), p)!;
    const room = roofRoom(outline, p, ok(fitRoofPart(outline, p)));
    expect(room && !('problem' in room) && room.l).toBe(2);
    // As the assessor types it: the roof draws.
    const drawn = drawRoofPart(store.getState(), p, store.getState().elementsById[anchor.id]);
    expect('problem' in drawn ? drawn.problem : null).toBeNull();
  });

  it('a step past a gable end is under the slope too', () => {
    // 8 × 4 m, low along the front, with 1 × 2 m past its east gable at the back: the earlier fit left that part with no roof.
    const ring: P[] = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 2 }, { x: 9, y: 2 }, { x: 9, y: 4 }, { x: 0, y: 4 }];
    for (const deg of [0, 23, 229]) {
      const plan = turned(ring, deg);
      const fit = ok(fitRoof({ ring: plan, edges, pitch: 30 }));
      expect([deg, fit.wings.length, fit.faces.length, fit.faces.reduce((sum, f) => sum + planArea(f.ring), 0)]).toEqual([deg, 1, 1, expect.closeTo(planArea(plan), 3)]);
    }
  });

  it('a room under the roof at three depths is under the whole roof, and the open says how its floor area changed', () => {
    const { store, notices } = opened(fixture('lean_to_three_depths'));
    const anchor = roomAnchor(store);
    const p = roofParameters(anchor)!;
    const outline = roofOutline(Object.values(store.getState().elementsById), p)!;
    const fit = ok(fitRoofPart(outline, p));
    expect([fit.wings.length, roofWings(fit)]).toEqual([1, []]);
    // The 0.93 × 0.32 m recess at the back, with no eaves of its own, is under the slope.
    const floor = roofPartSpaces(Object.values(store.getState().elementsById)).find((r) => r.bundleId === getHemieBundle(anchor)!.bundle_id)!.floorArea;
    expect(floor).toBeCloseTo(planArea(outline.edges.map((e) => e.a)), 2);
    expect(notices.join('\n')).toMatch(/Vulcan drew Roof 2 again[^\n]* The room's floor area changed from 24\.11 m² to 24\.41 m²\./);
  });

  it('a lean-to with a step at its end runs on into the house roof behind it', () => {
    // A house 10 × 6 with gable ends, and a lean-to on its rear wall from x 2 to 8 that steps out 1 m past x 8 beyond y 7.
    const part = (name: string, ring: Array<[number, number]>, heights: Array<number | null>): LowerPlan['els'] => {
      const points = ring.map(([x, y]) => ({ x, y, z: 0 }));
      return [
        ...points.flatMap((a, i) => {
          const b = points[(i + 1) % points.length]!;
          return heights[i] == null ? [] : [{ name: `${name}${i}`, type: 'BuildingElementOpaque', coordinates: [a, b], width: Math.hypot(b.x - a.x, b.y - a.y), height: heights[i]!, area: 1, pitch: 90, orientation360: 0, base_height: 0, parent_element: null }];
        }),
        { name: `${name}f`, type: 'BuildingElementGround', coordinates: points, pitch: 180, orientation360: 0, base_height: 0, area: 1, floor_type: 'Slab_no_edge_insulation', parent_element: null },
      ] as LowerPlan['els'];
    };
    const plan: LowerPlan = {
      els: [...part('h', [[0, 0], [10, 0], [10, 6], [8, 6], [2, 6], [0, 6]], [2.5, 2.5, 2.5, 2.5, 2.5, 2.5]),
        ...part('e', [[2, 6], [8, 6], [8, 7], [9, 7], [9, 9], [2, 9]], [null, 2.2, 2.2, 2.2, 2.2, 2.2])],
      at: [[5, 3], [5, 8]],
    };
    for (const deg of [0, 23]) {
      const { els, at } = turnedPlan(plan, deg, 2);
      const s = planStore(els);
      const house = drawRoofPart(s.getState(), { level: 0, at: at(plan.at[0]!), edges: { h1: 'gable', h5: 'gable' } } as RoofParameters);
      if ('problem' in house) throw new Error(house.problem);
      // Mono: low along the far side, at 40° so it rises over the house wall's head.
      const ext = drawRoofPart(s.getState(), { level: 0, at: at(plan.at[1]!), pitchChoice: 40, edges: { e1: 'gable', e2: 'gable', e3: 'gable', e4: 'eaves', e5: 'gable' } } as RoofParameters);
      expect([deg, 'problem' in ext ? ext.problem : null]).toEqual([deg, null]);
    }
  });
});

describe('a room an earlier fit saved over one wing of a mono roof', () => {
  /** lean_to_step_500_mm with Room over naming `wall`, as an earlier editor saved it (no writer stamp). */
  const savedOver = (wall: string) => {
    const { store } = opened(fixture('lean_to_step_500_mm'));
    const anchor = roomAnchor(store);
    const tag = getHemieBundle(anchor)!;
    store.getState().writeAs('derived', () => store.getState().updateElement(anchor.id, {
      extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, roomWing: wall } } },
    } as Partial<Element>));
    return store.getState().generateCSV({ allowUnresolvedMigration: true });
  };

  it('opens with Room over set to Whole roof, and the notice says so', () => {
    // Ext E closed the 4 × 3 m wing the earlier fit cut, beside the 2 × 0.5 m strip along the step: the East wing.
    const { store, notices, warnings } = opened(asOlderWriter(savedOver('Ext E')));
    expect(roofParameters(roomAnchor(store))!.roomWing).toBeUndefined();
    expect(notices.join('\n')).toContain('Roof 2 Room over is now Whole roof, because an earlier version cut the one slope of Roof 2 into wings');
    expect(warnings.join('\n')).not.toMatch(/Room over names|could not draw/);
  });

  it('a room under the main part of a roof stepped at its end runs on over the step, and the open names its new floor area', () => {
    // 8 × 4 m, low along the front, with 1 × 2 m past its east end at the back: an earlier fit drew the room under the 8 × 4 m wing.
    let n = 0;
    const wall = (name: string, a: [number, number], b: [number, number]) => ({
      id: `w${(n += 1)}`, name, type: 'BuildingElementOpaque', parent_element: null,
      coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
      width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
    }) as unknown as Element;
    const corners: Array<[string, [number, number]]> = [['Front', [0, 0]], ['East', [8, 0]], ['Step', [8, 2]], ['End', [9, 2]], ['Rear', [9, 4]], ['West', [0, 4]]];
    const s = createGeometryStore();
    s.getState().addZone({ name: 'Zone 1', floorArea: 34, height: 2.5, volume: 85 });
    const zoneId = s.getState().zones[0]!.id;
    s.getState().addElements(corners.map(([name, a], i) => ({ ...wall(name, a, corners[(i + 1) % corners.length]![1]), id: undefined, zoneId })) as never);
    const measures = { level: 0, at: { x: 4, y: 2 }, use: 'room', edges: { East: 'gable', Step: 'gable', End: 'gable', Rear: 'gable', West: 'gable' }, kneeWallHeight: 0.6, maxCeilingHeight: 2.2 } as RoofParameters;
    // The earlier draw, built here: the room 8 m long from the west end, and Room over naming the 8 × 4 m wing by its west end.
    const drawn = drawRoofPart(s.getState(), { ...measures, roomLength: 8, roomPosition: 'West' });
    if ('problem' in drawn) throw new Error(drawn.problem);
    const anchor = s.getState().elementsById[drawn.anchorId]!;
    const tag = getHemieBundle(anchor)!;
    const floorOf = (store: ReturnType<typeof createGeometryStore>) => roofPartSpaces(Object.values(store.getState().elementsById)).find((r) => r.bundleId === tag.bundle_id)!.floorArea;
    expect(floorOf(s)).toBeCloseTo(32, 1);
    s.getState().writeAs('derived', () => s.getState().updateElement(anchor.id, {
      extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, roomLength: undefined, roomPosition: undefined, roomWing: 'West' } } },
    } as Partial<Element>));
    const { store, notices } = opened(asOlderWriter(s.getState().generateCSV({ allowUnresolvedMigration: true })));
    expect(roofParameters(roomAnchor(store))!.roomWing).toBeUndefined();
    expect(floorOf(store)).toBeCloseTo(34, 1);
    const notice = notices.join('\n');
    expect(notice).toContain('Roof 1 Room over is now Whole roof, because an earlier version cut the one slope of Roof 1 into wings');
    expect(notice).toMatch(/Vulcan drew Roof 1 again[^\n]* The room's floor area changed from 32 m² to 34 m²\./);
  });

  it('a saved Junction goes, and the notice says so', () => {
    // As an earlier editor saved it after a click on the Junction chip: junction 1 on the roof over the 0.5 m step.
    const { store } = opened(fixture('lean_to_step_500_mm'));
    const anchor = roomAnchor(store);
    const tag = getHemieBundle(anchor)!;
    store.getState().writeAs('derived', () => store.getState().updateElement(anchor.id, {
      extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, junction: 1 } } },
    } as Partial<Element>));
    const { store: again, notices, warnings } = opened(asOlderWriter(store.getState().generateCSV({ allowUnresolvedMigration: true })));
    expect(roofParameters(roomAnchor(again))!.junction).toBeUndefined();
    expect(notices.join('\n')).toContain('Roof 2 Junction (swapped) is left out, because an earlier version cut the one slope of Roof 2 into wings');
    expect(warnings.join('\n')).not.toMatch(/could not draw/);
  });

  it('a roof saved as its parameters only, as an outside tool writes it, loses its Junction too', () => {
    const { store } = opened(fixture('lean_to_step_500_mm'));
    const anchor = roomAnchor(store);
    const tag = getHemieBundle(anchor)!;
    store.getState().writeAs('derived', () => store.getState().updateElement(anchor.id, {
      extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, junction: 1 } } },
    } as Partial<Element>));
    // The anchor with its parameters and no plane, its members left out.
    for (const m of Object.values(store.getState().elementsById)) if (getHemieBundle(m)?.bundle_id === tag.bundle_id && m.id !== anchor.id) store.getState().removeElement(m.id);
    store.getState().updateElement(anchor.id, { coordinates: [] } as never);
    const { store: again, notices } = opened(asOlderWriter(store.getState().generateCSV({ allowUnresolvedMigration: true })));
    expect(roofParameters(roomAnchor(again))!.junction).toBeUndefined();
    expect(notices.join('\n')).toContain('Roof 2 Junction (swapped) is left out, because an earlier version cut the one slope of Roof 2 into wings');
  });

  it('a file this writer saved is not changed', () => {
    const { store, notices } = opened(savedOver('Ext E'));
    expect(roofParameters(roomAnchor(store))!.roomWing).toBe('Ext E');
    expect(notices.join('\n')).not.toContain('Room over is now');
  });
});
