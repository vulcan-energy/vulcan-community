// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { deriveWallEdgeFromRoofs } from '../wallEdgeFromRoofs';
import { deriveRoofCutout, roofFootprintIssueMessage } from '../roofCutouts';
import { getElementEffectiveArea, getElementGrossArea } from '../elementArea';
import { proposeSlopedRoofEavesGableThermalBridges } from '../../geometry/thermalBridge/proposeSlopedRoofEavesGable';
import { proposeFlatRoofEdgeThermalBridges } from '../../geometry/thermalBridge/proposeFlatRoofEdge';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { fitWallEdgeToRoofs, wallShapeCommit, wallShapePatch } from '../wallShapePatch';
import { validateElementCore } from '../../geometry/validation/validateElement';
import { unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';

// Front roof of a house 8 m wide: eaves along y = 0 at 5 m, rising at 45° to the ridge at y = 3.
const roof = {
  id: 'roof',
  name: 'Front roof',
  type: 'BuildingElementOpaque',
  zoneId: 'z',
  pitch: 45,
  base_height: 5,
  coordinates: [[0, 0], [8, 0], [8, 3], [0, 3]].map(([x, y]) => ({ x, y, z: 0 })),
} as BuildingElementOpaque;

const wall = (name: string, a: [number, number], b: [number, number], top: number, onRoof = true, slope = roof): BuildingElementOpaque => {
  const plain = {
    id: name,
    name,
    type: 'BuildingElementOpaque',
    zoneId: 'z',
    pitch: 90,
    base_height: 5,
    height: top,
    coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
  } as BuildingElementOpaque;
  if (!onRoof) return plain;
  const topProfile = [{ t: 0, h: top }, { t: 1, h: top }];
  const bottom = deriveWallEdgeFromRoofs(plain, [slope], [], 0, 'bottom', topProfile)!.profile;
  return {
    ...plain,
    extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: topProfile, bottom_profile: bottom, bottom_mode: 'roof' } },
  };
};

// Flat roof of the extensions below, over their walls' 2.5 m tops (7.5 m).
const extensionRoof = {
  id: 'ext-roof',
  name: 'Extension roof',
  type: 'BuildingElementOpaque',
  zoneId: 'z',
  pitch: 0,
  base_height: 7.5,
  height: 1,
  coordinates: [[2, -3], [5, -3], [5, 2.5], [2, 2.5]].map(([x, y]) => ({ x, y, z: 0 })),
} as BuildingElementOpaque;

const byId = (elements: Element[]) => Object.fromEntries(elements.map((e) => [e.id, e]));
const edges = (elements: Element[], role: string) => proposeSlopedRoofEavesGableThermalBridges(elements, [], 0)
  .filter((p) => p.openingId === 'roof' && p.edgeRole === role)
  .map((p) => [p.coordinates[0]!.x, p.coordinates[1]!.x].sort((m, n) => m - n))
  .sort((m, n) => m[0]! - n[0]!);

describe('part of a roof inside walls standing on it', () => {
  it('a box dormer to the ridge: roof area drops by the footprint on the slope, no ridge inside', () => {
    // Front wall 1 m up the slope; cheeks from it to the ridge. Footprint 3 m × 2 m in plan.
    const elements = [roof, wall('Dormer front', [2, 1], [5, 1], 4), wall('Cheek L', [2, 3], [2, 1], 4), wall('Cheek R', [5, 1], [5, 3], 4)];
    const covered = 6 / Math.cos(Math.PI / 4);
    expect(getElementEffectiveArea(roof, byId(elements), [], 0))
      .toBeCloseTo(getElementGrossArea(roof, 0) - covered, 1);
    expect(deriveRoofCutout(roof, elements, [], 0)!.coverNames).toEqual(['Cheek L', 'Cheek R', 'Dormer front']);
    expect(edges(elements, 'sloped_roof_ridge')).toEqual([[0, 2], [5, 8]]);
    expect(edges(elements, 'sloped_roof_eaves')).toEqual([[0, 8]]);
  });

  it('an extension running past the eaves into the roof: closed by its front wall, no eaves inside', () => {
    // Side walls stand on the floor past the eaves and on the roof inside it, ending where their
    // 2.5 m top meets the slope (y = 2.5) under the extension's flat roof, whose back edge closes
    // the footprint. The front wall at y = −3 stands on the floor.
    const elements = [
      roof,
      extensionRoof,
      wall('Side L', [2, 2.5], [2, -3], 2.5),
      wall('Side R', [5, -3], [5, 2.5], 2.5),
      wall('Extension front', [2, -3], [5, -3], 2.5, false),
    ];
    const cutout = deriveRoofCutout(roof, elements, [], 0)!;
    expect(cutout.issues).toEqual([]);
    expect(cutout.planArea).toBeCloseTo(3 * 2.5, 2);
    expect(edges(elements, 'sloped_roof_eaves')).toEqual([[0, 2], [5, 8]]);
  });

  it('names an open footprint: where the gap is and what to do', () => {
    // Cheeks without a front wall: their front ends stand full height on the slope.
    const elements = [roof, wall('Loft wall', [2, 1], [2, 3], 4), wall('Loft wall 1', [5, 1], [5, 3], 4)];
    const cutout = deriveRoofCutout(roof, elements, [], 0)!;
    expect(cutout.coverNames).toEqual([]);
    // Nothing is cut out, so the run would take the whole roof: the roof and each wall stop it.
    expect(getElementEffectiveArea(roof, byId(elements), [], 0)).toBe(getElementGrossArea(roof, 0));
    for (const element of [roof, elements[1]!]) {
      expect(validateElementCore(element, { schemaPort: unavailableGeometrySchemaPort, elementsById: byId(elements) }).issues
        .some((issue) => issue.message.includes('do not close a footprint'))).toBe(true);
    }
    expect(cutout.issues.map((issue) => roofFootprintIssueMessage(roof.name, issue))).toEqual([
      'Walls standing on "Front roof" ("Loft wall", "Loft wall 1") do not close a footprint: the gap is between '
      + '"Loft wall" at (2.00, 1.00) and "Loft wall 1" at (5.00, 1.00). Add a wall there.',
    ]);
  });

  it('closes along the roof outline, round the corner the walls enclose, not straight across', () => {
    // A corner dormer: front wall from the verge (x = 0) and a cheek to the ridge. The ends stop
    // on two roof edges; the footprint runs round the corner at (0, 3): 3 m × 2 m in plan.
    const elements = [roof, wall('Corner front', [0, 1], [3, 1], 4), wall('Corner cheek', [3, 1], [3, 3], 4)];
    const cutout = deriveRoofCutout(roof, elements, [], 0)!;
    expect(cutout.issues).toEqual([]);
    expect(cutout.planArea).toBeCloseTo(6, 2);
  });

  it('joins open ends through any number of walls of the zone standing on the floor', () => {
    // Side R starts 2 m behind the front: front wall and a short side wall on the floor join it.
    const elements = [
      roof,
      extensionRoof,
      wall('Side L', [2, 2.5], [2, -3], 2.5),
      wall('Side R', [5, -1], [5, 2.5], 2.5),
      wall('Extension front', [2, -3], [5, -3], 2.5, false),
      wall('Extension side', [5, -3], [5, -1], 2.5, false),
    ];
    const cutout = deriveRoofCutout(roof, elements, [], 0)!;
    expect(cutout.issues).toEqual([]);
    expect(cutout.planArea).toBeCloseTo(3 * 2.5, 2);
  });

  it('cuts the majority side but names a wall that faces into its footprint', () => {
    const elements = [roof, wall('Dormer front', [2, 1], [5, 1], 4), wall('Cheek L', [2, 1], [2, 3], 4), wall('Cheek R', [5, 1], [5, 3], 4)];
    const cutout = deriveRoofCutout(roof, elements, [], 0)!;
    expect(cutout.planArea).toBeCloseTo(6, 2);
    expect(cutout.issues.map((issue) => roofFootprintIssueMessage(roof.name, issue))).toEqual([
      '"Cheek L" faces into the space it encloses on "Front roof". Flip the wall so it faces outward.',
    ]);
  });

  it('closes a gable dormer along the valleys of its roof, not straight across', () => {
    // Cheeks with a 2.5 m top meet the slope at y = 2.5; the dormer's two 11.3° roof planes rise
    // from them to a ridge at x = 3.5 that meets the slope at y = 2.8. Footprint: 3 × 1.5 m plus
    // the valley triangle 3 × 0.3 / 2.
    const pitch = (Math.atan(0.2) * 180) / Math.PI;
    const plane = (id: string, pts: Array<[number, number]>) => ({
      id, name: id, type: 'BuildingElementOpaque', zoneId: 'z', pitch, base_height: 7.5,
      coordinates: pts.map(([x, y]) => ({ x, y, z: 0 })),
    }) as BuildingElementOpaque;
    const elements = [
      roof,
      plane('Dormer roof L', [[2, 1], [2, 2.5], [3.5, 2.8], [3.5, 1]]),
      plane('Dormer roof R', [[5, 2.5], [5, 1], [3.5, 1], [3.5, 2.8]]),
      wall('Dormer front', [2, 1], [5, 1], 2.5),
      wall('Cheek L', [2, 2.5], [2, 1], 2.5),
      wall('Cheek R', [5, 1], [5, 2.5], 2.5),
    ];
    const cutout = deriveRoofCutout(roof, elements, [], 0)!;
    expect(cutout.issues).toEqual([]);
    expect(cutout.planArea).toBeCloseTo(4.5 + 0.45, 2);
    expect(getElementGrossArea(roof, 0) - getElementEffectiveArea(roof, byId(elements), [], 0))
      .toBeCloseTo(4.95 / Math.cos(Math.PI / 4), 1);
  });

  it('closes under an overhanging dormer roof where it meets this roof, not round its eaves', () => {
    // The gable dormer above with its roof 0.3 m past the cheeks and the front wall. Past the
    // cheeks each plane drops 0.06 m, so it meets the slope at y = 2.44. Footprint unchanged.
    const pitch = (Math.atan(0.2) * 180) / Math.PI;
    const plane = (id: string, pts: Array<[number, number]>, base = 7.5) => ({
      id, name: id, type: 'BuildingElementOpaque', zoneId: 'z', pitch, base_height: base,
      coordinates: pts.map(([x, y]) => ({ x, y, z: 0 })),
    }) as BuildingElementOpaque;
    const walls = [wall('Dormer front', [2, 1], [5, 1], 2.5), wall('Cheek L', [2, 2.5], [2, 1], 2.5), wall('Cheek R', [5, 1], [5, 2.5], 2.5)];
    const gable = deriveRoofCutout(roof, [
      roof,
      plane('Dormer roof L', [[1.7, 0.7], [1.7, 2.44], [3.5, 2.8], [3.5, 0.7]], 7.44),
      plane('Dormer roof R', [[5.3, 2.44], [5.3, 0.7], [3.5, 0.7], [3.5, 2.8]], 7.44),
      ...walls,
    ], [], 0)!;
    expect(gable.issues).toEqual([]);
    expect(gable.planArea).toBeCloseTo(4.5 + 0.45, 2);
    // A flat-roofed dormer: its deck at the cheek tops meets the slope along y = 2.5, whether the
    // deck is drawn to there or on into the slope, and however far its eaves overhang.
    const deck = (pts: Array<[number, number]>) => ({ ...plane('Dormer deck', pts), pitch: 0, name: 'Dormer roof' });
    for (const outline of [
      [[1.7, 0.7], [5.3, 0.7], [5.3, 2.5], [1.7, 2.5]],
      [[1, 0], [6, 0], [6, 2.5], [1, 2.5]],
      [[1.7, 0.7], [5.3, 0.7], [5.3, 3], [1.7, 3]],
    ] as Array<Array<[number, number]>>) {
      const flat = deriveRoofCutout(roof, [roof, deck(outline), ...walls], [], 0)!;
      expect(flat.issues).toEqual([]);
      expect(flat.planArea).toBeCloseTo(4.5, 2);
    }
  });

  it('names three walls meeting at one point instead of choosing between them', () => {
    const elements = [
      roof,
      wall('Dormer front', [2, 1], [5, 1], 4),
      wall('Cheek L', [2, 1], [2, 3], 4),
      wall('Cheek R', [5, 1], [5, 3], 4),
      wall('Partition', [2, 1], [3.5, 2], 4),
    ];
    const cutout = deriveRoofCutout(roof, elements, [], 0)!;
    expect(cutout.coverNames).toEqual([]);
    expect(cutout.issues.map((issue) => roofFootprintIssueMessage(roof.name, issue))).toEqual([
      'Walls standing on "Front roof" ("Cheek L", "Dormer front", "Partition") meet at (2.00, 1.00), so the footprint is not clear. '
      + 'Make only two walls meet at each point.',
    ]);
  });
});

// Dormers on the front slope: the slope's height is y over its eaves, so walls and roofs `h` above the eaves meet it at y = h.
// A dormer from x0 to x1 and y0 to y1 with a flat roof covers (x1 - x0) x (y1 - y0) of the slope's plan.
describe('a slope loses the plan under a dormer, up to its roof and no further', () => {
  type P = [number, number];
  const plane = (id: string, pts: P[], pitch = 0, base = 5): BuildingElementOpaque =>
    ({ ...roof, id, name: `${id} roof`, pitch, base_height: base, coordinates: pts.map(([x, y]) => ({ x, y, z: 0 })) }) as BuildingElementOpaque;
  const deck = (x0: number, x1: number, y0: number, y1: number, h = y1, id = 'Dormer') => plane(id, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], 0, 5 + h);
  const cheeks = (x0: number, x1: number, y0: number, y1: number, id = '') => [wall(`Cheek W${id}`, [x0, y1], [x0, y0], y1), wall(`Cheek E${id}`, [x1, y0], [x1, y1], y1)];
  const walls = (x0: number, x1: number, y0: number, y1: number, id = '') => [wall(`Front${id}`, [x0, y0], [x1, y0], y1, y0 > 0), ...cheeks(x0, x1, y0, y1, id)];
  const dormer = (x0: number, x1: number, y0: number, y1: number, id = '') => [...walls(x0, x1, y0, y1, id), deck(x0, x1, y0, y1, y1, `Dormer${id}`)];
  /** Two roof planes that rise `rise` from the cheeks to a ridge in the middle, which runs back to the slope at y1 + rise. */
  const gabled = (x0: number, x1: number, y0: number, y1: number, rise: number) => {
    const mid = (x0 + x1) / 2;
    const pitch = (Math.atan(rise / (mid - x0)) * 180) / Math.PI;
    return [...walls(x0, x1, y0, y1), plane('Dormer W', [[x0, y1], [x0, y0], [mid, y0], [mid, y1 + rise]], pitch, 5 + y1), plane('Dormer E', [[x1, y0], [x1, y1], [mid, y1 + rise], [mid, y0]], pitch, 5 + y1)];
  };
  // Walls that rise past the slopes at both ends of a house 6 m deep, and its back wall.
  const party = [wall('Party W', [0, 6], [0, 0], 4, false), wall('Party E', [8, 0], [8, 6], 4, false), wall('Back', [8, 6], [0, 6], 1, false)];
  const rear = plane('Rear', [[8, 6], [0, 6], [0, 3], [8, 3]], 45);
  const hips = [plane('Hip W', [[0, 6], [0, 0], [3, 3]], 45), plane('Hip E', [[8, 0], [8, 6], [5, 3]], 45)];
  const hipped = { ...roof, coordinates: [[0, 0], [8, 0], [5, 3], [3, 3]].map(([x, y]) => ({ x: x!, y: y!, z: 0 })) } as BuildingElementOpaque;
  const turned = (elements: Element[], degrees: number) => {
    const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
    const cm = (v: number) => Math.round(v * 100) / 100;
    return elements.map((e) => ({ ...e, coordinates: e.coordinates.map(({ x, y, z }) => ({ x: cm(x * cos - y * sin), y: cm(x * sin + y * cos), z })) }) as Element);
  };
  // Half a revolution about the middle of the house: a dormer on the front slope goes to the rear one.
  const toRear = (elements: Element[]) => elements.map((e) => ({ ...e, id: `${e.id} rear`, name: `Rear ${e.name}`, coordinates: e.coordinates.map(({ x, y, z }) => ({ x: 8 - x, y: 6 - y, z })) }) as Element);
  const cut = (elements: Element[], id = 'roof') => deriveRoofCutout(elements.find((e) => e.id === id)!, elements, [], 0);

  it.each<[string, Element[], number]>([
    ['both cheeks inside', [roof, ...dormer(2, 5, 0.4, 2.3)], 3 * 1.9],
    ['gable to gable', [roof, rear, ...dormer(0, 8, 0.4, 2.3)], 8 * 1.9],
    ['party wall to party wall', [roof, rear, ...party, ...dormer(0, 8, 0.4, 2.3)], 8 * 1.9],
    ['party wall to party wall, at the eaves', [roof, rear, ...party, ...dormer(0, 8, 0, 2.3)], 8 * 2.3],
    ['party wall to party wall, with no cheeks drawn', [roof, rear, ...party, wall('Front', [0, 0.4], [8, 0.4], 2.3), deck(0, 8, 0.4, 2.3)], 8 * 1.9],
    ['one cheek on a gable', [roof, rear, ...dormer(0, 5, 0.4, 2.3)], 5 * 1.9],
    ['one cheek on a party wall', [roof, rear, ...party, ...dormer(3, 8, 0.4, 2.3)], 5 * 1.9],
    ['to the ridge', [roof, rear, ...dormer(2, 5, 0.4, 3)], 3 * 2.6],
    ['to the ridge, gable to gable', [roof, rear, ...party, ...dormer(0, 8, 0.4, 3)], 8 * 2.6],
    ['two on one slope', [roof, ...dormer(1, 3, 0.4, 2.3, ' 1'), ...dormer(5, 7, 0.6, 2, ' 2')], 2 * 1.9 + 2 * 1.4],
    ['two on one slope, each at a party wall', [roof, rear, ...party, ...dormer(0, 3, 0.4, 2.3, ' 1'), ...dormer(5, 8, 0.4, 2.3, ' 2')], 2 * 3 * 1.9],
    // Up to the cheeks' back ends, and the triangle between the valleys: width x rise / 2.
    ['pitched, both cheeks inside', [roof, ...gabled(2, 5, 0.4, 1.5, 1)], 3 * 1.1 + 3 / 2],
    ['pitched, gable to gable', [roof, rear, ...party, ...gabled(0, 8, 0.4, 1.2, 1.6)], 8 * 0.8 + (8 * 1.6) / 2],
    ['pitched, one cheek on a gable', [roof, rear, ...gabled(0, 5, 0.4, 1.2, 1.6)], 5 * 0.8 + (5 * 1.6) / 2],
    // On the hipped slope a plan line at y goes from x = y to 8 - y: 6 m at the front, 3.4 m at the back.
    ['a box across a hipped roof', [hipped, ...hips, wall('Front', [1, 1], [7, 1], 2.3), deck(1, 7, 1, 2.3)], ((6 + 3.4) / 2) * 1.3],
    // Its height is its own: the storey that it is drawn on does not move it.
    ['drawn on another storey', [roof, rear, ...dormer(0, 8, 0.4, 2.3).map((e) => ({ ...e, coordinates: e.coordinates.map((c) => ({ ...c, z: 1 })) }) as Element)], 8 * 1.9],
  ])('%s', (_name, elements, area) => {
    for (const degrees of [0, 17, 197]) {
      const { planArea, issues } = cut(turned(elements, degrees))!;
      expect(issues).toEqual([]);
      // Corners rounded to the centimetre move an edge of 8 m by 5 mm.
      expect(Math.abs(planArea - area)).toBeLessThan(degrees === 0 ? 0.005 : 0.05);
    }
  });

  // A room 3.2 m high: its top is over the ridge, so only its walls say where it ends.
  const room = [wall('Room front', [2, 1], [5, 1], 3.2), wall('Room W', [2, 3], [2, 1], 3.2), wall('Room E', [5, 1], [5, 3], 3.2)];
  const corner = [wall('Room front', [0, 1], [3, 1], 3.2), wall('Room E', [3, 1], [3, 3], 3.2)];
  const wide = [wall('Side W', [0, 2.5], [0, -3], 2.5), wall('Side E', [8, -3], [8, 2.5], 2.5), wall('Front', [0, -3], [8, -3], 2.5, false)];
  const tall = [wall('Side W', [0, 3], [0, -3], 3.2), wall('Side E', [8, -3], [8, 3], 3.2), wall('Front', [0, -3], [8, -3], 3.2, false)];
  const valley = { ...roof, coordinates: [[0, 0], [5, 0], [8, 3], [0, 3]].map(([x, y]) => ({ x: x!, y: y!, z: 0 })) } as BuildingElementOpaque;
  const shallow = { ...roof, pitch: (Math.atan(0.5) * 180) / Math.PI };
  const next = plane('Next', [[5, 0], [5, -3], [8, -3], [8, 3]], 45);
  it.each<[string, Element[], number]>([
    // The deck is over the whole slope, then over it up to y = 2.5, wherever it stops past that.
    ['an extension across the house, its flat roof over the ridge', [roof, rear, ...tall, deck(0, 8, -3, 6, 3.2)], 8 * 3],
    ['an extension across the house, its flat roof drawn on into the slope', [roof, rear, ...wide, deck(0, 8, -3, 2.8, 2.5)], 8 * 2.5],
    ['a room with no roof drawn', [roof, rear, ...room], 3 * 2],
    ['a room with no roof drawn, a wing roof at its cheek', [roof, rear, ...room, deck(5, 8, -3, 3, 3.5, 'Wing')], 3 * 2],
    ['a room with no roof drawn, the next slope at its cheek', [roof, rear, plane('Next', [[5, 0], [8, 0], [8, 3], [5, 3]], 45), ...room], 3 * 2],
    ['a room with no roof drawn, a back wall on the ridge', [roof, rear, ...room, wall('Room back', [5, 3], [2, 3], 3.2, false)], 3 * 2],
    ['a room with a roof over its front only', [roof, rear, ...room, deck(2, 5, 1, 2, 3.2)], 3 * 2],
    ['a room in the corner with no roof drawn, a wing roof at its cheek', [roof, rear, ...corner, deck(3, 8, -3, 3, 3.5, 'Wing')], 3 * 2],
    ['a room in the corner with a roof over its front only', [roof, rear, ...corner, deck(0, 3, 1, 2, 3.2)], 3 * 2],
    // The slope ends at a valley from (5, 0) to (8, 3): 6 m wide at y = 1 and 8 m at y = 3.
    ['a room at a valley, its roof short of the ridge', [valley, next, wall('Room front', [0, 1], [6, 1], 3.2), deck(0, 8, 1, 2.7, 3.2)], ((6 + 8) / 2) * 2],
    ['a room at a valley, a roof over its front only', [valley, next, wall('Room front', [0, 1], [6, 1], 3.2), deck(0, 8, 1, 2, 3.2)], ((6 + 8) / 2) * 2],
    // A wing whose roof meets this slope at the ridge is beside the room, not over it.
    ...[3, 3.1, 3.5].map((h): [string, Element[], number] => [`a room in the corner, its roof short of the ridge, a wing roof at ${h} m at its cheek`,
      [roof, rear, wall('Room front', [0, 1], [5, 1], 3.2), wall('Room E', [5, 1], [5, 3], 3.2), deck(0, 5, 1, 2.7, 3.2), deck(5, 8, -3, 3, h, 'Wing')], 5 * 2]),
    // The wing's roof is at the cheek's top too, but the line between the cheeks' ends is under the dormer's own roof.
    ['a dormer inside the slope, its roof 8 cm short, a wing roof at its cheek', [roof, rear, ...walls(2, 5, 0.4, 2.3), deck(2, 5, 0.4, 2.22, 2.3), deck(5, 8, -3, 3, 2.35, 'Wing')], 3 * 1.9],
    // The slope rises 0.5 m in 1 m to 1.5 m. Run on, the dormer's roof meets it at the ridge, not where its drawn edge stops 14 cm before.
    ['a dormer to the ridge in the corner of a shallow slope, its roof 14 cm short', [shallow, wall('Front', [0, 0.4], [5, 0.4], 1.5, true, shallow), wall('Cheek E', [5, 0.4], [5, 3], 1.5, true, shallow), deck(0, 5, 0.4, 2.86, 1.5)], 5 * 2.6],
  ])('the whole of what the walls enclose: %s', (_name, elements, area) => {
    for (const degrees of [0, 17]) {
      const { planArea, issues } = cut(turned(elements, degrees))!;
      // The wing's roof has no walls on the slope: the slope says so.
      expect(issues.map(({ kind }) => kind)).toEqual(elements.some((e) => e.id === 'Wing') ? ['uncut'] : []);
      expect(Math.abs(planArea - area)).toBeLessThan(degrees === 0 ? 0.005 : 0.05);
    }
  });

  it('one on each side: each slope loses its own', () => {
    const front = dormer(0, 8, 0.4, 2.3);
    const elements = [roof, rear, ...party, ...front, ...toRear(dormer(2, 5, 1, 2))];
    expect(cut(elements)!.planArea).toBeCloseTo(8 * 1.9, 2);
    expect(cut(elements, 'Rear')!.planArea).toBeCloseTo(3 * 1, 2);
  });

  it.each<[string, Element[]]>([
    ['cheeks inside the gables', [...walls(0.05, 7.95, 0.4, 2.3), deck(0, 8, 0.4, 2.3)]],
    ['cheeks past the gables', [...walls(-0.05, 8.05, 0.4, 2.3), deck(0, 8, 0.4, 2.3)]],
    ['its roof short of the slope', [...walls(0, 8, 0.4, 2.3), deck(0, 8, 0.4, 2.25, 2.3)]],
    ['its roof into the slope', [...walls(0, 8, 0.4, 2.3), deck(0, 8, 0.4, 2.35, 2.3)]],
    ['its roof short on each side', [...walls(0, 8, 0.4, 2.3), deck(0.05, 7.95, 0.45, 2.25, 2.3)]],
  ])('edges 5 cm off move the cut by no more than that: %s', (_name, drawn) => {
    for (const degrees of [0, 17]) {
      const { planArea, issues } = cut(turned([roof, rear, ...party, ...drawn], degrees))!;
      expect(issues).toEqual([]);
      // 5 cm along the outline of 8 x 1.9 m, and the rounding to the centimetre.
      expect(Math.abs(planArea - 8 * 1.9)).toBeLessThan(0.05 * 2 * (8 + 1.9) + 0.05);
    }
  });

  it('a dormer to the ridge whose roof is 5 cm short on each side still takes the slope up to the ridge', () => {
    expect(cut([roof, rear, ...party, ...walls(0, 8, 0.4, 3), deck(0.05, 7.95, 0.45, 2.95, 3)])!.planArea).toBeCloseTo(8 * 2.6, 2);
  });

  it('cuts nothing and says so where no roof is drawn over cheeks that stop short of the ridge', () => {
    const { planArea, issues } = cut([roof, rear, ...party, ...walls(0, 8, 0.4, 2.3)])!;
    expect(planArea).toBe(0);
    expect(issues.map((issue) => roofFootprintIssueMessage(roof.name, issue))).toEqual([
      'Walls standing on "Front roof" ("Cheek E", "Cheek W", "Front") meet a roof above them at (0.00, 2.30) and (8.00, 2.30), but no roof drawn above those ends joins them. '
      + 'Draw the roof over these walls with "roof" in its name.',
    ]);
    // The fix that it names clears it, and so it does for cheeks inside the slope.
    expect(cut([roof, rear, ...party, ...dormer(0, 8, 0.4, 2.3)])).toMatchObject({ issues: [], planArea: expect.closeTo(8 * 1.9, 2) });
    expect(cut([roof, rear, ...walls(2, 5, 0.4, 2.3)])!.issues.map(({ kind }) => kind)).toEqual(['noRoofAbove']);
    expect(cut([roof, rear, ...dormer(2, 5, 0.4, 2.3)])).toMatchObject({ issues: [], planArea: expect.closeTo(3 * 1.9, 2) });
    // Cheeks up to the ridge leave no doubt.
    expect(cut([roof, rear, ...party, ...walls(0, 8, 0.4, 3)])!.planArea).toBeCloseTo(8 * 2.6, 2);
  });

  /** Walls as the editor adds them: from the floor, their bottoms not on the slope. */
  const fromFloor = (elements: Element[]) => elements.map((e) => ({ ...e, extra_json: undefined }) as Element);
  const gross = (elements: Element[]) => elements.filter((e) => e.coordinates.length === 2).reduce((sum, e) => sum + getElementGrossArea(e, 0), 0);

  it('a dormer whose walls start at the floor stops the run, and with their bottoms on the slope each area is right', () => {
    // Front 4 m wide at y = 0.5, its roof 2.1 m up: 4 x 1.6 of the slope's plan. Front 4 x 1.6; each cheek 1.6 x 1.6 / 2.
    const right = dormer(2, 6, 0.5, 2.1);
    const wrong = fromFloor(right);
    // From the floor the walls are 4 x 2.1 and 2 x 1.6 x 2.1: 6.16 m2 too much.
    expect([gross(wrong), gross(right)]).toEqual([expect.closeTo(15.12, 1), expect.closeTo(8.96, 1)]);
    const message = "'Dormer roof' is over 'Front roof', with no walls on 'Front roof' between them. "
      + "Set the bottoms of a dormer's walls to On roof and draw any that are missing, or end one roof where the other starts.";
    const said = (elements: Element[]) => validateElementCore(elements[0]!, { schemaPort: unavailableGeometrySchemaPort, elementsById: byId(elements), floors: [] })
      .issues.map((issue) => issue.message).filter((text) => text.includes('Dormer roof'));
    for (const elements of [wrong, [right[3]!]]) expect(said([roof, rear, ...elements])).toEqual([expect.stringContaining(message)]);
    const obeyed = [roof, rear, ...right];
    expect(said(obeyed)).toEqual([]);
    expect(cut(obeyed)).toMatchObject({ issues: [], planArea: expect.closeTo(4 * 1.6, 2) });
  });

  // A floor at 6 m over the slope's lowest metre, under a storey that stands out over it.
  const storeyOver = { ...deck(0, 8, -1, 1), id: 'floor', name: 'Exposed floor', pitch: 180, base_height: 6 } as BuildingElementOpaque;
  it.each<[string, Element[], boolean]>([
    ['the dormer from the floor', fromFloor(dormer(2, 6, 0.5, 2.1)), true],
    ['its roof only, over 0.35 m of the slope', [deck(0, 8, -3, 0.35, 2.5)], true],
    ['a flat roof drawn 0.25 m past its line', [deck(0, 8, -3, 0.25, 2.5)], false],
    ['a flat roof at the eaves', [deck(0, 8, -3, 0, 2.5)], false],
    ['a flat roof between the slopes, under the ridge', [deck(0, 8, 2, 4, 2)], false],
    ['a storey that stands out over the slope on its own floor', [storeyOver, deck(0, 8, -1, 1, 3.5)], false],
    ['the same on two floors side by side', [...[[0, 4], [4, 8]].map(([a, b]) => ({ ...storeyOver, id: `floor ${a}`, name: `Exposed floor ${a}`, coordinates: deck(a!, b!, -1, 1).coordinates })), deck(0, 8, -1, 1, 3.5)], false],
    ['the same over a floor between two heated rooms', [{ ...storeyOver, type: 'BuildingElementAdjacentConditionedSpace' } as Element, deck(0, 8, -1, 1, 3.5)], true],
    ['the same with no floor drawn', [deck(0, 8, -1, 1, 3.5)], true],
    ['a dormer of the dormer tool', [{ ...deck(2, 6, 0.5, 2.1), extra_json: { dormer_bundle: { kind: 'dormer' } } } as Element], false],
    ['a roof of another zone', [{ ...deck(2, 6, 0.5, 2.1), zoneId: 'z2' } as Element], false],
    ['a small dormer with eaves wider than itself', [...walls(3, 4, 0.6, 1.4), deck(2.7, 4.3, 0.3, 1.7, 1.4)], false],
  ])('a flat roof over a slope that no walls cut is said only where the slope is open: %s', (_name, elements, open) => {
    for (const degrees of [0, 17, 197]) {
      expect((cut(turned([roof, ...elements], degrees))?.issues ?? []).map(({ kind }) => kind)).toEqual(open ? ['uncut'] : []);
    }
    expect(cut([{ ...roof, is_unheated_pitched_roof: true } as Element, ...fromFloor(elements)])?.issues ?? []).toEqual([]);
  });

  const onStorey = (z: number) => (e: Element) => ({ ...e, coordinates: e.coordinates.map((c) => ({ ...c, z })) }) as Element;
  const plainWalls = fromFloor(dormer(2, 6, 0.5, 2.1));
  const isLine = (e: Element) => e.coordinates.length === 2;
  const slopeNamed = (name: string) => ({ ...roof, name }) as Element;
  // What the message asks for is done as the wall's Shape and the drawing do it.
  it.each<[string, { drawn: Element[]; add?: Element[]; end?: [string, Element['coordinates']]; plan: number }]>([
    ['a dormer from the floor', { drawn: [roof, ...plainWalls], plan: 6.4 }],
    ['the same over a slope with no "roof" in its name', { drawn: [slopeNamed('Front slope'), ...plainWalls], plan: 6.4 }],
    ['the dormer on the storey above the slope', { drawn: [roof, ...plainWalls.map(onStorey(1))], plan: 6.4 }],
    ['the dormer two storeys above the slope', { drawn: [roof, ...plainWalls.map(onStorey(2))], plan: 6.4 }],
    ['a dormer with one cheek not drawn', { drawn: [roof, ...plainWalls.slice(0, 2), plainWalls[3]!], add: [plainWalls[2]!], plan: 6.4 }],
    ['a dormer roof with no walls', { drawn: [roof, plainWalls[3]!], add: plainWalls.slice(0, 3), plan: 6.4 }],
    ['a flat roof drawn 0.4 m over a lean-to', { drawn: [roof, deck(0, 8, -3, 0.4, 2.5)], end: ['Dormer roof', deck(0, 8, -3, 0, 2.5).coordinates], plan: 0 }],
    ['a flat top drawn to the outer line of a mansard', { drawn: [roof, deck(0, 8, 0, 6, 3)], end: ['Dormer roof', deck(0, 8, 3, 6, 3).coordinates], plan: 0 }],
  ])('the message, obeyed in the store, gives the area worked by hand and goes: %s', (_name, { drawn, add = [], end, plan }) => {
    const store = createGeometryStore();
    store.getState().addZone({ name: 'Zone 1', floorArea: 80, height: 2.5, volume: 200 });
    const zoneId = store.getState().zones[0]!.id;
    const put = (elements: Element[]) => store.getState().addElements(elements.map((e) => ({ ...e, id: undefined, zoneId })) as never);
    const all = () => Object.values(store.getState().elementsById) as Element[];
    const slope = () => all().find((e) => (e as { pitch?: number }).pitch === 45)!;
    const said = () => store.getState().validateElement(slope()).issues.filter(({ message }) => message.includes('Dormer roof'));
    put(drawn);
    expect(said()).toEqual([expect.objectContaining({ message: expect.stringContaining('with no walls on') })]);
    put(add);
    if (end) store.getState().updateElement(all().find(({ name }) => name === end[0])!.id, { coordinates: end[1] } as never);
    for (const { id } of all().filter(isLine)) {
      const { elementsById, floors, globalOrientationOffset } = store.getState();
      const line = elementsById[id]!;
      const top = [{ t: 0, h: 2.1 }, { t: 1, h: 2.1 }];
      const { profile } = fitWallEdgeToRoofs(line, all(), floors, globalOrientationOffset, 'bottom', top)!;
      const face = wallShapeCommit({ top, bottom: profile }, { top: 'flat', bottom: 'roof' });
      store.getState().updateElement(id, wallShapePatch(line, face, globalOrientationOffset) as never);
    }
    expect(said()).toEqual([]);
    const { elementsById, floors, globalOrientationOffset } = store.getState();
    expect(getElementEffectiveArea(slope(), elementsById, floors, globalOrientationOffset)).toBeCloseTo((8 * 3 - plan) * Math.SQRT2, 1);
    // Front 4 x 1.6; each cheek 1.6 x 1.6 / 2.
    expect(gross(all())).toBeCloseTo(plan && 8.96, 1);
  });

  it('a slope drawn round the dormer keeps its area beside a cheek that faces the wrong way, and says so', () => {
    const west = plane('West', [[0, 0], [2, 0], [2, 3], [0, 3]], 45);
    const { planArea, issues } = cut([west, wall('Cheek', [2, 0.4], [2, 2.3], 2.3), deck(2, 5, 0.4, 2.3)], 'West')!;
    expect(planArea).toBe(0);
    expect(issues.map((issue) => roofFootprintIssueMessage('West', issue))).toEqual([
      'No roof is drawn over the space inside "Cheek" on "West". Flip each wall that faces the wrong way, or draw the roof with "roof" in its name.',
    ]);
    // A tower over x 0 to 3, up to the ridge: its one wall on the slope drawn backwards, then flipped.
    const tower = deck(0, 3, 0, 3, 3.2);
    const back = cut([roof, rear, wall('Tower wall', [3, 3], [3, 0], 3.2), tower])!;
    expect([back.planArea, roofFootprintIssueMessage(roof.name, back.issues[0]!)]).toEqual([0,
      'No roof is drawn over the space inside "Tower wall" on "Front roof". Flip each wall that faces the wrong way, or draw the roof with "roof" in its name.']);
    expect(cut([roof, rear, wall('Tower wall', [3, 0], [3, 3], 3.2), tower])).toMatchObject({ issues: [], planArea: expect.closeTo(3 * 3, 2) });
    expect(cut([west, wall('Cheek', [2, 2.3], [2, 0.4], 2.3), deck(2, 5, 0.4, 2.3)], 'West')).toBeNull();
  });

  const slant = (rise: number) => (Math.atan(rise) * 180) / Math.PI;
  // The one test of the two pitched planes over the same area (`drawnRoofFaults`) with a cut: each home here is drawn right.
  // Three slopes that rise 1 m from the cheeks' tops: x 2 to 5, so 1.5 m in, and back to the slope at y = 2.5.
  const hip = [...gabled(2, 5, 0.4, 1.5, 1).slice(0, 3), plane('Dormer front', [[2, 0.4], [5, 0.4], [3.5, 1.9]], slant(1 / 1.5), 6.5),
    plane('Dormer W', [[2, 1.5], [2, 0.4], [3.5, 1.9], [3.5, 2.5]], slant(1 / 1.5), 6.5),
    plane('Dormer E', [[5, 0.4], [5, 1.5], [3.5, 2.5], [3.5, 1.9]], slant(1 / 1.5), 6.5)];
  // The same with its front a gable to half the rise: the front slope starts 0.75 m in from each cheek.
  const gablet = [...hip.slice(0, 3), plane('Dormer front', [[2.75, 0.4], [4.25, 0.4], [3.5, 1.15]], slant(1 / 1.5), 7),
    plane('Dormer W', [[2, 1.5], [2, 0.4], [2.75, 0.4], [3.5, 1.15], [3.5, 2.5]], slant(1 / 1.5), 6.5),
    plane('Dormer E', [[5, 0.4], [5, 1.5], [3.5, 2.5], [3.5, 1.15], [4.25, 0.4]], slant(1 / 1.5), 6.5)];
  // A wing from y = -3, its walls 1 m over the eaves, so to y = 1 on the slope, and its ridge back to y = 2.6.
  const wing = [wall('Wing W', [2, 1], [2, -3], 1), wall('Wing E', [6, -3], [6, 1], 1), wall('Wing front', [2, -3], [6, -3], 1, false),
    plane('Wing W', [[2, 1], [2, -3], [4, -3], [4, 2.6]], slant(0.8), 6), plane('Wing E', [[6, -3], [6, 1], [4, 2.6], [4, -3]], slant(0.8), 6)]
    .map((e, i) => ({ ...e, id: `wing ${i}` }) as Element);
  // Its eaves level with the house's: it meets the slope from (2, 0) and (6, 0) to (4, 1.6), with no wall on the slope.
  const low = [plane('Wing W', [[2, 0], [2, -3], [4, -3], [4, 1.6]], slant(0.8)), plane('Wing E', [[6, -3], [6, 0], [4, 1.6], [4, -3]], slant(0.8))];
  const notched = { ...roof, coordinates: [[0, 0], [2, 0], [4, 1.6], [6, 0], [8, 0], [8, 3], [0, 3]].map(([x, y]) => ({ x: x!, y: y!, z: 0 })) } as BuildingElementOpaque;
  const pitched = gabled(2, 5, 0.4, 1.5, 0.5);
  const copyOf = (e: Element): Element => ({ ...e, id: 'copy', name: 'Copy' });
  const past = (by: number) => [...pitched.slice(0, 3), ...pitched.slice(3).map((e) => ({ ...e, base_height: 6.5 - by / 3, coordinates: e.coordinates.map((c) => ({ ...c, x: c.x === 2 ? 2 - by : c.x === 5 ? 5 + by : c.x })) }) as Element)];
  // The slope is 8 x 3 m in plan at 45 degrees: its area is the plan left x the square root of 2. `twice`: the pairs said.
  it.each<[string, Element[], number, string[]]>([
    ['pitched', [roof, rear, ...pitched], 3 * 1.1 + (3 * 0.5) / 2, []],
    ['hipped', [roof, rear, ...hip], 3 * 1.1 + 3 / 2, []],
    ['gablet', [roof, rear, ...gablet], 3 * 1.1 + 3 / 2, []],
    ['flat', [roof, rear, ...dormer(2, 5, 0.4, 2.3)], 3 * 1.9, []],
    ['pitched, one cheek on a gable', [roof, rear, ...gabled(0, 5, 0.4, 1.2, 1.6)], 5 * 0.8 + (5 * 1.6) / 2, []],
    ['two side by side', [roof, rear, ...gabled(1, 3, 0.4, 1.5, 1), ...gabled(3.5, 5.5, 0.4, 1.5, 1).map((e) => ({ ...e, id: `${e.id} 2`, name: `${e.name} 2` }) as Element)], 2 * (2 * 1.1 + 2 / 2), []],
    ['a wing with its walls on the slope', [roof, rear, ...wing], 4 * 1 + (4 * 1.6) / 2, []],
    ['a wing at valleys, the slope drawn round it', [notched, rear, ...low], 0, []],
    ['its roof 1 cm past its cheeks', [roof, rear, ...past(0.01)], 4.05, []],
    ['a wing at valleys, the slope not drawn round it', [roof, rear, ...low], 0, ['Front roof + Wing E roof', 'Front roof + Wing W roof']],
    ['the same slope twice', [roof, rear, copyOf(roof)], 0, ['Copy + Front roof']],
    ['a roof of the dormer twice', [roof, rear, ...pitched, copyOf(pitched[3]!)], 4.05, ['Copy + Dormer W roof']],
    ['two slopes that cross at a valley', [roof, plane('Next', [[5, -3], [8, -3], [8, 3], [5, 3]], 45)], 0, ['Front roof + Next roof']],
    ['a dormer with eaves past its cheeks', [roof, rear, ...past(0.3)], 4.05, ['Dormer E roof + Front roof', 'Dormer W roof + Front roof']],
    ['a dormer whose walls start at the floor', [roof, rear, ...pitched.map((e) => ({ ...e, extra_json: undefined }) as Element)], 0, ['Dormer E roof + Front roof', 'Dormer W roof + Front roof']],
    ['a dormer with no walls', [roof, rear, ...pitched.slice(3)], 0, ['Dormer E roof + Front roof', 'Dormer W roof + Front roof']],
  ])('two pitched roofs are over the same area only where neither is cut for the other: %s', (_name, drawn, area, twice) => {
    for (const degrees of [0, 17, 197]) {
      const elements = turned(drawn, degrees);
      const said = elements.flatMap((e) => validateElementCore(e, { schemaPort: unavailableGeometrySchemaPort, elementsById: byId(elements), floors: [], globalOrientationOffset: 0 }).issues.map((i) => i.message));
      expect(said.flatMap((m) => { const pair = /'([^']+)' and '([^']+)' are over the same area\./.exec(m); return pair ? [pair.slice(1).sort().join(' + ')] : []; }).sort()).toEqual(twice);
      if (!twice.length) expect(said.filter((m) => /roof planes|standing on/.test(m))).toEqual([]);
      const slope = elements[0]!;
      expect(Math.abs(getElementGrossArea(slope, 0) - getElementEffectiveArea(slope, byId(elements), [], 0) - area * Math.SQRT2)).toBeLessThan(degrees === 0 ? 0.015 : 0.05);
    }
  });
});

describe('part of a flat roof under a room built on it', () => {
  // Flat roof deck 6 m × 4 m at 3 m; a room on its west half, walls standing on the deck and
  // facing outward (each wall faces the right of its direction).
  const deck = {
    id: 'deck',
    name: 'Flat roof',
    type: 'BuildingElementOpaque',
    zoneId: 'z',
    pitch: 0,
    base_height: 3,
    height: 1,
    coordinates: [[0, 0], [6, 0], [6, 4], [0, 4]].map(([x, y]) => ({ x, y, z: 0 })),
  } as BuildingElementOpaque;
  const roomWall = (name: string, a: [number, number], b: [number, number]) => ({
    ...wall(name, a, b, 2.5, false),
    base_height: 3,
  });
  const elements: Element[] = [
    deck,
    roomWall('Room S', [0, 0], [3, 0]),
    roomWall('Room E', [3, 0], [3, 4]),
    roomWall('Room N', [3, 4], [0, 4]),
    roomWall('Room W', [0, 4], [0, 0]),
  ];

  it('drops the covered deck from the roof area, its edges under the room, and puts E6 under the walls', () => {
    expect(getElementEffectiveArea(deck, byId(elements), [], 0)).toBe(12);
    const proposals = proposeFlatRoofEdgeThermalBridges(elements, [], 0);
    const lengths = (role: string) => proposals.filter((p) => p.edgeRole === role).map((p) => p.suggestedLengthM).sort();
    expect(lengths('flat_roof_edge')).toEqual([3, 3, 4]);
    expect(lengths('wall_intermediate_continuous')).toEqual([3, 3, 4, 4]);
    expect(proposals.filter((p) => p.edgeRole === 'wall_intermediate_continuous').every((p) => p.junctionCode === 'E6')).toBe(true);
  });
});

describe('walls on a flat roof: decks, links and partitions', () => {
  const opaque = (name: string, a: [number, number], b: [number, number], base: number, z: number, type = 'BuildingElementOpaque') => ({
    id: name, name, type, zoneId: 'z', pitch: 90, base_height: base, height: 2.6,
    coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }],
  }) as unknown as Element;
  const lengths = (proposals: ReturnType<typeof proposeFlatRoofEdgeThermalBridges>, code: string) =>
    proposals.filter((p) => p.junctionCode === code).map((p) => p.suggestedLengthM).sort((m, n) => m - n);

  it.each([['0', 0], ['blank', undefined]])('a bungalow roof with base_height %s is the top of its storey, not under its walls', (_label, base) => {
    const roof = {
      id: 'roof', name: 'Flat Roof', type: 'BuildingElementOpaque', zoneId: 'z', pitch: 0, base_height: base, height: 8,
      coordinates: [[0, 0], [10, 0], [10, 8], [0, 8]].map(([x, y]) => ({ x, y, z: 0 })),
    } as BuildingElementOpaque;
    const elements = [
      roof,
      opaque('Wall S', [0, 0], [10, 0], 0, 0), opaque('Wall E', [10, 0], [10, 8], 0, 0),
      opaque('Wall N', [10, 8], [0, 8], 0, 0), opaque('Wall W', [0, 8], [0, 0], 0, 0),
    ];
    const floors = [{ id: 'f0', name: 'Ground', zIndex: 0, height: 0, isRoofSpace: false }];
    expect(getElementEffectiveArea(roof, byId(elements), floors, 0)).toBe(80);
    const proposals = proposeFlatRoofEdgeThermalBridges(elements, floors, 0);
    expect(lengths(proposals, 'E14')).toEqual([8, 8, 10, 10]);
    expect(lengths(proposals, 'E6')).toEqual([]);
  });

  // A house 10 × 8 m with a single-storey extension behind it (x 2..6, y 8..12). The extension's
  // deck at 2.6 m is drawn 0.2 m into the house, so the room's chain ends are inside the deck and
  // must join along the house's rear wall (both storeys, 0 to 5.2 m), which rises through the
  // deck: mid-span when that wall is not split there. The extension's walls end at the deck.
  const deck = {
    id: 'deck', name: 'Flat Roof', type: 'BuildingElementOpaque', zoneId: 'z', pitch: 0, base_height: 2.6,
    coordinates: [[2, 7.8], [6, 7.8], [6, 12], [2, 12]].map(([x, y]) => ({ x, y, z: 0 })),
  } as BuildingElementOpaque;
  const extension = [
    opaque('Ext W', [2, 12], [2, 8], 0, 0), opaque('Ext N', [6, 12], [2, 12], 0, 0), opaque('Ext E', [6, 8], [6, 12], 0, 0),
  ];
  const tall = (e: Element) => ({ ...e, height: 5.2 }) as Element;
  const houseWall: Record<string, Element[]> = {
    unsplit: [tall(opaque('House N', [10, 8], [0, 8], 0, 0))],
    split: [tall(opaque('House N', [10, 8], [4, 8], 0, 0)), tall(opaque('House N 1', [4, 8], [0, 8], 0, 0))],
    party: [tall(opaque('Party N', [10, 8], [0, 8], 0, 0, 'BuildingElementPartyWall'))],
  };
  const room = (depth: number) => [
    opaque('Room W', [2, 8 + depth], [2, 8], 2.6, 1),
    opaque('Room N', [6, 8 + depth], [2, 8 + depth], 2.6, 1),
    opaque('Room E', [6, 8], [6, 8 + depth], 2.6, 1),
  ];

  it.each(['unsplit', 'split', 'party'])('a room on the deck joins along the %s house wall, not the extension walls below', (house) => {
    for (const [depth, cover] of [[3, 12], [4, 16]] as const) {
      const cutout = deriveRoofCutout(deck, [deck, ...extension, ...houseWall[house]!, ...room(depth)], [], 0)!;
      expect(cutout.issues).toEqual([]);
      expect(cutout.planArea).toBeCloseTo(cover, 6);
      expect(cutout.coverNames).toEqual(['Room E', 'Room N', 'Room W']);
    }
  });

  it('an internal partition in a room on the deck neither opens nor blocks the footprint', () => {
    const partition = opaque('Partition', [2, 10], [6, 10], 2.6, 1, 'BuildingElementAdjacentConditionedSpace');
    // The room's side walls split where the partition meets them, and unsplit.
    const split = [
      opaque('Room W', [2, 11], [2, 10], 2.6, 1), opaque('Room W 1', [2, 10], [2, 8], 2.6, 1),
      opaque('Room N', [6, 11], [2, 11], 2.6, 1),
      opaque('Room E', [6, 8], [6, 10], 2.6, 1), opaque('Room E 1', [6, 10], [6, 11], 2.6, 1),
    ];
    for (const walls of [room(3), split]) {
      const cutout = deriveRoofCutout(deck, [deck, ...extension, ...houseWall.unsplit!, ...walls, partition], [], 0)!;
      expect(cutout.issues).toEqual([]);
      expect(cutout.planArea).toBeCloseTo(12, 6);
    }
  });
});

describe('a bay roof over the house roof covers it only where the roof owner ran it on', () => {
  // The house roof on storey 2; a bay roof plane over its eaves, 1 m into it in plan.
  const house = { ...roof, coordinates: roof.coordinates.map((q) => ({ ...q, z: 2 })) } as BuildingElementOpaque;
  const bayRoof = (z: number, runOn?: 'roof') => ({
    id: 'bay-roof',
    name: 'Bay 1 roof front slope',
    type: 'BuildingElementOpaque',
    zoneId: 'z',
    parent_element: null,
    pitch: 35,
    base_height: 5,
    width: 3, height: 2.44, area: 7.32,
    coordinates: [[2, -1], [5, -1], [5, 1], [2, 1]].map(([x, y]) => ({ x, y, z })),
    extra_json: { hemie_bundle: { kind: 'roof', bundle_id: 'roof-0-1', role: 'slope:Bay 1 front', part: 'bay-1', ...(runOn ? { run_on: runOn } : {}) } },
  }) as BuildingElementOpaque;

  it('a ground-floor bay under an overhanging upper roof does not net it', () => {
    expect(deriveRoofCutout(house, [house, bayRoof(1)], [], 0)?.coverNames ?? []).toEqual([]);
    // Tagged as run on, but a storey down: still not the roof it ran into.
    expect(deriveRoofCutout(house, [house, bayRoof(1, 'roof')], [], 0)?.coverNames ?? []).toEqual([]);
  });

  it('a slope run on over a warm house slope on its storey nets it; over a cold loft it does not', () => {
    expect(deriveRoofCutout(house, [house, bayRoof(2, 'roof')], [], 0)!.coverNames).toEqual(['Bay 1 roof front slope']);
    const loft = { ...house, is_unheated_pitched_roof: true } as BuildingElementOpaque;
    expect(deriveRoofCutout(loft, [loft, bayRoof(2, 'roof')], [], 0)?.coverNames ?? []).toEqual([]);
  });
});
