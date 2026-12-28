// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The wall where a part adjoins the house: an internal wall (a conservatory) or an opening (a bay) up to the part's roof,
// and the outside wall above it. Each area is worked out by hand: span x (house wall height - the roof at the wall).

import { describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { createGeometryStore, type GeometryStoreApi } from '../../stores/geometryStore';
import { deletionSet } from '../deletionSet';
import { groundFloorBase, groundFloorStoreyMove, setStoreyBase } from '../groundFloorBase';
import { withEffectiveStoreyHeights } from '../zoneDerivation';
import { drawnLineBearing360 } from '../openingSegmentOutward';
import { getElementEffectiveArea } from '../elementArea';
import { drawHemieBundle, getHemieBundle, getHostSplit, hemieBundleHost, hemieBundleHostProblem, hemieBundleParameters, openHostSpans, type ConservatoryParameters, type FootprintPoint, type HemieBundleParameters } from '../hemieBundles';
import { drawRoofPart, partRoofParameters, roofParameters, type RoofParameters } from '../roofPart';
import { takeStoreyWallConstruction } from '../roofWallConstruction';
import { savedCsvOnOpen } from '../savedCsvOnOpen';
import { wallFaceProblem, readProfiledLineFace } from '../profileLineFace';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import { getFloorStackWarnings, validateElementCore } from '../../geometry/validation/validateElement';
import { asOlderWriter } from './olderWriter';

const TAN20 = Math.tan((20 * Math.PI) / 180);
const RING = [[0, 0], [8, 0], [8, 6], [0, 6]];
/** An 8 x 6 m house with walls `height` tall, turned by `turn`, with a floor. */
function house(height: number, storeys = 1, turn = 0): GeometryStoreApi {
  const s = createGeometryStore({ defaultDefaultsPath: null });
  s.getState().addZone({ name: 'Dwelling', floorArea: 48, height, volume: 48 * height });
  const zoneId = s.getState().zones[0]!.id;
  const [c, sn] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const at = ([x, y]: number[], z: number) => ({ x: x! * c - y! * sn, y: x! * sn + y! * c, z });
  s.getState().addElements([
    ...Array.from({ length: storeys }, (_, z) => RING.map((p, i) => {
      const [a, b] = [at(p, z), at(RING[(i + 1) % 4]!, z)];
      const width = Math.hypot(b.x - a.x, b.y - a.y);
      return { name: `Wall ${'SENW'[i]}${z || ''}`, zoneId, type: 'BuildingElementOpaque', coordinates: [a, b], width, height, area: width * height, pitch: 90, orientation360: drawnLineBearing360(a, b, 0)!, base_height: z * height, extra_json: { u_value: 0.3, areal_heat_capacity: 110000, mass_distribution_class: 'I' } };
    })).flat(),
    { name: 'Floor', zoneId, type: 'BuildingElementGround', coordinates: RING.map((p) => at(p, 0)), width: 0, height: 0, area: 48, total_area: 48, perimeter: 28, extra_json: { floor_type: 'Slab_no_edge_insulation', u_value: 0.2, areal_heat_capacity: 110000 } },
  ] as never);
  return s;
}
const all = (s: GeometryStoreApi) => Object.values(s.getState().elementsById);
const named = (s: GeometryStoreApi, name: string) => all(s).find((e) => e.name === name)!;
const RECT: FootprintPoint[] = [{ along: 2, out: 0 }, { along: 2, out: 3 }, { along: 5, out: 3 }, { along: 5, out: 0 }];
const OPEN: ConservatoryParameters = { footprint: RECT, conservatoryType: 'non-separated', wallHeight: 2.1, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 };
const ok = <T extends object>(out: T): Exclude<T, { problem: string }> => {
  if ('problem' in out) throw new Error(String(out.problem));
  return out as Exclude<T, { problem: string }>;
};
type RoofKind = 'none' | 'flat' | 'lean-to' | 'hipped' | 'dual';
function place(s: GeometryStoreApi, p: ConservatoryParameters = OPEN, roof: RoofKind = 'flat'): string {
  const { anchorId } = ok(drawHemieBundle(s.getState(), 'conservatory', named(s, 'Wall S') as BuildingElementOpaque, p));
  if (roof !== 'none') addRoof(s, anchorId, roof);
  return anchorId;
}
function addRoof(s: GeometryStoreApi, anchorId: string, roof: RoofKind) {
  const added = partRoofParameters(all(s), getHemieBundle(s.getState().elementsById[anchorId])!.bundle_id)!;
  const flip = (type: string) => (type === 'gable' ? 'eaves' as const : 'gable' as const);
  const parameters: Record<RoofKind, RoofParameters> = {
    none: added,
    flat: { ...added, flat: true },
    'lean-to': { ...added, pitchChoice: 20 },
    hipped: { ...added, edges: undefined, pitchChoice: 20 },
    dual: { ...added, edges: Object.fromEntries(Object.entries(added.edges!).map(([w, t]) => [w, flip(t)])), pitchChoice: 20 },
  };
  ok(drawRoofPart(s.getState(), parameters[roof]));
}
const redraw = (s: GeometryStoreApi, id: string, change: Record<string, unknown>) => {
  const anchor = s.getState().elementsById[id]!;
  return drawHemieBundle(s.getState(), getHemieBundle(anchor)!.kind, hemieBundleHost(anchor, all(s))!, { ...hemieBundleParameters(anchor, all(s))!, ...change } as HemieBundleParameters, anchor);
};
const area = (s: GeometryStoreApi, e: Element) => getElementEffectiveArea(e, s.getState().elementsById, s.getState().floors, s.getState().globalOrientationOffset);
const strips = (s: GeometryStoreApi) => all(s).filter((e) => getHostSplit(e)?.piece === 'strip') as BuildingElementOpaque[];
const stripArea = (s: GeometryStoreApi) => strips(s).reduce((sum, e) => sum + area(s, e), 0);
const partition = (s: GeometryStoreApi) => all(s).find((e) => getHemieBundle(e)?.role === 'partition') as BuildingElementOpaque;
/** The house's outside walls: its own, not the conservatory's. */
const outside = (s: GeometryStoreApi) => all(s).filter((e) => e.type === 'BuildingElementOpaque' && !getHemieBundle(e)).reduce((sum, e) => sum + area(s, e), 0);
/** The two faces of the internal wall and the strips fill the span of the wall. */
const spanFilled = (s: GeometryStoreApi, span: number, height: number) => {
  expect(area(s, partition(s)) / 2 + stripArea(s)).toBeCloseTo(span * height, 1);
  for (const wall of [partition(s), ...strips(s)]) {
    const face = readProfiledLineFace(wall.extra_json);
    if (face) expect(wallFaceProblem(face.top_profile, face.bottom_profile, wall.width!)).toBeNull();
  }
  expect(hemieBundleHostProblem(all(s).find((e) => getHemieBundle(e)?.role === 'front-wall')!, all(s))).toBeNull();
};
const window = (s: GeometryStoreApi, name: string, parent: string, x0: number, x1: number, base: number, height = 0.8) => {
  s.getState().addElements([{ name, zoneId: s.getState().zones[0]!.id, type: 'BuildingElementTransparent', parent_element: parent, coordinates: [{ x: x0, y: 0, z: 0 }, { x: x1, y: 0, z: 0 }],
    width: x1 - x0, height, area: (x1 - x0) * height, pitch: 90, orientation360: 180, base_height: base }] as never);
  return named(s, name);
};
/** The save an earlier Vulcan made: the internal wall at the house wall's full height, and no strip. */
function asOldSave(s: GeometryStoreApi, height: number): string {
  const old = createGeometryStore({ defaultDefaultsPath: null });
  old.getState().loadFromCSV(s.getState().generateCSV({ allowUnresolvedMigration: true }));
  const { elementsById, elementIds } = old.getState();
  const kept = elementIds.filter((id) => getHostSplit(elementsById[id])?.piece !== 'strip');
  old.setState({ elementIds: kept, elementsById: Object.fromEntries(kept.map((id) => {
    const e = elementsById[id]!;
    if (getHemieBundle(e)?.role !== 'partition') return [id, e];
    const extra = { ...e.extra_json };
    delete extra.geometry_face;
    return [id, { ...e, height, extra_json: extra } as Element];
  })) });
  return asOlderWriter(old.getState().generateCSV({ allowUnresolvedMigration: true }));
}
const opened = (csv: string) => {
  const s = createGeometryStore({ defaultDefaultsPath: null });
  const { notices, upgraded } = s.getState().loadFromCSV(csv);
  return { s, notices, upgraded };
};

describe('the outside wall above a conservatory open to the home', () => {
  // House wall height, storeys, roof, then the strip by hand.
  const CASES: Array<[number, number, RoofKind, number]> = [
    [2.5, 1, 'flat', 3 * 0.4], // 1.2
    [2.75, 2, 'flat', 3 * 0.65], // 1.95
    [5, 1, 'flat', 3 * 2.9], // 8.7
    [5, 1, 'lean-to', 3 * (5 - 2.1 - 3 * TAN20)], // 5.42
    [2.5, 1, 'lean-to', 0], // the roof meets the wall at 3.19 m, over its top
    [2.5, 1, 'none', 3 * 0.4],
  ];
  it.each(CASES)('a wall %s m high, %s storeys, a %s roof: %s m²', (height, storeys, roof, by) => {
    const s = house(height, storeys);
    const whole = outside(s);
    place(s, OPEN, roof);
    expect(stripArea(s)).toBeCloseTo(by, 2);
    // The house's walls lose the internal wall's area, and no more.
    expect(outside(s)).toBeCloseTo(whole - 3 * height + by, 2);
    spanFilled(s, 3, height);
  });

  it('has a sloped foot where a gable or a hipped roof meets the wall, and stands in two where the roof is over the wall\'s top between them', () => {
    // A ridge out from the wall over the middle of the 3 m span: 2.1 m at the sides, 2.1 + 1.5 tan 20° = 2.646 m in the middle.
    const s = house(5);
    place(s, OPEN, 'dual');
    expect(strips(s)).toHaveLength(1);
    expect(stripArea(s)).toBeCloseTo(3 * 2.9 - (3 * 1.5 * TAN20) / 2, 2);
    expect(strips(s)[0]).toMatchObject({ base_height: 2.1 });
    spanFilled(s, 3, 5);
    // A 2.5 m wall: a triangle at each side, 0.4 m high and 0.4 / tan 20° = 1.099 m long.
    const low = house(2.5);
    place(low, OPEN, 'dual');
    expect(strips(low)).toHaveLength(2);
    expect(stripArea(low)).toBeCloseTo((0.4 * 0.4) / TAN20, 2);
    spanFilled(low, 3, 2.5);
    // Between them no outside wall is over the conservatory: 3 - 2 × 1.099 = 0.80 m.
    expect(openHostSpans(all(low))).toHaveLength(1);
  });

  const SHAPES: Array<[string, FootprintPoint[]]> = [
    ['rectangle', RECT],
    ['victorian', [{ along: 2, out: 0 }, { along: 2, out: 2 }, { along: 3, out: 3 }, { along: 4, out: 3 }, { along: 5, out: 2 }, { along: 5, out: 0 }]],
    ['L', [{ along: 1, out: 0 }, { along: 1, out: 3 }, { along: 3, out: 3 }, { along: 3, out: 1.5 }, { along: 6, out: 1.5 }, { along: 6, out: 0 }]],
    ['T', [{ along: 1, out: 0 }, { along: 1, out: 1.5 }, { along: 2.5, out: 1.5 }, { along: 2.5, out: 3 }, { along: 4.5, out: 3 }, { along: 4.5, out: 1.5 }, { along: 6, out: 1.5 }, { along: 6, out: 0 }]],
    ['full width', [{ along: 0, out: 0 }, { along: 0, out: 2 }, { along: 8, out: 2 }, { along: 8, out: 0 }]],
  ];
  const KINDS: RoofKind[] = ['none', 'flat', 'lean-to', 'hipped'];
  it.each(SHAPES.flatMap(([shape, footprint]) => KINDS.flatMap((roof) => [2.5, 5].flatMap((height) => [0, 37].map((turn) => ({ shape, footprint, roof, height, turn }))))))(
    '$shape, $roof roof, $height m wall, turned $turn°: the span is internal under the roof and outside above it', ({ footprint, roof, height, turn }) => {
      const s = house(height, 1, turn);
      place(s, { ...OPEN, footprint }, roof);
      spanFilled(s, footprint[footprint.length - 1]!.along - footprint[0]!.along, height);
      // Saved and opened, it is the same, with no notice.
      const first = opened(s.getState().generateCSV({ allowUnresolvedMigration: true }));
      expect(first.notices.filter((n) => /conservatory/i.test(n.replace(/^.* needs a check: .*$/gm, '')))).toEqual([]);
      expect(stripArea(first.s)).toBeCloseTo(stripArea(s), 2);
    });

  it('follows the wall\'s height, the eaves and the roof, and goes when the conservatory is separated or deleted', () => {
    const s = house(5);
    const whole = outside(s);
    const id = place(s);
    s.getState().updateElement(named(s, 'Wall S').id, { height: 4 } as never);
    expect(stripArea(s)).toBeCloseTo(3 * 1.9, 2);
    s.getState().updateElement(named(s, 'Wall S').id, { height: 5 } as never);
    const [strip] = strips(s);
    s.getState().updateElement(strip!.id, { name: 'My wall', extra_json: { ...strip!.extra_json, u_value: 0.9 } } as never);
    ok(redraw(s, id, { wallHeight: 2.6 }));
    expect(stripArea(s)).toBeCloseTo(3 * 2.4, 2);
    // What the user set on the strip stays.
    expect(strips(s)[0]).toMatchObject({ name: 'My wall', extra_json: { u_value: 0.9 } });
    const roof = all(s).find((e) => roofParameters(e))!;
    ok(drawRoofPart(s.getState(), { ...partRoofParameters(all(s), getHemieBundle(s.getState().elementsById[id])!.bundle_id)!, pitchChoice: 20 }, roof));
    expect(stripArea(s)).toBeLessThan(3 * 2.4 - 1);
    spanFilled(s, 3, 5);
    const open = outside(s);
    // Separated, the wall is the house's outside wall, whole; open again, it is outside above the roof only.
    ok(redraw(s, id, { conservatoryType: 'separated' }));
    expect(strips(s)).toEqual([]);
    expect(outside(s)).toBeCloseTo(whole, 2);
    ok(redraw(s, id, { conservatoryType: 'non-separated' }));
    expect(outside(s)).toBeCloseTo(open, 1);
    s.getState().removeElements(deletionSet(s.getState().elementsById, [id]).ids);
    expect(strips(s)).toEqual([]);
    expect(outside(s)).toBeCloseTo(whole, 2);
  });

  it('goes down to the eaves again when the roof is deleted', () => {
    const s = house(5);
    place(s, OPEN, 'lean-to');
    const roof = all(s).find((e) => roofParameters(e))!;
    s.getState().removeElements(deletionSet(s.getState().elementsById, [roof.id]).ids);
    expect(stripArea(s)).toBeCloseTo(8.7, 2);
    spanFilled(s, 3, 5);
  });

  it('undoes in one step, with the wall whole again', () => {
    const s = house(5);
    s.getState().saveToHistory('house');
    const whole = outside(s);
    place(s, OPEN, 'none');
    s.getState().undo();
    expect(strips(s)).toEqual([]);
    expect(outside(s)).toBeCloseTo(whole, 2);
  });

  it('keeps a window above the roof in the strip, and refuses one across the line or under it', () => {
    const s = house(5);
    window(s, 'W up', 'Wall S', 3, 4, 3);
    const id = place(s);
    expect(named(s, 'W up')).toMatchObject({ parent_element: strips(s)[0]!.name, base_height: 3 });
    expect(stripArea(s)).toBeCloseTo(8.7 - 0.8, 2);
    expect(redraw(s, id, { wallHeight: 3.2 })).toEqual({ problem: "'W up' reaches into the part of 'Wall S' the conservatory adjoins: move it, make it narrower or delete it first." });
    ok(redraw(s, id, { wallHeight: 2.8 }));
    expect(named(s, 'W up')).toMatchObject({ parent_element: strips(s)[0]!.name, base_height: 3, coordinates: [{ x: 3 }, { x: 4 }] });
    s.getState().removeElements(deletionSet(s.getState().elementsById, [id]).ids);
    expect(named(s, 'W up')).toMatchObject({ parent_element: 'Wall S', base_height: 3 });
    for (const base of [0.9, 1.8]) {
      const t = house(5);
      window(t, 'W low', 'Wall S', 3, 4, base);
      expect(drawHemieBundle(t.getState(), 'conservatory', named(t, 'Wall S') as BuildingElementOpaque, OPEN)).toHaveProperty('problem');
    }
  });

  it('keeps a door above the roof in the strip, and the strip\'s area is net of it', () => {
    const s = house(5);
    s.getState().addElements([{ name: 'Balcony door', zoneId: s.getState().zones[0]!.id, type: 'BuildingElementOpaque', is_external_door: true, parent_element: 'Wall S', coordinates: [{ x: 3, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
      width: 1, height: 1.9, area: 1.9, pitch: 90, orientation360: 180, base_height: 2.6, extra_json: { u_value: 1.4 } }] as never);
    const id = place(s);
    expect(named(s, 'Balcony door')).toMatchObject({ parent_element: 'Wall S over the conservatory', base_height: 2.6 });
    expect(stripArea(s)).toBeCloseTo(8.7 - 1.9, 2);
    const saved = opened(s.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(saved.notices.join('\n')).not.toMatch(/Balcony door|over the conservatory/);
    expect(stripArea(saved.s)).toBeCloseTo(6.8, 2);
    s.getState().removeElements(deletionSet(s.getState().elementsById, [id]).ids);
    expect(named(s, 'Balcony door')).toMatchObject({ parent_element: 'Wall S', base_height: 2.6 });
  });

  it('at a corner of the house, each wall keeps the strip over its own conservatory, and one conservatory round the corner is refused', () => {
    const s = house(5);
    const on = (wall: string, from: number, to: number, corners: number[][] = [[from, 3], [to, 3]]) => drawHemieBundle(s.getState(), 'conservatory', named(s, wall) as BuildingElementOpaque,
      { ...OPEN, footprint: [{ along: from, out: 0 }, ...corners.map(([along, out]) => ({ along: along!, out: out! })), { along: to, out: 0 }] });
    expect(on('Wall S', 5, 11)).toEqual({ problem: "The conservatory runs past the ends of 'Wall S' (8 m long). Move the conservatory along the wall, make it narrower, or make the wall longer." });
    const whole = outside(s);
    ok(on('Wall S', 5, 8));
    ok(on('Wall E', 0, 2));
    // 3 m and 2 m of 2.9 m; under them 5 m of 2.1 m is inside.
    expect(strips(s).map((e) => [e.name, area(s, e)])).toEqual([['Wall S over the conservatory', expect.closeTo(8.7, 2)], ['Wall E over the conservatory', expect.closeTo(5.8, 2)]]);
    expect(outside(s)).toBeCloseTo(whole - 5 * 2.1, 2);
  });

  it('numbers the second strip over one conservatory, and not the first', () => {
    // A 2.5 m wall under a dual roof keeps a triangle at each side.
    const s = house(2.5);
    place(s, OPEN, 'dual');
    expect(strips(s).map((e) => e.name)).toEqual(['Wall S over the conservatory', 'Wall S over the conservatory (2)']);
  });

  it('is copied with its house: the copy has a strip of its own, on its own conservatory', () => {
    const s = house(5);
    window(s, 'W up', 'Wall S', 3, 4, 3.3);
    place(s, OPEN, 'lean-to');
    const by = 3 * (5 - 2.1 - 3 * TAN20) - 0.8;
    expect(stripArea(s)).toBeCloseTo(by, 2);
    const whole = outside(s);
    s.getState().duplicateElements([...s.getState().elementIds]);
    expect(strips(s)).toHaveLength(2);
    expect(stripArea(s)).toBeCloseTo(2 * by, 1);
    expect(outside(s)).toBeCloseTo(2 * whole, 1);
    // Each stands over its own conservatory, and holds its own window.
    expect(new Set(strips(s).map((e) => getHostSplit(e)!.bundle_id)).size).toBe(2);
    expect(new Set(all(s).filter((e) => e.type === 'BuildingElementTransparent' && !getHemieBundle(e)).map((e) => e.parent_element))).toEqual(new Set(strips(s).map((e) => e.name)));
    // The copy deleted, the first is as it was.
    const copy = all(s).filter((e) => getHemieBundle(e)?.role === 'front-wall')[1]!;
    s.getState().removeElements(deletionSet(s.getState().elementsById, [copy.id]).ids);
    expect(stripArea(s)).toBeCloseTo(by, 2);
  });

  it('keeps the storey height and the volume of the house', () => {
    const volume = (s: GeometryStoreApi) => Number(/^Dwelling,Zone,([\d.]+)/m.exec(s.getState().generateCSV({ allowUnresolvedMigration: true }))![1]);
    const s = house(5);
    expect(volume(s)).toBeCloseTo(240, 1);
    place(s);
    // The house, and the conservatory: 9 m² x 2.1 m.
    expect(volume(s)).toBeCloseTo(240 + 18.9, 0);
  });

  it('corrects a model an earlier Vulcan saved, in the editor and from the command line, and once', () => {
    for (const [roof, by, to] of [['flat', 8.7, 2.1], ['lean-to', 3 * (5 - 2.1 - 3 * TAN20), 3.19]] as const) {
      const s = house(5);
      place(s, OPEN, roof);
      window(s, 'W up', partition(s).name, 3, 4, 4);
      const old = asOldSave(s, 5);
      const lines = [
        `Wall S over the conservatory (${Math.round(by * 100) / 100} m²) is added, because the outside wall above the roof of 'Conservatory 1' was left out`,
        `Conservatory 1 internal wall height changed from 5 m to ${partition(s).height} m, because it stops at the roof of 'Conservatory 1'`,
        "W up wall changed from 'Conservatory 1 internal wall' to 'Wall S over the conservatory', because it is above the roof of 'Conservatory 1'",
      ];
      expect(partition(s).height).toBeCloseTo(to, 2);
      const editor = opened(old);
      for (const line of lines) expect(editor.notices.join('\n')).toContain(line);
      expect(editor.upgraded).toBe(true);
      // Each change once.
      expect(editor.notices.join('\n').split('\n').filter((line) => /^(W up|Conservatory 1|Wall S)/.test(line)).map((line) => line.replace(/\.$/, ''))).toEqual(lines);
      expect(stripArea(editor.s)).toBeCloseTo(by - 0.8, 2);
      spanFilled({ ...editor.s } as GeometryStoreApi, 3, 5 - 0.8 / 3);
      const again = opened(editor.s.getState().generateCSV({ allowUnresolvedMigration: true }));
      expect(again.notices.join('\n')).not.toContain('Conservatory 1');
      const rules = () => ({ constructionBands: false, requiredMetadataRows: [], storeyBuildTypes: ['flat'], modelProfile: 'hem', arealHeatCapacity: undefined, partyWallUByCavity: undefined }) as never;
      const run = savedCsvOnOpen(old, rules);
      for (const line of lines) expect(run.lines).toContain(line);
      const rows = (csv: string) => csv.split(/\r?\n/).filter((row) => /^(Wall S over|Conservatory 1 internal wall)/.test(row)).map((row) => row.split(',"')[0]);
      expect(rows(run.csv)).toEqual(rows(editor.s.getState().generateCSV({ allowUnresolvedMigration: true })));
      expect(savedCsvOnOpen(run.csv, rules).lines).toEqual([]);
    }
  });
});

describe('a wall that the user drew above an older conservatory', () => {
  // The older house: 28 m x 5 m = 140 m², less 3 m x 5 m = 125 m². The part of 3 m x 2.9 m = 8.7 m² above the roof that no wall covers comes back.
  it.each([
    ['all of it', 2, 5, 2.1, 2.9, 133.7, 0],
    ['1.5 m of its length', 2, 3.5, 2.1, 2.9, 133.7, 1.5 * 2.9],
    ['a middle metre', 3, 4, 2.1, 2.9, 133.7, 2 * 2.9],
    ['its top 2.5 m', 2, 5, 2.5, 2.5, 133.7, 3 * 0.4],
    ['its foot', 2, 5, 2.1, 1, 133.7, 3 * 1.9],
    ['a band at mid height over 2 m', 2, 4, 3, 1, 133.7, 8.7 - 2],
  ])('covers %s: no strip there, and none twice', (_, x0, x1, base, height, total, strip) => {
    const t = house(5);
    place(t);
    const [ring] = strips(t);
    t.setState({ elementIds: t.getState().elementIds.filter((id) => id !== ring!.id), elementsById: Object.fromEntries(Object.entries(t.getState().elementsById).filter(([id]) => id !== ring!.id)) });
    t.getState().addElements([{ name: 'Mine', zoneId: t.getState().zones[0]!.id, type: 'BuildingElementOpaque', coordinates: [{ x: x0, y: 0, z: 0 }, { x: x1, y: 0, z: 0 }], width: x1 - x0, height, area: (x1 - x0) * height, pitch: 90, orientation360: 180, base_height: base, extra_json: { u_value: 0.3 } }] as never);
    const fixed = opened(asOldSave(t, 5));
    expect(stripArea(fixed.s)).toBeCloseTo(strip, 2);
    expect(outside(fixed.s)).toBeCloseTo(total, 1);
    expect(fixed.notices.join('\n').includes('is added')).toBe(strip > 0);
    // The next draw keeps to it.
    const id = all(fixed.s).find((e) => getHemieBundle(e)?.role === 'front-wall')!.id;
    ok(redraw(fixed.s, id, { dwarfWallHeight: 0.5 }));
    expect(outside(fixed.s)).toBeCloseTo(total, 1);
    expect(hemieBundleHostProblem(fixed.s.getState().elementsById[id]!, all(fixed.s))).toBeNull();
    const again = opened(fixed.s.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(again.notices.join('\n')).not.toContain('Conservatory 1');
  });
});

describe('the construction of the wall above a part', () => {
  const uOf = (e: Element) => e.extra_json?.u_value;
  const setU = (s: GeometryStoreApi, e: Element, u_value: number, preset?: string) =>
    s.getState().updateElement(e.id, { extra_json: { ...e.extra_json, u_value, ...(preset ? { _element_preset: preset } : {}) } } as never);
  const PARTS: Array<[string, (s: GeometryStoreApi) => string]> = [
    ['conservatory', (s) => place(s, OPEN, 'none')],
    ['bay', (s) => ok(drawHemieBundle(s.getState(), 'bay', named(s, 'Wall S') as BuildingElementOpaque, { centre: 3.5, openingWidth: 2, depth: 0.6, wallHeight: 2.4, frontWindow: {} })).anchorId],
  ];
  it.each(PARTS)('over a %s is its wall\'s, at once and when the part is drawn again', (_, draw) => {
    const s = house(5);
    const id = draw(s);
    setU(s, named(s, 'Wall S'), 0.11, 'my_wall');
    expect(strips(s).map(uOf)).toEqual([0.11]);
    ok(redraw(s, id, { wallHeight: 2 }));
    expect(strips(s).map((e) => [uOf(e), e.extra_json?._element_preset])).toEqual([[0.11, 'my_wall']]);
    const saved = opened(s.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(strips(saved.s).map(uOf)).toEqual([0.11]);
    expect(saved.notices.join('\n')).not.toContain('construction');
  });
  it.each(PARTS)('over a %s stays what the user gave it, until they give it its wall\'s again', (_, draw) => {
    const s = house(5);
    const id = draw(s);
    setU(s, strips(s)[0]!, 0.9, 'my_strip');
    setU(s, named(s, 'Wall S'), 0.11);
    ok(redraw(s, id, { wallHeight: 2 }));
    expect(strips(s).map((e) => [uOf(e), e.extra_json?._element_preset])).toEqual([[0.9, 'my_strip']]);
    const saved = opened(s.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(strips(saved.s).map(uOf)).toEqual([0.9]);
    expect(saved.notices.join('\n')).not.toContain('construction');
    takeStoreyWallConstruction(s, strips(s)[0]!.id);
    expect(strips(s).map(uOf)).toEqual([0.11]);
  });
  it('that an earlier Vulcan saved apart from its wall is named, with its fix', () => {
    const s = house(5);
    PARTS[1]![1](s);
    const csv = s.getState().generateCSV({ allowUnresolvedMigration: true });
    const row = csv.split('\n').find((line) => line.startsWith('Wall S over the bay'))!;
    const { notices } = opened(csv.replace(row, row.replace('""u_value"":0.3', '""u_value"":0.9')));
    expect(notices.join('\n')).toContain('The construction of Wall S over the bay needs a check: if it should follow Wall S, select it and choose "Use the construction of Wall S", because it states other values than Wall S, the wall it is part of');
  });
});

describe('the checks on a wall that a conservatory splits', () => {
  it.each([[1, 2, 5], [1, 0, 8], [2, 2, 5], [2, 0, 8]])('%i storeys, conservatory from %i m to %i m of 8 m: none on its pieces', (storeys, from, to) => {
    const s = house(2.75, storeys);
    place(s, { ...OPEN, footprint: [{ along: from, out: 0 }, { along: from, out: 3 }, { along: to, out: 3 }, { along: to, out: 0 }] });
    const { elementsById, floors, zones } = s.getState();
    expect(strips(s)).toHaveLength(1);
    // The strip stands on the conservatory's roof, so it is not asked for the base of its storey, nor is a wall over it.
    expect([...getFloorStackWarnings(all(s), floors).keys()].map((id) => elementsById[id]!.name)).toEqual([]);
    // A host that the conservatory takes the whole of has no width to enter.
    for (const piece of all(s).filter((e) => getHostSplit(e))) {
      expect(validateElementCore(piece, { schemaPort: canonicalGeometrySchemaPort, elementsById, floors, zones }).issues.filter((issue) => issue.fieldKey === 'width')).toEqual([]);
    }
  });

  it.each([[0.15, { floor_type: 'Suspended_floor', extra_json: { height_upper_surface: 0.15 } }], [-1.9, { floor_type: 'Heated_basement', depth_basement_floor: 1.9 }]])('a ground floor that puts the storey at %s m asks nothing of the wall above the conservatory, and the storey still moves onto it', (base, ground) => {
    const s = house(2.75);
    s.getState().updateElement(named(s, 'Floor').id, ground as never);
    place(s);
    const [strip] = strips(s);
    expect(groundFloorBase(strip!, all(s))).toBeNull();
    const move = () => groundFloorStoreyMove(0, all(s), s.getState().floors, withEffectiveStoreyHeights(s.getState().floors, all(s)));
    expect(move()?.base).toBe(base);
    const messages = () => validateElementCore(strips(s)[0]!, { schemaPort: canonicalGeometrySchemaPort, elementsById: s.getState().elementsById, floors: s.getState().floors, zones: s.getState().zones }).warnings.filter((w) => w.fieldKey === 'base_height');
    expect(messages()).toEqual([]);
    setStoreyBase(s, move()!);
    expect(messages()).toEqual([]);
  });
});

describe('the outside wall above a bay', () => {
  it('keeps a window above the bay in the strip', () => {
    const s = house(5);
    window(s, 'W up', 'Wall S', 3, 4, 3);
    const { anchorId } = ok(drawHemieBundle(s.getState(), 'bay', named(s, 'Wall S') as BuildingElementOpaque, { centre: 3.5, openingWidth: 2, depth: 0.6, wallHeight: 2.4, frontWindow: {} }));
    expect(named(s, 'W up').parent_element).toBe(strips(s)[0]!.name);
    expect(stripArea(s)).toBeCloseTo(2 * 2.6 - 0.8, 2);
    s.getState().removeElements(deletionSet(s.getState().elementsById, [anchorId]).ids);
    expect(named(s, 'W up').parent_element).toBe('Wall S');
  });
});
