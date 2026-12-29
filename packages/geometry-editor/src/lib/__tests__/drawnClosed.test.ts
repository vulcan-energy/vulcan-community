// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// What the 3D view draws of a home is closed: each edge of its walls, roofs and ceilings meets another face
// (`openEdges`). A slot under the eaves, a missing slope or a roof that floats over its walls leaves an open edge.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { buildGeometry3DPrimitives } from '../geometry3dMapper';
import { drawHemieBundle, getHemieBundle } from '../hemieBundles';
import { drawRoofPart, fitRoofPart, partOutline, partRoofParameters, shapeEdges, type RoofParameters } from '../roofPart';
import { drawnFaces, openEdges } from './drawnGaps';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

type Store = ReturnType<typeof createGeometryStore>;
type Q = { along: number; out: number; arc?: true };
const els = (s: Store) => Object.values(s.getState().elementsById) as Element[];
const gaps = (s: Store) => openEdges(drawnFaces(s.getState()));
const corners = (points: Array<[number, number]>): Q[] => points.map(([along, out]) => ({ along, out }));
const load = (path: string) => {
  const s = createGeometryStore({ defaultDefaultsPath: null });
  s.getState().loadFromCSV(readFileSync(path, 'utf8'));
  return s;
};

const FOOTPRINTS: Record<string, Q[]> = {
  rectangle: corners([[3, 0], [3, 3], [7, 3], [7, 0]]),
  P: corners([[2, 0], [2, 2], [5, 2], [5, 3], [6, 4], [7, 4], [8, 3], [8, 0]]),
  L: corners([[2, 0], [2, 4], [5, 4], [5, 2], [8, 2], [8, 0]]),
  T: corners([[1, 0], [1, 2], [3.5, 2], [3.5, 4], [6.5, 4], [6.5, 2], [9, 2], [9, 0]]),
  'T on a narrow neck': corners([[4, 0], [4, 1.5], [3, 1.5], [3, 3.5], [7, 3.5], [7, 1.5], [6, 1.5], [6, 0]]),
  victorian: corners([[3, 0], [3, 2], [4, 3], [6, 3], [7, 2], [7, 0]]),
  bow: [{ along: 3.5, out: 0 }, ...Array.from({ length: 6 }, (_, i): Q => ({ along: 5 - 1.5 * Math.cos((i * Math.PI) / 5), out: 1.5 + 1.5 * Math.sin((i * Math.PI) / 5), arc: true })), { along: 6.5, out: 0 }],
};
const ROOFS = ['lean-to', 'hipped', 'gable', 'mono', 'flat'] as const;

/** A 10 × 8 m house, 5 m high, with a conservatory on its south wall, drawn and roofed as the tools do. */
function conservatory(footprint: Q[], roof: typeof ROOFS[number]): Store {
  const s = createGeometryStore({ defaultDefaultsPath: null });
  s.getState().addZone({ name: 'Zone 1', floorArea: 80, height: 5, volume: 400 });
  const zoneId = s.getState().zones[0]!.id;
  const ring: Array<[number, number]> = [[0, 0], [10, 0], [10, 8], [0, 8]];
  const wall = (i: number) => {
    const [a, b] = [ring[i]!, ring[(i + 1) % 4]!];
    const width = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return { name: `Wall ${i}`, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }], width, height: 5, area: width * 5, pitch: 90, orientation360: [180, 90, 0, 270][i], base_height: 0 };
  };
  s.getState().addElements([0, 1, 2, 3].map(wall).concat({
    name: 'Flat roof', type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: ring.map(([x, y]) => ({ x, y, z: 1 })), width: 10, height: 8, area: 80, pitch: 0, orientation360: 0, base_height: 5,
  }) as never);
  const host = els(s).find((e) => e.name === 'Wall 0') as BuildingElementOpaque;
  const placed = drawHemieBundle(s.getState(), 'conservatory', host, { footprint, conservatoryType: 'non-separated', wallHeight: 2.3, dwarfWallHeight: 0.6, roofGlazingFraction: 0.9 });
  if ('problem' in placed) throw new Error(placed.problem);
  const id = getHemieBundle(s.getState().elementsById[placed.anchorId])!.bundle_id;
  // The roof Add roof gives: a lean-to with gable ends.
  const added = { ...partRoofParameters(els(s), id)!, pitchChoice: 20 };
  const outline = partOutline(els(s), id)!;
  const hipped: RoofParameters = { ...added, edges: undefined };
  const fit = fitRoofPart(outline, hipped);
  const parameters: RoofParameters = roof === 'lean-to' ? added : roof === 'hipped' ? hipped : roof === 'flat' ? { ...added, flat: true }
    : { ...hipped, edges: shapeEdges(outline, 'problem' in fit ? null : fit, roof) };
  const drawn = drawRoofPart(s.getState(), parameters);
  if ('problem' in drawn) throw new Error(drawn.problem);
  return s;
}

describe('a conservatory the tools draw is glass and closed at the house', () => {
  it.each(Object.entries(FOOTPRINTS))('%s, under each roof', (_, footprint) => {
    for (const roof of ROOFS) {
      const s = conservatory(footprint, roof);
      expect([roof, gaps(s)]).toEqual([roof, []]);
      const windowIn = new Set(els(s).filter((e) => e.type === 'BuildingElementTransparent').map((e) => e.parent_element));
      // Each wall and each slope holds its glazing (a wall above a lower slope has none).
      const bare = els(s).filter((e) => {
        const role = getHemieBundle(e)?.role;
        return e.type === 'BuildingElementOpaque' && role !== undefined && !role.startsWith('cheek:') && !windowIn.has(e.name);
      });
      expect([roof, bare.map((e) => e.name)]).toEqual([roof, []]);
      if (roof === 'flat') {
        const { elementsById, globalOrientationOffset } = s.getState();
        const drawn = buildGeometry3DPrimitives({ elementsById, elementIds: Object.keys(elementsById), floors: s.getState().floorsForZones(), currentFloorZ: 1, globalOrientationOffset });
        const slab = drawn.find((p) => p.kind === 'polygon-prism' && getHemieBundle(elementsById[p.elementId])?.kind === 'roof');
        const glass = drawn.find((p) => p.kind === 'planar-face' && p.isOpening && getHemieBundle(elementsById[p.elementId])?.kind === 'roof');
        if (slab?.kind !== 'polygon-prism' || glass?.kind !== 'planar-face') throw new Error('no flat roof with glass');
        // The slab does not hide the glass.
        expect(Math.min(...glass.points.map((p) => p[1]))).toBeGreaterThan(slab.baseElevationM + slab.heightM);
      }
    }
  });
});

describe('a conservatory saved before its roof was a roof part', () => {
  const dir = join(import.meta.dirname, '../../geometry/__fixtures__/conservatory_footprints');
  it.each(readdirSync(dir))('%s: its roof glazing lies on its roof, and does not stand upright', (file) => {
    const s = load(join(dir, file));
    const { elementsById, globalOrientationOffset } = s.getState();
    const glazing = els(s).find((e) => e.name === 'Conservatory 1 roof glazing') as Element & { height: number; base_height: number };
    const [drawn, ...more] = buildGeometry3DPrimitives({ elementsById, elementIds: [glazing.id], floors: s.getState().floorsForZones(), currentFloorZ: 1, globalOrientationOffset });
    expect(more).toEqual([]);
    if (drawn?.kind !== 'planar-face') throw new Error(`drawn as ${drawn?.kind}`);
    const levels = drawn.points.map((p) => p[1]);
    expect(Math.max(...levels) - Math.min(...levels)).toBeCloseTo(glazing.height * Math.sin((20 * Math.PI) / 180), 2);
    // Its roof's pitch is 20°. Its foot is the base HEM takes, 2 cm clear of the roof.
    expect(Math.min(...levels)).toBeCloseTo(glazing.base_height + 0.02, 2);
  });
});

describe('glass in a flat roof lies on the roof', () => {
  // A flat roof 2.1 m up over a 4 × 3 m conservatory south of the house; its slab is drawn 0.08 m thick.
  const roof = { name: 'Flat roof', type: 'BuildingElementOpaque', parent_element: null, coordinates: [[3, -3], [7, -3], [7, 0], [3, 0]].map(([x, y]) => ({ x, y, z: 1 })), width: 4, height: 3, area: 12, pitch: 0, orientation360: 180, base_height: 2.1 };
  const line = (from: [number, number], to: [number, number]) => [from, to].map(([x, y]) => ({ x, y, z: 1 }));
  // Each line, and the y its far edge reaches: the side of the line where the roof is, whichever way it is drawn.
  it.each<[string, Array<{ x: number; y: number; z: number }>, number[]]>([
    ['its foot edge along the front', line([3.2, -3], [6.8, -3]), [-3, -0.45]],
    ['the same, drawn the other way', line([6.8, -3], [3.2, -3]), [-3, -0.45]],
    ['its foot edge along the house', line([3.2, 0], [6.8, 0]), [-2.55, 0]],
    ['a polygon', [[3.2, -2.8], [6.8, -2.8], [6.8, -0.25], [3.2, -0.25]].map(([x, y]) => ({ x: x!, y: y!, z: 1 })), [-2.8, -0.25]],
  ])('%s', (_, coordinates, [south, north]) => {
    const s = createGeometryStore({ defaultDefaultsPath: null });
    s.getState().addZone({ name: 'Zone 1', floorArea: 12, height: 2.1, volume: 25.2 });
    const zoneId = s.getState().zones[0]!.id;
    s.getState().addElements([{ ...roof, zoneId }, { name: 'Glass', type: 'BuildingElementTransparent', zoneId, parent_element: 'Flat roof', coordinates, width: 3.6, height: 2.55, area: 9.18, pitch: 0, orientation360: 180, base_height: 2.1 }] as never);
    const { elementsById, globalOrientationOffset } = s.getState();
    const drawn = buildGeometry3DPrimitives({ elementsById, elementIds: Object.keys(elementsById), floors: s.getState().floorsForZones(), currentFloorZ: 1, globalOrientationOffset });
    const slab = drawn.find((p) => p.kind === 'polygon-prism' && elementsById[p.elementId]!.name === 'Flat roof');
    const glass = drawn.filter((p) => elementsById[p.elementId]!.name === 'Glass');
    if (slab?.kind !== 'polygon-prism' || glass.length !== 1) throw new Error('no flat roof with one pane');
    const pane = glass[0]!;
    if (pane.kind !== 'planar-face' && pane.kind !== 'polygon-prism') throw new Error(`drawn as ${pane.kind}`);
    const top = pane.kind === 'planar-face' ? pane.points.map((q) => q[1]) : [pane.baseElevationM + pane.heightM];
    const ys = pane.kind === 'planar-face' ? pane.points.map((q) => q[2]) : pane.points.map((q) => q[1]);
    // It lies just over the slab, not up to 2.55 m above it.
    for (const z of top) {
      expect(z).toBeGreaterThan(slab.baseElevationM + slab.heightM);
      expect(z).toBeLessThan(slab.baseElevationM + slab.heightM + 0.05);
    }
    expect([Math.min(...ys), Math.max(...ys)].map((y) => Math.round(y * 100) / 100)).toEqual([south, north]);
  });
});

describe('the picture closes the floor zone beside a room in the roof, and no other gap', () => {
  const RING: Array<[number, number]> = [[0, 0], [8, 0], [8, 5], [0, 5]];
  const SIDES = ['Front', 'East', 'Rear', 'West'];
  /** An 8 × 5 m bungalow, its walls 2.5 m high, under a fitted roof. */
  const bungalow = (roof: Partial<RoofParameters>): Store => {
    const s = createGeometryStore({ defaultDefaultsPath: null });
    s.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
    const zoneId = s.getState().zones[0]!.id;
    s.getState().addElements(RING.map(([x, y], i) => {
      const [bx, by] = RING[(i + 1) % 4]!;
      const width = Math.hypot(bx - x, by - y);
      return { name: SIDES[i]!, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ x, y, z: 0 }, { x: bx, y: by, z: 0 }], width, height: 2.5, area: width * 2.5, pitch: 90, orientation360: [180, 90, 0, 270][i], base_height: 0 };
    }) as never);
    const placed = drawRoofPart(s.getState(), { level: 0, at: { x: 4, y: 2.5 }, ...roof } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    return s;
  };
  const front = (s: Store) => els(s).find((e) => e.name === 'Front') as BuildingElementOpaque;
  /** The front wall 0.2 m lower, its roof where it was: less than the 0.25 m floor zone. */
  const lowered = (s: Store): string[] => {
    const wall = front(s);
    const face = wall.extra_json?.geometry_face as { top_profile: Array<{ t: number; h: number }> } | undefined;
    s.setState((state) => ({ elementsById: { ...state.elementsById, [wall.id]: { ...wall, height: wall.height - 0.2,
      ...(face ? { extra_json: { ...wall.extra_json, geometry_face: { ...face, top_profile: face.top_profile.map((q) => ({ ...q, h: q.h - 0.2 })) } } } : {}) } as Element } }));
    return gaps(s);
  };
  const room = { use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1.1 } as const;

  it('a loft with no room: closed, and a wall that stops 0.2 m short shows its gap', () => {
    const s = bungalow({ use: 'loft' });
    expect(gaps(s)).toEqual([]);
    expect(lowered(s)).toContain('Front: 8.0 m open, from (8.00, 0.00) 2.30 m to (0.00, 0.00) 2.30 m');
  });

  it('a room 4 m long, over half of the front wall and none of the ends: closed beside it, and a wall that stops short of the ceiling shows its gap', () => {
    const s = bungalow({ ...room, roomLength: 4 });
    expect(gaps(s)).toEqual([]);
    expect(lowered(s)).not.toEqual([]);
  });

  it('a room of another roof at the same level closes nothing beside this one', () => {
    const s = bungalow({ ...room, roomLength: 4 });
    s.setState((state) => ({ elementsById: Object.fromEntries(Object.entries(state.elementsById).map(([id, e]) => {
      const tag = getHemieBundle(e);
      return [id, tag && /^(knee|gable):/.test(tag.role) ? { ...e, extra_json: { ...e.extra_json, hemie_bundle: { ...tag, bundle_id: 'another roof' } } } as Element : e];
    })) }));
    expect(gaps(s)).not.toEqual([]);
  });

  it('a room over the whole storey: its walls carry the floor zone, so one that stops short shows its gap', () => {
    const s = bungalow({ ...room, edges: { East: 'gable', West: 'gable' } });
    expect(gaps(s)).toEqual([]);
    expect(front(s).height).toBe(2.75);
    expect(lowered(s)).not.toEqual([]);
  });
});

/**
 * The fixture homes whose drawing is open, by the reason, with the count of their open edges. In each the file draws the
 * gap: the picture shows it. A file in none of these is closed.
 */
const OPEN_AS_DRAWN: Record<string, Record<string, number>> = {
  'the file draws no roof over the upper storey, or none over a flat that has a home over it': {
    'rooms_per_part/extension_room': 4, 'rooms_per_part/lean_to_hip_ends': 4, 'rooms_per_part/lean_to_hip_ends_meeting': 4, 'floor_over/ground_floor_flat': 6,
  },
  'the upper walls stand 80 mm inside the lower ones, with no roof on that ledge, and none over a flat that has a home over it': {
    'floor_over/upper_walls_set_in_80_mm': 12,
  },
  'no roof over the upper storey, and the lean-to runs past the house or its steps, so its high side meets no wall there': {
    'rooms_per_part/lean_to_around_the_corner': 9, 'rooms_per_part/lean_to_past_the_house': 7, 'rooms_per_part/lean_to_stepped_eaves': 8, 'rooms_per_part/lean_to_stepped_eaves_loft': 9,
    'rooms_per_part/lean_to_step_200_mm': 12, 'rooms_per_part/lean_to_step_500_mm': 12, 'rooms_per_part/lean_to_two_steps_at_229_degrees': 12,
    'rooms_per_part/lean_to_length_past_the_step': 11, 'rooms_per_part/lean_to_length_short_of_the_step': 13,
  },
  'the house wall the lean-to meets steps back or is skewed, so its high side stands off the wall': {
    'rooms_per_part/lean_to_recess_in_the_house': 13, 'rooms_per_part/lean_to_three_depths': 7, 'rooms_per_part/lean_to_short_eaves_step': 6,
    'rooms_per_part/lean_to_skewed_high_side': 4, 'rooms_per_part/lean_to_two_piece_end': 4,
  },
  'the lean-to or extension roof was typed higher or lower than the walls it meets': {
    'rooms_per_part/lean_to_against_a_gable': 7, 'rooms_per_part/lean_to_flat_ceiling': 3, 'rooms_per_part/lower_slope_beside_room': 8,
    'floor_over/bungalow_rir_extension': 4, 'floor_over/bungalow_rir_extension_basement': 4, 'floor_over/bungalow_rir_extension_inset': 4,
    'floor_over/bungalow_rir_extension_short_floor': 4, 'floor_over/bungalow_rir_extension_strip_tie': 4,
  },
  "the conservatory's or bay's roof meets the house over the top of its wall, in front of the house's own roof": {
    'conservatory_footprints/bow': 3, 'conservatory_footprints/l_shape': 3, 'conservatory_footprints/p_shape': 3, 'conservatory_footprints/rectangle': 3, 'conservatory_footprints/t_shape': 3, 'conservatory_footprints/victorian': 3,
    'conservatory_roofs/bow_hipped': 2, 'conservatory_roofs/bow_lean_to': 2, 'conservatory_roofs/l_shape_hipped': 2, 'conservatory_roofs/l_shape_lean_to': 3, 'conservatory_roofs/p_shape_hipped': 2, 'conservatory_roofs/p_shape_lean_to': 3,
    'conservatory_roofs/rectangle_dual': 2, 'conservatory_roofs/rectangle_hipped': 2, 'conservatory_roofs/rectangle_lean_to': 3, 'conservatory_roofs/t_shape_hipped': 2, 'conservatory_roofs/t_shape_lean_to_step_walls': 3,
    'conservatory_roofs/victorian_hipped': 2, 'conservatory_roofs/victorian_lean_to': 4, 'bay_roofs/bungalow_mono_cold_loft': 2,
  },
  'the same, and the file is from before the walls above a lower slope': { 'conservatory_roofs/t_shape_lean_to': 9 },
  "inside the roof: two lofts' floors, or two wings' slopes, stand at two levels where they meet": {
    'floor_over/bungalow_rir_wing': 8, 'floor_over/bungalow_rir_wing_floors': 8, 'floor_over/room_beside_a_hipped_wing': 5, 'floor_over/room_over_a_wing': 2,
  },
  'a room or a bay drawn by hand, its walls not cut to its slopes': {
    'floor_over/full_height_room_on_part_of_a_storey': 14, 'floor_over/set_in_room_eaves_strip_lean_to': 12,
  },
  "an upper storey's wall stands on a lower part's roof, and the floor zone between them is not drawn": { 'rooms_per_part/lean_to_set_in': 1, 'floor_over/two_storey_bay_raised_part': 4 },
  'a wall drawn a little off the line of the roof edge or gable it meets': { 'rooms_per_part/room_edge_beside': 4, 'rooms_per_part/room_skewed_party_end': 2 },
};

describe('the picture of each fixture home is closed, but where the file draws a gap', () => {
  const crate = join(import.meta.dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures');
  const own = join(import.meta.dirname, '../../geometry/__fixtures__');
  const files = [...['roofs', 'conservatory_footprints'].map((d) => [own, d]), ...['rooms_per_part', 'conservatory_roofs', 'bay_roofs', 'floor_over'].map((d) => [crate, d])]
    .flatMap(([root, d]) => readdirSync(join(root!, d!)).filter((f) => f.endsWith('.csv')).map((f) => [`${d}/${f.slice(0, -4)}`, join(root!, d!, f)] as const));
  const open = Object.assign({}, ...Object.values(OPEN_AS_DRAWN)) as Record<string, number>;
  it.each(files)('%s', (name, path) => {
    const found = gaps(load(path));
    expect(found, found.join('\n')).toHaveLength(open[name] ?? 0);
  });
  it('each home named as open is a fixture', () => {
    expect(Object.keys(open).filter((name) => !files.some(([file]) => file === name))).toEqual([]);
  });
});
