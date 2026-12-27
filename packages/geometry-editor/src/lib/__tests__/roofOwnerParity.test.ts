// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Parity: the roof owner (roofPart / fitRoof) and the editor agree on the roofs it fits to houses,
// bays and conservatories.
// (a) A roof window's foot: roofWindowInPlane on the owner's slope vs pvHostDerivation's
//     deriveFromHostRoof (a rooflight or PV panel drawn on a roof).
// (b) A wall's top under a roof, both by roofEdgeAlong: wallTopUnderRoof on the fit's faces vs
//     the wall shape editor's "Under roof" (deriveWallEdgeFromRoofs) on the drawn slopes.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { roundToTwoDecimals, pitchFacing } from '../../geometry/constants';
import type { BuildingElementOpaque, BuildingElementTransparent, Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { roofPlaneOf, roofWindowInPlane, wallTopUnderRoof } from '../fitRoof';
import { drawHemieBundle, getHemieBundle, type BayParameters } from '../hemieBundles';
import { deriveFromHostRoof } from '../pvHostDerivation';
import { drawRoofPart, fitRoofPart, partRoofParameters, shapeEdges, type RoofParameters } from '../roofPart';
import { roofOutline } from './drawnOutline';
import { interpolateProfileHeight, wallFaceBreakpoints } from '../profileLineFace';
import { deriveWallEdgeFromRoofs } from '../wallEdgeFromRoofs';
import { withEffectiveStoreyHeights } from '../zoneDerivation';

type Store = ReturnType<typeof createGeometryStore>;
type P = { x: number; y: number };

const wall = (name: string, a: [number, number], b: [number, number], zoneId: string, level: number) => ({
  name, type: 'BuildingElementOpaque', zoneId, parent_element: null,
  coordinates: [{ x: a[0], y: a[1], z: level }, { x: b[0], y: b[1], z: level }],
  width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 2.5 * level,
});

/** A house of `storeys` storeys, its walls round `ring` (counter-clockwise), 2.5 m high. */
function house(ring: Array<[number, number]>, storeys = 1): Store {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Dwelling', floorArea: 48, height: 2.5, volume: 120 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements(Array.from({ length: storeys }, (_, level) =>
    ring.map((a, i) => wall(`W${i}${level ? ` L${level}` : ''}`, a, ring[(i + 1) % ring.length]!, zoneId, level))).flat() as never);
  return store;
}

const RECT: Array<[number, number]> = [[0, 0], [8, 0], [8, 6], [0, 6]];
const L: Array<[number, number]> = [[0, 0], [9, 0], [9, 4], [4, 4], [4, 8], [0, 8]];
const T: Array<[number, number]> = [[0, 0], [10, 0], [10, 4], [7, 4], [7, 9], [3, 9], [3, 4], [0, 4]];
const U: Array<[number, number]> = [[0, 0], [10, 0], [10, 8], [7, 8], [7, 4], [3, 4], [3, 8], [0, 8]];
const at = { x: 2, y: 2 };

/** Draws the roof, or refits the one the part already has (a conservatory saved with its own roof has one). */
function roofed(store: Store, p: RoofParameters): Store {
  const anchor = p.part ? elementsOf(store).find((e) => getHemieBundle(e)?.kind === 'roof' && (getHemieBundle(e)?.parameters as RoofParameters | undefined)?.part === p.part) : undefined;
  const placed = drawRoofPart(store.getState(), p, anchor);
  if ('problem' in placed) throw new Error(placed.problem);
  return store;
}

/** A house roof drawn with the edges a shape writes. */
function shaped(ring: Array<[number, number]>, shape: 'gable' | 'mono' | 'half-hip' | 'hipped' | 'mansard', extra: Partial<RoofParameters> = {}, storeys = 1): Store {
  const store = house(ring, storeys);
  const base: RoofParameters = { level: storeys - 1, at, ...extra };
  const outline = roofOutline(Object.values(store.getState().elementsById), base)!;
  const fit = fitRoofPart(outline, base);
  if ('problem' in fit) throw new Error(fit.problem);
  const edges = shape === 'hipped' || shape === 'mansard' ? undefined : shapeEdges(outline, fit, shape);
  return roofed(store, { ...base, ...(edges ? { edges } : {}) });
}

function bay(p: Partial<BayParameters>, roof: (r: RoofParameters) => RoofParameters = (r) => r): Store {
  const store = house(RECT);
  const host = Object.values(store.getState().elementsById).find((e) => e.name === 'W0') as BuildingElementOpaque;
  const placed = drawHemieBundle(store.getState(), 'bay', host, { centre: 4, openingWidth: 2.4, depth: 0.8, ...p } as BayParameters);
  if ('problem' in placed) throw new Error(placed.problem);
  const bundleId = getHemieBundle(store.getState().elementsById[placed.anchorId])!.bundle_id;
  return roofed(store, roof({ ...partRoofParameters(Object.values(store.getState().elementsById), bundleId)!, pitchChoice: 35 }));
}

/** A conservatory saved with its own roof: opened, that roof is a roof part, its planes kept as drawn. */
function savedConservatory(shape: string): Store {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/conservatory_footprints', `${shape}.csv`), 'utf8'));
  return store;
}

function conservatory(shape: string, roof: (r: RoofParameters) => RoofParameters = (r) => r): Store {
  const store = savedConservatory(shape);
  const all = Object.values(store.getState().elementsById);
  const bundleId = all.map((e) => getHemieBundle(e)).find((t) => t?.kind === 'conservatory')!.bundle_id;
  return roofed(store, roof({ ...partRoofParameters(all, bundleId)!, pitchChoice: 20 }));
}

const HOUSES: Array<[string, () => Store]> = [
  ['hipped', () => shaped(RECT, 'hipped')],
  ['gable', () => shaped(RECT, 'gable')],
  ['gable, vaulted', () => shaped(RECT, 'gable', { use: 'vaulted' })],
  ['gable, two storeys', () => shaped(RECT, 'gable', {}, 2)],
  ['gable, two storeys, vaulted', () => shaped(RECT, 'gable', { use: 'vaulted' }, 2)],
  ['mono', () => shaped(RECT, 'mono')],
  ['mono, vaulted', () => shaped(RECT, 'mono', { use: 'vaulted' })],
  ['half-hip', () => shaped(RECT, 'half-hip', { halfHipHeight: 1.2 })],
  ['half-hip, vaulted', () => shaped(RECT, 'half-hip', { halfHipHeight: 1.2, use: 'vaulted' })],
  ['mansard', () => shaped(RECT, 'mansard', { mansard: true, breakHeight: 1.2, upperPitch: 20, pitchChoice: 70 })],
  ['mansard, vaulted', () => shaped(RECT, 'mansard', { mansard: true, breakHeight: 1.2, upperPitch: 20, pitchChoice: 70, use: 'vaulted' })],
  ['L-shape hipped', () => shaped(L, 'hipped')],
  ['L-shape hipped, vaulted', () => shaped(L, 'hipped', { use: 'vaulted' })],
  ['L-shape gable', () => shaped(L, 'gable')],
  ['L-shape gable, vaulted', () => shaped(L, 'gable', { use: 'vaulted' })],
  ['L-shape half-hip', () => shaped(L, 'half-hip', { halfHipHeight: 1.2 })],
  ['L-shape half-hip, vaulted', () => shaped(L, 'half-hip', { halfHipHeight: 1.2, use: 'vaulted' })],
  ['L-shape mono', () => shaped(L, 'mono')],
  ['L-shape mono, vaulted', () => shaped(L, 'mono', { use: 'vaulted' })],
  ['T-shape hipped', () => shaped(T, 'hipped')],
  ['T-shape gable', () => shaped(T, 'gable')],
  ['T-shape gable, vaulted', () => shaped(T, 'gable', { use: 'vaulted' })],
  ['U-shape hipped', () => shaped(U, 'hipped')],
  ['U-shape gable', () => shaped(U, 'gable')],
  ['U-shape gable, vaulted', () => shaped(U, 'gable', { use: 'vaulted' })],
  ['box bay, hipped', () => bay({})],
  ['canted bay, hipped', () => bay({ frontWidth: 1.2 })],
  ['box bay, lean-to', () => bay({}, (r) => ({ ...r, edges: { 'Bay 1 left side': 'gable', 'Bay 1 right side': 'gable' } }))],
  ['conservatory rectangle, lean-to', () => conservatory('rectangle')],
  ['conservatory rectangle, hipped', () => conservatory('rectangle', (r) => ({ ...r, edges: undefined }))],
  ['conservatory victorian, lean-to', () => conservatory('victorian')],
  ['conservatory victorian, hipped', () => conservatory('victorian', (r) => ({ ...r, edges: undefined }))],
  ['conservatory l_shape, lean-to', () => conservatory('l_shape')],
  ['conservatory p_shape, lean-to', () => conservatory('p_shape')],
  ['conservatory t_shape, lean-to', () => conservatory('t_shape')],
  ['conservatory bow, lean-to', () => conservatory('bow')],
  ['conservatory bow, hipped', () => conservatory('bow', (r) => ({ ...r, edges: undefined }))],
];

const elementsOf = (store: Store) => Object.values(store.getState().elementsById) as Element[];
const floorsOf = (store: Store) => withEffectiveStoreyHeights(store.getState().floors, elementsOf(store));
const roofSlopes = (store: Store) => elementsOf(store).filter((e): e is BuildingElementOpaque =>
  getHemieBundle(e)?.kind === 'roof' && e.type === 'BuildingElementOpaque' && (e.pitch ?? 0) > 0 && pitchFacing(e.pitch ?? 0) === 'up');
const roofAnchors = (elements: Element[]) => elements.filter((e) => getHemieBundle(e)?.kind === 'roof' && getHemieBundle(e)?.parameters);

/** Windows on a slope: a 0.3 m square at its middle, a 0.6 m one drawn as its foot edge, and the whole slope. */
function windowsOn(slope: BuildingElementOpaque): Array<{ name: string; coordinates: Array<P & { z: number }> }> {
  const ring = slope.coordinates;
  const c = ring.reduce((s, q) => ({ x: s.x + q.x / ring.length, y: s.y + q.y / ring.length }), { x: 0, y: 0 });
  const [a, b] = ring;
  const len = Math.hypot(b!.x - a!.x, b!.y - a!.y);
  const u = { x: (b!.x - a!.x) / len, y: (b!.y - a!.y) / len };
  const v = { x: -u.y, y: u.x };
  const pt = (s: number, t: number) => ({ x: c.x + u.x * s + v.x * t, y: c.y + u.y * s + v.y * t, z: ring[0]!.z ?? 0 });
  return [
    { name: 'square', coordinates: [pt(-0.15, -0.15), pt(0.15, -0.15), pt(0.15, 0.15), pt(-0.15, 0.15)] },
    { name: 'line', coordinates: [pt(-0.3, -0.1), pt(0.3, -0.1)] },
    { name: 'whole slope', coordinates: ring.map((q) => ({ ...q, z: q.z ?? 0 })) },
  ];
}

/** The windows on each slope: the test windows, and the glazing the owner drew (a conservatory's). */
const windowsOnSlopes = (store: Store) => roofSlopes(store).flatMap((slope) => [
  ...windowsOn(slope),
  ...elementsOf(store).filter((e) => e.type === 'BuildingElementTransparent' && e.parent_element === slope.name),
].map((w) => ({ slope, w })));

describe('roof owner parity: a roof window\'s foot', () => {
  it.each(HOUSES)('%s', (_name, make) => {
    const store = make();
    const floors = floorsOf(store);
    const offset = store.getState().globalOrientationOffset;
    const pairs = windowsOnSlopes(store);
    expect(pairs.length).toBeGreaterThan(0);
    const rows = pairs.flatMap(({ slope, w }) => {
      const owner = roundToTwoDecimals(roofWindowInPlane(roofPlaneOf(slope as never), w.coordinates).foot);
      const copy = deriveFromHostRoof(w as BuildingElementTransparent, slope, store.getState().elementsById, floors, offset).base_height;
      return owner === copy ? [] : [`${slope.name} / ${w.name}: owner ${owner}, copy ${copy}`];
    });
    expect(rows).toEqual([]);
  });
});

describe('roof owner parity: a wall\'s top under its roof', () => {
  it.each(HOUSES)('%s', (_name, make) => {
    const store = make();
    const elements = elementsOf(store);
    const floors = floorsOf(store);
    const offset = store.getState().globalOrientationOffset;
    const rows: string[] = [];
    let n = 0;
    for (const anchor of roofAnchors(elements)) {
      const p = getHemieBundle(anchor)!.parameters as RoofParameters;
      const outline = roofOutline(elements, p)!;
      const fit = fitRoofPart(outline, p);
      if ('problem' in fit) throw new Error(fit.problem);
      // Under a cold loft the owner leaves the storey's walls at the eaves: the gable above is the loft's.
      const loft = roofSlopes(store).some((s) => getHemieBundle(s)!.bundle_id === getHemieBundle(anchor)!.bundle_id && s.is_unheated_pitched_roof === true);
      // The walls under the roof: the outline's own (a part's, or the storey's), not the house wall a part abuts.
      for (const e of outline.edges) {
        const w = elements.find((x) => x.name === e.wall);
        if (e.fixed === 'abuts' || !w || w.coordinates.length !== 2) continue;
        const [a, b] = w.coordinates;
        const foot = (w as { base_height?: number }).base_height ?? 0;
        const owner = loft ? { height: outline.eaves - foot } : wallTopUnderRoof(fit.faces, a, b, outline.eaves - foot);
        const ownerTop = ('geometry_face' in owner ? owner.geometry_face?.top_profile : undefined) ?? [{ t: 0, h: owner.height }, { t: 1, h: owner.height }];
        const copy = deriveWallEdgeFromRoofs(w, elements, floors, offset, 'top');
        n += 1;
        // The owner rounds to 3 decimals, "Under roof" to 2.
        const apart = copy && Math.max(...wallFaceBreakpoints(ownerTop, copy.profile)
          .map((t) => Math.abs(interpolateProfileHeight(ownerTop, t) - interpolateProfileHeight(copy.profile, t))));
        if (!copy || apart! > 0.005 + 1e-9) rows.push(`${w.name}: owner ${JSON.stringify(ownerTop)}, copy ${copy ? JSON.stringify(copy.profile) : 'none'}`);
      }
    }
    expect(n).toBeGreaterThan(0);
    expect(rows).toEqual([]);
  });
});

/**
 * A roof that steps where two faces meet at a wall's end: each wall takes the face over it just
 * inside that end, not the highest or lowest face at the corner.
 */
describe('a wall\'s top where the roof steps at its end', () => {
  /** The owner's top (on the fit's faces) and "Under roof" (on the drawn slopes) of a wall, above its foot. */
  function tops(store: Store, wallName: string) {
    const elements = elementsOf(store);
    const w = elements.find((e) => e.name === wallName)!;
    const anchor = roofAnchors(elements).find((r) => {
      const outline = roofOutline(elements, getHemieBundle(r)!.parameters as RoofParameters)!;
      return outline.edges.some((e) => e.wall === wallName);
    })!;
    const p = getHemieBundle(anchor)!.parameters as RoofParameters;
    const outline = roofOutline(elements, p)!;
    const fit = fitRoofPart(outline, p);
    if ('problem' in fit) throw new Error(fit.problem);
    const [a, b] = w.coordinates;
    const owner = wallTopUnderRoof(fit.faces, a, b, outline.eaves - ((w as { base_height?: number }).base_height ?? 0));
    const copy = deriveWallEdgeFromRoofs(w, elements, floorsOf(store), store.getState().globalOrientationOffset, 'top')!;
    const at = (t: number) => interpolateProfileHeight(copy.profile, t);
    return { owner: owner.geometry_face?.top_profile ?? owner.height, copy: [at(0), at(0.5), at(1)] };
  }

  /** The L with its wing's one slope up from its far end (W4) to the main wing. */
  const leanToL = () => roofed(house(L), { level: 0, at, use: 'vaulted', edges: { W0: 'eaves', W1: 'gable', W2: 'eaves', W3: 'gable', W4: 'eaves', W5: 'gable' } });

  it('an L whose wing is a lean-to up to the inside corner: the main wing\'s eaves wall is level, the wing\'s gable rises 4 m', () => {
    const store = leanToL();
    expect(tops(store, 'W2')).toEqual({ owner: 2.5, copy: [2.5, 2.5, 2.5] });
    expect(tops(store, 'W3')).toEqual({ owner: [{ t: 0, h: 6.5 }, { t: 1, h: 2.5 }], copy: [6.5, 4.5, 2.5] });
  });

  it('the same L with its walls drawn 3 cm outside the roof: each wall takes the face nearest it', () => {
    const store = leanToL();
    // Each storey wall moved 3 cm out (the ring runs counter-clockwise: out is to the right).
    const elements = elementsOf(store).map((e) => {
      if (!/^W\d$/.test(e.name)) return e;
      const [a, b] = e.coordinates as [P & { z: number }, P & { z: number }];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const out = { x: (0.03 * (b.y - a.y)) / len, y: (-0.03 * (b.x - a.x)) / len };
      return { ...e, coordinates: [a, b].map((q) => ({ ...q, x: q.x + out.x, y: q.y + out.y })) } as Element;
    });
    const copy = (name: string) => {
      const fit = deriveWallEdgeFromRoofs(elements.find((e) => e.name === name)!, elements, floorsOf(store), 0, 'top', [{ t: 0, h: 0 }, { t: 1, h: 0 }])!;
      return { at: [0, 0.5, 1].map((t) => interpolateProfileHeight(fit.profile, t)), roofs: fit.roofNames };
    };
    expect(copy('W2')).toEqual({ at: [2.5, 2.5, 2.5], roofs: ['Roof 1 W2 slope'] });
    expect(copy('W3')).toEqual({ at: [6.5, 4.5, 2.5], roofs: ['Roof 1 W4 slope'] });
  });

  it('a T conservatory\'s lean-to: the stem\'s sides are gables down to the step, the bar\'s rear walls are level', () => {
    const store = conservatory('t_shape');
    expect(tops(store, 'Conservatory 1 left side')).toEqual({ owner: [{ t: 0, h: 3.392 }, { t: 1, h: 2.846 }], copy: [3.39, 3.12, 2.85] });
    expect(tops(store, 'Conservatory 1 right side')).toEqual({ owner: [{ t: 0, h: 2.846 }, { t: 1, h: 3.392 }], copy: [2.85, 3.12, 3.39] });
    expect(tops(store, 'Conservatory 1 front')).toEqual({ owner: 2.3, copy: [2.3, 2.3, 2.3] });
    expect(tops(store, 'Conservatory 1 wall 6')).toEqual({ owner: 2.3, copy: [2.3, 2.3, 2.3] });
  });
});

/** "On roof" at a wall's end takes the face the wall stands on just inside that end. */
describe('a wall\'s foot on a roof at its end', () => {
  it('the L\'s main-wing eaves wall: level, with no rise to the wing\'s gable at the inside corner', () => {
    for (const use of [undefined, 'vaulted' as const]) {
      const store = shaped(L, 'gable', use ? { use } : {});
      const w = elementsOf(store).find((e) => e.name === 'W2')!;
      expect(deriveWallEdgeFromRoofs(w, elementsOf(store), floorsOf(store), 0, 'bottom'))
        .toEqual({ profile: [{ t: 0, h: 2.5 }, { t: 1, h: 2.5 }], roofNames: ['Roof 1 W2 slope'] });
    }
  });

  it('a dormer cheek starts on the slope at the ridge end, with no spike to its foot', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/roofs/bungalow_vault_dormer.csv'), 'utf8'));
    const cheek = elementsOf(store).find((e) => e.name === 'Roof 1 Wall (S) slope Dormer Left Cheek')!;
    const fit = deriveWallEdgeFromRoofs(cheek, elementsOf(store), floorsOf(store), 0, 'bottom', [{ t: 0, h: 0.74 }, { t: 1, h: 0.74 }])!;
    expect(fit.roofNames).toEqual(['Roof 1 Wall (S) slope']);
    expect(fit.profile.map((q) => [Math.round(q.t * 1e4) / 1e4, q.h])).toEqual([[0, 1.39], [0.4658, 0.74], [1, 0]]);
  });
});
