// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { drawHemieBundle, getHemieBundle, getHostSplit, hemieBundleParts } from '../hemieBundles';
import { deletionSet } from '../deletionSet';
import {
  drawRoofPart,
  fitRoofPart,
  handDrawnRoofOver,
  lowestStoreyPoint,
  roofBlankNotice,
  roofOutlineChanged,
  roofParameters,
  selectPlacedRoof,
  roofShape,
  shapeEdges,
  storeyOutline,
  turnedEdges,
  type RoofParameters,
} from '../roofPart';
import { createGeometryStore } from '../../stores/geometryStore';
import { registerFakeFabricPresets } from './fakeFabricPresets';

// The converter's floor zone: fitting a room in the roof keeps the ceiling height below it.
registerFakeFabricPresets();

let n = 0;
const wall = (name: string, a: [number, number], b: [number, number], level = 0, type: Element['type'] = 'BuildingElementOpaque') => ({
  id: `w${(n += 1)}`, name, type, zoneId: 'z', parent_element: null,
  coordinates: [{ x: a[0], y: a[1], z: level }, { x: b[0], y: b[1], z: level }],
  width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 2.5 * level,
}) as unknown as Element;

/** A semi, 8 × 5, its party wall on the west; a 3 cm jog in the front wall. */
const semi = (level = 0): Element[] => [
  wall('Front', [0, 0], [4, 0], level),
  wall('Front jog', [4, 0], [4, 0.03], level),
  wall('Front 2', [4, 0.03], [8, 0.03], level),
  wall('East', [8, 0.03], [8, 5], level),
  wall('Rear', [8, 5], [0, 5], level),
  wall('Party', [0, 5], [0, 0], level, 'BuildingElementPartyWall'),
];
const at = { x: 4, y: 2.5 };

describe('roof part', () => {
  it('fits a semi hipped with a party gable, with no clicks', () => {
    const outline = storeyOutline(semi(), 0, at)!;
    expect(outline.edges.map((e) => [e.wall, e.fixed])).toEqual([
      ['Front', null], ['East', null], ['Rear', null], ['Party', 'party'],
    ]);
    expect(outline.eaves).toBe(2.5);
    const p: RoofParameters = { level: 0, at };
    expect(roofShape(outline, p)).toBe('hipped');
    const fit = fitRoofPart(outline, p);
    expect('faces' in fit && fit.faces).toHaveLength(3);
    // Turn is hidden: the party wall fixes the roof.
    expect(turnedEdges(outline, p)).toBeNull();
  });

  it('gable ends sit on the short sides; Turn moves them round', () => {
    const detached = semi().map((e) => (e.name === 'Party' ? { ...e, type: 'BuildingElementOpaque' } as Element : e));
    const outline = storeyOutline(detached, 0, at)!;
    const fit = fitRoofPart(outline, { level: 0, at });
    const edges = shapeEdges(outline, 'faces' in fit ? fit : null, 'gable');
    expect(edges).toEqual({ Front: 'eaves', East: 'gable', Rear: 'eaves', Party: 'gable' });
    expect(roofShape(outline, { level: 0, at, edges })).toBe('gable');
    expect(turnedEdges(outline, { level: 0, at, edges })).toEqual({ Front: 'gable', East: 'eaves', Rear: 'gable', Party: 'eaves' });
  });

  it('a mid-terrace deeper than wide: gable ends are its party walls, and the ridge follows the pitch', () => {
    // 5.5 wide, 7.3 deep, party walls east and west: the free edges are the short ones.
    const terrace = [
      wall('Front', [0, 0], [5.5, 0]),
      wall('Party E', [5.5, 0], [5.5, 7.3], 0, 'BuildingElementPartyWall'),
      wall('Rear', [5.5, 7.3], [0, 7.3]),
      wall('Party W', [0, 7.3], [0, 0], 0, 'BuildingElementPartyWall'),
    ];
    const outline = storeyOutline(terrace, 0, { x: 2.75, y: 3.65 })!;
    const p: RoofParameters = { level: 0, at: { x: 2.75, y: 3.65 } };
    const fit = fitRoofPart(outline, p);
    const edges = shapeEdges(outline, 'faces' in fit ? fit : null, 'gable');
    expect(edges).toEqual({ Front: 'eaves', Rear: 'eaves' });
    expect(roofShape(outline, p)).toBe('gable');
    const ridge = (pitchChoice: RoofParameters['pitchChoice']) => {
      const f = fitRoofPart(outline, { ...p, edges, pitchChoice });
      return 'ridge' in f ? f.ridge.height : NaN;
    };
    expect(ridge('Average')).toBeCloseTo(3.65, 2);
    expect(ridge('Moderate')).toBeCloseTo(3.65 * Math.tan((35 * Math.PI) / 180), 2);
  });

  it('a corner house with party walls on two adjacent sides keeps eaves on its gable roof', () => {
    const corner = [
      wall('Front', [0, 0], [8, 0]),
      wall('Party E', [8, 0], [8, 5], 0, 'BuildingElementPartyWall'),
      wall('Party N', [8, 5], [0, 5], 0, 'BuildingElementPartyWall'),
      wall('West', [0, 5], [0, 0]),
    ];
    const outline = storeyOutline(corner, 0, { x: 4, y: 2.5 })!;
    const fit = fitRoofPart(outline, { level: 0, at: { x: 4, y: 2.5 } });
    const edges = shapeEdges(outline, 'faces' in fit ? fit : null, 'gable');
    expect(Object.values(edges)).toContain('eaves');
  });

  it('a mansard is drawn, and tagged, only with its break height and upper pitch', () => {
    const outline = storeyOutline(semi(), 0, at)!;
    const p: RoofParameters = { level: 0, at, mansard: true };
    expect(roofShape(outline, p)).toBe('hipped');
    // The Shape field still shows what was picked.
    expect(roofShape(outline, p, true)).toBe('mansard');
    expect(roofBlankNotice('Roof 1', outline, p)).toBe('Give Roof 1 a break height and an upper pitch.');
    expect(roofBlankNotice('Roof 1', outline, { ...p, breakHeight: 2 })).toBe('Give Roof 1 an upper pitch.');
    const full = { ...p, breakHeight: 2, upperPitch: 30 };
    expect(roofShape(outline, full)).toBe('mansard');
    expect(roofBlankNotice('Roof 1', outline, full)).toBeNull();
    expect(roofBlankNotice('Roof 1', outline, { level: 0, at, edges: { East: 'half-hip' } })).toBe('Give Roof 1 a half-hip height.');
    // Every blank field is named at once.
    expect(roofBlankNotice('Roof 1', outline, { ...p, edges: { East: 'half-hip' } })).toBe('Give Roof 1 a break height, an upper pitch and a half-hip height.');
  });

  it('Turn is only offered on a four-edge outline', () => {
    const lPlan = [
      wall('A', [0, 0], [10, 0]), wall('B', [10, 0], [10, 5]), wall('C', [10, 5], [7, 5]), wall('D', [7, 5], [7, 9]),
      wall('E', [7, 9], [3, 9]), wall('F', [3, 9], [3, 5]), wall('G', [3, 5], [0, 5]), wall('H', [0, 5], [0, 0]),
    ];
    const outline = storeyOutline(lPlan, 0, { x: 5, y: 2 })!;
    expect(outline.edges).toHaveLength(8);
    expect(turnedEdges(outline, { level: 0, at, edges: { E: 'gable', H: 'gable', B: 'gable' } })).toBeNull();
    const mono = Object.fromEntries(outline.edges.map((e) => [e.wall, e.wall === 'A' ? 'eaves' : 'gable'] as const));
    expect(roofShape(outline, { level: 0, at, edges: mono })).toBe('mono');
    expect(turnedEdges(outline, { level: 0, at, edges: mono })).toBeNull();
  });

  it('a one-storey wing stops at the main wall, which it abuts', () => {
    const house = [
      ...semi(1),
      wall('G front', [0, 0], [8, 0]), wall('G east', [8, 0], [8, 8]), wall('G rear', [8, 8], [0, 8]), wall('G west', [0, 8], [0, 0]),
    ];
    const outline = storeyOutline(house, 0, { x: 4, y: 6.5 })!;
    expect(outline.edges.find((e) => e.fixed === 'abuts')).toBeTruthy();
    expect(storeyOutline(house, 0, { x: 4, y: 2 })).toBeNull();
  });

  it('fits the house outline on a storey holding a conservatory, without its walls', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Dwelling', floorArea: 48, height: 2.5, volume: 120 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([
      wall('South', [0, 0], [8, 0]), wall('East', [8, 0], [8, 6]), wall('North', [8, 6], [0, 6]), wall('West', [0, 6], [0, 0]),
    ].map((e) => ({ ...e, id: undefined, zoneId })) as never);
    const south = Object.values(store.getState().elementsById).find((e) => e.name === 'South') as never;
    const placed = drawHemieBundle(store.getState(), 'conservatory', south, {
      centre: 4, width: 3, depth: 3, conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roof: 'lean-to',
    });
    if ('problem' in placed) throw new Error(placed.problem);
    const all = () => Object.values(store.getState().elementsById);
    // The south wall is split where the conservatory meets it: the roof still takes its whole line.
    expect(all().some((e) => getHostSplit(e))).toBe(true);
    const outline = storeyOutline(all(), 0, { x: 4, y: 3 })!;
    expect(outline.edges.map((e) => e.wall).sort()).toEqual(['East', 'North', 'South', 'West']);
    expect(outline.eaves).toBe(2.5);
    const roof = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 3 } });
    expect('anchorId' in roof).toBe(true);
  });

  it('draws, refits by role, shows an outline change and deletes whole', () => {
    const store = createGeometryStore();
    store.getState().addElements(semi().map((e) => ({ ...e, id: undefined })) as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at, pitchChoice: 'Steep' });
    if ('problem' in placed) throw new Error(placed.problem);
    const members = () => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
    expect(members()).toHaveLength(3);
    const anchor = store.getState().elementsById[placed.anchorId];
    expect(getHemieBundle(anchor)).toMatchObject({ shape: 'hipped', pitch_choice: 'Steep', bundle_name: 'Roof 1' });
    expect(members().every((m) => m.pitch === 55 && m.coordinates[0].z === 1 && (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof)).toBe(true);
    expect(members().every((m) => (m as { base_height?: number }).base_height === 2.5)).toBe(true);

    const fabric = members()[1];
    store.getState().updateElement(fabric.id, { u_value: 0.2 } as never);
    const again = drawRoofPart(store.getState(), { level: 0, at, pitchChoice: 30 }, store.getState().elementsById[placed.anchorId]);
    expect('anchorId' in again).toBe(true);
    expect(members()).toHaveLength(3);
    expect((store.getState().elementsById[fabric.id] as { u_value?: number }).u_value).toBe(0.2);
    expect(getHemieBundle(members()[0])?.pitch_choice).toBe(30);

    const all = () => Object.values(store.getState().elementsById);
    const east = all().find((e) => e.name === 'East')!;
    expect(roofOutlineChanged(store.getState().elementsById[placed.anchorId], all())).toBe(false);
    store.getState().updateElement(east.id, { coordinates: [{ x: 9, y: 0.03, z: 0 }, { x: 9, y: 5, z: 0 }] } as never);
    expect(roofOutlineChanged(store.getState().elementsById[placed.anchorId], all())).toBe(true);

    expect(deletionSet(store.getState().elementsById, [fabric.id]).ids).toHaveLength(3);
  });

  it('a slope a refit adds takes the fabric the others agree on', () => {
    const store = createGeometryStore();
    store.getState().addElements(semi().map((e) => ({ ...e, id: undefined })) as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at, edges: { East: 'gable' } });
    if ('problem' in placed) throw new Error(placed.problem);
    const members = () => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
    expect(members()).toHaveLength(2);
    store.getState().updateElementsBulk(Object.fromEntries(members().map((m) => [m.id, { u_value: 0.2 }])) as never);
    drawRoofPart(store.getState(), { level: 0, at, edges: {} }, store.getState().elementsById[placed.anchorId]);
    expect(members()).toHaveLength(3);
    expect(members().map((m) => (m as { u_value?: number }).u_value)).toEqual([0.2, 0.2, 0.2]);
  });

  it('fitted over heated hand-drawn planes: vaulted, their fabric, and their roof window moves to a new slope', () => {
    const store = createGeometryStore();
    const plane = (name: string, y0: number, y1: number) => ({
      name, type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null, pitch: 30, orientation360: 0, base_height: 2.5,
      width: 8, height: 2.5, area: 20, u_value: 0.3, is_unheated_pitched_roof: false,
      coordinates: [{ x: 0, y: y0, z: 1 }, { x: 8, y: y0, z: 1 }, { x: 8, y: y1, z: 1 }, { x: 0, y: y1, z: 1 }],
    });
    store.getState().addElements([
      ...semi().map((e) => ({ ...e, id: undefined })),
      plane('Hand front', 0, 2.5),
      plane('Hand rear', 2.5, 5),
      {
        name: 'Roof window', type: 'BuildingElementTransparent', zoneId: 'z', parent_element: 'Hand front', pitch: 30, orientation360: 0,
        base_height: 2.8, width: 2, height: 1, area: 2,
        coordinates: [{ x: 3, y: 0.5, z: 1 }, { x: 5, y: 0.5, z: 1 }, { x: 5, y: 1.5, z: 1 }, { x: 3, y: 1.5, z: 1 }],
      },
    ] as never);
    const all = Object.values(store.getState().elementsById);
    const outline = storeyOutline(all, 0, at)!;
    const replace = handDrawnRoofOver(all, outline, 0);
    expect(replace.map((e) => e.name)).toEqual(['Hand front', 'Hand rear', 'Roof window']);
    const placed = drawRoofPart(store.getState(), { level: 0, at }, undefined, replace);
    if ('problem' in placed) throw new Error(placed.problem);
    const part = Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
    // Three slopes, and the party gable under the vault.
    const members = part.filter((m) => !getHemieBundle(m)!.role.startsWith('gable:'));
    expect(members).toHaveLength(3);
    expect(part.filter((m) => getHemieBundle(m)!.role.startsWith('gable:')).map((m) => [m.name, m.type])).toEqual([['Roof 1 Party gable', 'BuildingElementPartyWall']]);
    expect(roofParameters(store.getState().elementsById[placed.anchorId])?.use).toBe('vaulted');
    expect(members.every((m) => (m as { u_value?: number }).u_value === 0.3 && (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof === false)).toBe(true);
    const window = Object.values(store.getState().elementsById).find((e) => e.name === 'Roof window')!;
    const host = members.find((m) => m.name === window.parent_element)!;
    expect(host.name).toBe('Roof 1 Front slope');
    expect(window.pitch).toBe(45);
    // Its foot lies in the slope's plane: 0.5 m in from the eaves at 45°.
    expect((window as { base_height?: number }).base_height).toBeCloseTo(3, 1);
    expect((window as { orientation360?: number }).orientation360).toBe((host as { orientation360?: number }).orientation360);
    expect(Object.values(store.getState().elementsById).some((e) => e.name.startsWith('Hand '))).toBe(false);
  });

  it('a roof window drawn as a line lies on its new slope; one drawn as a shape is in its plane already', () => {
    const store = createGeometryStore();
    store.getState().addElements([
      ...semi().map((e) => ({ ...e, id: undefined })),
      {
        name: 'Hand front', type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null, pitch: 30, orientation360: 0, base_height: 2.5,
        width: 8, height: 5, area: 40, is_unheated_pitched_roof: true,
        coordinates: [{ x: 0, y: 0, z: 1 }, { x: 8, y: 0, z: 1 }, { x: 8, y: 5, z: 1 }, { x: 0, y: 5, z: 1 }],
      },
      {
        name: 'Line window', type: 'BuildingElementTransparent', zoneId: 'z', parent_element: 'Hand front', pitch: 30, orientation360: 0,
        base_height: 2.8, width: 2, height: 1, area: 2, coordinates: [{ x: 3, y: 0.5, z: 1 }, { x: 5, y: 0.5, z: 1 }],
      },
      {
        name: 'Shape window', type: 'BuildingElementTransparent', zoneId: 'z', parent_element: 'Hand front', pitch: 30, orientation360: 0,
        base_height: 2.8, width: 1, height: 1, area: 1,
        coordinates: [{ x: 6, y: 0.5, z: 1 }, { x: 7, y: 0.5, z: 1 }, { x: 7, y: 1.5, z: 1 }, { x: 6, y: 1.5, z: 1 }],
      },
    ] as never);
    const all = Object.values(store.getState().elementsById);
    const placed = drawRoofPart(store.getState(), { level: 0, at }, undefined, handDrawnRoofOver(all, storeyOutline(all, 0, at)!, 0));
    if ('problem' in placed) throw new Error(placed.problem);
    const byName = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
    const line = byName('Line window');
    const slope = byName(line.parent_element!) as Element & { pitch: number; base_height: number };
    const [a, b] = slope.coordinates;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    // The slope's height at a plan point: rising at its pitch in from its first edge (its eaves).
    const onSlope = (q: { x: number; y: number }) => slope.base_height
      + Math.tan((slope.pitch * Math.PI) / 180) * ((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x)) / len;
    const points = (line.extra_json?.geometry_face as { kind: string; points: Array<{ x: number; y: number; z: number }> });
    expect(points.kind).toBe('planar-face-3d');
    expect(points.points).toHaveLength(4);
    for (const q of points.points) expect(q.z).toBeCloseTo(onSlope(q) + 0.02, 2);
    // From its foot edge, its height up the slope.
    const [p0, , , p3] = points.points;
    expect(Math.hypot(p3.x - p0.x, p3.y - p0.y, p3.z - p0.z)).toBeCloseTo(1, 2);
    expect(byName('Shape window').extra_json?.geometry_face).toBeUndefined();
  });

  it('a wing beside a two-storey house takes its eaves from its own walls, not the house wall it abuts', () => {
    const tall = (name: string, a: [number, number], b: [number, number]) => ({ ...wall(name, a, b), height: 2.75 }) as Element;
    const elements = [
      tall('Front', [0, 0], [8, 0]), tall('East', [8, 0], [8, 5]), tall('Rear', [8, 5], [0, 5]), tall('West', [0, 5], [0, 0]),
      wall('Front 1', [0, 0], [8, 0], 1), wall('East 1', [8, 0], [8, 5], 1), wall('Rear 1', [8, 5], [0, 5], 1), wall('West 1', [0, 5], [0, 0], 1),
      wall('Wing S', [8, 1], [11, 1]), wall('Wing E', [11, 1], [11, 4]), wall('Wing N', [11, 4], [8, 4]),
    ];
    const outline = storeyOutline(elements, 0, { x: 10, y: 2.5 })!;
    expect(outline.edges.find((e) => e.wall === 'East')?.fixed).toBe('abuts');
    expect(outline.eaves).toBe(2.5);
  });

  describe('room in the roof', () => {
    // Detached, 8 × 5 and square.
    const detached = () => [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 5]), wall('Rear', [8, 5], [0, 5]), wall('Party', [0, 5], [0, 0])];
    const gables = { East: 'gable', Party: 'gable' } as const;
    const room = (walls: Element[], p: Partial<RoofParameters>) => {
      const store = createGeometryStore();
      store.getState().addElements(walls.map((e) => ({ ...e, id: undefined })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', ...p } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      const all = () => Object.values(store.getState().elementsById);
      const members = () => all().filter((e) => getHemieBundle(e)?.kind === 'roof');
      const role = (m: Element) => getHemieBundle(m)!.role.split(':')[0];
      const of = (r: string) => members().filter((m) => role(m) === r);
      return { store, placed, all, members, of };
    };
    const num = (e: Element, key: string) => (e as unknown as Record<string, number>)[key];

    it('set in: pitch from the measurements; room, void and ceiling slopes, sheltered knee walls, gables between them', () => {
      // w 5, wᵢ 2.8, h_v 2.1, w_c 0.8, h_w 1.1: tan θ = 2(2.1 − 1.1)/(2.8 − 0.8) = 1.
      // The physical pitch the measurements give, not HEM:EPC's (which adds its 0.25 m floor gap): HEM:EPC accepts this room.
      const { of, all } = room(detached(), { edges: gables, roomWalls: 'set-in', roomWidth: 2.8, maxCeilingHeight: 2.1, ceilingWidth: 0.8, kneeWallHeight: 1.1 });
      expect(of('slope').map((m) => num(m, 'pitch'))).toEqual([45, 45]);
      expect(of('slope').every((m) => (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof === false)).toBe(true);
      expect(of('void')).toHaveLength(2);
      expect(of('over')).toHaveLength(2);
      expect([...of('void'), ...of('over')].every((m) => (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof)).toBe(true);
      // The storey under the room keeps its 2.5 m ceiling: its walls take the 0.25 m floor zone,
      // and the roof moves up with them.
      expect(all().filter((e) => !getHemieBundle(e)).map((e) => num(e, 'height'))).toEqual([2.75, 2.75, 2.75, 2.75]);
      // The slope rises from the eaves on the walls (1.1 m in, at 45°, it is 1.1 m up).
      expect(of('void').map((m) => num(m, 'base_height'))).toEqual([2.75, 2.75]);
      expect(of('slope').map((m) => num(m, 'base_height'))).toEqual([3.85, 3.85]);
      expect(of('over').map((m) => num(m, 'base_height'))).toEqual([4.85, 4.85]);
      const knees = of('knee');
      // A wall to unheated space keeps its moved base in `_base_height`, as every cascade writes it.
      expect(knees.map((k) => [k.type, num(k, 'height'), num(k, '_base_height') ?? num(k, 'base_height'), k.coordinates[0].z])).toEqual([
        ['BuildingElementAdjacentUnconditionedSpace_Simple', 1.1, 2.75, 1],
        ['BuildingElementAdjacentUnconditionedSpace_Simple', 1.1, 2.75, 1],
      ]);
      const gable = of('gable');
      expect(gable).toHaveLength(2);
      // Between the knee walls (2.8 m), up to the flat ceiling at 2.1 m.
      expect(gable.map((g) => num(g, 'width'))).toEqual([2.8, 2.8]);
      const profile = (gable[0].extra_json as { geometry_face: { top_profile: Array<{ h: number }> } }).geometry_face.top_profile;
      expect(Math.max(...profile.map((q) => q.h))).toBeCloseTo(2.1, 6);
      expect(Math.min(...profile.map((q) => q.h))).toBeCloseTo(1.1, 6);
      // The room's walls do not change the outline under the roof.
      expect(storeyOutline(all(), 0, at)!.edges.every((e) => e.fixed === null)).toBe(true);
    });

    it('set in, the slope meeting the floor short of the storey walls: the eaves stay, and the void runs from them to the knee wall tops', () => {
      // A 7 m deep semi; wᵢ 4.0, h_v 2.4, h_w 1.0, w_c 1.0: tan θ = 2(1.4)/3, so a slope from the
      // eaves would pass 0.4 m over the knee wall tops, 1.5 m in.
      const deep = () => [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 7]), wall('Rear', [8, 7], [0, 7]), wall('Party', [0, 7], [0, 0])];
      const { of } = room(deep(), { at: { x: 4, y: 3.5 }, edges: gables, roomWalls: 'set-in', roomWidth: 4, maxCeilingHeight: 2.4, ceilingWidth: 1, kneeWallHeight: 1 });
      const pitch = (Math.atan(2.8 / 3) * 180) / Math.PI;
      expect(of('slope').map((m) => num(m, 'pitch'))).toEqual([pitch, pitch].map((x) => Math.round(x * 100) / 100));
      // The room's slope from the knee wall tops to the max height; the void from the eaves, at atan(1.0/1.5).
      expect(of('void').map((m) => [num(m, 'base_height'), num(m, 'pitch')])).toEqual([[2.75, 33.69], [2.75, 33.69]]);
      expect(of('slope').map((m) => num(m, 'base_height'))).toEqual([3.75, 3.75]);
      expect(of('over').map((m) => num(m, 'base_height'))).toEqual([5.15, 5.15]);
      expect(of('knee').map((k) => [num(k, 'height'), k.coordinates[0].y])).toEqual([[1, 1.5], [1, 5.5]]);
      const profile = (of('gable')[0].extra_json as { geometry_face: { top_profile: Array<{ h: number }> } }).geometry_face.top_profile;
      expect([Math.min(...profile.map((q) => q.h)), Math.max(...profile.map((q) => q.h))]).toEqual([1, 2.4]);
    });

    it('common: the storey walls run on up as external knee walls; the eaves rise by the knee height', () => {
      const { of } = room(detached(), { edges: gables, roomWalls: 'common', maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      // tan θ = 2(2.1 − 1.1)/5.
      expect(num(of('slope')[0], 'pitch')).toBeCloseTo((Math.atan(0.4) * 180) / Math.PI, 1);
      expect(of('void')).toHaveLength(0);
      expect(of('over')).toHaveLength(0);
      expect(of('slope').map((m) => num(m, 'base_height'))).toEqual([3.85, 3.85]);
      expect(of('knee').map((k) => [k.type, num(k, 'width')])).toEqual([['BuildingElementOpaque', 8], ['BuildingElementOpaque', 8]]);
      expect(of('gable').map((g) => num(g, 'width'))).toEqual([5, 5]);
    });

    it('set in, then common: the knee walls become external walls', () => {
      const p = { edges: gables, roomWalls: 'set-in' as const, roomWidth: 2.8, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 };
      const { store, placed, of } = room(detached(), p);
      drawRoofPart(store.getState(), { level: 0, at, use: 'room', ...p, roomWalls: 'common', roomWidth: undefined }, store.getState().elementsById[placed.anchorId]);
      expect(of('knee').map((k) => k.type)).toEqual(['BuildingElementOpaque', 'BuildingElementOpaque']);
    });

    it('a hipped semi: a party gable, a knee wall under the hip, drawn as a loft until the measurements are given', () => {
      const blank = room(semi(), { roomWalls: 'set-in' });
      expect(blank.of('knee')).toHaveLength(0);
      expect(roofBlankNotice('Roof 1', storeyOutline(blank.all(), 0, at)!, roofParameters(blank.store.getState().elementsById[blank.placed.anchorId])!))
        .toBe('Give Roof 1 a width and a max ceiling height.');
      const { of } = room(semi(), { roomWalls: 'set-in', roomWidth: 2.8, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      expect(of('knee')).toHaveLength(3);
      expect(of('gable').map((g) => g.type)).toEqual(['BuildingElementPartyWall']);
    });

    it('common walls need a knee wall height: until given, a hipped roof is a loft and the notice names it', () => {
      const blank = room(detached(), { maxCeilingHeight: 2.1 });
      expect(blank.of('knee')).toHaveLength(0);
      expect(blank.of('slope').every((m) => (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof)).toBe(true);
      expect(roofBlankNotice('Roof 1', storeyOutline(blank.all(), 0, at)!, roofParameters(blank.store.getState().elementsById[blank.placed.anchorId])!))
        .toBe('Give Roof 1 a knee wall height.');
      // Hipped all round, its knee walls are the room's only walls.
      const { of } = room(detached(), { maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      expect(of('knee').map((k) => k.type)).toEqual(Array(4).fill('BuildingElementOpaque'));
      expect(of('gable')).toHaveLength(0);
      // With no knee walls and no gable the room would have no walls at all.
      expect(fitRoofPart(storeyOutline(detached(), 0, at)!, { level: 0, at, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 0 }))
        .toEqual({ problem: 'A room under a hipped roof needs knee walls: give a knee wall height above 0.' });
    });

    it('a party and an external gable in one row are not Mixed', () => {
      const { members } = room(semi(), { edges: { East: 'gable' }, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      const gableRow = hemieBundleParts(members()).find((part) => part.label === '2 gables')!;
      expect(gableRow.mixed).toBe(false);
    });

    it('measurements that do not fit are a problem, and draw nothing', () => {
      const outline = storeyOutline(detached(), 0, at)!;
      // No knee wall, and the slope reaches the floor short of the storey walls: the void would be flat.
      const p: RoofParameters = { level: 0, at, edges: gables, use: 'room', roomWalls: 'set-in', roomWidth: 2.8, maxCeilingHeight: 2.1, kneeWallHeight: 0 };
      const short = { problem: 'The slope from these measurements meets the floor between the room and the storey walls: give a knee wall height of at least 0.3 m, or check the width.' };
      expect(fitRoofPart(outline, p)).toEqual(short);
      // A knee wall under 0.3 m would leave the void from the eaves to it near flat.
      expect(fitRoofPart(outline, { ...p, kneeWallHeight: 0.2 })).toEqual(short);
      expect('problem' in fitRoofPart(outline, { ...p, kneeWallHeight: 0.3 })).toBe(false);
      expect(fitRoofPart(outline, { ...p, kneeWallHeight: 2.5 })).toEqual({ problem: 'Make the max ceiling height more than the knee wall height.' });
    });
  });

  it('placing a roof selects it and leaves the active storey where the user was', () => {
    const store = createGeometryStore();
    store.getState().addElements([...semi(0), ...semi(1).map((e) => ({ ...e, name: `${e.name} F2` }) as Element)].map((e) => ({ ...e, id: undefined })) as never);
    store.getState().setCurrentFloorZ(1);
    const placed = drawRoofPart(store.getState(), { level: 1, at });
    if ('problem' in placed) throw new Error(placed.problem);
    const members = Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof').map((e) => e.id);
    // The roof sits on the storey above (z 2): selecting it the plain way makes that storey active.
    expect(store.getState().elementsById[placed.anchorId].coordinates[0].z).toBe(2);
    selectPlacedRoof(store, placed.anchorId);
    expect(store.getState().currentFloorZ).toBe(1);
    expect([...store.getState().selectedElementIds].sort()).toEqual([...members].sort());
  });

  describe('lowestStoreyPoint (where To add puts plant)', () => {
    const upper = semi(1);
    it('is on the lowest storey with walls, at the view centre when that is inside it', () => {
      expect(lowestStoreyPoint([...semi(0), ...upper], { x: 2, y: 2 })).toEqual({ x: 2, y: 2, z: 0 });
    });
    it('moves inside the outline when the view centre is outside the dwelling', () => {
      const p = lowestStoreyPoint(upper, { x: 30, y: -10 })!;
      expect(p.z).toBe(1);
      expect(p.x > 0 && p.x < 8 && p.y > 0 && p.y < 5).toBe(true);
    });
    it('skips a basement when a storey above ground has walls', () => {
      const basement = semi(-1).map((e) => ({ ...e, name: `${e.name} B` }) as Element);
      expect(lowestStoreyPoint([...basement, ...semi(0)], { x: 2, y: 2 })?.z).toBe(0);
      expect(lowestStoreyPoint(basement, { x: 2, y: 2 })?.z).toBe(-1);
    });
    it('has no point before any walls are drawn', () => {
      expect(lowestStoreyPoint([], { x: 0, y: 0 })).toBeNull();
    });
    it('is on the storey being viewed when it has walls, and on the lowest one when that storey is empty', () => {
      const p = lowestStoreyPoint([...semi(0), ...upper], { x: 30, y: -10 }, 1)!;
      expect(p.z).toBe(1);
      expect(p.x > 0 && p.x < 8 && p.y > 0 && p.y < 5).toBe(true);
      expect(lowestStoreyPoint([...semi(0), ...upper], { x: 2, y: 2 }, 2)).toEqual({ x: 2, y: 2, z: 0 });
    });
  });
});
