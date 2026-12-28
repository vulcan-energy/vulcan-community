// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A polygon-clipping call that fails on float noise is named to the user at each place that cuts
// (`robustClipping`, `clipOr` in fitRoof.ts): never a throw that takes the editor or the 3D view down.
// The first tests are the throws a sweep of turned plans found; the others force a failure at each place.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The function a forced failure is in (by the stack), and its operation, or null: polygon-clipping as it is. */
const fail = vi.hoisted(() => ({ in: null as string | null, op: null as string | null, calls: 0 }));
vi.mock('polygon-clipping', async (importOriginal) => {
  const mod = (await importOriginal()) as { default: Record<string, (...a: unknown[]) => unknown> };
  // Deep enough to reach the function under the cut helpers (`robustClipping`, `clipOr`, `zoneCut`).
  const deepStack = () => {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 50;
    try {
      return new Error().stack ?? '';
    } finally {
      Error.stackTraceLimit = limit;
    }
  };
  const wrap = (op: string) => (...a: unknown[]) => {
    if (fail.in && (!fail.op || fail.op === op) && deepStack().includes(fail.in)) {
      fail.calls += 1;
      throw new Error('Unable to complete output ring starting at [0, 0]');
    }
    return mod.default[op]!(...a);
  };
  const pc = { union: wrap('union'), intersection: wrap('intersection'), difference: wrap('difference'), xor: wrap('xor') };
  return { default: pc, ...pc };
});
vi.mock('../undoToast', async (importOriginal) => ({ ...await importOriginal<typeof import('../undoToast')>(), showNotice: vi.fn() }));

import { deriveWallEdgeFromRoofs } from '../wallEdgeFromRoofs';
import { deriveRoofCutout, roofFootprintIssueMessage } from '../roofCutouts';
import { buildGeometry3DPrimitives } from '../geometry3dMapper';
import { buildDormerBundleDraft, dormerHostContinuation } from '../dormerGeometry';
import { robustClipping } from '../fitRoof';
import { drawRoofPart, partRoofParameters } from '../roofPart';
import { unionPolygons } from '../polygonSync';
import { uncheckedContextNote } from '../developmentContextShading';
import { deriveFloorsFromElements } from '../floorDerivation';
import { drawHemieBundle, getHemieBundle, type BayParameters, type ConservatoryParameters } from '../hemieBundles';
import { isPlainMessageError } from '../jsonTypes';
import { showNotice } from '../undoToast';
import { createGeometryStore } from '../../stores/geometryStore';
import { registerFakeFabricPresets } from './fakeFabricPresets';
import { validateZone } from '../../geometry/validation/validateZone';
import { ZONE_CUT_PROBLEM } from '../zoneDerivation';
import { loftFloorCutProblem, roofParameters, roofPartFit, storeyOutline, STOREY_OUTLINE_CUT_PROBLEM, type RoofParameters } from '../roofPart';
import type { BuildingElementOpaque, Element, Zone } from '../../geometry/types';

registerFakeFabricPresets();

beforeEach(() => {
  Object.assign(fail, { in: null, op: null, calls: 0 });
  vi.mocked(showNotice).mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

type XY = [number, number];
/** The plan turned by `deg` about the origin and rounded to `step` (m), as a map draws it. */
const turnBy = (deg: number, step: number) => ([x, y]: XY): XY => {
  const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
  return [Math.round((x * c - y * s) / step) * step, Math.round((x * s + y * c) / step) * step];
};

/** Roofs with walls or a bay roof standing on them (as roofCutouts.test.ts draws them), turned. */
function cutoutModels(deg = 0, step = 0.01) {
  const T = turnBy(deg, step);
  const pts = (list: XY[], z = 0) => list.map((p) => { const [x, y] = T(p); return { x, y, z }; });
  const roof = { id: 'roof', name: 'Front roof', type: 'BuildingElementOpaque', zoneId: 'z', pitch: 45, base_height: 5, coordinates: pts([[0, 0], [8, 0], [8, 3], [0, 3]]) } as BuildingElementOpaque;
  const wall = (host: BuildingElementOpaque, name: string, a: XY, b: XY, top: number, onRoof = true): BuildingElementOpaque => {
    const plain = { id: name, name, type: 'BuildingElementOpaque', zoneId: 'z', pitch: 90, base_height: 5, height: top, coordinates: pts([a, b]) } as BuildingElementOpaque;
    if (!onRoof) return plain;
    const topProfile = [{ t: 0, h: top }, { t: 1, h: top }];
    const bottom = deriveWallEdgeFromRoofs(plain, [host], [], 0, 'bottom', topProfile)?.profile;
    return bottom ? { ...plain, extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: topProfile, bottom_profile: bottom, bottom_mode: 'roof' } } } : plain;
  };
  const w = (n: string, a: XY, b: XY, top: number, on = true) => wall(roof, n, a, b, top, on);
  const pitch = (Math.atan(0.2) * 180) / Math.PI;
  const plane = (id: string, list: XY[]) => ({ id, name: id, type: 'BuildingElementOpaque', zoneId: 'z', pitch, base_height: 7.5, coordinates: pts(list) }) as BuildingElementOpaque;
  const extensionRoof = { id: 'ext-roof', name: 'Extension roof', type: 'BuildingElementOpaque', zoneId: 'z', pitch: 0, base_height: 7.5, height: 1, coordinates: pts([[2, -3], [5, -3], [5, 2.5], [2, 2.5]]) } as BuildingElementOpaque;
  const house = { ...roof, coordinates: roof.coordinates.map((q) => ({ ...q, z: 2 })) } as BuildingElementOpaque;
  const bayRoof = { id: 'bay-roof', name: 'Bay 1 roof front slope', type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null, pitch: 35, base_height: 5, coordinates: pts([[2, -1], [5, -1], [5, 1], [2, 1]], 2),
    extra_json: { hemie_bundle: { kind: 'roof', bundle_id: 'roof-0-1', role: 'slope:Bay 1 front', part: 'bay-1', run_on: 'roof' } } } as unknown as BuildingElementOpaque;
  return {
    box: [roof, w('Dormer front', [2, 1], [5, 1], 4), w('Cheek L', [2, 3], [2, 1], 4), w('Cheek R', [5, 1], [5, 3], 4)],
    boxEdge: [roof, w('Dormer front', [0, 1], [3, 1], 4), w('Cheek', [3, 1], [3, 3], 4)],
    extension: [roof, extensionRoof, w('Side L', [2, 2.5], [2, -3], 2.5), w('Side R', [5, -3], [5, 2.5], 2.5), w('Extension front', [2, -3], [5, -3], 2.5, false)],
    gable: [roof, plane('Dormer roof L', [[2, 1], [2, 2.5], [3.5, 2.8], [3.5, 1]]), plane('Dormer roof R', [[5, 2.5], [5, 1], [3.5, 1], [3.5, 2.8]]), w('Dormer front', [2, 1], [5, 1], 2.5), w('Cheek L', [2, 2.5], [2, 1], 2.5), w('Cheek R', [5, 1], [5, 2.5], 2.5)],
    bay: [house, bayRoof],
  } as Record<'box' | 'boxEdge' | 'extension' | 'gable' | 'bay', Element[]>;
}
const cutoutOf = (els: Element[], offset = 0) => deriveRoofCutout(els[0]!, els, [], offset);
const draw3D = (els: Element[], offset = 0) => buildGeometry3DPrimitives({ elementsById: Object.fromEntries(els.map((e) => [e.id, e])), elementIds: els.map((e) => e.id), floors: [], globalOrientationOffset: offset });
const roofIn3D = (els: Element[]) => draw3D(els).find((p) => p.elementId === 'roof') as { surface?: unknown };

const room = (deg: number, step: number, list: XY[]) => list.map((p) => { const [x, y] = turnBy(deg, step)(p); return { x, y, z: 0 }; });

describe('turned plans polygon-clipping failed on (a sweep at 0–133°)', () => {
  it('a bay roof run on over a house roof at 3°, to the centimetre, is cut out of it', () => {
    const cutout = cutoutOf(cutoutModels(3).bay);
    expect(cutout?.issues).toEqual([]);
    expect(cutout!.planArea).toBeGreaterThan(1);
  });

  it('a roof under an extension past its eaves at 18° draws in 3D with the extension cut out', () => {
    expect(roofIn3D(cutoutModels(18).extension).surface).toBeDefined();
  });

  it('a slope cut along its own edges, on which polygon-clipping never returns at the full float, is cut', () => {
    const slope: XY[] = [[-0.7199999999999998, -12.45], [1.21, -10.16], [1.025, -8.045], [1.447, -8.009], [0.45199999999999996, -7.1739999999999995], [-1.025, -8.93]];
    const cut = () => robustClipping('intersection', [slope], [[[-0.27050953418336143, -11.916666752994766], [1.21, -10.16], [0.704573752840421, -9.738078958892872]]]);
    // A loop that never ends stops no test by its timeout; a script's own timeout stops it.
    const [[ring]] = runInNewContext('cut()', { cut }, { timeout: 5000 }) as ReturnType<typeof cut>;
    expect(ring!.slice(0, -1)).toEqual([[-0.27051, -11.916667], [1.21, -10.16], [0.704574, -9.738079]]);
  });

  it('a T cut by a line polygon-clipping loses where it works out the crossing itself is cut', () => {
    const house: XY[] = [[-9.926, -1.675], [-7.328, -3.175], [-4.596, -2.443], [-3.864, -5.175], [-1.266, -6.675], [-0.016, -4.51], [-8.676, 0.49]];
    const pieces = robustClipping('intersection', [house], [[[-3.533824, -7.675], [0.984, -7.675], [0.984, -4.496529], [-6.817618, -2.291018], [-8.328, -4.907]]]);
    expect(pieces.reduce((sum, [ring]) => sum + ring!.reduce((area, [x, y], i) => area + (x * ring![(i + 1) % ring!.length]![1] - ring![(i + 1) % ring!.length]![0] * y) / 2, 0), 0)).toBeCloseTo(9.4193, 4);
  });

  it('two floors that meet along part of an edge at 18°, to the millimetre, merge', () => {
    expect(unionPolygons([room(18, 0.001, [[0, 0], [4, 0], [4, 4], [0, 4]]), room(18, 0.001, [[4, 1], [7, 1], [7, 3], [4, 3]])])).not.toBeNull();
  });

  it('a box dormer at the roof edge at 8° is cut out of the roof', () => {
    const cutout = cutoutOf(cutoutModels(8).boxEdge, 8)!;
    expect(cutout.issues).toEqual([]);
    expect(cutout.planArea).toBeCloseTo(6, 1);
  });

  it('a box dormer at the roof edge that no cut makes blocks the run with its fix named on the roof and its walls', () => {
    const els = cutoutModels(8).boxEdge;
    fail.in = 'computeRoofCutout';
    const cutout = cutoutOf(els, 8)!;
    const message = 'Vulcan cannot find the part of "Front roof" under "Cheek", "Dormer front", so it cannot work out the roof\'s area. Move a corner of these a little, onto the roof edge or clear of it.';
    expect(cutout.issues).toEqual([{ kind: 'cannotCut', wallNames: ['Cheek', 'Dormer front'] }]);
    expect(roofFootprintIssueMessage('Front roof', cutout.issues[0]!)).toBe(message);
    // An error, not a warning: the roof's gross area would go to HEM.
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Dwelling', floorArea: 24, height: 2.4, volume: 57.6 });
    store.getState().setGlobalOrientationOffset(8);
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements(els.map((e) => ({ ...e, zoneId })) as never);
    const byName = (n: string) => Object.values(store.getState().elementsById).find((e) => e.name === n)!;
    for (const name of ['Front roof', 'Cheek']) {
      const result = store.getState().validateElement(byName(name), store.getState().elementsById);
      // Named on the element it shows on.
      expect(result.issues.map((i) => i.message)).toContain(`${name} (BuildingElementOpaque): ${message}`);
      expect(result.warnings.map((w) => w.message).filter((m) => m.endsWith(message))).toEqual([]);
    }
    expect(() => draw3D(els, 8)).not.toThrow();
  });
});

describe('a cut polygon-clipping cannot make is named at each place', () => {
  it.each([
    ['a bay roof over the roof (partRoofsOver)', 'bay', 'partRoofsOver', ['Bay 1 roof front slope']],
    ['the roofs above a dormer closing its footprint (closeUnderRoofsAbove)', 'gable', 'closeUnderRoofsAbove', ['Cheek L', 'Cheek R', 'Dormer front']],
    ['the footprints clipped to the roof (computeRoofCutout)', 'box', 'computeRoofCutout', ['Cheek L', 'Cheek R', 'Dormer front']],
  ] as const)('%s: the cannotCut error, naming what covers the roof', (_, model, fn, covers) => {
    fail.in = fn;
    expect(cutoutOf(cutoutModels()[model])?.issues).toEqual([{ kind: 'cannotCut', wallNames: covers }]);
    expect(fail.calls).toBeGreaterThan(0);
  });

  it('the roof less its cutout (the 3D view): the roof is drawn whole, with the cannotDraw warning, and its area still leaves the cutout out', () => {
    fail.in = 'withSurface';
    const els = cutoutModels().box;
    const cutout = cutoutOf(els)!;
    expect(cutout.issues).toEqual([{ kind: 'cannotDraw', wallNames: ['Cheek L', 'Cheek R', 'Dormer front'] }]);
    expect(cutout.planArea).toBeGreaterThan(1);
    expect(roofFootprintIssueMessage('Front roof', cutout.issues[0]!)).toBe('Vulcan cannot draw "Front roof" without the part under "Cheek L", "Cheek R", "Dormer front", so the 3D view shows the whole roof. Its area leaves that part out. Move a corner of these a little, onto the roof edge or clear of it.');
    expect(roofIn3D(els).surface).toBeUndefined();
    fail.in = null;
    expect(roofIn3D(cutoutModels().box).surface).toBeDefined();
  });

  describe('a dormer that runs up into the slope over a loft ceiling', () => {
    const file = readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/roofs', 'bungalow_rir_dormer.csv'), 'utf8');
    const store = createGeometryStore();
    store.getState().loadFromCSV(file);
    for (const e of Object.values(store.getState().elementsById)) if (e.extra_json?.dormer_bundle) store.getState().removeElement(e.id);
    const els = Object.values(store.getState().elementsById) as Element[];
    const host = els.find((e) => e.name === 'Roof 1 Wall (S) slope') as BuildingElementOpaque;
    const draft = () => buildDormerBundleDraft({ host, dormerType: 'mono-pitch', windowCenterPlanPoint: { x: 0, y: -4.2 }, existingNames: els.map((e) => e.name), floors: store.getState().floors, globalOrientationOffset: 0, elements: els });
    const refusal = () => {
      try {
        draft();
      } catch (error) {
        return isPlainMessageError(error) ? error.message : `not plain: ${String(error)}`;
      }
      return 'drawn';
    };

    it('runs into another slope (the fixture)', () => {
      expect(dormerHostContinuation(host, els)).toBeDefined();
      expect(refusal()).toBe('drawn');
    });

    it.each([
      ['joining the two slopes in plan', 'resolveDormerGeometry', 'union'],
      ['cutting the dormer to its host slope', 'planIntersection', null],
    ])('%s: the placement refuses with a plain message', (_, fn, op) => {
      Object.assign(fail, { in: fn, op });
      const continuation = dormerHostContinuation(host, els)!;
      expect(refusal()).toBe(`Vulcan cannot join '${host.name}' and '${continuation.name}' in plan, so a dormer cannot run up into it. Move the dormer a little along the roof, or redraw the roof part.`);
      expect(fail.calls).toBeGreaterThan(0);
    });
  });

  it('a plot\'s object Vulcan cannot check against this dwelling: copied, its copy blocks the run, and the sync says so once', () => {
    const zone: Zone = { id: 'zone', name: 'Living', floorArea: 16, height: 2.4, volume: 38.4 };
    const ground = (id: string, name: string, ring: XY[]): Element => ({
      id, name, type: 'BuildingElementGround', zoneId: zone.id, width: 4, height: 4, area: 16, total_area: 16, perimeter: 16,
      floor_type: 'Slab_no_edge_insulation', parent_element: null, coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })),
    } as Element);
    const active = ground('active-ground', 'Active Ground', [[0, 0], [4, 0], [4, 4], [0, 4]]);
    const sourceGround = ground('source-ground', 'Source Ground', [[40, 0], [44, 0], [44, 4], [40, 4]]);
    const neighbour = { id: 'source-context', name: 'Neighbour', type: 'ContextShading', shading_type: 'obstacle', start_angle: 0, end_angle: 0, distance: 0, height: 4,
      parent_element: 'Source Ground', coordinates: [[10, 0], [12, 0], [12, 2], [10, 2]].map(([x, y]) => ({ x, y, z: 0 })) } as Element;
    const plotB = { stem: 'plot-b', elements: [sourceGround, neighbour], zones: [zone], floors: deriveFloorsFromElements([sourceGround, neighbour]) };
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.setState({ zones: [zone], elementsById: { [active.id]: active }, elementIds: [active.id], floors: deriveFloorsFromElements([active]) } as never);
    store.getState().setOpenedDevelopment({ projectId: 'project', activeStem: 'plot-a', contextModels: [plotB] });
    const copy = () => Object.values(store.getState().elementsById).find((e) => e.name.includes('Neighbour'))!;
    const blocks = () => store.getState().validateElement(copy(), store.getState().elementsById).issues.map((i) => i.message.replace(/^.* \(ContextShading\): /, ''));
    const copyName = 'Project context - plot-b - Neighbour';
    // Both fixes work whether or not the model is open in its Development project: the sync reads the plot only at an open.
    const note = `Vulcan could not check whether Neighbour in plot-b overlaps this dwelling. Move a corner of Neighbour a little in plot-b, then open this model from its Development project again, or delete ${copyName}.`;
    expect(uncheckedContextNote({ stem: 'plot-b', name: 'Neighbour', copy: copyName })).toBe(note);

    expect(store.getState().syncDevelopmentContextShading().uncheckedContexts).toEqual([]);
    expect(blocks()).not.toContain(note);
    fail.in = 'overlapAreaM2';
    // The copy made before is written again with the block: it may shade from inside the dwelling.
    expect(store.getState().syncDevelopmentContextShading()).toMatchObject({ changed: true, uncheckedContexts: [{ stem: 'plot-b', name: 'Neighbour', copy: copyName }] });
    expect(blocks()).toContain(note);
    expect(showNotice).toHaveBeenCalledTimes(1);
    expect(showNotice).toHaveBeenCalledWith(note, { error: true });
    // The sync runs on each edit: the same notice is not shown again.
    store.getState().syncDevelopmentContextShading();
    expect(showNotice).toHaveBeenCalledTimes(1);
    // A new open (a new read of the plots) says it again.
    store.getState().setOpenedDevelopment({ projectId: 'project', activeStem: 'plot-a', contextModels: [plotB] });
    store.getState().syncDevelopmentContextShading();
    expect(showNotice).toHaveBeenCalledTimes(2);

    // Saved, and opened with no Development project: the copy still blocks, and deleting it clears the block.
    const reopened = createGeometryStore({ defaultDefaultsPath: null });
    reopened.getState().loadFromCSV(store.getState().generateCSV());
    expect(reopened.getState().openedDevelopment).toBeNull();
    expect(reopened.getState().syncDevelopmentContextShading().uncheckedContexts).toEqual([]);
    const saved = Object.values(reopened.getState().elementsById).find((e) => e.name === copyName)!;
    expect(reopened.getState().validateElement(saved, reopened.getState().elementsById).issues.map((i) => i.message)).toContain(`${copyName} (ContextShading): ${note}`);
    reopened.getState().removeElement(saved.id);
    expect(Object.values(reopened.getState().elementsById).filter((e) => e.type === 'ContextShading'
      && reopened.getState().validateElement(e, reopened.getState().elementsById).issues.some((i) => i.message.endsWith(note)))).toEqual([]);

    // Checked again (the plot changed): the block goes.
    fail.in = null;
    expect(store.getState().syncDevelopmentContextShading()).toMatchObject({ changed: true, uncheckedContexts: [] });
    expect(blocks()).not.toContain(note);
  });

  it('a conservatory roof\'s glazed share (glazedShare): the roof is not drawn, with a named problem', () => {
    const s = createGeometryStore({ defaultDefaultsPath: null });
    s.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
    s.getState().addElements([{
      id: 'h0', name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: s.getState().zones[0]!.id, parent_element: null,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }], width: 6, height: 2.8, area: 16.8, pitch: 90, orientation360: 180, base_height: 0,
    }] as never);
    const wall = Object.values(s.getState().elementsById)[0] as BuildingElementOpaque;
    const p: ConservatoryParameters = { centre: 3, width: 3, depth: 3, conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 };
    const placed = drawHemieBundle(s.getState(), 'conservatory', wall, p);
    if ('problem' in placed) throw new Error(placed.problem);
    const bundleId = getHemieBundle(s.getState().elementsById[placed.anchorId])!.bundle_id;
    // Hipped, so its end slopes are triangles: their glazing is the slope scaled (`glazedShare`).
    const hipped = { ...partRoofParameters(Object.values(s.getState().elementsById), bundleId)!, edges: { 'Conservatory 1 left side': 'eaves', 'Conservatory 1 right side': 'eaves' } as const };
    const before = s.getState().elementIds.length;
    fail.in = 'glazedShare';
    const drawn = drawRoofPart(s.getState(), hipped);
    expect(drawn).toEqual({ problem: expect.stringMatching(/^Vulcan cannot cut the glazing on Conservatory 1 roof .+ to its share of the slope\. Change Roof glazed a little, or draw the roof planes\.$/) });
    expect(fail.calls).toBeGreaterThan(0);
    expect(s.getState().elementIds).toHaveLength(before);
  });

  it('merging floors (unionPolygons): the floors stay as they are, and a notice names them', () => {
    const s = createGeometryStore({ defaultDefaultsPath: null });
    s.getState().addZone({ name: 'Dwelling', floorArea: 32, height: 2.4, volume: 76.8 });
    const zoneId = s.getState().zones[0]!.id;
    const floor = (id: string, name: string, x: number) => ({
      id, name, type: 'BuildingElementGround', zoneId, parent_element: null, width: 4, height: 4, area: 16, total_area: 16, perimeter: 16,
      floor_type: 'Slab_no_edge_insulation', coordinates: [[x, 0], [x + 4, 0], [x + 4, 4], [x, 4]].map(([px, py]) => ({ x: px, y: py, z: 0 })),
    });
    s.getState().addElements([floor('f1', 'Floor A', 0), floor('f2', 'Floor B', 4)] as never);
    const ids = [...s.getState().elementIds];
    fail.in = 'unionPolygons';
    s.getState().mergeSelectedRooms(ids);
    expect(s.getState().elementIds).toEqual(ids);
    expect(showNotice).toHaveBeenCalledWith('Vulcan could not merge Floor A, Floor B: their outlines meet at points too close to join. Move a shared corner a little so the outlines meet exactly. Then merge again.', { error: true });
  });
});

describe('a cut of a zone\'s floors or walls that fails stops the run with the zone\'s error (zoneCut)', () => {
  const fixture = (name: string) => readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__', name), 'utf8');
  const zoneIssues = (elementsById: Record<string, Element>, floors: Parameters<typeof validateZone>[1]['floors'], zone: Zone) =>
    validateZone(zone, { elementsById, floors, simplifiedThermalBridgingOffered: true, constructionBands: false }).issues;
  const fromFile = (name: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(fixture(name));
    const { elementsById, floors, zones } = store.getState();
    return { elementsById, floors, zone: zones.find((z) => !z.isPlaceholder)! };
  };

  it.each([
    ['the treated floor area on each storey (treatedFloorAreaByLevel)', 'treatedFloorAreaByLevel'],
    ['a storey\'s outline from its walls (wallOutlineRings)', 'wallOutlineRings'],
    ['the part of a storey with no floor above (uncoveredPartVolumeCorrection)', 'uncoveredPartVolumeCorrection'],
  ])('%s', (_, fn) => {
    const { elementsById, floors, zone } = fromFile('two_storey_sheltered_north.csv');
    expect(zoneIssues({ ...elementsById }, floors, zone).map((i) => i.message)).not.toContain(ZONE_CUT_PROBLEM);
    fail.in = fn;
    expect(zoneIssues({ ...elementsById }, floors, zone)).toContainEqual({ message: ZONE_CUT_PROBLEM, fieldKey: 'floorArea', source: 'geometry' });
    expect(fail.calls).toBeGreaterThan(0);
  });

  it('the storey plan the floor zone and the stored wall heights read (storeyAndAbove), on a house with a bay', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(fixture('two_storey_sheltered_north.csv'));
    const walls = (Object.values(store.getState().elementsById) as Element[]).filter((e) => e.type === 'BuildingElementOpaque'
      && (e as { pitch?: number }).pitch === 90 && e.coordinates.length === 2 && Math.floor(e.coordinates[0]!.z) === 0) as BuildingElementOpaque[];
    // On the first ground-floor wall with room for it (no door or window where it adjoins).
    const placed = walls.some((host) => {
      const length = Math.hypot(host.coordinates[1]!.x - host.coordinates[0]!.x, host.coordinates[1]!.y - host.coordinates[0]!.y);
      return length > 3 && !('problem' in drawHemieBundle(store.getState(), 'bay', host, { centre: length / 2, openingWidth: 1.6, depth: 0.8 } as BayParameters));
    });
    expect(placed).toBe(true);
    const { elementsById, floors, zones } = store.getState();
    const zone = zones.find((z) => !z.isPlaceholder)!;
    expect(zoneIssues({ ...elementsById }, floors, zone).map((i) => i.message)).not.toContain(ZONE_CUT_PROBLEM);
    // The union of the storey's outline walls (a bay's are its own part's) fails; the zone's own walls join.
    // Copies of the elements: the storey plan is kept for the ones read above.
    Object.assign(fail, { in: 'storeyAndAbove', op: 'union' });
    expect(zoneIssues(structuredClone(elementsById), floors, zone).map((i) => i.message)).toContain(ZONE_CUT_PROBLEM);
    expect(fail.calls).toBeGreaterThan(0);
  });

  it('an internal floor over a counted floor (polygonOverlapArea)', () => {
    const zone: Zone = { id: 'z', name: 'Dwelling', floorArea: 32, height: 5, volume: 160 };
    const square = (z: number) => [[0, 0], [4, 0], [4, 4], [0, 4]].map(([x, y]) => ({ x, y, z }));
    const floor = (id: string, type: string, z: number, pitch?: number) => ({ id, name: id, type, zoneId: 'z', parent_element: null, coordinates: square(z),
      width: 4, height: 4, area: 16, total_area: 16, perimeter: 16, ...(pitch === undefined ? {} : { pitch }) }) as unknown as Element;
    const els = [floor('ground', 'BuildingElementGround', 0), floor('upper', 'BuildingElementAdjacentConditionedSpace', 1, 180), floor('ceiling', 'BuildingElementAdjacentConditionedSpace', 1, 0)];
    fail.in = 'polygonOverlapArea';
    expect(zoneIssues(Object.fromEntries(els.map((e) => [e.id, e])), [], zone).map((i) => i.message)).toContain(ZONE_CUT_PROBLEM);
    expect(fail.calls).toBeGreaterThan(0);
  });
});

describe('a storey outline Vulcan cannot cut refuses the roof with a plain message (storeyOutline)', () => {
  /** A two-storey house, 4 m by 4 m, with a one-storey wing beside it, 4 m by 4 m. */
  const house = () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Dwelling', floorArea: 48, height: 5, volume: 120 });
    const zoneId = store.getState().zones[0]!.id;
    const walls = (x1: number, z: number) => ([[0, 0], [x1, 0], [x1, 4], [0, 4]] as XY[]).map(([x, y], i, r) => {
      const [nx, ny] = r[(i + 1) % r.length]!;
      return { id: `w${z}-${i}`, name: `Wall ${z}-${i}`, type: 'BuildingElementOpaque', zoneId, parent_element: null, pitch: 90, base_height: z * 2.5, height: 2.5,
        coordinates: [{ x, y, z }, { x: nx, y: ny, z }] };
    });
    store.getState().addElements([...walls(8, 0), ...walls(4, 1)] as never);
    return store;
  };
  const at = { x: 6, y: 2 };

  it.each([
    ['the storey above cut out of it', 'storeyOutline', 'difference'],
    ['its walls joined into an outline', 'wallOutlineRings', 'union'],
  ])('%s', (_, fn, op) => {
    const store = house();
    const elements = Object.values(store.getState().elementsById) as Element[];
    expect(storeyOutline(elements, 0, at)).toMatchObject({ edges: expect.any(Array) });
    Object.assign(fail, { in: fn, op });
    expect(storeyOutline(elements, 0, at)).toEqual({ problem: STOREY_OUTLINE_CUT_PROBLEM });
    expect(fail.calls).toBeGreaterThan(0);
    expect(drawRoofPart(store.getState(), { level: 0, at })).toEqual({ problem: STOREY_OUTLINE_CUT_PROBLEM });
    expect(roofPartFit(elements, { level: 0, at }, store.getState())).toEqual({ outline: null, problem: STOREY_OUTLINE_CUT_PROBLEM });
  });
});

describe('a loft a cut cannot divide where the floors under it meet', () => {
  // A house 14 × 6 m: the main floor to x 10, the extension's to x 13.8 (a 0.2 m strip no floor covers,
  // which goes with the extension's). Only the strip's cut fails: the main floor is not in it.
  const house = () => {
    const store = createGeometryStore();
    store.getState().addZone({ name: 'Zone 1', floorArea: 84, height: 2.5, volume: 210 });
    const zoneId = store.getState().zones[0]!.id;
    const r: XY[] = [[0, 0], [10, 0], [14, 0], [14, 6], [10, 6], [0, 6]];
    const names = ['Front', 'Ext Front', 'Ext East', 'Ext Rear', 'Rear', 'West'];
    const walls = r.map(([x, y], i) => {
      const [nx, ny] = r[(i + 1) % r.length]!;
      return { name: names[i], type: 'BuildingElementOpaque', zoneId, parent_element: null, pitch: 90, base_height: 0, height: 2.5, area: 1, width: Math.hypot(nx - x, ny - y), orientation360: 0,
        coordinates: [{ x, y, z: 0 }, { x: nx, y: ny, z: 0 }] };
    });
    const floor = (name: string, ring: XY[]) => ({ name, type: 'BuildingElementGround', zoneId, parent_element: null, floor_type: 'Slab_no_edge_insulation', pitch: 180, area: 1, perimeter: 1,
      coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })) });
    store.getState().addElements([...walls, floor('Ground Floor', [[0, 0], [10, 0], [10, 6], [0, 6]]), floor('Extension 1 Floor', [[10, 0], [13.8, 0], [13.8, 6], [10, 6]])] as never);
    return store;
  };

  it('names only the floor whose edge the cut failed at, not every floor under the roof', () => {
    const p = { level: 0, at: { x: 5, y: 3 }, use: 'loft' as const, edges: { West: 'gable' as const, 'Ext East': 'gable' as const } };
    expect('problem' in drawRoofPart(house().getState(), p)).toBe(false);
    Object.assign(fail, { in: 'floorsUnderOutline', op: 'union' });
    expect(drawRoofPart(house().getState(), p)).toEqual({ problem: loftFloorCutProblem(['Extension 1 Floor']) });
    expect(fail.calls).toBeGreaterThan(0);
  });

  it('a cut that fails in the check that a roof covers its floor: the roof says so and names the fix, and the fit stands', () => {
    // An 8 × 6 house, its front 0.25 m in for its last 3 m: the outline goes on Front b's line, so the check runs.
    const corners: Array<[string, XY]> = [['Front a', [0, 0]], ['Step', [5, 0]], ['Front b', [5, 0.25]], ['East', [8, 0.25]], ['Rear', [8, 6]], ['West', [0, 6]]];
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 46, height: 2.5, volume: 115 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements(corners.map(([name, a], i) => {
      const b = corners[(i + 1) % corners.length]![1];
      return { name, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
        width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0 };
    }) as never);
    const drawn = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 3 } } as RoofParameters);
    if ('problem' in drawn) throw new Error(drawn.problem);
    const said = () => store.getState().validateElement(store.getState().elementsById[drawn.anchorId]!).warnings.map((w) => w.message).filter((m) => /covers the floor|does not cover/.test(m)).map((m) => m.slice(m.indexOf('Vulcan')));
    Object.assign(fail, { in: 'uncoveredFloor', op: 'difference' });
    expect(said()).toEqual(["Vulcan cannot check that 'Roof 1' covers the floor. Draw the roof planes."]);
    expect(fail.calls).toBeGreaterThan(0);
    // The fix: the roof planes drawn by hand (the roof saved as drawn), which the check does not read.
    const a = store.getState().elementsById[drawn.anchorId]!;
    store.getState().updateElement(a.id, { extra_json: { ...a.extra_json, hemie_bundle: { ...getHemieBundle(a)!, parameters: { ...roofParameters(a)!, drawn: true } } } } as never);
    expect(said()).toEqual([]);
  });
});
