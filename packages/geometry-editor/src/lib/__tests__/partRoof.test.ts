// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The roof owner over a part's footprint: a conservatory or bay roof fitted by `fitRoof`, the
// house wall abutting it (no eaves there), a pitch per slope where one is typed.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import polygonClipping, { type Polygon } from 'polygon-clipping';
import { describe, expect, it } from 'vitest';
import { issueAction } from '../elementIssueActions';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import { fitRoof, wallTopUnderRoof, type RoofFit } from '../fitRoof';
import { bayFloorConstruction, drawHemieBundle, getHemieBundle, getHemieBundleMembers, hemieBundleHost, hemieBundleParameters, parseRoofRole, type BayParameters } from '../hemieBundles';
import { drawRoofPart, fitRoofPart, isRoofStepRole, partOutline, partRoofParameters, roofOutlineChanged, roofParameters, roofShape, shapeEdges, type RoofParameters, type StoreyOutline } from '../roofPart';
import { parseCsvSections } from '../../geometry/io/csvSectionRows';
import { asOlderWriter } from './olderWriter';
import { OPEN_FIXES, withWriterRow } from '../../geometry/io/openFixes';
import { getRoofCover } from '../elementArea';
import { currentUndoToast } from '../undoToast';

// The glazing these files hold has the open area the old width × free area height rule wrote: each open lists it to
// check (`openAreasToCheck`) until How it opens is chosen. These tests are about the roofs, so they leave those lines out.
const withoutChecks = (notices: readonly string[]) => notices
  .map((notice) => notice.split('\n').filter((line) => !line.includes(' needs a check: ')).join('\n')
    .replace(/ ?\d+ values? needs? a check\./, '').trim())
  .filter(Boolean);

// The host gives an EPC-pinned file HEM:EPC's rules (they ask whether the building exists); other files FHS's.
const EPC_PORT = { ...canonicalGeometrySchemaPort, targetRules: () => ({ requiredMetadataRows: ['IsExistingBuilding'], modelProfile: 'epc' as const }) };
const storeFor = (csv: string) => createGeometryStore({ defaultDefaultsPath: null, ...(csv.includes('TargetBundleId,python-epc') ? { schemaPort: EPC_PORT } : {}) });
// A fixture as a current-format file (VulcanCsvVersion 6, which states its design facts): a test of
// something else then sees no template write-ins. The fixtures measure from a base of 0, so their
// version 1 heights read the same. A file with no version row is version 1.
const asCurrentFormat = (csv: string) => (/^VulcanCsvVersion,/m.test(csv)
  ? csv.replace(/^VulcanCsvVersion,1,/m, 'VulcanCsvVersion,6,')
  : csv.replace(/^(Metadata[^\n]*\n)/, '$1VulcanCsvVersion,6\n'));
const loadedStore = (csv: string) => {
  const store = storeFor(csv);
  store.getState().loadFromCSV(csv);
  return store;
};

type P = { x: number; y: number };
const ringArea = (r: P[]) => Math.abs(r.reduce((s, p, i) => s + p.x * r[(i + 1) % r.length].y - r[(i + 1) % r.length].x * p.y, 0)) / 2;
const poly = (r: P[]): Polygon => [r.map((p) => [p.x, p.y] as [number, number])];
const unionArea = (rings: P[][]) => polygonClipping.union(poly(rings[0]), ...rings.slice(1).map(poly))
  .reduce((s, pg) => s + pg.reduce((t, ring, k) => t + (k ? -1 : 1) * ringArea(ring.slice(0, -1).map(([x, y]) => ({ x, y }))), 0), 0);

/** The faces cover the outline once: no gap (union = outline) and no overlap (sum = union). */
function expectCovers(fit: RoofFit, outline: StoreyOutline) {
  const area = ringArea(outline.edges.map((e) => e.a));
  const rings = fit.faces.map((f) => f.ring);
  expect(unionArea([outline.edges.map((e) => e.a), ...rings])).toBeCloseTo(area, 3);
  expect(unionArea(rings)).toBeCloseTo(area, 3);
  expect(rings.reduce((s, r) => s + ringArea(r), 0)).toBeCloseTo(area, 3);
}

/** No slope rises from the house wall: no face is its plane, and no face is at the eaves along it. */
function expectAbutsWithoutEaves(fit: RoofFit, outline: StoreyOutline) {
  const host = outline.edges.findIndex((e) => e.fixed === 'abuts');
  const { a, b } = outline.edges[host];
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const onHost = (p: P) => Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / len < 1e-6;
  for (const f of fit.faces) {
    // A flat roof has no eaves: its one face is named after its longest edge.
    if (f.pitch === 0) continue;
    expect(f.edge).not.toBe(host);
    f.ring.forEach((p, i) => {
      const q = f.ring[(i + 1) % f.ring.length];
      const eavesAlongHost = onHost(p) && onHost(q) && p.z === 0 && q.z === 0 && Math.hypot(q.x - p.x, q.y - p.y) > 1e-6;
      expect(eavesAlongHost).toBe(false);
    });
  }
}

const fitted = (outline: StoreyOutline, p: RoofParameters): RoofFit => {
  const fit = fitRoofPart(outline, p);
  if ('problem' in fit) throw new Error(fit.problem);
  return fit;
};

/**
 * Draws the roof and checks its members: one per face, heated (a part is), on the part's eaves,
 * their plans covering the footprint, each slope's area its plan area over cos(pitch).
 */
function expectDrawn(store: ReturnType<typeof createGeometryStore>, p: RoofParameters, fit: RoofFit, outline: StoreyOutline) {
  const placed = drawRoofPart(store.getState(), p);
  if ('problem' in placed) throw new Error(placed.problem);
  const all = Object.values(store.getState().elementsById);
  const anchor = store.getState().elementsById[placed.anchorId];
  // The slopes (a conservatory's roof also has their glazing, and a wall above a lower slope: its own test).
  const members = getHemieBundleMembers(all, getHemieBundle(anchor)!.bundle_id).filter((m) => m.type === 'BuildingElementOpaque' && !isRoofStepRole(getHemieBundle(m)!.role)) as Array<Element & { area: number; pitch: number; base_height: number; is_unheated_pitched_roof: boolean }>;
  expect(members).toHaveLength(fit.faces.length);
  expect(members.reduce((s, m) => s + ringArea(m.coordinates), 0)).toBeCloseTo(ringArea(outline.edges.map((e) => e.a)), 2);
  for (const m of members.filter((m) => m.pitch > 0)) {
    expect(m.area).toBeCloseTo(ringArea(m.coordinates) / Math.cos((m.pitch * Math.PI) / 180), 1);
  }
  expect(members.every((m) => m.coordinates[0].z === p.level + 1 && m.base_height >= outline.eaves && !m.is_unheated_pitched_roof)).toBe(true);
  expect(roofOutlineChanged(anchor, all)).toBe(false);
  return members;
}

const fixture = (shape: string) => {
  const store = loadedStore(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/conservatory_footprints', `${shape}.csv`), 'utf8'));
  const all = Object.values(store.getState().elementsById);
  const bundleId = all.map((e) => getHemieBundle(e)).find((t) => t?.kind === 'conservatory')!.bundle_id;
  const floor = all.find((e) => getHemieBundle(e)?.bundle_id === bundleId && getHemieBundle(e)?.role === 'floor')!;
  return { store, bundleId, floorArea: ringArea(floor.coordinates) };
};

describe('fitRoof: a pitch per edge', () => {
  const ring = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }];

  it('each slope rises at its own edge pitch, and the slopes still meet with no gap', () => {
    const fit = fitRoof({ ring, edges: ['eaves', 'eaves', 'abuts', 'eaves'], pitch: 45, edgePitch: [30, 50, undefined, 50] });
    if ('problem' in fit) throw new Error(fit.problem);
    expect(Object.fromEntries(fit.faces.map((f) => [f.edge, f.pitch]))).toEqual({ 0: 30, 1: 50, 3: 50 });
    const outline: StoreyOutline = { eaves: 0, edges: ring.map((a, i) => ({ a, b: ring[(i + 1) % 4], wall: `w${i}`, fixed: i === 2 ? 'abuts' : null })) };
    expectCovers(fit, outline);
    // Every corner sits on its own face's plane: the height is the distance in from the edge times tan(pitch).
    for (const f of fit.faces) {
      const [a, b] = [ring[f.edge], ring[(f.edge + 1) % 4]];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      for (const p of f.ring) {
        const d = ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / len;
        expect(p.z).toBeCloseTo(d * Math.tan((f.pitch * Math.PI) / 180), 6);
      }
    }
  });

  it('an edge with no pitch of its own takes the roof pitch; a bad one is refused', () => {
    const same = fitRoof({ ring, edges: ['eaves', 'eaves', 'eaves', 'eaves'], pitch: 40 });
    const unset = fitRoof({ ring, edges: ['eaves', 'eaves', 'eaves', 'eaves'], pitch: 40, edgePitch: [] });
    expect(unset).toEqual(same);
    expect(fitRoof({ ring, edges: ['eaves', 'eaves', 'eaves', 'eaves'], pitch: 40, edgePitch: [95] })).toEqual({ problem: 'Give the roof a pitch above 0° and below 89.5°.' });
  });
});

describe('a roof over a conservatory footprint', () => {
  // Footprint areas, as the Rust conversion test states them.
  const bow = 4.5 + 5 * 0.5 * 1.5 * 1.5 * Math.sin((36 * Math.PI) / 180);
  const SHAPES: Array<[string, number, number]> = [
    ['rectangle', 9, 3], ['victorian', 8, 5], ['bow', bow, 7], ['l_shape', 9.6, 5], ['p_shape', 5.95 + 0.6 + 3, 7], ['t_shape', 1.8 + 4.8, 7],
  ];

  it.each(SHAPES)('%s: the outline is its walls, closed along the house wall it abuts', (shape, area, walls) => {
    const { store, bundleId, floorArea } = fixture(shape);
    const all = Object.values(store.getState().elementsById);
    const outline = partOutline(all, bundleId)!;
    expect(outline.edges).toHaveLength(walls + 1);
    expect(outline.edges.filter((e) => e.fixed === 'abuts').map((e) => e.wall)).toEqual(['Wall (S)']);
    expect(ringArea(outline.edges.map((e) => e.a))).toBeCloseTo(area, 2);
    expect(ringArea(outline.edges.map((e) => e.a))).toBeCloseTo(floorArea, 2);
    // The eaves are the conservatory's wall height, not the house's.
    expect(outline.eaves).toBe(2.3);
  });

  it.each(SHAPES)('%s: added, a lean-to with gable ends; hipped, gable and flat all fit with no gap or overlap', (shape) => {
    const { store, bundleId } = fixture(shape);
    const all = Object.values(store.getState().elementsById);
    const outline = partOutline(all, bundleId)!;
    const added = partRoofParameters(all, bundleId)!;
    // The two sides at the house wall are the gable ends; every other wall is eaves.
    const n = outline.edges.length;
    const host = outline.edges.findIndex((e) => e.fixed === 'abuts');
    const sides = [outline.edges[(host + 1) % n].wall, outline.edges[(host + n - 1) % n].wall];
    expect(Object.entries(added.edges!).filter(([, t]) => t === 'gable').map(([w]) => w).sort()).toEqual(sides.sort());
    if (shape === 'rectangle') expect(roofShape(outline, added)).toBe('mono');
    const hipped: RoofParameters = { ...added, edges: undefined, pitchChoice: 20 };
    const variants: RoofParameters[] = [
      { ...added, pitchChoice: 20 },
      hipped,
      { ...added, edges: shapeEdges(outline, fitted(outline, hipped), 'gable'), pitchChoice: 25 },
      { ...added, flat: true },
    ];
    for (const p of variants) {
      const fit = fitted(outline, p);
      expectCovers(fit, outline);
      expectAbutsWithoutEaves(fit, outline);
      expect(fit.faces.every((f) => f.pitch === (p.flat ? 0 : p.pitchChoice))).toBe(true);
    }
    expectDrawn(store, { ...added, pitchChoice: 20 }, fitted(outline, { ...added, pitchChoice: 20 }), outline);
  });

  it('t_shape: the lean-to over the stem stands above the head\'s rear slopes, and a wall closes each step', () => {
    // The stem 1.2 m wide, the head 3.2 × 1.5 m, every slope at 20°. The stem's slope rises from the head's front wall over
    // the head's ridge (0.75 m in) to the house; beside the stem, the head's rear slopes fall from that ridge to their
    // eaves. Each step is a triangle 0.75 m long, from 0 to 1.5 × tan 20° = 0.55 m high at the head's rear wall.
    const { store, bundleId } = fixture('t_shape');
    const all = Object.values(store.getState().elementsById);
    const p = { ...partRoofParameters(all, bundleId)!, pitchChoice: 20 };
    const placed = drawRoofPart(store.getState(), p);
    if ('problem' in placed) throw new Error(placed.problem);
    const anchor = store.getState().elementsById[placed.anchorId];
    const steps = getHemieBundleMembers(Object.values(store.getState().elementsById), getHemieBundle(anchor)!.bundle_id)
      .filter((m) => isRoofStepRole(getHemieBundle(m)!.role)) as BuildingElementOpaque[];
    const tan20 = Math.tan((20 * Math.PI) / 180);
    expect(steps.map((m) => [m.name, m.pitch])).toEqual([['Conservatory 1 roof Conservatory 1 left side wall', 90], ['Conservatory 1 roof Conservatory 1 right side wall', 90]]);
    // Its heights are stored to the centimetre: 0.75 × 0.55 / 2 = 0.21 m².
    for (const m of steps) expect(m.area).toBeCloseTo(0.75 * 0.75 * tan20, 1);
  });

  it('rectangle: the lean-to is one slope from the front up to the house wall, at the pitch given', () => {
    const { store, bundleId } = fixture('rectangle');
    const all = Object.values(store.getState().elementsById);
    const outline = partOutline(all, bundleId)!;
    const p = { ...partRoofParameters(all, bundleId)!, pitchChoice: 20 };
    const fit = fitted(outline, p);
    expect(fit.faces).toHaveLength(1);
    const [member] = expectDrawn(store, p, fit, outline);
    expect(member.area).toBeCloseTo(9 / Math.cos((20 * Math.PI) / 180), 2);
    expect(member.base_height).toBe(2.3);
  });

  /** The part's walls by role. */
  const partWalls = (store: ReturnType<typeof createGeometryStore>, bundleId: string) => Object.fromEntries(
    getHemieBundleMembers(Object.values(store.getState().elementsById), bundleId)
      .filter((m) => /-wall$/.test(getHemieBundle(m)!.role))
      .map((m) => [getHemieBundle(m)!.role, m as Element & { height: number }]),
  );
  const face = (e: Element) => e.extra_json?.geometry_face;

  it('its walls take their tops from the roof: a lean-to\'s gable sides as the conservatory draws them; hipped, level at the eaves', () => {
    const { store, bundleId } = fixture('rectangle');
    // Saved with the conservatory's own lean-to at 20°.
    const today = partWalls(store, bundleId);
    expect(face(today['left-wall'])).toBeDefined();
    const p = { ...partRoofParameters(Object.values(store.getState().elementsById), bundleId)!, pitchChoice: 20 };
    const placed = drawRoofPart(store.getState(), p);
    if ('problem' in placed) throw new Error(placed.problem);
    let walls = partWalls(store, bundleId);
    for (const role of ['left-wall', 'right-wall']) expect(face(walls[role])).toEqual(face(today[role]));
    expect(face(walls['front-wall'])).toBeUndefined();
    expect(walls['front-wall'].height).toBe(2.3);
    // Hipped: every wall is under eaves, level at the eaves.
    const again = drawRoofPart(store.getState(), { ...p, edges: undefined }, store.getState().elementsById[placed.anchorId]);
    if ('problem' in again) throw new Error(again.problem);
    walls = partWalls(store, bundleId);
    expect(Object.values(walls).map((w) => [face(w), w.height])).toEqual([[undefined, 2.3], [undefined, 2.3], [undefined, 2.3]]);
  });

  it('a gable over the front gives the front wall the dual roof\'s gable', () => {
    // The saved lean-to, roofed by the roof owner with a gable over the front.
    const { store, bundleId } = fixture('rectangle');
    const all = () => Object.values(store.getState().elementsById);
    const sides = { 'Conservatory 1 left side': 'eaves', 'Conservatory 1 right side': 'eaves', 'Conservatory 1 front': 'gable' } as const;
    const placed = drawRoofPart(store.getState(), { ...partRoofParameters(all(), bundleId)!, edges: sides, pitchChoice: 30 });
    if ('problem' in placed) throw new Error(placed.problem);
    const walls = partWalls(store, bundleId);
    // The face the conservatory's own dual roof drew (before roofs were roof parts): the 3 m front
    // rises 1.5 tan 30° from the 2.3 m eaves to the ridge.
    expect(face(walls['front-wall'])).toEqual({ kind: 'profiled-line-face', top_profile: [{ t: 0, h: 2.3 }, { t: 0.5, h: 3.166 }, { t: 1, h: 2.3 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] });
    expect([face(walls['left-wall']), face(walls['right-wall'])]).toEqual([undefined, undefined]);
  });

  it('a slope given its own pitch rises at it; the others keep the roof pitch', () => {
    const { store, bundleId } = fixture('victorian');
    const all = Object.values(store.getState().elementsById);
    const outline = partOutline(all, bundleId)!;
    const front = outline.edges.find((e) => !e.fixed && e.wall.endsWith('front'))!.wall;
    const p: RoofParameters = { ...partRoofParameters(all, bundleId)!, edges: undefined, pitchChoice: 30, edgePitch: { [front]: 15 } };
    const fit = fitted(outline, p);
    expectCovers(fit, outline);
    expectAbutsWithoutEaves(fit, outline);
    expect(fit.faces.map((f) => [outline.edges[f.edge].wall, f.pitch]).sort()).toEqual(
      outline.edges.filter((e) => !e.fixed).map((e) => [e.wall, e.wall === front ? 15 : 30]).sort(),
    );
    const members = expectDrawn(store, p, fit, outline);
    expect(members.map((m) => m.pitch).sort()).toEqual([15, 30, 30, 30, 30]);
  });
});

describe('a roof over a bay footprint', () => {
  /** A house wall, west to east, facing south, with a bay drawn on it. */
  const bay = (p: Partial<BayParameters>) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
    store.getState().addElements([{
      name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: store.getState().zones[0]!.id, parent_element: null,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }], width: 6, height: 2.8, area: 16.8, pitch: 90, orientation360: 180, base_height: 0,
    }] as never);
    const host = Object.values(store.getState().elementsById)[0] as BuildingElementOpaque;
    const placed = drawHemieBundle(store.getState(), 'bay', host, { centre: 3, openingWidth: 2.4, depth: 0.8, ...p } as BayParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const bundleId = getHemieBundle(store.getState().elementsById[placed.anchorId])!.bundle_id;
    return { store, bundleId, all: () => Object.values(store.getState().elementsById) };
  };

  it.each([
    ['box', {}, 2.4 * 0.8],
    ['canted', { frontWidth: 1.2 }, ((2.4 + 1.2) / 2) * 0.8],
  ])('%s: added, a hipped roof over the footprint, abutting the house wall', (_name, shape, area) => {
    const { store, bundleId, all } = bay(shape);
    const outline = partOutline(all(), bundleId)!;
    expect(outline.edges).toHaveLength(4);
    expect(ringArea(outline.edges.map((e) => e.a))).toBeCloseTo(area, 6);
    expect(outline.eaves).toBe(2.8);
    const added = partRoofParameters(all(), bundleId)!;
    expect(added.edges).toBeUndefined();
    expect(roofShape(outline, added)).toBe('hipped');
    for (const p of [{ ...added, pitchChoice: 35 }, { ...added, edges: { 'Bay 1 left side': 'gable', 'Bay 1 right side': 'gable' } as const, pitchChoice: 35 }, { ...added, flat: true }]) {
      const fit = fitted(outline, p);
      expectCovers(fit, outline);
      expectAbutsWithoutEaves(fit, outline);
    }
    const fit = fitted(outline, { ...added, pitchChoice: 35 });
    // Front and both sides slope (a hip each side).
    expect(fit.faces).toHaveLength(3);
    expectDrawn(store, { ...added, pitchChoice: 35 }, fit, outline);
  });

  // The pitched roof the bay drew before roofs were roof parts: one 35° plane from the front (eaves at
  // the bay height, 2.8 m) up to the house wall. A bay saved with it reads it as this roof part.
  const RISE = 0.8 * Math.tan((35 * Math.PI) / 180);
  const OWN_PLANE = { ring: [{ x: 1.8, y: -0.8, z: 0 }, { x: 4.2, y: -0.8, z: 0 }, { x: 4.2, y: 0, z: RISE }, { x: 1.8, y: 0, z: RISE }] };
  const mono = (all: Element[], bundleId: string): RoofParameters => ({ ...partRoofParameters(all, bundleId)!, edges: { 'Bay 1 left side': 'gable', 'Bay 1 right side': 'gable' }, pitchChoice: 35 });

  it('a mono roof at 35° gives the walls the tops the pitched bay drew: its sides rise under it', () => {
    const { store, bundleId, all } = bay({});
    const placed = drawRoofPart(store.getState(), mono(all(), bundleId));
    if ('problem' in placed) throw new Error(placed.problem);
    for (const role of ['left-wall', 'right-wall', 'front-wall']) {
      const wall = all().find((e) => getHemieBundle(e)?.role === role) as BuildingElementOpaque;
      const today = wallTopUnderRoof([OWN_PLANE], wall.coordinates[0], wall.coordinates[1], 2.8);
      expect(wall.extra_json?.geometry_face).toEqual(today.geometry_face);
      expect(wall.height).toBe(today.height);
    }
    expect(all().find((e) => getHemieBundle(e)?.role === 'left-wall')!.extra_json?.geometry_face).toBeDefined();
  });

  it('a mono roof at 35° gives the plane the pitched bay drew', () => {
    const { store, bundleId, all } = bay({});
    const p = mono(all(), bundleId);
    const outline = partOutline(all(), bundleId)!;
    const [slope] = expectDrawn(store, p, fitted(outline, p), outline) as Array<Element & Record<string, number>>;
    expect(slope.coordinates).toEqual([{ x: 1.8, y: -0.8, z: 1 }, { x: 4.2, y: -0.8, z: 1 }, { x: 4.2, y: 0, z: 1 }, { x: 1.8, y: 0, z: 1 }]);
    expect({ pitch: slope.pitch, orientation360: slope.orientation360, base_height: slope.base_height }).toEqual({ pitch: 35, orientation360: 180, base_height: 2.8 });
    expect(slope.area).toBeCloseTo(1.92 / Math.cos((35 * Math.PI) / 180), 2);
  });
});

describe('a bay as tall as the bungalow wall, under a hipped house roof', () => {
  // The CLI's 11.08 × 7.12 m bungalow (walls 2.40 m); its flat roof replaced by a hipped roof part at 45°.
  // Its bay roofs are drawn at 35° (a blank bay pitch draws at 45°).
  const BUNGALOW = '../../../../../apps/cli/src/__tests__/fixtures/epc_existing_building.csv';
  const HOST_Y = -4.66;
  /** The bungalow under a house roof part (a cold loft, or vaulted: warm), with a 2.40 × 0.80 box bay on its south wall. */
  const house = (use?: 'vaulted') => {
    const store = loadedStore(readFileSync(join(import.meta.dirname, BUNGALOW), 'utf8'));
    const all = () => Object.values(store.getState().elementsById);
    store.getState().removeElement(all().find((e) => e.name === 'Flat Roof')!.id);
    const roof = drawRoofPart(store.getState(), { level: 0, at: { x: -0.8, y: -1.1 }, ...(use ? { use } : {}) });
    if ('problem' in roof) throw new Error(roof.problem);
    const host = all().find((e) => e.name === 'Wall (S)') as BuildingElementOpaque;
    const placed = drawHemieBundle(store.getState(), 'bay', host, { centre: 2, openingWidth: 2.4, depth: 0.8 } as BayParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const bayId = getHemieBundle(store.getState().elementsById[placed.anchorId])!.bundle_id;
    return { store, all, bayId };
  };
  type Plane = BuildingElementOpaque & { pitch: number; base_height: number };
  /** A plane's height at p: its base along its first edge, rising to the left of it. */
  const zOn = (e: Plane, p: P) => {
    const [a, b] = e.coordinates;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const inward = (-(b.y - a.y) * (p.x - a.x) + (b.x - a.x) * (p.y - a.y)) / len;
    return e.base_height + inward * Math.tan((e.pitch * Math.PI) / 180);
  };

  const ridge = 1.2 * Math.tan((35 * Math.PI) / 180);

  it('warm: its hipped roof stops at the house roof: no edge stands over the wall head, every other edge is a hip, ridge or tagged valley on the house slope', () => {
    const { store, all, bayId } = house('vaulted');
    const drawn = drawRoofPart(store.getState(), { ...partRoofParameters(all(), bayId)!, pitchChoice: 35 });
    if ('problem' in drawn) throw new Error(drawn.problem);
    const faces = all().filter((e) => getHemieBundle(e)?.part === bayId) as Plane[];
    const slope = all().find((e) => e.name === 'Roof 1 Wall (S) slope') as Plane;
    expect(faces).toHaveLength(3);
    // The footprint (2.40 × 0.80), and behind the wall the triangle up to where the ridge meets
    // the house slope: 0.80 × tan 35° rises 0.56, the ridge stands 1.20 × tan 35° = 0.84 high.
    expect(unionArea(faces.map((f) => f.coordinates))).toBeCloseTo(1.92 + (2.4 * ridge) / 2, 2);
    const onFootprintEdge = (p: P, q: P) => [p, q].every((r) => Math.abs(r.x + 5.54) < 1e-3) || [p, q].every((r) => Math.abs(r.x + 3.14) < 1e-3) || [p, q].every((r) => Math.abs(r.y + 5.46) < 1e-3);
    const key = (p: P, q: P) => [p, q].map((r) => `${r.x.toFixed(2)},${r.y.toFixed(2)}`).sort().join('|');
    const edges = faces.flatMap((f) => f.coordinates.map((p, i) => ({ f, p, q: f.coordinates[(i + 1) % f.coordinates.length] })));
    const shared = new Map<string, number>();
    for (const { p, q } of edges) shared.set(key(p, q), (shared.get(key(p, q)) ?? 0) + 1);
    for (const { f, p, q } of edges) {
      // Nothing along the wall line: the slopes run on over it.
      expect([p, q].every((r) => Math.abs(r.y - HOST_Y) < 1e-3), `${f.name} edge on the wall line`).toBe(false);
      if (onFootprintEdge(p, q) || shared.get(key(p, q)) === 2) continue;
      // A valley: on the house slope at both ends, and tagged so by the roof owner.
      for (const r of [p, q]) expect(zOn(f, r), `${f.name} at ${r.x},${r.y}`).toBeCloseTo(zOn(slope, r), 2);
      expect(getHemieBundle(f)!.valleys, f.name).toContain(f.coordinates.indexOf(p));
    }
    expect(faces.every((f) => getHemieBundle(f)!.run_on === 'roof' && !f.is_unheated_pitched_roof)).toBe(true);
    // The warm house slope under the bay roof is covered: its area is net of it, on the slope.
    expect(getRoofCover(slope, store.getState().elementsById, store.getState().floors)).toEqual({
      area: Math.round(((2.4 * ridge) / 2 / Math.cos(Math.PI / 4)) * 100) / 100,
      coverNames: faces.map((f) => f.name).sort(),
    });
  });

  it('cold: the run-on behind the wall is its own piece over the loft, which is loft; the heated slopes stop at the wall line; the loft ceiling is not netted', () => {
    const { store, all, bayId } = house();
    const drawn = drawRoofPart(store.getState(), { ...partRoofParameters(all(), bayId)!, pitchChoice: 35 });
    if ('problem' in drawn) throw new Error(drawn.problem);
    const faces = all().filter((e) => getHemieBundle(e)?.part === bayId && e.type === 'BuildingElementOpaque') as Plane[];
    const heated = faces.filter((f) => !f.is_unheated_pitched_roof);
    const loft = faces.filter((f) => f.is_unheated_pitched_roof);
    // The heated slopes cover the footprint and no more; the loft pieces the triangle behind the wall.
    expect(heated).toHaveLength(3);
    expect(unionArea(heated.map((f) => f.coordinates))).toBeCloseTo(1.92, 2);
    expect(heated.some((f) => getHemieBundle(f)!.run_on || getHemieBundle(f)!.valleys)).toBe(false);
    expect(loft.length).toBeGreaterThan(0);
    expect(unionArea(loft.map((f) => f.coordinates))).toBeCloseTo((2.4 * ridge) / 2, 2);
    expect(loft.every((f) => getHemieBundle(f)!.run_on === 'loft' && getHemieBundle(f)!.role.startsWith('loft:') && !getHemieBundle(f)!.valleys)).toBe(true);
    expect(loft.every((f) => f.coordinates.every((q) => q.y >= HOST_Y - 1e-3))).toBe(true);
    // The loft ceiling under it stays whole.
    const slope = all().find((e) => e.name === 'Roof 1 Wall (S) slope') as Plane;
    expect(getRoofCover(slope, store.getState().elementsById, store.getState().floors)).toBeNull();
  });

  it('cold: a wall to the loft closes the heated roof at the wall line, from the wall head up to the heated slopes', () => {
    const { store, all, bayId } = house();
    const drawn = drawRoofPart(store.getState(), { ...partRoofParameters(all(), bayId)!, pitchChoice: 35 });
    if ('problem' in drawn) throw new Error(drawn.problem);
    const walls = all().filter((e) => getHemieBundle(e)?.part === bayId && getHemieBundle(e)?.role.startsWith('cheek:'));
    expect(walls).toHaveLength(1);
    const [wall] = walls as Array<Element & { area: number; base_height: number; pitch: number }>;
    expect(wall.type).toBe('BuildingElementAdjacentUnconditionedSpace_Simple');
    expect(wall.name).toBe('Bay 1 roof wall to the loft');
    expect(wall.coordinates.every((q) => Math.abs(q.y - HOST_Y) < 1e-3)).toBe(true);
    expect([wall.base_height, wall.pitch]).toEqual([2.4, 90]);
    // 0.80 × tan 35° = 0.56 m above the wall head between the hips' feet, falling to 0 at the bay's
    // corners: 0.56 × (2.40 + 0.80) / 2 = 0.90 m².
    const h = 0.8 * Math.tan((35 * Math.PI) / 180);
    expect(wall.area).toBeCloseTo((h * (2.4 + 0.8)) / 2, 2);
    // The area the CSV sends.
    const csv = store.getState().generateCSV({ allowUnresolvedMigration: true });
    const row = parseCsvSections(csv).flatMap((s) => s.rows).find((r) => r.data.Name === wall.name)!;
    expect(Number(row.data.area)).toBeCloseTo((h * (2.4 + 0.8)) / 2, 2);
  });

  it('warm: no wall to the loft: the slopes run on over the wall line', () => {
    const { store, all, bayId } = house('vaulted');
    const drawn = drawRoofPart(store.getState(), { ...partRoofParameters(all(), bayId)!, pitchChoice: 35 });
    if ('problem' in drawn) throw new Error(drawn.problem);
    expect(all().filter((e) => getHemieBundle(e)?.part === bayId && getHemieBundle(e)?.role.startsWith('cheek:'))).toEqual([]);
  });

  it('a bay roof an earlier fit did not join to the house roof on every slope is fitted again on open, and the notice gives its area', () => {
    const { store, all, bayId } = house('vaulted');
    const drawn = drawRoofPart(store.getState(), { ...partRoofParameters(all(), bayId)!, pitchChoice: 35 });
    if ('problem' in drawn) throw new Error(drawn.problem);
    const slopes = (s: typeof store) => Object.values(s.getState().elementsById).filter((e) => getHemieBundle(e)?.part === bayId && e.type === 'BuildingElementOpaque') as Plane[];
    const right = slopes(store).map((f) => [f.name, f.area]);
    const sum = (s: typeof store) => Math.round(slopes(s).reduce((t, f) => t + f.area, 0) * 100) / 100;
    const whole = sum(store);
    // As the earlier fit left it at some bearings: one side slope stops at the wall line.
    const side = slopes(store).find((f) => f.coordinates.some((q) => q.y > HOST_Y + 0.01))!;
    const { valleys: _v, run_on: _r, ...tag } = getHemieBundle(side)!;
    const stopped = side.coordinates.map((q) => ({ ...q, y: Math.min(q.y, HOST_Y) }));
    const stoppedArea = Math.round((unionArea([stopped]) / Math.cos((35 * Math.PI) / 180)) * 100) / 100;
    store.setState((st) => ({ elementsById: { ...st.elementsById, [side.id]: { ...side, coordinates: stopped, area: stoppedArea, extra_json: { ...side.extra_json, hemie_bundle: tag } } as Element } }));
    const open = (csv: string) => {
      const opened = createGeometryStore();
      return { opened, notices: opened.getState().loadFromCSV(csv).notices.join('\n') };
    };
    const saved = store.getState().generateCSV({ allowUnresolvedMigration: true });
    const { opened, notices } = open(asOlderWriter(saved));
    expect(slopes(opened).map((f) => [f.name, f.area])).toEqual(right);
    expect(notices).toContain(`Opening the model fitted Bay 1 roof again to the roof behind it: its saved slopes did not all meet that roof. The area of its slopes changed from ${Math.round((whole - side.area + stoppedArea) * 100) / 100} m² to ${whole} m².`);
    // This version's own save is not fitted again.
    expect(open(opened.getState().generateCSV({ allowUnresolvedMigration: true })).notices).not.toMatch(/fitted Bay 1 roof/);
  });

  it('cold: a U-value set on the heated slopes stays when the roof is fitted again', () => {
    const { store, all, bayId } = house();
    const drawn = drawRoofPart(store.getState(), { ...partRoofParameters(all(), bayId)!, pitchChoice: 35 });
    if ('problem' in drawn) throw new Error(drawn.problem);
    const faces = () => all().filter((e) => getHemieBundle(e)?.part === bayId && e.type === 'BuildingElementOpaque') as Plane[];
    store.getState().updateElementsBulk(Object.fromEntries(faces().filter((f) => !f.is_unheated_pitched_roof).map((f) => [f.id, { extra_json: { ...f.extra_json, u_value: 0.2 } } as Partial<Element>])));
    const anchor = faces().find((f) => roofParameters(f))!;
    const again = drawRoofPart(store.getState(), roofParameters(anchor)!, anchor);
    if ('problem' in again) throw new Error(again.problem);
    expect(faces().filter((f) => !f.is_unheated_pitched_roof).map((f) => f.extra_json?.u_value)).toEqual([0.2, 0.2, 0.2]);
  });

  it('a run-on that would cross the house ridge stops with a problem', () => {
    const { store, all, bayId } = house();
    // Under the house ridge (x −2.78 to 1.18), 3.00 m deep at 75°: the bay ridge (1.20 × tan 75° =
    // 4.48 m) is over the house ridge (3.56 m).
    for (const w of all().filter((e) => e.type === 'BuildingElementTransparent' && e.parent_element?.startsWith('Wall (S)'))) store.getState().removeElement(w.id);
    const anchor = all().find((e) => getHemieBundle(e)?.bundle_id === bayId && getHemieBundle(e)?.parameters)!;
    const deep = drawHemieBundle(store.getState(), 'bay', hemieBundleHost(anchor, all())!, { ...(hemieBundleParameters(anchor, all()) as BayParameters), centre: 5.54, depth: 3 }, anchor);
    if ('problem' in deep) throw new Error(deep.problem);
    expect(drawRoofPart(store.getState(), { ...partRoofParameters(all(), bayId)!, pitchChoice: 75 })).toEqual({
      problem: 'Bay 1 roof is higher than the ridge of the house roof. Give it a lower pitch.',
    });
  });

  it('a bay roof drawn before the house roof runs into it once the house roof is fitted; without it, it shows its outline changed', () => {
    const store = loadedStore(readFileSync(join(import.meta.dirname, BUNGALOW), 'utf8'));
    const all = () => Object.values(store.getState().elementsById);
    store.getState().removeElement(all().find((e) => e.name === 'Flat Roof')!.id);
    const placed = drawHemieBundle(store.getState(), 'bay', all().find((e) => e.name === 'Wall (S)') as BuildingElementOpaque, { centre: 2, openingWidth: 2.4, depth: 0.8 } as BayParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const bayId = getHemieBundle(store.getState().elementsById[placed.anchorId])!.bundle_id;
    const bayRoof = drawRoofPart(store.getState(), { ...partRoofParameters(all(), bayId)!, pitchChoice: 35 });
    if ('problem' in bayRoof) throw new Error(bayRoof.problem);
    const faces = () => all().filter((e) => getHemieBundle(e)?.part === bayId);
    expect(unionArea(faces().map((f) => f.coordinates))).toBeCloseTo(1.92, 3);
    const roof = drawRoofPart(store.getState(), { level: 0, at: { x: -0.8, y: -1.1 } });
    if ('problem' in roof) throw new Error(roof.problem);
    const ridge = 1.2 * Math.tan((35 * Math.PI) / 180);
    expect(unionArea(faces().map((f) => f.coordinates))).toBeCloseTo(1.92 + (2.4 * ridge) / 2, 2);
    const anchor = () => faces().find((f) => roofParameters(f))!;
    expect(roofOutlineChanged(anchor(), all())).toBe(false);
    for (const e of all().filter((e) => getHemieBundle(e)?.kind === 'roof' && !getHemieBundle(e)?.part)) store.getState().removeElement(e.id);
    expect(roofOutlineChanged(anchor(), all())).toBe(true);
  });

  /** The bungalow with no house roof, and a 2.40 × 0.80 box bay on its south wall (`at` along it, its windows there gone). */
  const bare = (bay: Partial<BayParameters> = {}) => {
    const store = loadedStore(readFileSync(join(import.meta.dirname, BUNGALOW), 'utf8'));
    const all = () => Object.values(store.getState().elementsById);
    store.getState().removeElement(all().find((e) => e.name === 'Flat Roof')!.id);
    for (const w of all().filter((e) => e.type === 'BuildingElementTransparent' && e.parent_element?.startsWith('Wall (S)'))) store.getState().removeElement(w.id);
    const placed = drawHemieBundle(store.getState(), 'bay', all().find((e) => e.name === 'Wall (S)') as BuildingElementOpaque, { centre: 2, openingWidth: 2.4, depth: 0.8, ...bay } as BayParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const bayId = getHemieBundle(store.getState().elementsById[placed.anchorId])!.bundle_id;
    return { store, all, bayId };
  };

  it('fitting the house roof refits the bay roofs that matched it, names them, and leaves one already out of date', () => {
    const { store, all, bayId } = bare();
    const bayRoof = drawRoofPart(store.getState(), { ...partRoofParameters(all(), bayId)!, pitchChoice: 35 });
    if ('problem' in bayRoof) throw new Error(bayRoof.problem);
    const faces = () => all().filter((e) => getHemieBundle(e)?.part === bayId);
    const roof = drawRoofPart(store.getState(), { level: 0, at: { x: -0.8, y: -1.1 }, use: 'vaulted' });
    if ('problem' in roof) throw new Error(roof.problem);
    expect(roof).toMatchObject({ refitted: ['Bay 1 roof'] });
    expect(currentUndoToast()?.message).toBe('Vulcan fitted Bay 1 roof again to the house roof.');
    // The house roof deleted, the bay roof is out of date; fitting a house roof again leaves it as it is.
    const ranOn = faces().map((f) => f.coordinates);
    for (const e of all().filter((e) => getHemieBundle(e)?.kind === 'roof' && !getHemieBundle(e)?.part)) store.getState().removeElement(e.id);
    expect(roofOutlineChanged(faces().find((f) => roofParameters(f))!, all())).toBe(true);
    const again = drawRoofPart(store.getState(), { level: 0, at: { x: -0.8, y: -1.1 }, use: 'vaulted', pitchChoice: 30 });
    if ('problem' in again) throw new Error(again.problem);
    expect(again).toMatchObject({ refitted: [] });
    expect(faces().map((f) => f.coordinates)).toEqual(ranOn);
  });

  it('a house roof a bay roof cannot follow writes nothing: the problem names the bay roof', () => {
    // Under the house ridge, 3.00 m deep at 75°: the bay roof would run on over the ridge.
    const { store, all, bayId } = bare({ centre: 5.54, depth: 3 });
    const bayRoof = drawRoofPart(store.getState(), { ...partRoofParameters(all(), bayId)!, pitchChoice: 75 });
    if ('problem' in bayRoof) throw new Error(bayRoof.problem);
    const before = store.getState().elementsById;
    expect(drawRoofPart(store.getState(), { level: 0, at: { x: -0.8, y: -1.1 } })).toEqual({
      problem: 'Bay 1 roof cannot follow the house roof. Bay 1 roof is higher than the ridge of the house roof. Give it a lower pitch.',
    });
    expect(store.getState().elementsById).toBe(before);
  });

  it('a bay lower than the wall keeps its roof against the wall, under the house eaves', () => {
    const { store, all, bayId } = house();
    const anchor = all().find((e) => getHemieBundle(e)?.bundle_id === bayId && getHemieBundle(e)?.parameters)!;
    const lowered = drawHemieBundle(store.getState(), 'bay', hemieBundleHost(anchor, all())!, { ...(hemieBundleParameters(anchor, all()) as BayParameters), wallHeight: 1.8 }, anchor);
    if ('problem' in lowered) throw new Error(lowered.problem);
    const drawn = drawRoofPart(store.getState(), { ...partRoofParameters(all(), bayId)!, pitchChoice: 35 });
    if ('problem' in drawn) throw new Error(drawn.problem);
    const faces = all().filter((e) => getHemieBundle(e)?.part === bayId);
    // 1.80 + 0.56 is under the 2.40 wall head: the roof stops at the wall, as on a two-storey house.
    expect(unionArea(faces.map((f) => f.coordinates))).toBeCloseTo(1.92, 3);
  });
});

describe('a bay roof over the wall head, closed by what is behind the wall line', () => {
  const BUNGALOW = '../../../../../apps/cli/src/__tests__/fixtures/epc_existing_building.csv';
  const HOST_Y = -4.66;
  const T35 = Math.tan((35 * Math.PI) / 180);
  /** 0.80 × tan 35° above the 2.40 wall head at the wall line. */
  const RISE = 0.8 * T35;
  /** How far behind the wall line a 35° mono meets a 45° house slope that starts at the wall head. */
  const BACK = RISE / (1 - T35);
  type Wall = Element & { area: number; base_height: number; pitch: number; height: number };
  /**
   * The bungalow (walls 2.40 m) with a 2.40 × 0.80 box bay in the middle of its south wall (x −2.00
   * to 0.40, clear of the hips): under a fitted 45°
   * house roof part (cold loft, or vaulted), its own flat roof, or hand-drawn copies of the planes.
   */
  const bungalow = (house: 'cold' | 'warm' | 'flat' | 'hand-cold' | 'hand-warm', bay: Partial<BayParameters> = {}, housePitch?: number) => {
    // As a current-format file: an older one takes the template fabric it ran with, which a new wall would copy.
    const store = loadedStore(asCurrentFormat(readFileSync(join(import.meta.dirname, BUNGALOW), 'utf8')));
    const all = () => Object.values(store.getState().elementsById);
    for (const w of all().filter((e) => e.type === 'BuildingElementTransparent' && e.parent_element?.startsWith('Wall (S)'))) store.getState().removeElement(w.id);
    if (house !== 'flat') {
      store.getState().removeElement(all().find((e) => e.name === 'Flat Roof')!.id);
      const warm = house === 'warm' || house === 'hand-warm';
      const roof = drawRoofPart(store.getState(), { level: 0, at: { x: -0.8, y: -1.1 }, ...(warm ? { use: 'vaulted' as const } : {}), ...(housePitch ? { pitchChoice: housePitch } : {}) });
      if ('problem' in roof) throw new Error(roof.problem);
      // Hand-drawn: the same planes with no roof part tag.
      if (house.startsWith('hand')) {
        store.getState().updateElementsBulk(Object.fromEntries(all().filter((e) => getHemieBundle(e)?.kind === 'roof').map((e) => {
          const rest = { ...e.extra_json };
          delete rest.hemie_bundle;
          return [e.id, { extra_json: rest } as Partial<Element>];
        })));
      }
    }
    const placed = drawHemieBundle(store.getState(), 'bay', all().find((e) => e.name === 'Wall (S)') as BuildingElementOpaque, { centre: 5.54, openingWidth: 2.4, depth: 0.8, ...bay } as BayParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const bayId = getHemieBundle(store.getState().elementsById[placed.anchorId])!.bundle_id;
    const roofBay = (p: Partial<RoofParameters> = {}) => {
      const drawn = drawRoofPart(store.getState(), { ...partRoofParameters(all(), bayId)!, pitchChoice: 35, ...p });
      if ('problem' in drawn) throw new Error(drawn.problem);
    };
    const members = () => all().filter((e) => getHemieBundle(e)?.part === bayId);
    const slopes = () => members().filter((e) => e.type === 'BuildingElementOpaque' && !/^cheek:/.test(getHemieBundle(e)!.role)) as Array<Element & { is_unheated_pitched_roof?: boolean }>;
    const walls = () => members().filter((e) => /^cheek:/.test(getHemieBundle(e)!.role)) as Wall[];
    return { store, all, bayId, roofBay, slopes, walls };
  };
  const GABLE_ENDS = { edges: { 'Bay 1 left side': 'gable', 'Bay 1 right side': 'gable' } as const };
  /** A wall's area from its profile: the top over the bottom, across its width. */
  const profiledArea = (w: Wall) => {
    const face = w.extra_json?.geometry_face as { top_profile: Array<{ t: number; h: number }>; bottom_profile: Array<{ t: number; h: number }> };
    const width = Math.hypot(w.coordinates[1].x - w.coordinates[0].x, w.coordinates[1].y - w.coordinates[0].y);
    const ts = [...new Set([...face.top_profile, ...face.bottom_profile].map((q) => q.t))].sort((a, b) => a - b);
    const at = (pr: Array<{ t: number; h: number }>, t: number) => {
      const i = pr.findIndex((q) => q.t >= t - 1e-9);
      if (pr[i].t <= t + 1e-9 || i === 0) return pr[i].h;
      const [a, b] = [pr[i - 1], pr[i]];
      return a.h + ((t - a.t) / (b.t - a.t)) * (b.h - a.h);
    };
    return ts.reduce((s, t, i) => (i ? s + ((t - ts[i - 1]) * width * (at(face.top_profile, t) - at(face.bottom_profile, t) + at(face.top_profile, ts[i - 1]) - at(face.bottom_profile, ts[i - 1]))) / 2 : s), 0);
  };

  it('warm: a mono with gable ends runs on into the house slope between cheeks square to the wall', () => {
    const { roofBay, slopes, walls } = bungalow('warm');
    roofBay(GABLE_ENDS);
    const [slope] = slopes();
    expect(slopes()).toHaveLength(1);
    // The footprint and, behind the wall line, the 2.40 wide strip back to where it meets the house slope.
    expect(ringArea(slope.coordinates)).toBeCloseTo(1.92 + 2.4 * BACK, 2);
    expect(slope.coordinates.every((q) => q.x > -2.001 && q.x < 0.401)).toBe(true);
    expect(getHemieBundle(slope)).toMatchObject({ run_on: 'roof' });
    expect(getHemieBundle(slope)!.valleys).toHaveLength(1);
    // A wall each side: external, from the wall line back, the bay roof over the house slope.
    const cheeks = walls();
    expect(cheeks.map((w) => [w.name, w.type]).sort()).toEqual([
      ['Bay 1 roof left side wall', 'BuildingElementOpaque'],
      ['Bay 1 roof right side wall', 'BuildingElementOpaque'],
    ]);
    // Each faces out, away from the run-on: west and east, as the bay's sides under them.
    expect(cheeks.map((w) => [w.name, (w as Element & { orientation360: number }).orientation360]).sort()).toEqual([['Bay 1 roof left side wall', 270], ['Bay 1 roof right side wall', 90]]);
    // They take the fabric of the bay side they continue, and no part bookkeeping.
    for (const w of cheeks) expect(Object.keys(w.extra_json ?? {}).sort()).toEqual(['geometry_face', 'hemie_bundle']);
    for (const w of cheeks) {
      expect(w.coordinates.map((q) => q.y).sort((a, b) => a - b).map((y) => Math.round(y * 100) / 100)).toEqual([HOST_Y, Math.round((HOST_Y + BACK) * 100) / 100]);
      expect([w.base_height, w.pitch]).toEqual([2.4, 90]);
      expect(w.area).toBeCloseTo((BACK * RISE) / 2, 2);
      expect(profiledArea(w)).toBeCloseTo((BACK * RISE) / 2, 2);
    }
  });

  it('cold: a mono with gable ends stops at the wall line; a wall to the loft closes it there; the run-on is loft, with no cheeks', () => {
    const { roofBay, slopes, walls } = bungalow('cold');
    roofBay(GABLE_ENDS);
    const heated = slopes().filter((s) => !s.is_unheated_pitched_roof);
    const loft = slopes().filter((s) => s.is_unheated_pitched_roof);
    expect(heated.map((s) => ringArea(s.coordinates))).toEqual([expect.closeTo(1.92, 2)]);
    expect(loft.reduce((s, f) => s + ringArea(f.coordinates), 0)).toBeCloseTo(2.4 * BACK, 2);
    expect(loft.every((f) => getHemieBundle(f)!.run_on === 'loft')).toBe(true);
    const [wall, ...rest] = walls();
    expect(rest).toEqual([]);
    expect([wall.name, wall.type, wall.base_height]).toEqual(['Bay 1 roof wall to the loft', 'BuildingElementAdjacentUnconditionedSpace_Simple', 2.4]);
    expect(wall.area).toBeCloseTo(2.4 * RISE, 2);
  });

  it('a hipped bay roof runs on as before: the same planes with gable-end bounds as without', () => {
    const { roofBay, slopes, walls } = bungalow('warm');
    roofBay();
    const ridge = 1.2 * T35;
    expect(unionArea(slopes().map((f) => f.coordinates))).toBeCloseTo(1.92 + (2.4 * ridge) / 2, 2);
    expect(walls()).toEqual([]);
  });

  it.each([['hand-warm', 'warm'], ['hand-cold', 'cold']] as const)('%s: hand-drawn house roof planes take a bay roof as a fitted house roof does', (hand, fitted) => {
    const shape = (house: typeof hand | typeof fitted) => {
      const b = bungalow(house);
      b.roofBay(GABLE_ENDS);
      return {
        slopes: b.slopes().map((s) => [Math.round(ringArea(s.coordinates) * 100) / 100, getHemieBundle(s)!.run_on ?? null]).sort(),
        walls: b.walls().map((w) => [w.name, w.type, Math.round(w.area * 100) / 100]).sort(),
      };
    };
    const drawnByHand = shape(hand);
    expect(drawnByHand.walls.length).toBeGreaterThan(0);
    expect(drawnByHand).toEqual(shape(fitted));
  });

  it('a flat house roof: an end wall closes the bay roof at the wall line, from the roof up to the slopes', () => {
    const { roofBay, slopes, walls } = bungalow('flat');
    roofBay();
    expect(unionArea(slopes().map((f) => f.coordinates))).toBeCloseTo(1.92, 3);
    const [wall, ...rest] = walls();
    expect(rest).toEqual([]);
    expect([wall.name, wall.type, wall.base_height]).toEqual(['Bay 1 roof end wall', 'BuildingElementOpaque', 2.4]);
    // It faces north, over the flat roof; the house wall's split for the bay is not its fabric. It
    // continues the house wall, so it takes the fabric the file states in that wall's columns.
    expect((wall as Element & { orientation360: number }).orientation360).toBe(0);
    expect(Object.keys(wall.extra_json ?? {}).sort()).toEqual(['areal_heat_capacity', 'geometry_face', 'hemie_bundle', 'mass_distribution_class', 'solar_absorption_coeff', 'u_value']);
    expect(wall.extra_json).toMatchObject({ areal_heat_capacity: 'Medium', u_value: 0.18 });
    expect(wall.coordinates.every((q) => Math.abs(q.y - HOST_Y) < 1e-3)).toBe(true);
    // 0.56 between the hips' feet, falling to 0 at the bay's corners.
    expect(wall.area).toBeCloseTo((RISE * (2.4 + 0.8)) / 2, 2);
  });

  it('a flat house roof under a mono: the wall over the flat roof is the full width', () => {
    const { roofBay, walls } = bungalow('flat');
    roofBay(GABLE_ENDS);
    expect(walls().map((w) => [w.name, Math.round(w.area * 100) / 100])).toEqual([['Bay 1 roof end wall', Math.round(2.4 * RISE * 100) / 100]]);
  });

  it('a bay lower than its wall whose roof rises over the wall head: the wall to the loft starts at the wall head', () => {
    const { roofBay, walls } = bungalow('cold', { wallHeight: 2.2 });
    roofBay();
    const [wall, ...rest] = walls();
    expect(rest).toEqual([]);
    expect(wall.base_height).toBe(2.4);
    // The hipped profile (0 at the corners, 0.56 over the middle 0.80) above 0.20: the plateau
    // 0.80 × 0.36 and two ramps 0.5 × (0.80 − 0.20 / 0.56 × 0.80) × 0.36.
    const ramp = 0.8 - (0.2 / RISE) * 0.8;
    expect(wall.area).toBeCloseTo(0.8 * (RISE - 0.2) + ramp * (RISE - 0.2), 2);
  });

  it('a bay roof saved before it was closed over the wall head (no walls there) opens out of date, and a refit closes it', () => {
    const { store, all, roofBay, slopes, walls } = bungalow('warm');
    roofBay(GABLE_ENDS);
    // As saved by the last release: the same roof with no walls beside its run-on.
    for (const w of walls()) store.getState().removeElement(w.id);
    const anchor = () => slopes().find((f) => roofParameters(f))!;
    expect(roofOutlineChanged(anchor(), all())).toBe(true);
    const refit = drawRoofPart(store.getState(), roofParameters(anchor())!, anchor());
    if ('problem' in refit) throw new Error(refit.problem);
    expect(walls()).toHaveLength(2);
    expect(roofOutlineChanged(anchor(), all())).toBe(false);
  });

  it.each(['warm', 'cold'] as const)('%s: a mono with gable ends as steep as the house roof never meets it: an end wall closes it at the wall line', (house) => {
    const { all, roofBay, slopes, walls } = bungalow(house, {}, 35);
    roofBay(GABLE_ENDS);
    expect(slopes().map((f) => [Math.round(ringArea(f.coordinates) * 100) / 100, getHemieBundle(f)!.run_on ?? null])).toEqual([[1.92, null]]);
    expect(walls().map((w) => [w.name, w.type, w.base_height, Math.round(w.area * 100) / 100])).toEqual([['Bay 1 roof end wall', 'BuildingElementOpaque', 2.4, Math.round(2.4 * RISE * 100) / 100]]);
    expect(roofOutlineChanged(slopes().find((f) => roofParameters(f))!, all())).toBe(false);
  });

  it.each([1.4, 2.2, 3.0])('warm: a mono with gable ends near the hipped corner (%s m along) stays on the slope behind the wall, or is closed at the wall line', (centre) => {
    const { all, roofBay, slopes, walls } = bungalow('warm', { centre }, 45);
    roofBay({ ...GABLE_ENDS, pitchChoice: 30 });
    // Nothing runs past the house slope behind the wall (the S slope rises 3.56 m to the ridge, 3.56 m back).
    for (const e of [...slopes(), ...walls()]) for (const q of e.coordinates) expect(q.y, e.name).toBeLessThan(HOST_Y + 3.56 + 1e-3);
    expect(walls().every((w) => w.area < 3)).toBe(true);
    expect(roofOutlineChanged(slopes().find((f) => roofParameters(f))!, all())).toBe(false);
  });

  it('a low bay whose mono roof stays under the wall head is not changed by a lower-pitched house roof behind it', () => {
    const { roofBay, slopes, walls } = bungalow('cold', { wallHeight: 2.0, depth: 0.5 }, 30);
    roofBay(GABLE_ENDS);
    expect(slopes().map((f) => [Math.round(ringArea(f.coordinates) * 100) / 100, getHemieBundle(f)!.run_on ?? null])).toEqual([[1.2, null]]);
    expect(walls()).toEqual([]);
  });

  it('a hand-drawn roof elsewhere on the storey above is not the house roof behind the bay', () => {
    const { store, all, bayId, roofBay, slopes, walls } = bungalow('flat');
    // A lean-to drawn over the north half of the flat roof, rising south.
    const zoneId = all()[0]!.zoneId;
    store.getState().addElements([{
      name: 'Lean-to', type: 'BuildingElementOpaque', zoneId, parent_element: null, pitch: 25, orientation360: 0, base_height: 2.4, width: 11.08, height: 2, area: 22,
      coordinates: [{ x: 4.74, y: 2.46, z: 1 }, { x: -6.34, y: 2.46, z: 1 }, { x: -6.34, y: 0.5, z: 1 }, { x: 4.74, y: 0.5, z: 1 }],
    }] as never);
    void bayId;
    roofBay();
    expect(slopes().some((f) => getHemieBundle(f)!.run_on)).toBe(false);
    expect(walls().map((w) => w.name)).toEqual(['Bay 1 roof end wall']);
  });

  it.each([
    ['35°, chosen', 35, false],
    ['20°, with no pitch chosen', 20, true],
  ] as const)('a bay roof at %s, saved with no wall where it closes against the house roof: the open draws it again at its pitch with a line; saved, it opens quiet. In the editor its Refit is the fix, at its pitch', (_, pitch, blank) => {
    const { store, all, roofBay, slopes, walls } = bungalow('hand-cold');
    roofBay({ ...GABLE_ENDS, pitchChoice: pitch });
    const closed = walls().map((w) => [w.name, w.area]);
    expect(closed.length).toBeGreaterThan(0);
    const anchor = () => slopes().find((f) => roofParameters(f))!;
    const pitches = (elements: Element[]) => elements.filter((e) => parseRoofRole(getHemieBundle(e)?.role ?? '')?.kind === 'slope' && getHemieBundle(e)?.part).map((e) => (e as { pitch?: number }).pitch);
    // As a release before bay roofs were closed against the house roof saved it: the walls left out, and (blank) no pitch chosen.
    for (const w of walls()) store.getState().removeElement(w.id);
    if (blank) {
      const { pitchChoice: _p, ...rest } = roofParameters(anchor())!;
      store.getState().updateElement(anchor().id, { extra_json: { ...anchor().extra_json, hemie_bundle: { ...getHemieBundle(anchor())!, parameters: rest } } } as never);
    }
    const rows = () => all().flatMap((e) => store.getState().validateElement(e).issues.map((i) => i.message).filter((m) => /roof planes\.$|Refit the roof\.$/.test(m)));
    // In the editor (a house plane changed under it), the house plane's eaves on the bay roof name the bay roof's Refit.
    expect(rows()).toEqual([`${anchor().name} (BuildingElementOpaque): 'Bay 1 roof' does not close against the house roof. Refit the roof.`]);
    const opened = createGeometryStore({ defaultDefaultsPath: null });
    // Saved by the last writer before this fix (`faultyRoofsOnOpen`).
    const notices = opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV({ allowUnresolvedMigration: true }), OPEN_FIXES.faultyRoofsOnOpen.fixedInWriter - 1)).notices.join('\n');
    expect(notices).toContain("Vulcan drew 'Bay 1 roof' again and closed it against the house roof.");
    const openedAll = Object.values(opened.getState().elementsById);
    expect((openedAll.filter((e) => /^cheek:/.test(getHemieBundle(e)?.role ?? '')) as Wall[]).map((w) => [w.name, w.area])).toEqual(closed);
    expect(new Set(pitches(openedAll))).toEqual(new Set([pitch]));
    // The pitch was the redraw's only: with none chosen, it still follows the roof behind.
    expect(roofParameters(openedAll.find((e) => roofParameters(e)?.part)!)!.pitchChoice).toBe(blank ? undefined : pitch);
    const again = createGeometryStore({ defaultDefaultsPath: null });
    expect(again.getState().loadFromCSV(withWriterRow(opened.getState().generateCSV({ allowUnresolvedMigration: true }), OPEN_FIXES.faultyRoofsOnOpen.fixedInWriter - 1)).notices.join('\n')).not.toContain('closed it against the house roof');
    // Refit, the row's button (`issueAction`, on the house plane the row is on): the row goes. A chosen pitch stays; with
    // none chosen it follows the roof behind.
    const fixes = all().flatMap((e) => store.getState().validateElement(e).issues.filter((i) => /Refit the roof\.$/.test(i.message))
      .map((i) => issueAction(store, { elementId: e.id, fix: i.fix, message: i.message }, { epc: false })));
    expect(fixes.map((fix) => fix?.label)).toEqual(['Refit']);
    expect(fixes[0]!.run()).toBeUndefined();
    expect(rows()).toEqual([]);
    expect(roofParameters(anchor())!.pitchChoice).toBe(blank ? undefined : pitch);
    if (!blank) expect(walls().map((w) => [w.name, w.area])).toEqual(closed);
    expect(new Set(pitches(all()))).toEqual(new Set([blank ? 45 : pitch]));
  });

  it('a bay roof saved with one slope at a pitch the user typed and no wall where it closes against the house roof: the open keeps its planes; its Refit is the fix', () => {
    const { store, all, roofBay, slopes, walls } = bungalow('hand-cold');
    roofBay(GABLE_ENDS);
    for (const w of walls()) store.getState().removeElement(w.id);
    // As an earlier editor saved a pitch typed on the slope: the roof not marked as drawn.
    const front = slopes().find((e) => getHemieBundle(e)!.role === 'slope:Bay 1 front')!;
    store.setState((st) => ({ elementsById: { ...st.elementsById, [front.id]: { ...front, pitch: 30 } as Element } }));
    const anchor = () => slopes().find((f) => roofParameters(f))!;
    const { drawn: _marked, ...fitted } = roofParameters(anchor())!;
    store.setState((st) => ({ elementsById: { ...st.elementsById, [anchor().id]: { ...anchor(), extra_json: { ...anchor().extra_json, hemie_bundle: { ...getHemieBundle(anchor())!, parameters: fitted } } } as Element } }));
    expect(roofParameters(anchor())!.drawn).toBeUndefined();
    const rows = () => all().flatMap((e) => store.getState().validateElement(e).issues.map((i) => i.message).filter((m) => /roof planes\.$|Refit the roof\.$/.test(m)));
    expect(rows()).toEqual([`${anchor().name} (BuildingElementOpaque): 'Bay 1 roof' does not close against the house roof. Refit the roof.`]);
    const opened = createGeometryStore({ defaultDefaultsPath: null });
    const notices = opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV({ allowUnresolvedMigration: true }), OPEN_FIXES.faultyRoofsOnOpen.fixedInWriter - 1)).notices.join('\n');
    expect(notices).not.toContain('closed it against the house roof');
    expect((Object.values(opened.getState().elementsById).find((e) => e.name === front.name) as { pitch?: number }).pitch).toBe(30);
  });

  it('a hand-drawn or flat house roof changed after the fit shows the bay roof out of date', () => {
    const { store, all, roofBay, slopes } = bungalow('flat');
    roofBay();
    const anchor = () => slopes().find((f) => roofParameters(f))!;
    expect(roofOutlineChanged(anchor(), all())).toBe(false);
    store.getState().removeElement(all().find((e) => e.name === 'Flat Roof')!.id);
    expect(roofOutlineChanged(anchor(), all())).toBe(true);
  });
});

describe('a released bay or conservatory, opened, under a house roof fitted after', () => {
  // Released part roofs: a bay's flat or 35° mono roof with gable sides, a conservatory's lean-to or
  // dual roof. Only a bay's hipped roof part runs on into the house roof, so none of them changes.
  const CLI = '../../../../../apps/cli/src/__tests__/fixtures';
  const FILES: Array<[string, string]> = [
    ['dual conservatory', `${CLI}/bungalow_conservatory_dual.csv`],
    ['lean-to conservatory', '../../geometry/__fixtures__/conservatory_footprints/rectangle.csv'],
    ['flat bay', `${CLI}/bungalow_box_bay.csv`],
    ['low bay', `${CLI}/bungalow_low_box_bay.csv`],
    ['bay under a hipped roof', `${CLI}/bungalow_pitched_box_bay.csv`],
  ];
  it.each(FILES)('%s: its roof keeps its planes and shows no outline change', (_, path) => {
    const store = loadedStore(readFileSync(join(import.meta.dirname, path), 'utf8'));
    const all = () => Object.values(store.getState().elementsById);
    const partRoof = () => all().filter((e) => getHemieBundle(e)?.kind === 'roof' && getHemieBundle(e)?.part);
    const planes = () => Object.fromEntries(partRoof().map((e) => [e.name, e.coordinates]));
    const before = planes();
    expect(Object.keys(before).length).toBeGreaterThan(0);
    // The house roof: a roof part fitted again, else one fitted in place of the flat roof.
    const house = all().find((e) => getHemieBundle(e)?.kind === 'roof' && !getHemieBundle(e)?.part && roofParameters(e));
    if (!house) store.getState().removeElement(all().find((e) => e.name === 'Flat Roof')!.id);
    const fitted = drawRoofPart(store.getState(), house ? roofParameters(house)! : { level: 0, at: { x: -0.8, y: -1.1 } }, house);
    if ('problem' in fitted) throw new Error(fitted.problem);
    expect(planes()).toEqual(before);
    const anchor = partRoof().find((e) => roofParameters(e))!;
    expect(roofOutlineChanged(anchor, all())).toBe(false);
  });
});

describe('a conservatory saved with its own roof, opened', () => {
  // Each fixture was saved by the conservatory's own roof code: lean-tos over the six footprints,
  // and a dual roof over a rectangle on the bungalow.
  const FILES: Array<[string, string]> = [
    ...['rectangle', 'victorian', 'bow', 'l_shape', 'p_shape', 't_shape'].map((s): [string, string] => [s, `../../geometry/__fixtures__/conservatory_footprints/${s}.csv`]),
    ['bungalow dual', '../../../../../apps/cli/src/__tests__/fixtures/bungalow_conservatory_dual.csv'],
  ];
  const rowsOf = (csv: string) => new Map(parseCsvSections(csv).flatMap((section) => section.rows
    .filter((row) => row.data.Name)
    .map((row): [string, Record<string, string>] => [`${section.name}|${row.data.Name}`, row.data])));

  it.each(FILES)('%s: reads its roof as a roof part, every value as saved and no notice', (shape, path) => {
    const csv = readFileSync(join(import.meta.dirname, path), 'utf8');
    const store = storeFor(csv);
    // The open notice lists only what the load corrects anyway (a zone's height from its walls, a
    // notched plane's area since #1403); the re-read adds nothing to it.
    const notices = withoutChecks(store.getState().loadFromCSV(csv).notices);
    const corrected = notices.join('\n');
    const all = Object.values(store.getState().elementsById);
    const anchor = all.find((e) => getHemieBundle(e)?.kind === 'conservatory' && getHemieBundle(e)?.role === 'front-wall')!;
    const conservatory = getHemieBundle(anchor)!;
    // The roof is no longer the conservatory's: its parameters say no roof, its members are a roof part over it.
    expect(conservatory.parameters).not.toHaveProperty('roof');
    expect(conservatory.parameters).not.toHaveProperty('roofPitch');
    expect(getHemieBundleMembers(all, conservatory.bundle_id).some((m) => getHemieBundle(m)!.role.startsWith('roof'))).toBe(false);
    const roof = all.filter((e) => getHemieBundle(e)?.kind === 'roof');
    const p = roofParameters(roof.find((e) => roofParameters(e))!)!;
    expect(p.part).toBe(conservatory.bundle_id);
    expect(roof.every((e) => getHemieBundle(e)!.part === conservatory.bundle_id)).toBe(true);
    // The rows it reads again (the roof's planes and rooflights, and the conservatory's front, which
    // held the roof's parameters) save every cell as the file has it, but the tags in extra_json.
    const touched = new Set([anchor.name, ...roof.map((e) => e.name)]);
    const before = new Map([...rowsOf(csv)].filter(([key]) => touched.has(key.split('|')[1])));
    expect(before.size).toBe(touched.size);
    const after = rowsOf(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    for (const [key, row] of before) {
      const saved = after.get(key)!;
      expect(saved, key).toBeDefined();
      for (const column of Object.keys(row)) {
        // (A rooflight's open area over the window as saved is corrected on open and listed.)
        const words = column === 'max_window_open_area' ? 'open area' : column;
        if (column !== 'extra_json' && !corrected.includes(`${row.Name} ${words} `)) expect(saved[column], `${key} ${column}`).toBe(row[column]);
      }
      // A security risk an earlier editor filled in goes on open: the converter gives it (`securityRisksOnOpen`).
      const untagged = (cell: string) => ({ ...JSON.parse(cell || '{}'), hemie_bundle: undefined, security_risk: undefined });
      expect(untagged(saved.extra_json), key).toEqual(untagged(row.extra_json));
    }
    // Planes over a rectangle are a fit; a lean-to over another footprint is kept as drawn.
    expect(!!p.drawn).toBe(shape !== 'rectangle' && shape !== 'bungalow dual');
  });

  it('a conservatory saved before its roof glazed share was asked takes it from its roof glazing on open, once', () => {
    // As saved then: its own roof, a dwarf wall and no roof glazed share.
    const csv = readFileSync(join(import.meta.dirname, FILES[0][1]), 'utf8')
      .replace('""wallGlazingFraction"":0.7', '""dwarfWallHeight"":0.69')
      .replace(/,""roofGlazingFraction"":0\.8|""roofGlazingFraction"":0\.8,/, '');
    expect(csv).not.toContain('roofGlazingFraction');
    const open = (text: string) => {
      const store = storeFor(text);
      const notices = withoutChecks(store.getState().loadFromCSV(text).notices);
      const anchor = Object.values(store.getState().elementsById).find((e) => getHemieBundle(e)?.kind === 'conservatory' && getHemieBundle(e)?.role === 'front-wall')!;
      return { store, anchor, notice: notices.join('\n'), share: (getHemieBundle(anchor)!.parameters as { roofGlazingFraction?: number }).roofGlazingFraction };
    };
    const opened = open(csv);
    expect(opened.share).toBeCloseTo(0.8, 2);
    expect(opened.notice).toContain(`roof glazed share is now ${opened.share}, because its roof glazing gives it`);
    // Saved, it opens as it is.
    const again = open(opened.store.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(again.share).toBe(opened.share);
    expect(again.notice).not.toContain('roof glazed share');
    // A share the user cleared since stays blank: its roof is a roof part now, which no file saved before has.
    const tag = getHemieBundle(again.anchor)!;
    again.store.getState().updateElement(again.anchor.id, { extra_json: { ...again.anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, roofGlazingFraction: undefined } } } });
    const cleared = open(again.store.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(cleared.share).toBeUndefined();
    expect(cleared.notice).not.toContain('roof glazed share');
  });

  // The bungalow was saved split from its wall before the span was kept: drawn again, it takes its internal wall.
  const KEPT: Record<string, string[]> = { rectangle: [], 'bungalow dual': ['Conservatory 1 internal wall'] };
  it.each(FILES.filter(([shape]) => shape in KEPT))('%s: its roof parameters fit the planes it saved', (shape, path) => {
    const store = loadedStore(readFileSync(join(import.meta.dirname, path), 'utf8'));
    const all = () => Object.values(store.getState().elementsById);
    // What the roof owner draws: each slope and rooflight (a rooflight faces as its slope), and each wall's top.
    const SLOPE = ['name', 'coordinates', 'width', 'height', 'area', 'pitch', 'orientation360', 'base_height'];
    const LIGHT = ['name', 'parent_element', 'coordinates', 'width', 'height', 'area', 'base_height', 'mid_height', 'free_area_height', 'max_window_open_area'];
    const drawn = () => Object.fromEntries(all().flatMap((e) => {
      const tag = getHemieBundle(e);
      if (!tag || e.type === 'BuildingElementGround') return [];
      const keys = tag.kind === 'roof' ? (e.type === 'BuildingElementOpaque' ? SLOPE : LIGHT) : /-wall$/.test(tag.role) ? ['height'] : [];
      const r = e as unknown as Record<string, unknown>;
      // (A rooflight now also lies on its slope in 3D: its planar face is new since the roof owner draws it.)
      return [[e.name, { ...Object.fromEntries(keys.map((k) => [k, r[k]])), ...(e.type === 'BuildingElementOpaque' ? { face: e.extra_json?.geometry_face } : {}) }]];
    }));
    const before = drawn();
    const anchor = all().find((e) => roofParameters(e))!;
    const fit = drawRoofPart(store.getState(), roofParameters(anchor)!, anchor);
    if ('problem' in fit) throw new Error(fit.problem);
    const after = drawn();
    expect(Object.keys(after).sort()).toEqual([...Object.keys(before), ...KEPT[shape]].sort());
    // To the millimetre the fit rounds its corners to (a saved area is to 2 decimals); a plane may
    // start at another corner.
    const ring = (pts: Array<{ x: number; y: number; z: number }>) => {
      const start = pts.reduce((best, q, i) => (q.x < pts[best].x - 1e-6 || (Math.abs(q.x - pts[best].x) <= 1e-6 && q.y < pts[best].y) ? i : best), 0);
      return [...pts.slice(start), ...pts.slice(0, start)];
    };
    const near = (a: unknown, b: unknown): boolean => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= 0.0025
      : Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x, i) => near(x, b[i]))
        : a && b && typeof a === 'object' && typeof b === 'object' ? Object.keys({ ...a, ...b }).every((k) => near((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
          : a === b);
    for (const [name, was] of Object.entries(before)) {
      const now = after[name] as Record<string, unknown>;
      // A mid height is to 2 decimals (calculateDerivedWindowMidHeight); a file saved it to 3.
      const same = (e: Record<string, unknown>) => ({ ...e, ...(Array.isArray(e.coordinates) ? { coordinates: ring(e.coordinates as Array<{ x: number; y: number; z: number }>) } : {}),
        ...(typeof e.mid_height === 'number' ? { mid_height: Math.round(e.mid_height * 100) / 100 } : {}) });
      expect(near(same(now), same(was as Record<string, unknown>)), `${name}\n${JSON.stringify(now)}\n${JSON.stringify(was)}`).toBe(true);
    }
  });
});

describe('the bungalow conservatory drawn again', () => {
  // The converter test (vulcan-model-transform tests/editor_parts.rs) reads this row as the editor saves it.
  const FIXTURES = join(import.meta.dirname, '../../../../../apps/cli/src/__tests__/fixtures');
  it('saves the internal wall it keeps as the row the converter test reads', () => {
    const store = loadedStore(readFileSync(join(FIXTURES, 'bungalow_conservatory_dual.csv'), 'utf8'));
    // A host wall with a stated capacity (the fixture's is a class): the converter test checks the number.
    const host = Object.values(store.getState().elementsById).find((e) => e.name === 'Wall (S)')!;
    store.getState().updateElement(host.id, { extra_json: { ...host.extra_json, areal_heat_capacity: 190000 } });
    const anchor = Object.values(store.getState().elementsById).find((e) => roofParameters(e))!;
    const fit = drawRoofPart(store.getState(), roofParameters(anchor)!, anchor);
    if ('problem' in fit) throw new Error(fit.problem);
    const csv = store.getState().generateCSV({ allowUnresolvedMigration: true });
    const lines = csv.split(/\r?\n/);
    const section = parseCsvSections(csv).find((s) => s.rows.some((row) => row.data.Name === 'Conservatory 1 internal wall'))!;
    const row = section.rows.find((r) => r.data.Name === 'Conservatory 1 internal wall')!;
    const saved = [section.headerLineIndex, section.columnHeaderLineIndex, row.lineIndex].map((i) => `${lines[i]}\n`).join('');
    expect(saved).toBe(readFileSync(join(FIXTURES, 'bungalow_conservatory_kept_wall.csv'), 'utf8'));
  });
});

describe('opening windows an earlier build saved wrongly', () => {
  const read = (path: string) => readFileSync(join(import.meta.dirname, path), 'utf8');
  const VICTORIAN = '../../geometry/__fixtures__/conservatory_footprints/victorian.csv';
  const RECTANGLE = '../../geometry/__fixtures__/conservatory_footprints/rectangle.csv';
  const open = (csv: string) => {
    const store = storeFor(csv);
    const notices = withoutChecks(store.getState().loadFromCSV(csv).notices);
    const named = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name) as Element & Record<string, number>;
    return { store, notice: notices.join('\n'), named };
  };

  it('a Victorian conservatory as saved: each open area over its window is the window\'s, listed; a typed one stays', () => {
    // The 45° facets were saved at 1.41 m wide with the open area of a √2 m one.
    const csv = read(VICTORIAN).replace('Conservatory 1 left glazing,Zone 1,BuildingElementTransparent,3.22,90,2,1.61,270,0.69,Conservatory 1 left side,,1.61,1.5,3.22,', 'Conservatory 1 left glazing,Zone 1,BuildingElementTransparent,3.22,90,2,1.61,270,0.69,Conservatory 1 left side,,1.61,1.5,2.5,');
    const { store, notice, named } = open(csv);
    expect(named('Conservatory 1 front glazing').max_window_open_area).toBe(2.27);
    expect(named('Conservatory 1 wall 4 glazing').max_window_open_area).toBe(2.27);
    expect(named('Conservatory 1 roof glazing').max_window_open_area).toBe(6.81);
    expect(notice).toContain('Conservatory 1 front glazing open area changed from 2.277 m² to 2.27 m²');
    expect(notice).toContain('Conservatory 1 roof glazing open area changed from 6.811 m² to 6.81 m²');
    // Typed (not the derived value) or within the window: as saved.
    expect(named('Conservatory 1 left glazing').max_window_open_area).toBe(2.5);
    expect(named('Conservatory 1 right glazing').max_window_open_area).toBe(3.22);
    expect(notice).not.toContain('left glazing');
    // Opened as changed: Save keeps the corrections.
    expect(store.getState().generateCSV({ allowUnresolvedMigration: true })).not.toBe(store.getState().lastSavedCsv);
  });

  it('a dormer window as saved: its open area rounded up past the window is the window\'s', () => {
    // 1.2 m × 0.468 m = 0.5616 m², saved as 0.562.
    const { notice, named } = open(read('../../geometry/__fixtures__/roofs/bungalow_rir_dormer.csv'));
    expect(named('Roof 1 Wall (S) slope Dormer Window').max_window_open_area).toBe(0.561);
    expect(notice).toContain('Roof 1 Wall (S) slope Dormer Window open area changed from 0.562 m² to 0.561 m²');
  });

  it('an ordinary window as saved: its open area rounded up past the window is the window\'s, listed; a typed one stays', () => {
    // 1.25 m × 0.9 m = 1.125 m²: earlier builds derived 1.13 (2 decimals, rounded up), which HEM refuses.
    const csv = read('../../geometry/__fixtures__/two_storey_sheltered_north.csv')
      .replace('Win GF S,Zone 1,BuildingElementTransparent,1.44,90,1.2,1.2,180,0.9,Wall (S),0.25,1.00,1.50,0.8,"1.000,0.000,0.000|2.200,0.000,0.000"',
        'Win GF S,Zone 1,BuildingElementTransparent,1.13,90,1.25,0.9,180,0.9,Wall (S),0.25,0.9,1.35,1.13,"1.000,0.000,0.000|2.250,0.000,0.000"')
      // Typed: not the value derived from its size (1.25 × 0.5 = 0.63).
      .replace('Win FF S,Zone 1,BuildingElementTransparent,1.44,90,1.2,1.2,180,3.6,Wall (S) 1,0.25,1.00,4.20,0.8,"1.000,0.000,1.000|2.200,0.000,1.000"',
        'Win FF S,Zone 1,BuildingElementTransparent,1.13,90,1.25,0.9,180,3.6,Wall (S) 1,0.25,0.5,4.20,1.13,"1.000,0.000,1.000|2.250,0.000,1.000"');
    const { store, notice, named } = open(csv);
    expect(named('Win GF S').max_window_open_area).toBe(1.125);
    expect(notice).toContain('Win GF S open area changed from 1.13 m² to 1.125 m²');
    expect(named('Win FF S').max_window_open_area).toBe(1.13);
    expect(notice).not.toContain('Win FF S');
    expect(store.getState().generateCSV({ allowUnresolvedMigration: true })).not.toBe(store.getState().lastSavedCsv);
  });

  it('a window from the old Standard Window preset: its template open area and free height are the window\'s, listed', () => {
    // The preset wrote the defaults template's window values (free height 1.6 m, open area 3 m²) on a 0.9 × 1.2 m window.
    const preset = '"{""window_sections"":[{""window_type"":""full opening""}],""g_value"":0.6,""security_risk"":false,""u_value"":1.4,""_element_preset"":""standard_window""}"';
    const csv = read('../../geometry/__fixtures__/two_storey_sheltered_north.csv')
      .replace('Win GF S,Zone 1,BuildingElementTransparent,1.44,90,1.2,1.2,180,0.9,Wall (S),0.25,1.00,1.50,0.8,"1.000,0.000,0.000|2.200,0.000,0.000","{""window_sections"":[{""window_type"":""full opening""}],""g_value"":0.6,""security_risk"":false,""u_value"":1.4}"',
        `Win GF S,Zone 1,BuildingElementTransparent,1.08,90,0.9,1.2,180,0.9,Wall (S),0.25,1.6,1.50,3,"1.000,0.000,0.000|1.900,0.000,0.000",${preset}`);
    const { notice, named } = open(csv);
    expect([named('Win GF S').free_area_height, named('Win GF S').max_window_open_area]).toEqual([1.2, 1.08]);
    expect(notice).toContain('Win GF S free area height changed from 1.6 m to 1.2 m');
    expect(notice).toContain('Win GF S open area changed from 3 m² to 1.08 m²');
  });

  it('a rooflight an edit moved to storey 0 (as main saved it) goes back on its slope\'s storey, listed', () => {
    // The parent-controlled floor rule took the slope's shown storey (0) on any edit.
    const moved = read(RECTANGLE).replace('7.662,"1.500,-7.660,1.000|4.500,-7.660,1.000"', '7.662,"1.500,-7.660,0.000|4.500,-7.660,0.000"');
    expect(moved).not.toBe(read(RECTANGLE));
    const { notice, named } = open(moved);
    const light = named('Conservatory 1 roof glazing');
    const slope = named('Conservatory 1 roof');
    expect(light.coordinates.map((q: { z: number }) => q.z)).toEqual([1, 1]);
    expect(light.floorId).toBe(slope.floorId);
    expect(notice).toContain('Conservatory 1 roof glazing storey changed from 0 to 1');
    // Its other values as saved.
    expect([light.width, light.height, light.base_height, light.max_window_open_area]).toEqual([3, 2.554, 2.3, 7.662]);
  });
});

describe('a conservatory saved with its own roof, opened: other saved states', () => {
  const read = (path: string) => readFileSync(join(import.meta.dirname, path), 'utf8');
  const RECTANGLE = '../../geometry/__fixtures__/conservatory_footprints/rectangle.csv';
  const opened = (csv: string) => {
    const store = storeFor(csv);
    const notices = withoutChecks(store.getState().loadFromCSV(csv).notices);
    const all = Object.values(store.getState().elementsById);
    const roof = all.filter((e) => getHemieBundle(e)?.kind === 'roof');
    return { store, notices, roof, p: roofParameters(roof.find((e) => roofParameters(e))!)! };
  };

  it('a flat roof reads as a Flat roof part, fitted', () => {
    // The flat roof the conservatory drew: its plane and rooflight level.
    const csv = read(RECTANGLE)
      .replace('""roof"":""lean-to""', '""roof"":""flat""')
      .replace('Conservatory 1 roof,Zone 1,BuildingElementOpaque,1.92,20,', 'Conservatory 1 roof,Zone 1,BuildingElementOpaque,1.92,0,')
      .replace('Conservatory 1 roof glazing,Zone 1,BuildingElementTransparent,7.66,20,', 'Conservatory 1 roof glazing,Zone 1,BuildingElementTransparent,7.66,0,');
    const { roof, p } = opened(csv);
    expect(p).toMatchObject({ flat: true });
    expect(p.drawn).toBeUndefined();
    expect(roof.map((e) => [e.name, getHemieBundle(e)!.role, getHemieBundle(e)!.shape])).toEqual([
      ['Conservatory 1 roof', expect.stringMatching(/^slope:/), 'flat'],
      ['Conservatory 1 roof glazing', expect.stringMatching(/^glazing:/), 'flat'],
    ]);
  });

  it('a dual roof saved with no pitch reads with no pitch chosen (the default)', () => {
    const csv = read('../../../../../apps/cli/src/__tests__/fixtures/bungalow_conservatory_dual.csv').replace(',""roofPitch"":25', '');
    const { p, roof } = opened(csv);
    expect(p.pitchChoice).toBeUndefined();
    expect(p.edges).toMatchObject({ 'Conservatory 1 front': 'gable' });
    expect(p.drawn).toBeUndefined();
    expect(roof.every((e) => getHemieBundle(e)!.pitch_choice === undefined)).toBe(true);
  });

  it('a roof the owner cannot fit is kept as drawn, with its pitch: nothing half read', () => {
    // A pitch the fit refuses (none is saved by the editor; the fallback keeps the planes as they are).
    const csv = read(RECTANGLE).replace('""roof"":""lean-to""', '""roof"":""lean-to"",""roofPitch"":90');
    const { store, p, roof } = opened(csv);
    expect(p).toMatchObject({ drawn: true, pitchChoice: 90 });
    expect(roof.map((e) => e.name).sort()).toEqual(['Conservatory 1 roof', 'Conservatory 1 roof glazing']);
    const anchor = Object.values(store.getState().elementsById).find((e) => getHemieBundle(e)?.role === 'front-wall')!;
    expect(getHemieBundle(anchor)!.parameters).not.toHaveProperty('roof');
  });

  it('an exported file opens again as it was: the roof saved as drawn stays drawn, no notice', () => {
    const first = opened(read('../../geometry/__fixtures__/conservatory_footprints/victorian.csv'));
    expect(first.p.drawn).toBe(true);
    const exported = first.store.getState().generateCSV({ allowUnresolvedMigration: true });
    const again = opened(exported);
    expect(again.notices).toEqual([]);
    expect(again.p).toEqual(first.p);
    const tags = (roof: Element[]) => roof.map((e) => [e.name, getHemieBundle(e)]);
    expect(tags(again.roof)).toEqual(tags(first.roof));
    expect(again.store.getState().generateCSV({ allowUnresolvedMigration: true })).toBe(exported);
  });
});

describe('a bay saved with its own roof, opened', () => {
  // Saved by the bay's own roof code: the four CLI bays (flat), and boxes and canted bays with a
  // pitched roof, typed windows, a low bay and a stack (`saved_bays`, saved before parts PR 5).
  const CLI = '../../../../../apps/cli/src/__tests__/fixtures';
  const SAVED = '../../../../../crates/vulcan-model-transform/tests/fixtures/saved_bays';
  const FILES: Array<[string, string]> = [
    ...['bungalow_box_bay', 'bungalow_low_box_bay', 'bungalow_pitched_box_bay', 'two_storey_box_bay'].map((f): [string, string] => [f, `${CLI}/${f}.csv`]),
    ...['box_pitched', 'canted_pitched', 'canted_flat_typed', 'box_low_flat', 'two_storey_stack_pitched'].map((f): [string, string] => [f, `${SAVED}/${f}.csv`]),
  ];
  const rowsOf = (csv: string) => new Map(parseCsvSections(csv).flatMap((section) => section.rows
    .filter((row) => row.data.Name)
    .map((row): [string, Record<string, string>] => [`${section.name}|${row.data.Name}`, row.data])));
  const open = (csv: string) => {
    const store = storeFor(csv);
    const notices = withoutChecks(store.getState().loadFromCSV(csv).notices);
    return { store, notices: notices.join('\n'), all: () => Object.values(store.getState().elementsById) };
  };

  // box_pitched was saved by a build that rounded the slope height twice; it opens at the true
  // 0.8 m / cos 35° = 0.977 m.
  const ROUNDED_TWICE: Record<string, Record<string, string>> = { box_pitched: { 'Exposed Elements|Bay 1 roof height': '0.98' } };

  const CLOSED: Record<string, string[]> = { box_pitched: ['Bay 1 roof end wall'], canted_pitched: ['Bay 1 roof end wall'], two_storey_stack_pitched: ['Bay 2 roof wall to the loft'] };
  it.each(FILES)('%s: reads its roof as a roof part; every value as saved, and no notice but a pitched roof closed against the house roof', (name, path) => {
    const csv = asCurrentFormat(readFileSync(join(import.meta.dirname, path), 'utf8'));
    const { store, notices, all } = open(csv);
    const bays = all().filter((e) => getHemieBundle(e)?.kind === 'bay' && getHemieBundle(e)?.role === 'front-wall');
    expect(bays.length).toBeGreaterThan(0);
    const roofs = all().filter((e) => getHemieBundle(e)?.kind === 'roof');
    for (const anchor of bays) {
      const bay = getHemieBundle(anchor)!;
      expect(bay.parameters).not.toHaveProperty('roof');
      expect(getHemieBundleMembers(all(), bay.bundle_id).some((m) => getHemieBundle(m)!.role === 'roof')).toBe(false);
      const roof = roofs.filter((e) => getHemieBundle(e)!.part === bay.bundle_id && roofParameters(e));
      const saved = /""roof"":""(flat|pitched)""/.exec(csv.split('\n').find((l) => l.includes(`""bundle_id"":""${bay.bundle_id}"",""role"":""front-wall""`))!)![1];
      const ownRoof = csv.includes(`""bundle_id"":""${bay.bundle_id}"",""role"":""roof""`);
      expect(roof.length).toBe(ownRoof ? 1 : 0);
      if (ownRoof) {
        const p = roofParameters(roof[0])!;
        expect(p.drawn).toBeUndefined();
        expect(saved === 'flat' ? p.flat : p.pitchChoice).toBe(saved === 'flat' ? true : 35);
      }
    }
    // A pitched bay roof saved before bay roofs were closed against the house roof is drawn again, closed (`faultyRoofsOnOpen`):
    // the next test reads its planes and walls. Every other row of the bays and their roofs saves every cell as the file has
    // it, but the tags; nothing in the notice names them.
    const closed = CLOSED[name] ? roofs.filter((e) => roofParameters(e)?.part) : [];
    for (const anchor of closed) expect(notices).toContain(`Vulcan drew '${getHemieBundle(anchor)!.bundle_name ?? anchor.name}' again and closed it against the house roof.`);
    const redrawn = new Set(closed.map((e) => getHemieBundle(e)!.bundle_id));
    const names = new Set(all().filter((e) => getHemieBundle(e) && !redrawn.has(getHemieBundle(e)!.bundle_id)).map((e) => e.name));
    const before = new Map([...rowsOf(csv)].filter(([key]) => names.has(key.split('|')[1])));
    const after = rowsOf(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    // A bay floor saved with a copy of its ground floor's construction drops it on open, with a notice
    // (bayFloorConstructionOnOpen): it takes the ground floor's, the same values.
    const bayFloors = new Set(all().flatMap((e) => (getHemieBundle(e)?.kind === 'bay' && getHemieBundle(e)?.role === 'floor' ? [e.name] : [])));
    for (const [key, row] of before) {
      const saved = after.get(key)!;
      expect(saved, key).toBeDefined();
      const floorName = key.split('|')[1];
      if (bayFloors.has(floorName)) {
        const floor = bayFloorConstruction(all().find((e) => e.name === floorName)!, all()) as unknown as Record<string, unknown>;
        for (const column of ['floor_type', 'depth_basement_floor', 'thickness_walls']) if (row[column]) expect(String(floor[column]), `${key} ${column}`).toBe(row[column]);
        expect({ ...(floor.extra_json as object), hemie_bundle: undefined }, key).toMatchObject({ ...JSON.parse(row.extra_json || '{}'), hemie_bundle: undefined });
        expect(notices).toContain(`${floorName} floor type is now taken from ground floor '`);
        continue;
      }
      for (const column of Object.keys(row)) if (column !== 'extra_json') expect(saved[column], `${key} ${column}`).toBe(ROUNDED_TWICE[name]?.[`${key} ${column}`] ?? row[column]);
      // A security risk an earlier editor filled in goes on open: the converter gives it (`securityRisksOnOpen`).
      const untagged = (cell: string) => ({ ...JSON.parse(cell || '{}'), hemie_bundle: undefined, security_risk: undefined });
      expect(untagged(saved.extra_json), key).toEqual(untagged(row.extra_json));
    }
    // (A load-wide correction, such as a zone's volume from its walls, is listed as on main.)
    const again = open(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    for (const name of names) {
      if (!bayFloors.has(name)) expect(notices).not.toContain(name);
      expect(again.notices).not.toContain(name);
    }
    expect(again.notices).not.toContain('closes against the house roof');
  });

  it.each(['box_mono35', 'box_one_side'])('%s: its 35° roof keeps the true slope height through open, save and open', (name) => {
    const csv = asCurrentFormat(readFileSync(join(import.meta.dirname, `../../../../../crates/vulcan-model-transform/tests/fixtures/bay_roofs/${name}.csv`), 'utf8'));
    const height = (text: string) => rowsOf(text).get('Exposed Elements|Bay 1 roof front slope')!.height;
    expect(height(csv)).toBe(String(Math.round((0.8 / Math.cos((35 * Math.PI) / 180)) * 100) / 100));
    const saved = open(csv).store.getState().generateCSV({ allowUnresolvedMigration: true });
    expect(height(saved)).toBe(height(csv));
    expect(open(saved).store.getState().generateCSV({ allowUnresolvedMigration: true })).toBe(saved);
  });

  // Saved with a blank pitch when a blank bay pitch drew at 35° (it now draws at 45°): it keeps its 35° planes.
  it.each(['bungalow_run_on_warm', 'bungalow_run_on_cold_loft'])('%s: a bay roof saved with a blank pitch keeps the 35° it was drawn at', (name) => {
    const csv = asCurrentFormat(readFileSync(join(import.meta.dirname, `../../../../../crates/vulcan-model-transform/tests/fixtures/bay_roofs/${name}.csv`), 'utf8'));
    expect(csv).not.toContain('pitchChoice');
    const { store, all } = open(csv);
    const anchor = all().find((e) => roofParameters(e)?.part?.startsWith('bay-'))!;
    expect(roofParameters(anchor)!.pitchChoice).toBe(35);
    const saved = store.getState().generateCSV({ allowUnresolvedMigration: true });
    expect(open(saved).store.getState().generateCSV({ allowUnresolvedMigration: true })).toBe(saved);
    // A house roof refit keeps the bay roof at its saved 35°.
    const house = all().find((e) => roofParameters(e) && !roofParameters(e)!.part)!;
    const refit = drawRoofPart(store.getState(), roofParameters(house)!, house);
    if ('problem' in refit) throw new Error(refit.problem);
    const slopes = all().filter((e) => getHemieBundle(e)?.part === roofParameters(anchor)!.part && parseRoofRole(getHemieBundle(e)!.role)?.kind === 'slope');
    expect(slopes.length).toBeGreaterThan(0);
    expect(slopes.every((e) => Math.abs((e as { pitch?: number }).pitch! - 35) <= 0.5)).toBe(true);
    // A bay roof drawn now with a blank pitch (45°) stays blank through save and open.
    const bayAnchor = all().find((e) => roofParameters(e)?.part === roofParameters(anchor)!.part)!;
    const redrawn = drawRoofPart(store.getState(), { ...roofParameters(bayAnchor)!, pitchChoice: undefined }, bayAnchor);
    if ('problem' in redrawn) throw new Error(redrawn.problem);
    const reopened = open(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    const again = reopened.all().find((e) => roofParameters(e)?.part === roofParameters(anchor)!.part)!;
    expect(roofParameters(again)!.pitchChoice).toBeUndefined();
  });

  it.each(FILES.filter(([, path]) => /pitched|flat|box_bay/.test(path)))('%s: its roof parameters fit the planes it saved, and its walls\' tops', (_name, path) => {
    const { store, all } = open(readFileSync(join(import.meta.dirname, path), 'utf8'));
    const anchors = all().filter((e) => roofParameters(e)?.part);
    // A plane may start at another corner; a flat one faces no way.
    const ring = (pts: Array<{ x: number; y: number }>) => {
      const start = pts.reduce((best, q, i) => (q.x < pts[best].x - 1e-6 || (Math.abs(q.x - pts[best].x) <= 1e-6 && q.y < pts[best].y) ? i : best), 0);
      return [...pts.slice(start), ...pts.slice(0, start)];
    };
    // A pitched bay roof that rises over the wall head is closed there (it was open): an end wall
    // above the bungalow's flat roof; over the stack's cold loft a wall to the loft, with the run-on
    // behind it drawn as loft. Every saved plane and wall top stays.
    const closing = () => all().filter((e) => parseRoofRole(getHemieBundle(e)?.role ?? '')?.kind === 'cheek').map((e) => e.name);
    const drawn = () => Object.fromEntries(all().flatMap((e) => {
      const tag = getHemieBundle(e);
      if (!tag || e.type !== 'BuildingElementOpaque' || parseRoofRole(tag.role)?.kind === 'cheek' || tag.run_on === 'loft') return [];
      const r = e as unknown as Record<string, unknown>;
      // A slope as the roof owner draws it; a wall's top (its height and shaped edge). To the micrometre.
      const keys = tag.kind === 'roof' ? ['name', 'pitch', 'base_height', 'area', ...(r.pitch ? ['orientation360'] : [])] : ['height'];
      const plane = tag.kind === 'roof' ? { coordinates: ring(e.coordinates) } : {};
      return [[e.name, JSON.parse(JSON.stringify({ ...Object.fromEntries(keys.map((k) => [k, r[k]])), ...plane, face: e.extra_json?.geometry_face }), (_k, v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v))]];
    }));
    const before = drawn();
    for (const anchor of anchors) {
      const fit = drawRoofPart(store.getState(), roofParameters(store.getState().elementsById[anchor.id])!, store.getState().elementsById[anchor.id]);
      if ('problem' in fit) throw new Error(fit.problem);
    }
    expect(drawn()).toEqual(before);
    expect(closing()).toEqual(/_pitched$/.test(_name) ? CLOSED[_name] : []);
  });

  it('a window at the size placement gave it follows its facet: the canted bay narrows; a size the user typed stays', () => {
    const { store, all } = open(readFileSync(join(import.meta.dirname, `${SAVED}/canted_pitched.csv`), 'utf8'));
    const anchor = all().find((e) => getHemieBundle(e)?.role === 'front-wall')!;
    const p = hemieBundleParameters(anchor, all()) as BayParameters;
    expect(p).toMatchObject({ frontWindow: {}, leftWindow: {}, rightWindow: {} });
    // B3: narrowing the front was refused while the placement size was a typed value.
    const narrowed = drawHemieBundle(store.getState(), 'bay', hemieBundleHost(anchor, all())!, { ...p, frontWidth: 0.6 }, anchor);
    expect(narrowed).toEqual({ anchorId: anchor.id });
    expect((all().find((e) => getHemieBundle(e)?.role === 'front-window') as { width?: number }).width).toBe(0.3);
    const typed = open(readFileSync(join(import.meta.dirname, `${SAVED}/canted_flat_typed.csv`), 'utf8'));
    const typedAnchor = typed.all().find((e) => getHemieBundle(e)?.role === 'front-wall')!;
    expect(hemieBundleParameters(typedAnchor, typed.all())).toMatchObject({ frontWindow: { width: 0.7, height: 1.2 }, leftWindow: { width: 0.5, height: 1.2 } });
  });
});
