// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { getHemieBundle, parseRoofRole } from '../hemieBundles';
import { drawRoofPart, type RoofParameters } from '../roofPart';
import { roofWindowInPlane } from '../fitRoof';
import { roofTopPlane } from '../roofTopElevationAtPlanM';
import { findHostRoofId, hostSurface } from '../pvHostDerivation';
import { withEffectiveStoreyHeights } from '../zoneDerivation';
import { createGeometryStore } from '../../stores/geometryStore';
import { validateElementCore } from '../../geometry/validation/validateElement';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

// A detached house 8 × 9, its gables east and west, turned 23° and rounded to 1 cm, as a plan from a
// map or the address estimate is. The Front wall runs along x in the house's own frame, the roof rising
// to +y; the ridge is 4.5 m in.
const turn = ([x, y]: [number, number]): { x: number; y: number } => {
  const [c, s] = [Math.cos((23 * Math.PI) / 180), Math.sin((23 * Math.PI) / 180)];
  return { x: Math.round((x * c - y * s) * 100) / 100, y: Math.round((x * s + y * c) * 100) / 100 };
};
const wall = (name: string, a: [number, number], b: [number, number], zoneId: string) => {
  const [p, q] = [turn(a), turn(b)];
  return {
    name, type: 'BuildingElementOpaque', zoneId, parent_element: null,
    coordinates: [{ ...p, z: 0 }, { ...q, z: 0 }],
    width: Math.hypot(q.x - p.x, q.y - p.y), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
  } as unknown as Element;
};
const num = (e: Element, key: string) => (e as unknown as Record<string, number>)[key]!;

/**
 * The house with a room in the roof, its knee walls set in 2 m from the eaves; `piece('void')` is a
 * piece of its Front slope. Kinked: the room's slope is steeper than the roof, so the void behind the
 * knee walls has its own gentler pitch. Coplanar: the void is the room slope's plane run on to the eaves.
 */
const house = (void_: 'kinked' | 'coplanar') => {
  const store = createGeometryStore();
  store.getState().addZone({ name: 'Zone 1', floorArea: 72, height: 2.5, volume: 180 });
  const zoneId = store.getState().zones[0].id;
  const ring: Array<[string, [number, number]]> = [['Front', [0, 0]], ['East', [8, 0]], ['Rear', [8, 9]], ['Party', [0, 9]]];
  store.getState().addElements(ring.map(([name, a], i) => wall(name, a, ring[(i + 1) % ring.length]![1], zoneId)) as never);
  const room = void_ === 'kinked'
    ? { roomWalls: 'set-in', roomWidth: 5, ceilingWidth: 2, maxCeilingHeight: 2.1, kneeWallHeight: 0.3 }
    : { roomWalls: 'set-in', roomWidth: 5, ceilingWidth: 1, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 };
  const placed = drawRoofPart(store.getState(), { level: 0, at: turn([4, 4.5]), use: 'room', edges: { East: 'gable', Party: 'gable' }, ...room } as RoofParameters);
  if ('problem' in placed) throw new Error(placed.problem);
  const all = () => Object.values(store.getState().elementsById);
  const byName = (name: string) => all().find((e) => e.name === name)!;
  const piece = (kind: string, wallName = 'Front') => all().find((e) => {
    const tag = getHemieBundle(e);
    return tag?.kind === 'roof' && tag.role === `${kind}:${wallName}`;
  }) as BuildingElementOpaque;
  /** A rectangle on the Front slope, from `x0` to `x1` along the eaves and `y0` to `y1` up the slope in plan. */
  const rect = (x0: number, x1: number, y0: number, y1: number) =>
    ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as Array<[number, number]>).map((q) => ({ ...turn(q), z: 1 }));
  /** A panel placed there, as the draw tool links it to its roof. */
  const panel = (name: string, coordinates: ReturnType<typeof rect>) => {
    store.getState().addElements([{
      name, type: 'OnSiteGeneration', generation_type: 'PhotovoltaicSystem', parent_element: null, zoneId,
      coordinates, width: 3, height: 1, peak_power: 1,
    }] as never);
    const added = byName(name);
    store.getState().updateElement(added.id, { coordinates: added.coordinates.map((q) => ({ ...q })) });
    return () => byName(name);
  };
  const floors = () => withEffectiveStoreyHeights(store.getState().floors, all());
  /** The foot one piece's plane gives `coordinates` (main's rule, for the host alone). */
  const footOn = (roof: BuildingElementOpaque, coordinates: ReturnType<typeof rect>) =>
    Math.round(roofWindowInPlane(roofTopPlane(roof, floors(), store.getState().globalOrientationOffset)!, coordinates).foot * 100) / 100;
  const warnings = (element: Element) => validateElementCore(element, { schemaPort: canonicalGeometrySchemaPort, elementsById: store.getState().elementsById })
    .warnings.map((w) => w.message);
  return { store, zoneId, byName, piece, rect, panel, footOn, warnings };
};

describe('a panel across the pieces of one roof face (a room in the roof)', () => {
  for (const void_ of ['coplanar', 'kinked'] as const) {
    it(`${void_} void: a panel from the eaves to near the ridge, its centre on the room slope, stands on the eaves`, () => {
      const h = house(void_);
      const coordinates = h.rect(2, 5, 0, 4.4);
      const pv = h.panel('PV 1', coordinates);
      // Its host is the room slope: its centre is there.
      const host = h.store.getState().elementsById[(pv() as unknown as { _pvHostRoofId: string })._pvHostRoofId] as BuildingElementOpaque;
      expect(parseRoofRole(getHemieBundle(host)!.role)?.kind).toBe('slope');
      // Its foot is the eaves, on the void, not the room slope's foot.
      expect(num(pv(), 'base_height')).toBe(h.footOn(h.piece('void'), coordinates));
      expect(num(pv(), 'base_height')).toBeLessThan(h.footOn(host, coordinates));
    });
  }

  it('a panel on the room slope and the slope over the ceiling keeps the room slope\'s foot', () => {
    const h = house('kinked');
    const coordinates = h.rect(2, 5, 2.1, 4.4);
    const pv = h.panel('PV 1', coordinates);
    expect((pv() as unknown as { _pvHostRoofId: string })._pvHostRoofId).toBe(h.piece('slope').id);
    expect(num(pv(), 'base_height')).toBe(h.footOn(h.piece('slope'), coordinates));
  });

  it('a kinked void: a corner on the void takes the void\'s own pitch', () => {
    const h = house('kinked');
    expect(h.piece('void').pitch).not.toBe(h.piece('slope').pitch);
    // 0.5 m in from the eaves, its centre on the room slope.
    const coordinates = h.rect(2, 5, 0.5, 4.0);
    const pv = h.panel('PV 1', coordinates);
    expect((pv() as unknown as { _pvHostRoofId: string })._pvHostRoofId).toBe(h.piece('slope').id);
    expect(num(pv(), 'base_height')).toBe(h.footOn(h.piece('void'), coordinates));
  });

  it('"Panel extends beyond" reads the whole face: none on the void and the room slope; still one across the ridge or past the eaves', () => {
    const h = house('kinked');
    const beyond = (pv: () => Element) => h.warnings(pv()).filter((m) => m.includes('extends beyond'));
    expect(beyond(h.panel('PV 1', h.rect(2, 5, 0, 4.4)))).toEqual([]);
    expect(beyond(h.panel('PV 2', h.rect(2, 5, 2.5, 5.0)))).toHaveLength(1);
    expect(beyond(h.panel('PV 3', h.rect(2, 5, -0.5, 3.6)))).toHaveLength(1);
  });

  it('a change to the void\'s base moves a panel hosted on the room slope that stands on it', () => {
    const h = house('kinked');
    const coordinates = h.rect(2, 5, 0, 4.4);
    const pv = h.panel('PV 1', coordinates);
    const before = num(pv(), 'base_height');
    const voidPiece = h.piece('void');
    h.store.getState().updateElement(voidPiece.id, { base_height: num(voidPiece, 'base_height') + 0.2 } as never);
    expect(num(pv(), 'base_height')).toBe(Math.round((before + 0.2) * 100) / 100);
  });

  it('a roof window across the void and the room slope takes the eaves as its foot', () => {
    const h = house('kinked');
    const slope = h.piece('slope');
    const coordinates = h.rect(2, 3, 1.5, 2.9);
    expect(findHostRoofId({ coordinates }, h.store.getState().elementsById)).toBe(slope.id);
    h.store.getState().addElements([{
      name: 'Roof window 1', type: 'BuildingElementTransparent', zoneId: h.zoneId, parent_element: null,
      coordinates, width: 1, height: 1, area: 1,
    }] as never);
    h.store.getState().updateElement(h.byName('Roof window 1').id, { parent_element: slope.name });
    expect(num(h.byName('Roof window 1'), 'base_height')).toBe(h.footOn(h.piece('void'), coordinates));
    expect(num(h.byName('Roof window 1'), 'base_height')).toBeLessThan(h.footOn(slope, coordinates));
  });
});

describe('a saved panel across the void and the room slope', () => {
  /** The house saved with its panel's base at the room slope's foot, as the editor saved it before. */
  const saved = (typed: boolean) => {
    const h = house('coplanar');
    const coordinates = h.rect(2, 5, 0, 4.4);
    const pv = h.panel('PV 1', coordinates);
    const hostFoot = h.footOn(h.piece('slope'), coordinates);
    const eaves = h.footOn(h.piece('void'), coordinates);
    const p = pv();
    if (typed) {
      h.store.getState().updateElement(p.id, { base_height: hostFoot, _baseHeightUserOverride: true } as never);
    } else {
      h.store.getState().writeAs('derived', () => h.store.setState((st) => ({ elementsById: { ...st.elementsById, [p.id]: { ...p, base_height: hostFoot } as Element } })));
    }
    expect(num(pv(), 'base_height')).toBe(hostFoot);
    return { csv: h.store.getState().generateCSV(), hostFoot, eaves };
  };
  const open = (csv: string) => {
    const store = createGeometryStore();
    const { notices } = store.getState().loadFromCSV(csv);
    const pv = Object.values(store.getState().elementsById).find((e) => e.name === 'PV 1')!;
    const warnings = validateElementCore(pv, { schemaPort: canonicalGeometrySchemaPort, elementsById: store.getState().elementsById }).warnings.map((w) => w.message);
    return { notices: notices.join('\n'), base: num(pv, 'base_height'), warnings };
  };

  it('opens on the eaves, and the notice says so', () => {
    const { csv, hostFoot, eaves } = saved(false);
    expect(csv).toContain(`,${hostFoot},`);
    const opened = open(csv);
    expect(opened.base).toBe(eaves);
    // 1 m lower: the void below the room slope is 2 m deep in plan at 26.6°.
    expect([hostFoot, eaves]).toEqual([3.85, 2.85]);
    expect(opened.notices.split('\n').filter((line) => line.includes('PV 1'))).toEqual([
      'PV 1 base height changed from 3.85 to 2.85, because the drawing gives a different value.',
    ]);
    expect(opened.warnings.filter((m) => m.includes('extends beyond'))).toEqual([]);
  });

  it('a typed base height stays, and shows that it differs from the roof', () => {
    const { csv, hostFoot } = saved(true);
    const opened = open(csv);
    expect(opened.base).toBe(hostFoot);
    expect(opened.warnings.some((m) => m.includes('base height differs'))).toBe(true);
  });
});

describe('hostSurface: the pieces of one face only', () => {
  // A dual-pitch roof part over a conservatory, its planes saved as drawn: one faces the front, one the house.
  const plane = (id: string, role: string, orientation360: number) => ({
    id, name: id, type: 'BuildingElementOpaque', parent_element: null, pitch: 30, orientation360, base_height: 2.4,
    coordinates: [{ x: 0, y: 0, z: 1 }, { x: 3, y: 0, z: 1 }, { x: 3, y: 1, z: 1 }, { x: 0, y: 1, z: 1 }],
    extra_json: { hemie_bundle: { kind: 'roof', bundle_id: 'roof-1', role, part: 'conservatory-1' } },
  }) as unknown as BuildingElementOpaque;
  const ids = (host: BuildingElementOpaque, ...others: BuildingElementOpaque[]) =>
    hostSurface(host, Object.fromEntries([host, ...others].map((e) => [e.id, e]))).map((e) => e.id).sort();

  it('a saved plane role with a count (as open wrote one before) and another facing: not one face', () => {
    expect(ids(plane('a', 'slope:Front', 180), plane('b', 'slope:Front:2', 0))).toEqual(['a']);
  });

  it('the pieces of one face face the same way, within 1°', () => {
    expect(ids(plane('a', 'slope:Front', 180), plane('b', 'loft:Front:2', 180.6))).toEqual(['a', 'b']);
    expect(ids(plane('a', 'slope:Front', 180), plane('b', 'loft:Front:2', 181.5))).toEqual(['a']);
  });

  it('a plane the open keeps as drawn names its number apart from the count: not one face', () => {
    expect(ids(plane('a', 'slope:Front', 180), plane('b', 'slope:Front:plane 2', 180))).toEqual(['a']);
  });
});
