// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { currentUndoToast, showNotice, undoOfferedChange } from '../undoToast';

vi.mock('../undoToast', async (importOriginal) => ({ ...await importOriginal<typeof import('../undoToast')>(), showNotice: vi.fn() }));
import { openAreaOf } from '../windowOpenings';
import { isPartGeometry, PART_NOT_COPIED, partDuplicateRefusal, partGeometryLocked } from '../partGeometryLock';
import type { BuildingElementGround, BuildingElementOpaque, Element } from '../../geometry/types';
import {
  bayCoveredAbove,
  bayFloorConstruction,
  bayFloorConstructionOnOpen,
  bayFloorGround,
  bayDrawKey,
  bayOverAir,
  bayShapeParameters,
  EMPTY_BAY_DRAFT,
  bayParameters,
  bayParametersProblem,
  bayWindowsAtPlacement,
  buildBayBundleDraft,
  buildConservatoryBundleDraft,
  arcFacetCorners,
  bundleMemberNames,
  conservatoryClick,
  conservatoryDrawKey,
  EMPTY_CONSERVATORY_DRAFT,
  conservatoryParameters,
  footprintFromCorners,
  conservatoryParametersProblem,
  detachHemieBundle,
  drawHemieBundle,
  getHemieBundle,
  getHemieBundleMembers,
  getHostSplit,
  hemieBundleHost,
  hemieBundleParameters,
  hemieBundleHostProblem,
  hemieBundleMissing,
  hemieBundleParts,
  isConservatoryGlazing,
  isPartDrawnWall,
  partFixDeletes,
  partIssueElements,
  partOpeningRefusal,
  CONSERVATORY_WALL_DOOR,
  BAY_WALL_DOOR,
  BAY_WALL_SECOND_WINDOW,
  CONSERVATORY_WALL_WINDOW,
  partOfRoof,
  partRoofMembers,
  planBundleRename,
  planBundleUpdate,
  splitWallAt,
  uniqueBundleId,
  windowSections,
  withWindowSections,
  type BayParameters,
  type ConservatoryParameters,
  type FootprintPoint,
  type HemieBundleMemberDraft,
} from '../hemieBundles';
import { deleteWithUndo, deletionMessage, deletionSet } from '../deletionSet';
import { getMaxLineWallHeightOnFloor } from '../zoneDerivation';
import { isPointInPolygon2D } from '../pointInPolygon';
import { isElementOnActiveCanvasFloor } from '../elementCanvasFloor';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import { createGeometryStore } from '../../stores/geometryStore';
import { drawRoofPart, glazedShare, partOutline, partRoofParameters, roofParameters, roofPitchDegrees, type RoofParameters } from '../roofPart';
import type { P3 } from '../fitRoof';

/** A south-facing wall, west to east, on floor `level`. */
const host = (level = 0): BuildingElementOpaque => ({
  id: `h${level}`,
  name: level ? 'Wall (S) 1' : 'Wall (S)',
  type: 'BuildingElementOpaque',
  zoneId: 'z',
  parent_element: null,
  coordinates: [{ x: 0, y: 0, z: level }, { x: 6, y: 0, z: level }],
  width: 6,
  height: 2.8,
  area: 16.8,
  pitch: 90,
  orientation360: 180,
  base_height: 2.8 * level,
});

const role = (members: { role: string }[], r: string) => members.find((m) => m.role === r)!;
const roles = (members: { role: string }[]) => members.map((m) => m.role);
const asElements = (members: HemieBundleMemberDraft[]) => members.map((m, i) => ({
  id: `m${i}`, name: m.name, type: m.type, zoneId: 'z', parent_element: m.parent_element, ...m.updates,
})) as unknown as Element[];

/** What placement draws: the opening and the projection, nothing else. */
const DRAWN_BAY: BayParameters = { centre: 3, openingWidth: 2, depth: 0.6 };
/** A bay as it was saved before placement drew it: every size stated. */
const SAVED_BAY = {
  centre: 3, openingWidth: 2, depth: 0.6, frontWidth: 0.8, roof: 'flat', sideWindows: true, sillHeight: 0.8, windowHeight: 1.3,
};

describe('bay bundle', () => {
  const draft = buildBayBundleDraft({
    host: host(),
    parameters: bayParameters(SAVED_BAY as never, host()),
    existingNames: ['Wall (S)'],
    globalOrientationOffset: 0,
  });

  it('projects outward from its host with the opening netted from the host', () => {
    const front = role(draft.members, 'front-wall');
    expect(front.parent_element).toBe('Wall (S)');
    expect(front.updates.extra_json.parent_netting_area).toBe(5.6);
    // 45° sides 0.6 m deep: the front is 0.8 m, 0.6 m outside (south of) the wall.
    expect(front.updates.coordinates).toEqual([{ x: 2.6, y: -0.6, z: 0 }, { x: 3.4, y: -0.6, z: 0 }]);
    expect(front.updates.orientation360).toBe(180);
    const left = role(draft.members, 'left-wall');
    expect(left.updates.coordinates[0]).toEqual({ x: 2, y: 0, z: 0 });
    expect(left.updates.orientation360).toBe(225);
  });

  it('reads a saved bay as entered: the same windows, side windows and floor; its roof is read on open as a roof part', () => {
    expect(roles(draft.members)).toEqual([
      'front-wall', 'left-wall', 'right-wall', 'front-window', 'left-window', 'right-window', 'floor',
    ]);
    expect(bayParameters(SAVED_BAY as never, host())).toEqual({
      centre: 3, openingWidth: 2, depth: 0.6, frontWidth: 0.8, sillHeight: 0.8,
      frontWindow: { width: 0.6, height: 1.3 }, leftWindow: { width: 0.649, height: 1.3 }, rightWindow: { width: 0.649, height: 1.3 },
    });
    expect(role(draft.members, 'front-window').parent_element).toBe('Bay 1 front');
    expect(role(draft.members, 'front-window').updates).toMatchObject({ width: 0.6, height: 1.3, base_height: 0.8 });
    expect(role(draft.members, 'left-window').updates).toMatchObject({ width: 0.649, height: 1.3 });
    expect(role(draft.members, 'floor').updates.area).toBe(0.84);
  });

  it('draws only what was drawn: a box bay with no window and no roof until they are given', () => {
    const drawn = buildBayBundleDraft({ host: host(), parameters: DRAWN_BAY, existingNames: [], globalOrientationOffset: 0 });
    expect(roles(drawn.members)).toEqual(['front-wall', 'left-wall', 'right-wall', 'floor']);
    expect(role(drawn.members, 'front-wall').updates.width).toBe(2);
    const anchor = asElements(drawn.members)[0];
    expect(hemieBundleMissing(anchor, [host(), ...asElements(drawn.members)])).toBe("Give 'Bay 1' a front window. 'Bay 1' has no roof. Add its roof.");
    // Off the existing building a bay may have no window; it still needs its roof.
    expect(hemieBundleMissing(anchor, [host(), ...asElements(drawn.members)], false)).toBe("'Bay 1' has no roof. Add its roof.");
  });

  it('centres the window on the bay height unless a sill is given', () => {
    const p: BayParameters = { ...DRAWN_BAY, frontWindow: { width: 1.2, height: 1.4 } };
    const centred = role(buildBayBundleDraft({ host: host(), parameters: p, existingNames: [], globalOrientationOffset: 0 }).members, 'front-window');
    expect(centred.updates).toMatchObject({ width: 1.2, height: 1.4, base_height: 0.7 });
    expect(centred.updates.coordinates[0]).toMatchObject({ x: 2.4, y: -0.6 });
    const sill = role(buildBayBundleDraft({ host: host(), parameters: { ...p, sillHeight: 0.9 }, existingNames: [], globalOrientationOffset: 0 }).members, 'front-window');
    expect(sill.updates.base_height).toBe(0.9);
    expect(bayParametersProblem(host(), { ...p, frontWindow: { width: 2.1, height: 1.4 } })).toMatch(/front window/);
    expect(bayParametersProblem(host(), { ...p, sillHeight: 1.5 })).toMatch(/above the bay walls/);
  });

  it('gives each facet its own window: left and right differ, or one side has none', () => {
    const p: BayParameters = { ...DRAWN_BAY, frontWidth: 0.8, frontWindow: { width: 0.6, height: 1.3 }, leftWindow: { width: 0.5, height: 1.3 }, rightWindow: { width: 0.4, height: 1 } };
    const members = buildBayBundleDraft({ host: host(), parameters: p, existingNames: [], globalOrientationOffset: 0 }).members;
    expect(role(members, 'left-window').updates).toMatchObject({ width: 0.5, height: 1.3 });
    expect(role(members, 'left-window').parent_element).toBe('Bay 1 left side');
    expect(role(members, 'right-window').updates).toMatchObject({ width: 0.4, height: 1 });
    expect(bayParametersProblem(host(), { ...p, leftWindow: { width: 0.9 } })).toMatch(/left window/);
    const leftOnly = buildBayBundleDraft({ host: host(), parameters: { ...p, rightWindow: undefined }, existingNames: [], globalOrientationOffset: 0 }).members;
    expect(roles(leftOnly).filter((r) => r.endsWith('-window'))).toEqual(['front-window', 'left-window']);
  });

  it('takes a front width, from a side angle on a bay saved with one, and a lower bay wall height', () => {
    const { frontWidth, ...saved } = SAVED_BAY;
    expect(bayParameters({ ...saved, sideAngle: 45 } as never).frontWidth).toBe(frontWidth);
    expect(bayParameters({ ...saved, sideAngle: 90 } as never).frontWidth).toBe(2);
    const low = buildBayBundleDraft({ host: host(), parameters: { ...bayParameters(SAVED_BAY as never), wallHeight: 2.4 }, existingNames: [], globalOrientationOffset: 0 });
    expect(role(low.members, 'front-wall').updates.height).toBe(2.4);
    expect(bayParametersProblem(host(), { ...DRAWN_BAY, wallHeight: 3 })).toMatch(/bay wall height/);
    expect(bayParametersProblem(host(), { ...DRAWN_BAY, frontWidth: 2.1 })).toMatch(/front facet width/);
  });

  it('has no floor over a lower bay, and needs no roof under a bay above', () => {
    const lower = buildBayBundleDraft({ host: host(0), parameters: { ...DRAWN_BAY, frontWindow: {} }, existingNames: [], globalOrientationOffset: 0 });
    const upper = buildBayBundleDraft({ host: host(1), parameters: DRAWN_BAY, existingNames: ['Bay 1 front'], globalOrientationOffset: 0 });
    expect(roles(upper.members)).not.toContain('floor');
    const elements = [host(0), host(1), ...asElements(lower.members), ...asElements(upper.members).map((e) => ({ ...e, id: `u${e.id}` }))];
    expect(bayCoveredAbove(host(0), DRAWN_BAY, elements)).toBe(true);
    expect(bayCoveredAbove(host(1), DRAWN_BAY, elements)).toBe(false);
    // A covered bay needs no roof.
    expect(hemieBundleMissing(asElements(lower.members)[0], elements)).toBeNull();
  });

  it('gives an upper bay over outside air an exposed floor on its footprint, and none over a bay or the dwelling', () => {
    const lone = buildBayBundleDraft({ host: host(1), parameters: DRAWN_BAY, overAir: true, existingNames: [], globalOrientationOffset: 0 });
    const floor = role(lone.members, 'floor');
    expect(floor.type).toBe('BuildingElementOpaque');
    // A box 2 m wide, 0.6 m deep: 1.2 m², at the storey's base, facing down.
    expect(floor.updates).toMatchObject({ pitch: 180, area: 1.2, base_height: 2.8 });
    expect(floor.updates.coordinates).toEqual([
      { x: 2, y: 0, z: 1 }, { x: 2, y: -0.6, z: 1 }, { x: 4, y: -0.6, z: 1 }, { x: 4, y: 0, z: 1 },
    ]);
    expect(bayOverAir(host(1), DRAWN_BAY, [host(1), ...asElements(lone.members)])).toBe(true);
    expect(bayOverAir(host(0), DRAWN_BAY, [host(0)])).toBe(false);
    // Over a bay below, or over the storey below's floor (a ground-floor extension).
    const lower = asElements(buildBayBundleDraft({ host: host(0), parameters: DRAWN_BAY, existingNames: [], globalOrientationOffset: 0 }).members)
      .map((e) => ({ ...e, id: `l${e.id}` }));
    expect(bayOverAir(host(1), DRAWN_BAY, [host(1), ...lower])).toBe(false);
    const extension = { id: 'g', type: 'BuildingElementGround', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }, { x: 6, y: -3, z: 0 }, { x: 0, y: -3, z: 0 }] } as Element;
    expect(bayOverAir(host(1), DRAWN_BAY, [host(1), extension])).toBe(false);
  });

  it('is placed glazed, each window its facet\'s default size: a box with its front window, a canted bay with side windows too', () => {
    expect(bayWindowsAtPlacement('box')).toEqual({ frontWindow: {} });
    expect(bayWindowsAtPlacement('canted')).toEqual({ frontWindow: {}, leftWindow: {}, rightWindow: {} });
    // A 2.8 m wall, a 2 m opening 0.6 m deep: windows 1.5 m high, 0.15 m in from each end.
    const box = buildBayBundleDraft({ host: host(), parameters: { ...DRAWN_BAY, ...bayWindowsAtPlacement('box') }, existingNames: [], globalOrientationOffset: 0 }).members;
    expect(role(box, 'front-window').updates).toMatchObject({ width: 1.7, height: 1.5 });
    // Canted at 45°: a 0.8 m front and two 0.849 m sides.
    const canted = buildBayBundleDraft({
      host: host(), parameters: { ...DRAWN_BAY, frontWidth: 0.8, ...bayWindowsAtPlacement('canted') }, existingNames: [], globalOrientationOffset: 0,
    }).members;
    expect(roles(canted).filter((r) => r.endsWith('-window'))).toEqual(['front-window', 'left-window', 'right-window']);
    expect(role(canted, 'front-window').updates).toMatchObject({ width: 0.5, height: 1.5 });
    expect(role(canted, 'left-window').updates).toMatchObject({ width: 0.549, height: 1.5 });
  });

  // B3: placement wrote its window sizes as typed values, so the front could not be narrowed past them.
  it('narrows: a window at its default size follows its facet; a typed one stays and says why it cannot', () => {
    const placed: BayParameters = { ...DRAWN_BAY, frontWidth: 0.8, ...bayWindowsAtPlacement('canted') };
    const narrower = { ...placed, frontWidth: 0.6 };
    expect(bayParametersProblem(host(), narrower)).toBeNull();
    const members = buildBayBundleDraft({ host: host(), parameters: narrower, existingNames: [], globalOrientationOffset: 0 }).members;
    expect(role(members, 'front-window').updates.width).toBe(0.3);
    expect(bayParametersProblem(host(), { ...narrower, frontWindow: { width: 0.7 } })).toMatch(/front window/);
    // A facet too short for the default has no window.
    const tiny = buildBayBundleDraft({ host: host(), parameters: { ...placed, frontWidth: 0.5 }, existingNames: [], globalOrientationOffset: 0 }).members;
    expect(roles(tiny)).not.toContain('front-window');
  });

  it('reads the window sizes a saved bay was placed with as its facets\' defaults; sizes the user typed stay', () => {
    // As placement saved them: a canted bay's windows 0.15 m in from each end, 1.5 m high.
    const saved = { ...DRAWN_BAY, frontWidth: 0.8, windowWidth: 0.5, windowHeight: 1.5, sideWindows: true, sideWindowWidth: 0.549, sideWindowHeight: 1.5 };
    expect(bayParameters(saved as never, host())).toMatchObject({ frontWindow: {}, leftWindow: {}, rightWindow: {} });
    // The same windows are drawn.
    const before = buildBayBundleDraft({ host: host(), parameters: bayParameters(saved as never), existingNames: [], globalOrientationOffset: 0 }).members;
    const after = buildBayBundleDraft({ host: host(), parameters: bayParameters(saved as never, host()), existingNames: [], globalOrientationOffset: 0 }).members;
    expect(after.map((m) => m.updates.coordinates)).toEqual(before.map((m) => m.updates.coordinates));
    expect(bayParameters({ ...saved, windowWidth: 0.45 } as never, host()).frontWindow).toEqual({ width: 0.45, height: 1.5 });
    // A typed size equal to the default stays typed once saved as typed.
    expect(bayParameters({ ...DRAWN_BAY, frontWidth: 0.8, frontWindow: { width: 0.5, height: 1.5 } }, host()).frontWindow).toEqual({ width: 0.5, height: 1.5 });
  });

  it('draws a bow: facets of an arc through the opening\'s ends and the projection, the middle one its front, every facet glazed', () => {
    const p: BayParameters = { centre: 3, openingWidth: 3, depth: 1, facets: 5, ...bayWindowsAtPlacement('bow') };
    expect(bayParametersProblem(host(), p)).toBeNull();
    const members = buildBayBundleDraft({ host: host(), parameters: p, existingNames: [], globalOrientationOffset: 0 }).members;
    expect(roles(members).filter((r) => r.endsWith('-wall'))).toEqual(['front-wall', 'left-wall', 'facet-1-wall', 'facet-3-wall', 'right-wall']);
    expect(roles(members).filter((r) => r.endsWith('-window'))).toEqual(['front-window', 'left-window', 'facet-1-window', 'facet-3-window', 'right-window']);
    // The front is the middle facet, parallel to the wall, just inside the arc's furthest point; one curve, no corners between facets.
    const [f0, f1] = role(members, 'front-wall').updates.coordinates;
    expect(f0.y).toBe(f1.y);
    expect(f0.y).toBeGreaterThan(-1);
    expect(f0.y).toBeLessThan(-0.9);
    expect(members.filter((m) => m.role.endsWith('-wall')).every((m) => (m.updates.extra_json.hemie_bundle as { curved?: boolean }).curved)).toBe(true);
    // Its floor is the polygon under the arc, a little less than the segment.
    const r = (1.5 * 1.5 + 1) / 2;
    const segment = r * r * Math.acos((r - 1) / r) - (r - 1) * Math.sqrt(2 * r - 1);
    expect(role(members, 'floor').updates.area).toBeLessThan(segment);
    expect(role(members, 'floor').updates.area).toBeGreaterThan(segment * 0.9);
    expect(bayParametersProblem(host(), { ...p, depth: 1.6 })).toMatch(/half its opening/);
    for (const facets of [2, 4, 6, 8, 10]) expect(bayParametersProblem(host(), { ...p, facets })).toBe('Give a bow bay 3, 5, 7 or 9 facets.');
    for (const facets of [3, 7, 9]) expect(bayParametersProblem(host(), { ...p, facets })).toBeNull();
  });

  it('keeps names and what the user set when regenerated', () => {
    const members = asElements(draft.members);
    members[3].extra_json = { ...members[3].extra_json, window_sections: [{ window_type: 'closed' }] };
    Object.assign(members[6], { floor_type: 'Suspended_floor', extra_json: { ...members[6].extra_json, u_value: 0.5 } });
    const next = buildBayBundleDraft({
      host: host(),
      parameters: { ...bayParameters(SAVED_BAY as never), leftWindow: undefined, rightWindow: undefined },
      groundFloor: { floor_type: 'Slab_no_edge_insulation', extra_json: { u_value: 0.2 } } as unknown as BuildingElementGround,
      existingNames: [],
      globalOrientationOffset: 0,
      bundleId: draft.bundleId,
      bundleName: 'Bay 1',
      names: bundleMemberNames(members),
    });
    const plan = planBundleUpdate(members, next);
    expect(plan.add).toEqual([]);
    expect(plan.remove).toEqual(['m4', 'm5']);
    expect(plan.update.m3.extra_json).toMatchObject({ window_sections: [{ window_type: 'closed' }] });
    expect(plan.update.m6).not.toHaveProperty('floor_type');
    expect(plan.update.m6.extra_json).toMatchObject({ u_value: 0.5, hemie_bundle: { role: 'floor' } });
  });
});

describe('the Bay tool, by keys', () => {
  it('C cycles box, canted and bow; 3, 5, 7 and 9 set a bow\'s facets, and do nothing on a box', () => {
    const shapes = [EMPTY_BAY_DRAFT];
    for (let i = 0; i < 3; i += 1) shapes.push(bayDrawKey(shapes[shapes.length - 1], { key: 'c' })!);
    expect(shapes.map((d) => d.shape)).toEqual(['box', 'canted', 'bow', 'box']);
    expect(bayDrawKey(EMPTY_BAY_DRAFT, { key: '7' })).toBeNull();
    expect(bayDrawKey({ shape: 'bow', facets: 5 }, { key: '7' })).toEqual({ shape: 'bow', facets: 7 });
    for (const key of ['2', '4', '6', '8']) expect(bayDrawKey({ shape: 'bow', facets: 5 }, { key })).toBeNull();
    expect(bayDrawKey({ shape: 'bow', facets: 5 }, { key: '9' })).toEqual({ shape: 'bow', facets: 9 });
    expect(bayDrawKey(EMPTY_BAY_DRAFT, { key: 'c', metaKey: true })).toBeNull();
    // Placed with the shape: a canted front is the opening less the projection at each end.
    expect(bayShapeParameters({ shape: 'canted', facets: 5 }, 2, 0.6)).toEqual({ frontWidth: 0.8 });
    expect(bayShapeParameters({ shape: 'bow', facets: 7 }, 2, 0.6)).toEqual({ facets: 7 });
    expect(bayShapeParameters(EMPTY_BAY_DRAFT, 2, 0.6)).toEqual({});
  });
});

/** What a heated, open conservatory states once its fields are filled. */
const FILLED: ConservatoryParameters = {
  centre: 3, width: 3, depth: 3, conservatoryType: 'non-separated',
  wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5,
};

/** A store holding the south wall. */
const wallStore = () => {
  const s = createGeometryStore({ defaultDefaultsPath: null });
  s.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
  s.getState().addElements([{ ...host(), zoneId: s.getState().zones[0]!.id }] as never);
  return { s, wall: Object.values(s.getState().elementsById)[0] as BuildingElementOpaque };
};

/** Places a conservatory and adds its roof (the default, a lean-to with gable ends, with `roof` over it). */
const conservatoryWithRoof = (p: ConservatoryParameters, roof: Partial<RoofParameters> = {}) => {
  const { s, wall } = wallStore();
  const placed = drawHemieBundle(s.getState(), 'conservatory', wall, p);
  if ('problem' in placed) throw new Error(placed.problem);
  const bundleId = getHemieBundle(s.getState().elementsById[placed.anchorId])!.bundle_id;
  const drawn = drawRoofPart(s.getState(), { ...partRoofParameters(Object.values(s.getState().elementsById), bundleId)!, ...roof });
  if ('problem' in drawn) throw new Error(drawn.problem);
  const all = () => Object.values(s.getState().elementsById);
  const member = (r: string) => getHemieBundleMembers(all(), bundleId).find((m) => getHemieBundle(m)!.role === r) as Element & Record<string, unknown>;
  return { s, wall, anchorId: placed.anchorId, bundleId, all, member, roof: () => partRoofMembers(all(), bundleId) as Array<Element & Record<string, unknown>> };
};

/** A lean-to's one face over a footprint (heights above the eaves): falling from the wall (y = 0) southward at 20°. */
const leanToFace = (pts: Array<{ x: number; y: number }>): Array<{ ring: P3[] }> => {
  const front = Math.min(...pts.map((q) => q.y));
  return [{ ring: pts.map((q) => ({ ...q, z: (q.y - front) * Math.tan((20 * Math.PI) / 180) })) }];
};

describe('conservatory bundle', () => {
  const draft = (p: Partial<ConservatoryParameters> = {}) => buildConservatoryBundleDraft({
    host: host(),
    parameters: { ...FILLED, ...p },
    existingNames: [],
    globalOrientationOffset: 0,
  });

  it('nets the wall it adjoins only when non-separated', () => {
    expect(role(draft().members, 'front-wall').updates.extra_json.parent_netting_area).toBe(8.4);
    expect(role(draft({ conservatoryType: 'separated' }).members, 'front-wall').updates.extra_json).not.toHaveProperty('parent_netting_area');
    expect(role(draft({ conservatoryType: 'separated' }).members, 'floor').updates.extra_json.hemie_bundle).toMatchObject({
      conservatory_type: 'separated',
    });
  });

  it('glazes each wall from its dwarf wall to the eaves; its roof, a roof part, to its glazing fraction', () => {
    const members = draft().members;
    const glazing = role(members, 'front-glazing');
    expect(glazing.parent_element).toBe('Conservatory 1 front');
    // A 0.6 m dwarf wall under a 2.4 m eaves: glazed to the eaves across the wall.
    expect(glazing.updates).toMatchObject({ base_height: 0.6, height: 1.8, width: 3 });
    // Placed with no roof: none is drawn.
    expect(roles(members).some((r) => r.startsWith('roof'))).toBe(false);
    const c = conservatoryWithRoof(FILLED);
    const [slope, light] = c.roof();
    // The default roof: a lean-to with gable ends, drawn at 20° when no pitch is chosen.
    expect(slope).toMatchObject({ name: 'Conservatory 1 roof front slope', pitch: 20, orientation360: 180, base_height: 2.4 });
    expect(light).toMatchObject({ type: 'BuildingElementTransparent', parent_element: 'Conservatory 1 roof front slope' });
    expect(light.width).toBe(slope.width);
    expect(light.height as number).toBeCloseTo((slope.height as number) * 0.5, 2);
    // Its rooflight is a conservatory's glazing (closed unless stated).
    expect(isConservatoryGlazing(light, c.s.getState().elementsById)).toBe(true);
    // The lean-to's sides rise to the wall: a profiled top, highest at the host.
    expect(c.member('left-wall').extra_json?.geometry_face).toMatchObject({
      top_profile: [{ t: 0, h: 2.4 + 1.092 }, { t: 1, h: 2.4 }],
    });
  });

  it('a rename takes no name the converter gives a building part: "Main", or another part\'s', () => {
    const c = conservatoryWithRoof(FILLED);
    const anchor = c.s.getState().elementsById[c.anchorId]!;
    const roofName = (() => { const r = c.roof().find((m) => getHemieBundle(m)!.parameters)!; return getHemieBundle(r)!.bundle_name ?? r.name; })();
    expect(planBundleRename(anchor, ' Main ', c.all())).toEqual({ problem: "'Main' is already taken: choose another name." });
    expect(planBundleRename(anchor, roofName, c.all())).toEqual({ problem: `'${roofName}' is already taken: choose another name.` });
    const plan = planBundleRename(anchor, 'Sunroom', c.all());
    expect(plan && 'renamed' in plan && plan.renamed.map((m) => m.name)).toContain('Sunroom front');
    expect(planBundleRename(anchor, getHemieBundle(anchor)!.bundle_name!, c.all())).toBeNull();
  });

  it('a fully glazed roof slope is saved at its area net of its glazing, 0, not blank', () => {
    // A blank area is "no area" to the converter; 0 says the glazing covers the slope.
    const c = conservatoryWithRoof({ ...FILLED, roofGlazingFraction: 1 });
    const [slope, light] = c.roof();
    expect(light.area as number).toBeCloseTo(slope.area as number, 2);
    const row = c.s.getState().generateCSV().split('\n').find((line) => line.startsWith('Conservatory 1 roof front slope,'))!;
    expect(row.split(',')[3]).toBe('0');
  });

  it('draws only what was drawn and answered: walls at the host height, no glazing, no roof', () => {
    const drawn = buildConservatoryBundleDraft({
      host: host(),
      parameters: { centre: 3, width: 3, depth: 3, conservatoryType: 'non-separated' },
      existingNames: [],
      globalOrientationOffset: 0,
    });
    expect(roles(drawn.members)).toEqual(['front-wall', 'left-wall', 'right-wall', 'floor']);
    expect(role(drawn.members, 'front-wall').updates.height).toBe(2.8);
    const anchor = asElements(drawn.members)[0];
    expect(hemieBundleMissing(anchor, [host(), anchor])).toBe(
      "Give 'Conservatory 1' a dwarf wall height. 'Conservatory 1' has no roof. Add its roof.",
    );
    // Every input given but the roof: on every target, its roof is asked for.
    const unroofed = asElements(draft().members)[0];
    expect(hemieBundleMissing(unroofed, [host(), unroofed])).toBe('\'Conservatory 1\' has no roof. Add its roof.');
    expect(hemieBundleMissing(unroofed, [host(), unroofed], false)).toBe('\'Conservatory 1\' has no roof. Add its roof.');
    const roofed = conservatoryWithRoof(FILLED);
    expect(hemieBundleMissing(roofed.s.getState().elementsById[roofed.anchorId], roofed.all())).toBeNull();
    // Not entered in the EPC: nothing is required.
    const separated = asElements(draft({ conservatoryType: 'separated', wallHeight: undefined }).members)[0];
    expect(hemieBundleMissing(separated, [host(), separated])).toBeNull();
    const unanswered = asElements(draft({ conservatoryType: undefined }).members)[0];
    expect(hemieBundleMissing(unanswered, [host(), unanswered])).toBe("Choose Separated or Unheated for 'Conservatory 1'.");
  });

  it('refuses a dwarf wall not below the eaves, and a roof glazing fraction outside 0 to 1', () => {
    expect(conservatoryParametersProblem(host(), { ...FILLED, dwarfWallHeight: 2.4 })).toBe('Give the dwarf wall from 0 m to below the eaves height (2.4 m).');
    expect(conservatoryParametersProblem(host(), { ...FILLED, dwarfWallHeight: -0.1 })).toMatch(/dwarf wall/);
    expect(conservatoryParametersProblem(host(), { ...FILLED, dwarfWallHeight: 0 })).toBeNull();
    expect(conservatoryParametersProblem(host(), { ...FILLED, roofGlazingFraction: 1.2 })).toMatch(/roof glazed share/);
    expect(conservatoryParametersProblem(host(), FILLED)).toBeNull();
  });

  it('takes a dual-pitch roof: two slopes from a ridge to a front gable', () => {
    const c = conservatoryWithRoof(FILLED, { edges: { 'Conservatory 1 front': 'gable', 'Conservatory 1 left side': 'eaves', 'Conservatory 1 right side': 'eaves' } });
    const slopes = c.roof().filter((m) => m.type === 'BuildingElementOpaque');
    // Slopes face west and east, each over half the 3 m width; each has a rooflight.
    expect(slopes.map((m) => [m.pitch, m.orientation360, m.width]).sort()).toEqual([[20, 270, 3], [20, 90, 3]].sort());
    expect(c.roof().filter((m) => m.type === 'BuildingElementTransparent').map((m) => m.parent_element).sort()).toEqual(slopes.map((m) => m.name).sort());
    expect(c.member('front-wall').extra_json?.geometry_face).toMatchObject({
      top_profile: [{ t: 0, h: 2.4 }, { t: 0.5, h: 2.946 }, { t: 1, h: 2.4 }],
    });
    expect(c.member('left-wall').extra_json).not.toHaveProperty('geometry_face');
  });

  it('reads a saved wall glazing fraction as the dwarf wall that draws the same glazing', () => {
    // Drawn from the dwarf wall H − fraction × H, every member is as it was drawn from the fraction
    // (the glazing's sill was H − fraction × H): the 2.35 m, 0.75 case sits on a rounding boundary.
    // The converter's share above it gives the fraction back (`hemie_bundles.rs`, swept there).
    const saved = { ...FILLED, wallHeight: 2.35, dwarfWallHeight: undefined, wallGlazingFraction: 0.75 };
    const read = conservatoryParameters(saved as never);
    expect(read).not.toHaveProperty('wallGlazingFraction');
    const drawn = (p: ConservatoryParameters) => buildConservatoryBundleDraft({ host: host(), parameters: p, existingNames: [], globalOrientationOffset: 0 }).members
      .map((m) => ({ ...m, updates: { ...m.updates, extra_json: { ...m.updates.extra_json, hemie_bundle: { ...(m.updates.extra_json.hemie_bundle as object), parameters: undefined } } } }));
    const glazing = role(drawn(read), 'front-glazing').updates;
    const sill = 2.35 - 0.75 * 2.35;
    expect(read.dwarfWallHeight).toBe(sill);
    expect(glazing).toMatchObject({ base_height: Math.round(sill * 1000) / 1000, height: Math.round((2.35 - sill) * 1000) / 1000 });
    // No eaves height: read against the host wall's.
    expect(conservatoryParameters({ ...saved, wallHeight: undefined } as never, 2.8).dwarfWallHeight).toBe(2.8 - 0.75 * 2.8);
  });

  it('reads no roof glazed share a conservatory does not state (a file saved before it was asked takes one on open)', () => {
    const saved = { centre: 3, width: 3, depth: 3, wallHeight: 2.4, dwarfWallHeight: 0.6, conservatoryType: 'non-separated' };
    expect(conservatoryParameters(saved as never)).toEqual(saved);
    expect(conservatoryParameters(FILLED)).toEqual(FILLED);
  });

  it('states the unheated space on an unheated conservatory', () => {
    const members = draft({ conservatoryType: 'unheated', adjacentSpaceType: 'garage' }).members;
    expect(role(members, 'left-wall').updates.extra_json.hemie_bundle).toMatchObject({ adjacent_space_type: 'garage' });
  });

  it('names a bundle whose host wall moved', () => {
    const members = asElements(draft().members);
    const anchor = members[0];
    expect(hemieBundleHostProblem(anchor, [host(), ...members])).toBeNull();
    const moved = { ...host(), coordinates: [{ x: 0, y: -1, z: 0 }, { x: 6, y: -1, z: 0 }] };
    expect(hemieBundleHostProblem(anchor, [moved, ...members])).toMatch(/no longer sits on its host wall 'Wall \(S\)'/);
    expect(hemieBundleHostProblem(anchor, members)).toMatch(/is gone/);
  });
});

describe('conservatory footprints', () => {
  // On the 6 m south wall (west to east), out is south. A 2.4 m eaves, 0.75 of each wall glazed
  // (a 0.6 m dwarf wall), and half of the roof.
  const fp = (...pts: Array<[number, number]>): FootprintPoint[] => pts.map(([along, out]) => ({ along, out }));
  const STATED = { conservatoryType: 'non-separated' as const, wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 };
  const placed = (footprint: FootprintPoint[], roofFaces?: Array<{ ring: P3[] }>) => buildConservatoryBundleDraft({
    host: host(), parameters: { ...STATED, footprint }, existingNames: [], globalOrientationOffset: 0, roofFaces,
  }).members;
  /** Its roof drawn by the roof owner: the default lean-to with gable ends, or flat. */
  const roofOf = (footprint: FootprintPoint[], roof: Partial<RoofParameters> = {}) => conservatoryWithRoof({ ...STATED, footprint }, roof).roof();
  const sum = (ms: HemieBundleMemberDraft[], test: (m: HemieBundleMemberDraft) => boolean, key: 'area' | 'width' = 'area') => ms
    .filter(test).reduce((total, m) => total + (m.updates[key] as number), 0);
  const glazingArea = (ms: HemieBundleMemberDraft[]) => sum(ms, (m) => m.role.endsWith('-glazing') && !m.role.startsWith('roof'));
  const cos20 = Math.cos((20 * Math.PI) / 180);
  const s2 = Math.SQRT2;
  // Bow: a 1.5 m-deep rectangle, then a half circle of radius 1.5 m in four facets.
  const bow = footprintFromCorners(host(), [
    { x: 1, y: 0 }, { x: 1, y: -1.5 }, ...arcFacetCorners({ x: 1, y: -1.5 }, { x: 4, y: -1.5 }, { x: 2.5, y: -3 }, 4), { x: 4, y: -1.5 }, { x: 4, y: 0 },
  ]);
  const half = 4 * 0.5 * 1.5 * 1.5 * Math.sin(Math.PI / 4);
  const facet = 2 * 1.5 * Math.sin(Math.PI / 8);
  const cases: Array<[string, FootprintPoint[], number, number]> = [
    // [name, footprint, floor area, wall length (perimeter less the span on the wall)]
    ['rectangle', fp([1, 0], [1, 3], [4, 3], [4, 0]), 9, 9],
    ['Victorian, three facets', fp([1, 0], [1, 2], [2, 3], [3, 3], [4, 2], [4, 0]), 8, 5 + 2 * s2],
    ['bow, four facets', bow, 4.5 + half, 3 + 4 * facet],
    ['L', fp([1, 0], [1, 4], [3, 4], [3, 2], [5, 2], [5, 0]), 12, 12],
    ['P', fp([0.5, 0], [0.5, 4], [1, 4.5], [2, 4.5], [2.5, 4], [2.5, 2], [5.5, 2], [5.5, 0]), 8 + 0.75 + 6, 4 + 2 * Math.hypot(0.5, 0.5) + 1 + 2 + 3 + 2],
    ['T', fp([2, 0], [2, 2], [0.5, 2], [0.5, 3.5], [5.5, 3.5], [5.5, 2], [4, 2], [4, 0]), 4 + 7.5, 2 + 1.5 + 1.5 + 5 + 1.5 + 1.5 + 2],
  ];
  const opaque = (ms: Array<Element & Record<string, unknown>>) => ms.filter((m) => m.type === 'BuildingElementOpaque');
  const glazed = (ms: Array<Element & Record<string, unknown>>) => ms.filter((m) => m.type === 'BuildingElementTransparent');
  const total = (ms: Array<Element & Record<string, unknown>>) => ms.reduce((t, m) => t + (m.area as number), 0);

  it('draws the arc corners of a bow on the circle through its three points', () => {
    expect(arcFacetCorners({ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 1 }, 4)).toEqual([
      { x: 0.293, y: 0.707 }, { x: 1, y: 1 }, { x: 1.707, y: 0.707 },
    ]);
    expect(arcFacetCorners({ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 0 }, 4)).toEqual([]);
  });

  it.each(cases)('%s: floor, glazed walls and roof as hand-calculated', (_, footprint, area, walls) => {
    expect(conservatoryParametersProblem(host(), { ...STATED, footprint })).toBeNull();
    const members = placed(footprint);
    const floor = role(members, 'floor').updates;
    expect(floor.area).toBeCloseTo(area, 2);
    expect(floor.perimeter).toBeCloseTo(walls, 2);
    // Each wall glazed across its width, 1.8 m of its 2.4 m: 0.75 of the walls' area.
    expect(glazingArea(members)).toBeCloseTo(walls * 1.8, 1);
    expect(sum(members, (m) => m.role.endsWith('-wall'), 'width')).toBeCloseTo(walls, 2);
    // A flat roof part over the footprint, half of it glazed.
    const flat = roofOf(footprint, { flat: true });
    expect(opaque(flat).every((m) => m.pitch === 0)).toBe(true);
    expect(total(opaque(flat))).toBeCloseTo(area, 2);
    expect(total(glazed(flat))).toBeCloseTo(area * 0.5, 1);
    // The default roof: every slope at 20°, so the slopes are the footprint ÷ cos 20°, half glazed.
    const leanTo = roofOf(footprint);
    expect(opaque(leanTo).every((m) => m.pitch === 20)).toBe(true);
    expect(total(opaque(leanTo))).toBeCloseTo(area / cos20, 1);
    expect(total(glazed(leanTo))).toBeCloseTo((area / cos20) * 0.5, 1);
  });

  it('shows its roof and roof glazing with the storey it covers, in plan and in 3D', () => {
    const members = roofOf(cases[0][1]);
    expect(members.length).toBe(2);
    expect(members.every((m) => isElementOnActiveCanvasFloor(m, 0))).toBe(true);
    expect(members.filter((m) => isElementOnActiveCanvasFloor(m, 1))).toEqual([]);
  });

  it('refuses walls that cross, and walls past the ends of its wall', () => {
    expect(conservatoryParametersProblem(host(), { ...STATED, footprint: fp([1, 0], [1, 2], [4, 3], [4, 1], [1, 3], [5, 0]) })).toMatch(/cross/);
    expect(conservatoryParametersProblem(host(), { ...STATED, footprint: fp([1, 0], [1, 2], [7, 2], [7, 0]) })).toMatch(/past the ends/);
  });

  it('glazes a wall set back under its roof from the dwarf wall up to its own top', () => {
    // The L under one plane falling from the wall: its inner front stands 2 m back from the 4 m front.
    const pts = cases[3][1].map((q) => ({ x: q.along, y: -q.out }));
    const members = placed(cases[3][1], leanToFace(pts));
    const top = 2.4 + 2 * Math.tan((20 * Math.PI) / 180);
    expect(role(members, 'facet-3-wall').updates.height).toBeCloseTo(top, 2);
    expect(role(members, 'facet-3-glazing').updates).toMatchObject({ base_height: 0.6 });
    expect(role(members, 'facet-3-glazing').updates.height as number).toBeCloseTo(top - 0.6, 2);
  });

  it.each(cases.slice(3))('keeps the roof glazing of an %s within each slope, at the share stated', (_, footprint, area) => {
    const ring = glazedShare(footprint.map((q) => ({ x: q.along, y: q.out })), 0.5);
    const signed = (pts: Array<{ x: number; y: number }>) => pts.reduce((t, p, i) => t + p.x * pts[(i + 1) % pts.length].y - pts[(i + 1) % pts.length].x * p.y, 0) / 2;
    expect(Math.abs(signed(ring))).toBeCloseTo(area * 0.5, 1);
    const roof = roofOf(footprint);
    const near = (q: { x: number; y: number }, poly: Array<{ x: number; y: number }>) => isPointInPolygon2D(q, poly)
      || poly.some((p, i) => {
        const r = poly[(i + 1) % poly.length];
        const len = Math.hypot(r.x - p.x, r.y - p.y);
        const t = ((q.x - p.x) * (r.x - p.x) + (q.y - p.y) * (r.y - p.y)) / (len * len);
        return t >= -1e-3 && t <= 1 + 1e-3 && Math.abs((r.x - p.x) * (q.y - p.y) - (r.y - p.y) * (q.x - p.x)) / len < 1e-2;
      });
    // Each slope's glazing (its face and its plan line) lies on that slope.
    for (const light of glazed(roof)) {
      const slope = roof.find((m) => m.name === light.parent_element)!;
      const face = (light.extra_json!.geometry_face as { points: Array<{ x: number; y: number }> }).points;
      expect([...face, ...light.coordinates].every((q) => near(q, slope.coordinates))).toBe(true);
    }
    expect(total(glazed(roof))).toBeCloseTo((area / cos20) * 0.5, 1);
  });

  it('names each wall of a many-sided footprint, the second its front', () => {
    const members = placed(cases[1][1]);
    expect(roles(members).filter((r) => r.endsWith('-wall'))).toEqual(['front-wall', 'left-wall', 'facet-2-wall', 'facet-3-wall', 'right-wall']);
    expect(role(members, 'facet-2-wall').name).toBe('Conservatory 1 wall 3');
    expect(role(members, 'facet-2-glazing').parent_element).toBe('Conservatory 1 wall 3');
  });
});

describe('the Conservatory tool, click by click', () => {
  it('draws a bow front by keys (C for a curve, a digit for its facets), closes on the wall and places a conservatory with curved facets', () => {
    const s = createGeometryStore({ defaultDefaultsPath: null });
    s.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
    s.getState().addElements([{ ...host(), zoneId: s.getState().zones[0]!.id }] as never);
    const wall = Object.values(s.getState().elementsById)[0] as BuildingElementOpaque;
    let points = [{ x: 1, y: 0 }];
    let draft = EMPTY_CONSERVATORY_DRAFT;
    let footprint: FootprintPoint[] | undefined;
    const press = (key: string, mods: { ctrlKey?: boolean; repeat?: boolean } = {}) => {
      const next = conservatoryDrawKey(draft, { key, ...mods });
      if (next) draft = next;
      return next !== null;
    };
    const click = (p: { x: number; y: number }) => {
      const next = conservatoryClick(wall, points, draft, p);
      if ('tip' in next) return next.tip;
      ({ points, draft, footprint } = next);
      return null;
    };
    expect(click({ x: 2, y: 0.5 })).toBe('Click the corners outside the wall.');
    expect(click({ x: 1, y: -1.5 })).toBeNull();
    // Facets mean nothing on a straight segment; Ctrl+C and a held key are not the C command.
    expect(press('4')).toBe(false);
    expect(press('c', { ctrlKey: true })).toBe(false);
    expect(press('c', { repeat: true })).toBe(false);
    expect(press('c')).toBe(true);
    expect(draft).toMatchObject({ arc: true, facets: 5 });
    expect(press('4')).toBe(true);
    expect(press('x')).toBe(false);
    expect(click({ x: 4, y: -1.5 })).toBeNull();
    // C again goes back to straight and drops the curve's end; C once more starts it again.
    expect(press('c') && draft.arc === false && draft.arcEnd === null).toBe(true);
    expect(press('c')).toBe(true);
    expect(click({ x: 4, y: -1.5 })).toBeNull();
    expect(draft.arcEnd).toEqual({ x: 4, y: -1.5 });
    expect(click({ x: 2.5, y: -1.5 })).toMatch(/off the straight line/);
    expect(click({ x: 2.5, y: -3 })).toBeNull();
    // The arc's three inner corners, then its end.
    expect(points).toHaveLength(6);
    expect(draft.arcCorners).toEqual([2, 3, 4]);
    expect(click({ x: 4, y: 0.05 })).toBeNull();
    expect(footprint!.map((q) => !!q.arc)).toEqual([false, false, true, true, true, false, false]);
    // Closed, it is placed with no roof.
    const placed = drawHemieBundle(s.getState(), 'conservatory', wall, { footprint: footprint!, conservatoryType: 'non-separated' });
    if ('problem' in placed) throw new Error(placed.problem);
    const members = getHemieBundleMembers(Object.values(s.getState().elementsById), getHemieBundle(s.getState().elementsById[placed.anchorId])!.bundle_id);
    const curved = members.filter((m) => getHemieBundle(m)!.curved).map((m) => getHemieBundle(m)!.role);
    // The arc's four facets (the first is the anchor, the front), not the straight sides.
    expect(curved.sort()).toEqual(['facet-2-wall', 'facet-3-wall', 'facet-4-wall', 'front-wall']);
  });
});

describe('bundle parts', () => {
  const members = asElements(buildConservatoryBundleDraft({ host: host(), parameters: FILLED, existingNames: [], globalOrientationOffset: 0 }).members);

  it('lists walls, its roof\'s slopes and floor, the wall glazing as one row and the rooflights as another', () => {
    const c = conservatoryWithRoof(FILLED);
    expect(hemieBundleParts([...getHemieBundleMembers(c.all(), c.bundleId), ...c.roof()]).map((part) => [part.label, part.ids.length, part.mixed])).toEqual([
      ['Front', 1, false], ['Left side', 1, false], ['Right side', 1, false], ['Roof', 1, false], ['Floor', 1, false], ['Internal wall', 1, false], ['Wall glazing (3)', 3, false], ['Roof glazing', 1, false],
    ]);
  });

  it('says Mixed when the members of a row differ in what the user set', () => {
    const glazing = members.filter((m) => m.type === 'BuildingElementTransparent');
    // The editor's own bookkeeping is not a difference.
    glazing[1] = { ...glazing[1], floorId: 'other', _v: 2 } as never;
    expect(hemieBundleParts(members.map((m) => (m.id === glazing[1].id ? glazing[1] : m))).find((part) => part.label === 'Wall glazing (3)')!.mixed).toBe(false);
    glazing[0].extra_json = { ...glazing[0].extra_json, u_value: 1.4 };
    expect(hemieBundleParts(members).find((part) => part.label === 'Wall glazing (3)')!.mixed).toBe(true);
  });
});

describe('bundle store edits', () => {
  const store = () => {
    const s = createGeometryStore({ defaultDefaultsPath: null });
    s.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
    const zoneId = s.getState().zones[0]!.id;
    s.getState().addElements([{ ...host(), zoneId }] as never);
    const wall = Object.values(s.getState().elementsById)[0] as BuildingElementOpaque;
    const placed = drawHemieBundle(s.getState(), 'bay', wall, DRAWN_BAY);
    if ('problem' in placed) throw new Error(placed.problem);
    return { s, wall, anchorId: placed.anchorId };
  };

  it('a bay floor stores no construction: it is the ground floor\'s it extends, and no floor type is asked of it', () => {
    const s = createGeometryStore({ defaultDefaultsPath: null });
    s.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
    const zoneId = s.getState().zones[0]!.id;
    const ground = {
      name: 'Floor', type: 'BuildingElementGround', zoneId, parent_element: null, area: 36, total_area: 36, perimeter: 24,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }, { x: 6, y: 6, z: 0 }, { x: 0, y: 6, z: 0 }],
      floor_type: 'Suspended_floor', extra_json: { u_value: 0.2 },
    };
    s.getState().addElements([{ ...host(), zoneId }, ground] as never);
    const wall = Object.values(s.getState().elementsById).find((e) => e.name === 'Wall (S)') as BuildingElementOpaque;
    const placed = drawHemieBundle(s.getState(), 'bay', wall, DRAWN_BAY);
    if ('problem' in placed) throw new Error(placed.problem);
    const all = Object.values(s.getState().elementsById);
    const floor = getHemieBundleMembers(all, getHemieBundle(s.getState().elementsById[placed.anchorId])!.bundle_id)
      .find((m) => getHemieBundle(m)!.role === 'floor') as BuildingElementGround;
    // The converter gives it the ground floor's (`with_floor_construction`), so a later ground floor edit reaches it.
    expect(floor.floor_type).toBeUndefined();
    expect(floor.extra_json).not.toHaveProperty('u_value');
    expect(bayFloorGround(floor, all)?.name).toBe('Floor');
    expect(s.getState().validateElement(floor).issues.map((issue) => issue.fieldKey)).not.toContain('floor_type');
    // With no ground floor under its host wall it has none to take: its own is asked for.
    s.getState().removeElement(Object.values(s.getState().elementsById).find((e) => e.name === 'Floor')!.id);
    expect(s.getState().validateElement(s.getState().elementsById[floor.id]!).issues.map((issue) => issue.fieldKey)).toContain('floor_type');
  });

  it('takes its roof from the roof owner: hipped when added; a bay placed above drops it, and a covered bay takes none', () => {
    const s = createGeometryStore({ defaultDefaultsPath: null });
    s.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
    const zoneId = s.getState().zones[0]!.id;
    s.getState().addElements([{ ...host(0), zoneId }, { ...host(1), zoneId }] as never);
    const [lower, upper] = Object.values(s.getState().elementsById) as BuildingElementOpaque[];
    const placed = drawHemieBundle(s.getState(), 'bay', lower, DRAWN_BAY);
    if ('problem' in placed) throw new Error(placed.problem);
    const bayId = getHemieBundle(s.getState().elementsById[placed.anchorId])!.bundle_id;
    const all = () => Object.values(s.getState().elementsById);
    // Placed with no roof of its own.
    expect(getHemieBundleMembers(all(), bayId).map((m) => getHemieBundle(m)!.role)).not.toContain('roof');
    const added = drawRoofPart(s.getState(), partRoofParameters(all(), bayId)!);
    if ('problem' in added) throw new Error(added.problem);
    // Hipped: a slope from each free wall, none from the house wall.
    expect(partRoofMembers(all(), bayId).map((m) => getHemieBundle(m)!.role).sort()).toEqual(['slope:Bay 1 front', 'slope:Bay 1 left side', 'slope:Bay 1 right side']);
    // A blank pitch draws at HEM:EPC's bay pitch, 45° (a conservatory's at 20°).
    expect(partRoofMembers(all(), bayId).map((m) => (m as { pitch?: number }).pitch)).toEqual([45, 45, 45]);
    // Keyed on the part's kind, from its tag (not its id).
    expect(partOutline(all(), bayId)!.part).toBe('bay');
    expect(roofPitchDegrees({}, 'bay')).toBe(45);
    expect(roofPitchDegrees({}, 'conservatory')).toBe(20);
    expect(roofPitchDegrees({}, undefined)).toBe(45);
    // Any pitch: the roof editor's.
    expect(drawRoofPart(s.getState(), { ...roofParameters(s.getState().elementsById[added.anchorId])!, pitchChoice: 40 }, s.getState().elementsById[added.anchorId])).toEqual({ anchorId: added.anchorId });
    expect(partRoofMembers(all(), bayId).every((m) => (m as { pitch?: number }).pitch === 40)).toBe(true);
    const above = drawHemieBundle(s.getState(), 'bay', upper, DRAWN_BAY);
    if ('problem' in above) throw new Error(above.problem);
    drawHemieBundle(s.getState(), 'bay', lower, DRAWN_BAY, s.getState().elementsById[placed.anchorId]);
    expect(partRoofMembers(all(), bayId)).toEqual([]);
    expect(drawRoofPart(s.getState(), partRoofParameters(all(), bayId)!)).toEqual({ problem: 'Bay 1 has a bay above it, which covers it: it has no roof of its own.' });
    expect(hemieBundleMissing(s.getState().elementsById[placed.anchorId], all(), false)).toBeNull();
    // The covered bay keeps its roof's shape and pitch, and gets that roof back when the bay above goes.
    expect((hemieBundleParameters(s.getState().elementsById[placed.anchorId], all()) as BayParameters).coveredRoof).toMatchObject({ part: bayId, pitchChoice: 40 });
    const upperId = getHemieBundle(s.getState().elementsById[above.anchorId])!.bundle_id;
    // A roof that cannot be drawn again (here a room the roof cannot hold) is kept until it can.
    const coveredRoof = () => (hemieBundleParameters(s.getState().elementsById[placed.anchorId], all()) as BayParameters).coveredRoof;
    const setCoveredRoof = (roof: RoofParameters) => {
      const anchor = s.getState().elementsById[placed.anchorId];
      const tag = getHemieBundle(anchor)!;
      s.getState().updateElementsBulk({ [anchor.id]: { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, coveredRoof: roof } } } } });
    };
    const kept = coveredRoof()!;
    setCoveredRoof({ ...kept, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 2.5 });
    for (const id of getHemieBundleMembers(all(), upperId).map((m) => m.id)) s.getState().removeElement(id);
    expect(partRoofMembers(all(), bayId)).toEqual([]);
    expect(coveredRoof()).toMatchObject({ pitchChoice: 40, use: 'room' });
    setCoveredRoof(kept);
    expect(partRoofMembers(all(), bayId).map((m) => (m as { pitch?: number }).pitch)).toEqual([40, 40, 40]);
    expect((hemieBundleParameters(s.getState().elementsById[placed.anchorId], all()) as BayParameters).coveredRoof).toBeUndefined();
  });

  // The face owns a shaped wall's height: a saved lean-to's sides hold the face's height, not the draft's.
  it('edits a saved lean-to conservatory', () => {
    const c = conservatoryWithRoof(FILLED);
    const opened = createGeometryStore({ defaultDefaultsPath: null });
    opened.getState().loadFromCSV(c.s.getState().generateCSV());
    const all = () => Object.values(opened.getState().elementsById);
    const anchor = all().find((e) => getHemieBundle(e)?.role === 'front-wall')!;
    const side = () => all().find((e) => getHemieBundle(e)?.role === 'left-wall') as BuildingElementOpaque;
    const face = side().extra_json?.geometry_face;
    expect(face).toBeDefined();
    const redraw = (p: ConservatoryParameters) => drawHemieBundle(opened.getState(), 'conservatory', hemieBundleHost(anchor, all())!, p, anchor);
    expect(redraw(FILLED)).toEqual({ anchorId: anchor.id });
    expect(redraw({ ...FILLED, roofGlazingFraction: 0.3 })).toEqual({ anchorId: anchor.id });
    expect(side().extra_json?.geometry_face).toEqual(face);
    // The rooflight follows the share; the roof stays the roof part it was.
    const light = all().find((e) => getHemieBundle(e)?.role.startsWith('glazing:')) as Element & { height: number };
    const slope = all().find((e) => getHemieBundle(e)?.role.startsWith('slope:')) as Element & { height: number };
    expect(light.height).toBeCloseTo(slope.height * 0.3, 2);
    // A new pitch, chosen on the roof, gives the sides a new face with its own height.
    const roofAnchor = all().find((e) => roofParameters(e))!;
    expect(drawRoofPart(opened.getState(), { ...roofParameters(roofAnchor)!, pitchChoice: 30 }, roofAnchor)).toEqual({ anchorId: roofAnchor.id });
    expect(side().extra_json?.geometry_face).not.toEqual(face);
  });

  it('refits its roof when its walls change, and deletes and detaches the roof with it', () => {
    const c = conservatoryWithRoof(FILLED);
    const anchor = () => c.s.getState().elementsById[c.anchorId];
    const slope = () => c.roof().find((m) => m.type === 'BuildingElementOpaque')!;
    expect(slope().base_height).toBe(2.4);
    drawHemieBundle(c.s.getState(), 'conservatory', hemieBundleHost(anchor(), c.all())!, { ...FILLED, wallHeight: 2.2 }, anchor());
    expect(slope().base_height).toBe(2.2);
    expect(c.member('left-wall').extra_json?.geometry_face).toMatchObject({ top_profile: [{ t: 0, h: 3.292 }, { t: 1, h: 2.2 }] });
    const ids = deletionSet(c.s.getState().elementsById, [c.anchorId]).ids;
    expect(c.roof().every((m) => ids.includes(m.id))).toBe(true);
    // A bundle's own delete never takes its host wall.
    expect(ids).not.toContain(hemieBundleHost(anchor(), c.all())!.id);
    detachHemieBundle(c.s.getState(), c.bundleId);
    expect(c.all().filter((e) => getHemieBundle(e))).toEqual([]);
  });

  it('a user delete of its front wall or a side takes the whole part, with its floor and roof', () => {
    const c = conservatoryWithRoof(FILLED);
    const whole = [...getHemieBundleMembers(c.all(), c.bundleId), ...c.roof()].map((m) => m.id).sort();
    for (const role of ['front-wall', 'left-wall']) {
      expect(deletionSet(c.s.getState().elementsById, [c.member(role).id]).ids.filter((id) => whole.includes(id)).sort()).toEqual(whole);
    }
  });

  it('gives a new bay its own id after an earlier one was renamed', () => {
    const { s, anchorId } = store();
    const anchor = s.getState().elementsById[anchorId];
    s.getState().updateElement(anchorId, { extra_json: { ...anchor.extra_json, hemie_bundle: { ...getHemieBundle(anchor)!, bundle_name: 'Porch' } } });
    // A renamed part keeps its id: a new one on the same wall's name takes the next.
    const ids = Object.values(s.getState().elementsById).flatMap((e) => getHemieBundle(e)?.bundle_id ?? []);
    expect(uniqueBundleId('bay-Wall (S)', ids)).not.toBe(getHemieBundle(anchor)!.bundle_id);
  });

  it('refuses a bay above the ground floor with no bay below on an existing HEM:EPC building', () => {
    const s = createGeometryStore({ defaultDefaultsPath: null });
    s.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
    s.getState().addElements([{ ...host(1), zoneId: s.getState().zones[0]!.id }] as never);
    const upper = Object.values(s.getState().elementsById)[0] as BuildingElementOpaque;
    expect(drawHemieBundle(s.getState(), 'bay', upper, DRAWN_BAY)).toEqual({
      problem: "On an existing building, a bay above the ground floor needs a bay below it. Place that bay first.",
    });
    // One left alone when the bay below goes: a blocking issue on it.
    const lone = asElements(buildBayBundleDraft({ host: host(1), parameters: DRAWN_BAY, existingNames: [], globalOrientationOffset: 0 }).members);
    expect(hemieBundleMissing(lone[0], [host(1), ...lone])).toMatch(/no bay below it/);
    // Off HEM:EPC it takes an exposed floor instead; it still needs its roof.
    expect(hemieBundleMissing(lone[0], [host(1), ...lone], false)).toBe("'Bay 1' has no roof. Add its roof.");
  });

  // `epc` is TargetRules.constructionBands: false on FHS and on a HEM:EPC new build (schemaCache.constructionBands.test).
  it('places an upper bay with no bay below (an oriel) on FHS and a HEM:EPC new build, with an exposed floor', () => {
    const s = createGeometryStore({ defaultDefaultsPath: null });
    s.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
    s.getState().addElements([{ ...host(1), zoneId: s.getState().zones[0]!.id }] as never);
    const upper = Object.values(s.getState().elementsById)[0] as BuildingElementOpaque;
    const placed = drawHemieBundle(s.getState(), 'bay', upper, DRAWN_BAY, undefined, false);
    if ('problem' in placed) throw new Error(placed.problem);
    const all = Object.values(s.getState().elementsById);
    const floor = getHemieBundleMembers(all, getHemieBundle(s.getState().elementsById[placed.anchorId])!.bundle_id)
      .find((m) => getHemieBundle(m)!.role === 'floor');
    expect(floor?.type).toBe('BuildingElementOpaque');
    expect((floor as { pitch?: number }).pitch).toBe(180);
  });

  it('sees stacked bows as a stack: the lower one covered, the upper one over a bay (7 and 9 facets)', () => {
    for (const facets of [7, 9]) {
      const s = createGeometryStore({ defaultDefaultsPath: null });
      s.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
      const zoneId = s.getState().zones[0]!.id;
      s.getState().addElements([{ ...host(0), zoneId }, { ...host(1), zoneId }] as never);
      const [lower, upper] = Object.values(s.getState().elementsById) as BuildingElementOpaque[];
      const bow: BayParameters = { ...DRAWN_BAY, facets, ...bayWindowsAtPlacement('bow') };
      const below = drawHemieBundle(s.getState(), 'bay', lower, bow);
      const above = drawHemieBundle(s.getState(), 'bay', upper, bow);
      if ('problem' in below || 'problem' in above) throw new Error('not placed');
      const all = Object.values(s.getState().elementsById);
      expect(bayCoveredAbove(lower, bow, all)).toBe(true);
      expect(bayOverAir(upper, bow, all)).toBe(false);
      // The upper bow has no exposed floor; the lower one needs no roof.
      const upperId = getHemieBundle(s.getState().elementsById[above.anchorId])!.bundle_id;
      expect(getHemieBundleMembers(all, upperId).map((m) => getHemieBundle(m)!.role)).not.toContain('floor');
      expect(hemieBundleMissing(s.getState().elementsById[below.anchorId], all, false)).toBeNull();
    }
  });

  it('gives an upper bay an exposed floor when its bay below goes, and the floor back to it when one is placed again', () => {
    const s = createGeometryStore({ defaultDefaultsPath: null });
    s.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
    const zoneId = s.getState().zones[0]!.id;
    s.getState().addElements([{ ...host(0), zoneId }, { ...host(1), zoneId }] as never);
    const [lower, upper] = Object.values(s.getState().elementsById) as BuildingElementOpaque[];
    const below = drawHemieBundle(s.getState(), 'bay', lower, DRAWN_BAY);
    const above = drawHemieBundle(s.getState(), 'bay', upper, DRAWN_BAY);
    if ('problem' in below || 'problem' in above) throw new Error('not placed');
    const upperFloor = () => {
      const all = Object.values(s.getState().elementsById);
      return getHemieBundleMembers(all, getHemieBundle(s.getState().elementsById[above.anchorId])!.bundle_id)
        .find((m) => getHemieBundle(m)!.role === 'floor');
    };
    expect(upperFloor()).toBeUndefined();
    const lowerId = getHemieBundle(s.getState().elementsById[below.anchorId])!.bundle_id;
    for (const id of getHemieBundleMembers(Object.values(s.getState().elementsById), lowerId).map((m) => m.id)) s.getState().removeElement(id);
    expect(upperFloor()).toMatchObject({ type: 'BuildingElementOpaque', pitch: 180, area: 1.2 });
    const wall = Object.values(s.getState().elementsById).find((e) => e.name === 'Wall (S)') as BuildingElementOpaque;
    drawHemieBundle(s.getState(), 'bay', wall, DRAWN_BAY);
    expect(upperFloor()).toBeUndefined();
  });

  it('draws the exposed floor of a saved bay over outside air on open, and says so', () => {
    const s = createGeometryStore({ defaultDefaultsPath: null });
    s.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
    const zoneId = s.getState().zones[0]!.id;
    // As saved before an upper bay over outside air took a floor.
    const members = buildBayBundleDraft({ host: host(1), parameters: DRAWN_BAY, existingNames: [], globalOrientationOffset: 0 }).members;
    s.getState().writeAs('derived', () => s.getState().addElements([
      { ...host(1), zoneId },
      ...members.map((m) => ({ ...m.updates, name: m.name, type: m.type, zoneId, parent_element: m.parent_element })),
    ] as never));
    const csv = s.getState().generateCSV({ allowUnresolvedMigration: true });
    expect(csv).not.toContain('Bay 1 floor');
    const opened = createGeometryStore({ defaultDefaultsPath: null });
    const result = opened.getState().loadFromCSV(csv);
    const floor = Object.values(opened.getState().elementsById).find((e) => e.name === 'Bay 1 floor');
    expect(floor).toMatchObject({ type: 'BuildingElementOpaque', pitch: 180, area: 1.2 });
    expect(result.notices.join('\n')).toContain('Bay 1 floor changed from none to exposed floor 1.2 m²');
    // Saved with its floor, it opens unchanged.
    const again = createGeometryStore({ defaultDefaultsPath: null }).getState().loadFromCSV(opened.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(again.notices.join('\n')).not.toContain('Bay 1 floor');
  });

  it('chooses the ground floor a bay floor extends as the converter does', () => {
    // The fixture the converter's join_bay_floors test also reads.
    const fixture = JSON.parse(readFileSync(join(import.meta.dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/bay_floor_ground.json'), 'utf8')) as {
      cases: Array<{ case: string; floors: Array<{ name: string; zone: string; coords: number[][] }>; bay: { zone: string; coords: number[][] }; ground: string | null }>;
    };
    const at = (coords: number[][]) => coords.map(([x, y, z]) => ({ x: x!, y: y!, z: z! }));
    for (const { case: name, floors, bay, ground } of fixture.cases) {
      const elements = [
        ...floors.map((f) => ({ id: f.name, name: f.name, type: 'BuildingElementGround', zoneId: f.zone, coordinates: at(f.coords), floor_type: 'Slab_no_edge_insulation' })),
        { id: 'bay', name: 'Bay floor', type: 'BuildingElementGround', zoneId: bay.zone, coordinates: at(bay.coords),
          floor_type: 'Slab_no_edge_insulation', extra_json: { hemie_bundle: { kind: 'bay', role: 'floor', bundle_id: 'b' } } },
      ] as unknown as Element[];
      expect(bayFloorGround(elements.at(-1)!, elements)?.name ?? null, name).toBe(ground);
      // With no ground floor chosen, opening drops nothing from the bay floor.
      if (!ground) expect(bayFloorConstructionOnOpen({ elementsById: Object.fromEntries(elements.map((e) => [e.id, e])) }).lines, name).toEqual([]);
    }
  });

  it('drops a saved bay floor\'s copy of its ground floor\'s construction on open, keeps a value that differs, and says so', () => {
    // As saved before a bay floor took its ground floor's construction: each value a copy of 'Floor', but its U-value.
    const csv = readFileSync(join(import.meta.dirname, '../../../../../apps/cli/src/__tests__/fixtures/bungalow_box_bay.csv'), 'utf8')
      .replace(/^(Bay 1 floor,.*)""u_value"":0\.13/m, '$1""u_value"":0.2');
    // The file pins HEM:EPC: the host gives its rules, which ask whether the building exists.
    const schemaPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ requiredMetadataRows: ['IsExistingBuilding'], modelProfile: 'epc' as const }) };
    const opened = createGeometryStore({ defaultDefaultsPath: null, schemaPort });
    const result = opened.getState().loadFromCSV(csv);
    const elements = Object.values(opened.getState().elementsById);
    const floor = elements.find((e) => e.name === 'Bay 1 floor') as BuildingElementGround;
    expect(floor.floor_type).toBeUndefined();
    expect(floor.thickness_walls).toBeUndefined();
    for (const key of ['areal_heat_capacity', 'mass_distribution_class', 'thermal_resistance_floor_construction', 'psi_wall_floor_junc']) {
      expect(floor.extra_json).not.toHaveProperty(key);
    }
    expect(floor.extra_json?.u_value).toBe(0.2);
    // One line per value, so the notice counts each.
    const lines = result.notices.join('\n').replace(/\.$/, '').split(/\n|; /).filter((line) => line.startsWith('Bay 1 floor '));
    expect(lines).toEqual(['floor type', 'wall thickness', 'heat capacity per area', 'mass distribution', 'floor construction thermal resistance', 'wall-floor junction psi']
      .map((label) => `Bay 1 floor ${label} is now taken from ground floor 'Floor', because it was a copy of the ground floor's value`));
    // It still takes the ground floor's, as the converter gives it, with its own U-value.
    expect(bayFloorConstruction(floor, elements)).toMatchObject({ floor_type: 'Slab_no_edge_insulation', thickness_walls: 0.3,
      extra_json: { u_value: 0.2, thermal_resistance_floor_construction: 6.12 } });
    // Saved, it opens unchanged.
    const again = createGeometryStore({ defaultDefaultsPath: null, schemaPort }).getState().loadFromCSV(opened.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(again.notices.join('\n')).not.toContain('Bay 1 floor');
  });

  it('keeps the preset a bay floor names, and gives a bay none of its ground floor\'s', () => {
    // The preset an element follows is its own, as the converter's bay join keeps it.
    const csv = readFileSync(join(import.meta.dirname, '../../../../../apps/cli/src/__tests__/fixtures/bungalow_box_bay.csv'), 'utf8')
      .replace(/^(Floor,.*?)""areal_heat_capacity""/m, '$1""preset_id"":""p1"",""areal_heat_capacity""')
      .replace(/^(Bay 1 floor,.*?)""areal_heat_capacity""/m, '$1""preset_id"":""p1"",""areal_heat_capacity""');
    expect(csv.match(/preset_id/g)).toHaveLength(2);
    const opened = createGeometryStore({ defaultDefaultsPath: null });
    const result = opened.getState().loadFromCSV(csv);
    const elements = Object.values(opened.getState().elementsById);
    const bay = elements.find((e) => e.name === 'Bay 1 floor') as BuildingElementGround;
    expect(bay.extra_json?.preset_id).toBe('p1');
    expect(result.notices.join('\n')).not.toContain('preset');
    const { preset_id: _named, ...rest } = bay.extra_json as Record<string, unknown>;
    void _named;
    expect(bayFloorConstruction({ ...bay, extra_json: rest } as BuildingElementGround, elements).extra_json).not.toHaveProperty('preset_id');
  });

  it('keeps a saved bay with no roof as entered', () => {
    const p = bayParameters({ ...SAVED_BAY, roof: 'none' } as never);
    expect(p.roof).toBe('none');
    const members = buildBayBundleDraft({ host: host(), parameters: p, existingNames: [], globalOrientationOffset: 0 }).members;
    expect(roles(members)).not.toContain('roof');
    const anchor = asElements(members)[0];
    expect(hemieBundleMissing(anchor, [host(), anchor])).toBeNull();
  });

  it('says so when the wall it split is moved off its line', () => {
    const { s, anchorId } = store();
    const piece = Object.values(s.getState().elementsById).find((e) => e.name === 'Wall (S)')!;
    s.getState().updateElement(piece.id, { coordinates: [{ x: 0, y: -1, z: 0 }, { x: 2, y: -1, z: 0 }] });
    const all = Object.values(s.getState().elementsById);
    expect(hemieBundleHostProblem(s.getState().elementsById[anchorId], all)).toMatch(/moved off the line/);
  });

  it('reshapes a conservatory when its floor\'s corner is dragged, in the same undo step', () => {
    const s = createGeometryStore({ defaultDefaultsPath: null });
    s.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
    const zoneId = s.getState().zones[0]!.id;
    s.getState().addElements([{ ...host(), zoneId }] as never);
    const wall = Object.values(s.getState().elementsById)[0] as BuildingElementOpaque;
    const footprint = [{ along: 1, out: 0 }, { along: 1, out: 3 }, { along: 4, out: 3 }, { along: 4, out: 0 }];
    const placed = drawHemieBundle(s.getState(), 'conservatory', wall, {
      footprint, roof: 'flat', conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5,
    });
    if ('problem' in placed) throw new Error(placed.problem);
    const members = () => getHemieBundleMembers(Object.values(s.getState().elementsById), getHemieBundle(s.getState().elementsById[placed.anchorId])!.bundle_id);
    const floor = members().find((m) => getHemieBundle(m)!.role === 'floor')!;
    // The front-right corner pulled 1 m further out: a canted front.
    const coordinates = floor.coordinates.map((p, i) => (i === 2 ? { ...p, y: -4 } : p));
    vi.useFakeTimers();
    try {
      vi.runAllTimers();
      s.getState().updateElement(floor.id, { coordinates });
      vi.runAllTimers();
    } finally {
      vi.useRealTimers();
    }
    const anchor = s.getState().elementsById[placed.anchorId];
    expect((getHemieBundle(anchor)!.parameters as ConservatoryParameters).footprint).toEqual([
      { along: 1, out: 0 }, { along: 1, out: 3 }, { along: 4, out: 4 }, { along: 4, out: 0 },
    ]);
    const right = members().find((m) => getHemieBundle(m)!.role === 'right-wall')!;
    expect(right.coordinates.map((p) => p.y)).toEqual([-4, 0]);
    expect((members().find((m) => getHemieBundle(m)!.role === 'floor')!.area)).toBeCloseTo(10.5, 3);
    // One undo puts the corner and the conservatory back together.
    s.getState().undo();
    expect((getHemieBundle(s.getState().elementsById[placed.anchorId])!.parameters as ConservatoryParameters).footprint).toEqual(footprint);
    expect(members().find((m) => getHemieBundle(m)!.role === 'right-wall')!.coordinates.map((p) => p.y)).toEqual([-3, 0]);
  });

  it('keeps a bay window the user resized: its size is typed for its facet, and it is placed again centred on the facet, in the same undo step', () => {
    const { s, anchorId } = store();
    const anchor = () => s.getState().elementsById[anchorId];
    const all = () => Object.values(s.getState().elementsById);
    drawHemieBundle(s.getState(), 'bay', hemieBundleHost(anchor(), all())!, { ...DRAWN_BAY, frontWindow: {} }, anchor());
    const front = () => all().find((e) => getHemieBundle(e)?.role === 'front-window') as Element & { width: number; height: number };
    expect(front().width).toBe(1.7);
    vi.useFakeTimers();
    try {
      vi.runAllTimers();
      s.getState().updateElement(front().id, { width: 1, height: 1.2 });
      vi.runAllTimers();
    } finally {
      vi.useRealTimers();
    }
    expect((hemieBundleParameters(anchor(), all()) as BayParameters).frontWindow).toEqual({ width: 1, height: 1.2 });
    // Centred on the 2 m front (x 2 to 4), centred on the 2.8 m bay height.
    expect(front().coordinates.map((q) => Math.round(q.x * 1000) / 1000)).toEqual([2.5, 3.5]);
    expect(front().base_height).toBe(0.8);
    // One undo takes the resize and what followed it.
    s.getState().undo();
    expect(front().width).toBe(1.7);
    expect((hemieBundleParameters(anchor(), all()) as BayParameters).frontWindow).toEqual({});
  });

  it('says once per bundle that it cannot be drawn on its moved host, not on every drag frame', () => {
    // The eaves follow the host wall's height: a lower host puts them below the dwarf wall.
    const { s, wall } = wallStore();
    const placed = drawHemieBundle(s.getState(), 'conservatory', wall, { ...FILLED, wallHeight: undefined });
    if ('problem' in placed) throw new Error(placed.problem);
    const hostId = () => wall.id;
    vi.mocked(showNotice).mockClear();
    for (const height of [0.5, 0.45, 0.4]) s.getState().updateElement(hostId(), { height });
    expect(vi.mocked(showNotice).mock.calls).toHaveLength(1);
    // The gesture ends (its undo step is saved): the next gesture that cannot draw it is told again.
    s.getState().saveToHistory('test');
    s.getState().updateElement(hostId(), { height: 0.35 });
    expect(vi.mocked(showNotice).mock.calls).toHaveLength(2);
    vi.mocked(showNotice).mockClear();
    // Once it fits again, the next time it does not is said again.
    s.getState().updateElement(hostId(), { height: 2.8 });
    s.getState().updateElement(hostId(), { height: 0.5 });
    expect(vi.mocked(showNotice).mock.calls).toHaveLength(1);
  });

  it('types only the size the user changed on a bay window, and puts back a window wider than its facet with the reason', () => {
    const { s, anchorId } = store();
    const anchor = () => s.getState().elementsById[anchorId];
    const all = () => Object.values(s.getState().elementsById);
    drawHemieBundle(s.getState(), 'bay', hemieBundleHost(anchor(), all())!, { ...DRAWN_BAY, frontWindow: {} }, anchor());
    const front = () => all().find((e) => getHemieBundle(e)?.role === 'front-window') as Element & { width: number; height: number };
    const edit = (patch: Partial<{ width: number; height: number }>) => {
      vi.useFakeTimers();
      try {
        vi.runAllTimers();
        s.getState().updateElement(front().id, patch);
        vi.runAllTimers();
      } finally {
        vi.useRealTimers();
      }
    };
    edit({ width: 1 });
    expect((hemieBundleParameters(anchor(), all()) as BayParameters).frontWindow).toEqual({ width: 1 });
    vi.mocked(showNotice).mockClear();
    edit({ width: 5 });
    expect(front().width).toBe(1);
    expect((hemieBundleParameters(anchor(), all()) as BayParameters).frontWindow).toEqual({ width: 1 });
    expect(vi.mocked(showNotice).mock.calls).toEqual([['Give the front window a width above 0 m and no more than the front facet (2 m).']]);
    // The next edit still works.
    edit({ height: 1 });
    expect((hemieBundleParameters(anchor(), all()) as BayParameters).frontWindow).toEqual({ width: 1, height: 1 });
  });

  describe('a wall glazing the user resized', () => {
    const FOOTPRINT = [{ along: 1, out: 0 }, { along: 1, out: 3 }, { along: 4, out: 3 }, { along: 4, out: 0 }];
    const sized = () => {
      const c = conservatoryWithRoof({ ...FILLED, footprint: FOOTPRINT });
      vi.useFakeTimers();
      try {
        vi.runAllTimers();
        // The front glazing made a 1.2 × 1.0 window from 0.9 m, on its own element.
        c.s.getState().updateElement(c.member('front-glazing').id, { width: 1.2, height: 1, base_height: 0.9 });
        vi.runAllTimers();
      } finally {
        vi.useRealTimers();
      }
      const redraw = (p: Partial<ConservatoryParameters>) => {
        const anchor = c.s.getState().elementsById[c.anchorId];
        const drawn = drawHemieBundle(c.s.getState(), 'conservatory', hemieBundleHost(anchor, c.all())!, { ...hemieBundleParameters(anchor, c.all()), ...p } as ConservatoryParameters, anchor);
        if ('problem' in drawn) throw new Error(drawn.problem);
      };
      return { ...c, redraw };
    };
    /** Where a member's line runs, to 3 decimals. */
    const line = (e: Element) => e.coordinates.map((q) => [Math.round(q.x * 1000) / 1000, Math.round(q.y * 1000) / 1000]);
    /** The point at `t` of the way along a wall's line. */
    const along = (e: Element, t: number) => {
      const [a, b] = e.coordinates;
      return [Math.round((a.x + t * (b.x - a.x)) * 1000) / 1000, Math.round((a.y + t * (b.y - a.y)) * 1000) / 1000];
    };

    it('keeps its size; a new dwarf wall applies to the rest', () => {
      const c = sized();
      expect(getHemieBundle(c.member('front-glazing'))!.sized).toBe(true);
      expect(getHemieBundle(c.member('left-glazing'))!.sized).toBeUndefined();
      c.redraw({ dwarfWallHeight: 0.9 });
      expect(c.member('front-glazing')).toMatchObject({ width: 1.2, height: 1, base_height: 0.9 });
      expect(getHemieBundle(c.member('front-glazing'))!.sized).toBe(true);
      // The others follow the new dwarf wall: from 0.9 m to the 2.4 m eaves.
      expect(c.member('left-glazing')).toMatchObject({ base_height: 0.9, height: 1.5 });
      expect(c.member('right-glazing')).toMatchObject({ base_height: 0.9, height: 1.5 });
    });

    it('a floor corner dragged: its size, centred on its wall where the wall is now', () => {
      const c = sized();
      // The front's east corner out to 5 m along and 4 m out: the front wall is 4.12 m long and turned.
      c.redraw({ footprint: [FOOTPRINT[0], FOOTPRINT[1], { along: 5, out: 4 }, FOOTPRINT[3]] });
      const wall = c.member('front-wall');
      const glazing = c.member('front-glazing');
      expect(glazing).toMatchObject({ width: 1.2, height: 1, base_height: 0.9, orientation360: wall.orientation360 });
      const t = 0.6 / Math.hypot(4, 1);
      expect(line(glazing)).toEqual([along(wall, 0.5 - t), along(wall, 0.5 + t)]);
      expect(getHemieBundle(glazing)!.sized).toBe(true);
    });

    it('a corner added: each role is another wall, so it follows the dwarf wall again', () => {
      const c = sized();
      c.redraw({ footprint: [FOOTPRINT[0], FOOTPRINT[1], { along: 2.5, out: 3.5 }, FOOTPRINT[2], FOOTPRINT[3]] });
      const wall = c.member('front-wall');
      const glazing = c.member('front-glazing');
      expect(getHemieBundle(glazing)!.sized).toBeUndefined();
      expect(glazing).toMatchObject({ width: wall.width, base_height: 0.6, height: 1.8 });
      expect(line(glazing)).toEqual(line(wall));
    });
  });

  it('deleting a wall takes only the bay in its own zone when another zone has a wall of the same name', () => {
    const { s, wall, anchorId } = store();
    s.getState().addZone({ name: 'Garage', floorArea: 20, height: 2.8, volume: 56 });
    const zoneB = s.getState().zones[1]!.id;
    s.getState().addElements([{ ...host(), zoneId: zoneB }] as never);
    const wallB = Object.values(s.getState().elementsById).find((e) => e.zoneId === zoneB) as BuildingElementOpaque;
    expect(wallB.name).toBe(wall.name);
    const placed = drawHemieBundle(s.getState(), 'bay', wallB, DRAWN_BAY);
    if ('problem' in placed) throw new Error(placed.problem);
    const all = s.getState().elementsById;
    expect(deletionSet(all, [wallB.id]).ids).toContain(placed.anchorId);
    expect(deletionSet(all, [wallB.id]).ids).not.toContain(anchorId);
    expect(deletionSet(all, [wall.id]).ids).toContain(anchorId);
    expect(deletionSet(all, [wall.id]).ids).not.toContain(placed.anchorId);
  });

  it('a whole bay goes at once, named with its count, and one Undo brings it back', () => {
    const { s, anchorId } = store();
    s.getState().seedHistory('load');
    const names = () => Object.values(s.getState().elementsById).map((element) => element.name).sort();
    const members = getHemieBundleMembers(Object.values(s.getState().elementsById), getHemieBundle(s.getState().elementsById[anchorId])!.bundle_id);
    const before = names();
    deleteWithUndo(s, members.map((member) => member.id), { part: 'Bay 1' });
    expect(Object.values(s.getState().elementsById).filter((element) => getHemieBundle(element))).toEqual([]);
    expect(currentUndoToast()).toMatchObject({ message: `Deleted 'Bay 1' (${members.length} elements).`, at: 'canvas' });
    undoOfferedChange();
    // Undo reloads the document: the elements come back by name.
    expect(names()).toEqual(before);
  });

  it('follows a renamed host wall', () => {
    const { s, wall, anchorId } = store();
    s.getState().updateElement(wall.id, { name: 'Front wall' });
    expect(getHemieBundle(s.getState().elementsById[anchorId])?.host_wall).toBe('Front wall');
  });

  it('detaches into ordinary elements, and deletes with its host', () => {
    const { s, wall, anchorId } = store();
    const tag = getHemieBundle(s.getState().elementsById[anchorId])!;
    expect(deletionSet(s.getState().elementsById, [wall.id])).toMatchObject({ names: ['Bay 1'] });
    expect(deletionSet(s.getState().elementsById, [wall.id]).ids).toHaveLength(5);
    // The toast counts what the bay adds to the one wall asked for.
    expect(deletionMessage(s.getState().elementsById, [wall.id])).toBe("Deleted 'Wall (S)' and 4 elements with it.");
    detachHemieBundle(s.getState(), tag.bundle_id);
    const all = Object.values(s.getState().elementsById);
    expect(all.filter((e) => getHemieBundle(e))).toEqual([]);
    // The bay's four members (no roof until one is added) and the two walls either side of its opening.
    expect(all).toHaveLength(6);
  });
});

describe('the host wall split where a part adjoins it', () => {
  const setup = (extra: Array<Record<string, unknown>> = []) => {
    const s = createGeometryStore({ defaultDefaultsPath: null });
    s.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
    const zoneId = s.getState().zones[0]!.id;
    s.getState().addElements([{ ...host(), zoneId }, ...extra.map((e) => ({ zoneId, ...e }))] as never);
    const wall = Object.values(s.getState().elementsById).find((e) => e.name === 'Wall (S)') as BuildingElementOpaque;
    return { s, wall };
  };
  const walls = (s: ReturnType<typeof setup>['s']) => Object.values(s.getState().elementsById)
    .filter((e) => e.type === 'BuildingElementOpaque' && !getHemieBundle(e) && e.coordinates.length === 2)
    .map((e) => ({ name: e.name, x: e.coordinates.map((p) => p.x), base: (e as BuildingElementOpaque).base_height, height: (e as BuildingElementOpaque).height }))
    .sort((a, b) => a.x[0] - b.x[0]);
  const window = (name: string, x0: number, x1: number) => ({
    name, type: 'BuildingElementTransparent', parent_element: 'Wall (S)', coordinates: [{ x: x0, y: 0, z: 0 }, { x: x1, y: 0, z: 0 }],
    width: x1 - x0, height: 1.2, area: (x1 - x0) * 1.2, pitch: 90, orientation360: 180, base_height: 0.9,
  });

  it('takes a bay\'s opening out of the wall, so no area is netted and the wall after it is its own', () => {
    const { s, wall } = setup([window('W east', 4.5, 5.5)]);
    const placed = drawHemieBundle(s.getState(), 'bay', wall, DRAWN_BAY);
    if ('problem' in placed) throw new Error(placed.problem);
    // The 6 m wall less the 2 m opening: 0–2 m and 4–6 m, each 2.8 m high.
    expect(walls(s)).toEqual([
      { name: 'Wall (S)', x: [0, 2], base: 0, height: 2.8 },
      { name: 'Wall (S) (2)', x: [4, 6], base: 0, height: 2.8 },
    ]);
    expect(s.getState().elementsById[placed.anchorId].extra_json).not.toHaveProperty('parent_netting_area');
    expect(Object.values(s.getState().elementsById).find((e) => e.name === 'W east')).toMatchObject({
      parent_element: 'Wall (S) (2)', coordinates: [{ x: 4.5 }, { x: 5.5 }],
    });
    expect(getHostSplit(Object.values(s.getState().elementsById).find((e) => e.name === 'Wall (S)'))).toMatchObject({ piece: 'start', host: true });
  });

  it('keeps the wall above a bay lower than it, as a strip over the opening', () => {
    const { s, wall } = setup();
    const placed = drawHemieBundle(s.getState(), 'bay', wall, { ...DRAWN_BAY, wallHeight: 2.4 });
    if ('problem' in placed) throw new Error(placed.problem);
    expect(walls(s)).toEqual([
      { name: 'Wall (S)', x: [0, 2], base: 0, height: 2.8 },
      { name: 'Wall (S) over the bay (2)', x: [2, 4], base: 2.4, height: 0.4 },
      { name: 'Wall (S) (2)', x: [4, 6], base: 0, height: 2.8 },
    ]);
  });

  const internalWalls = (s: ReturnType<typeof setup>['s']) => Object.values(s.getState().elementsById)
    .filter((e) => e.type === 'BuildingElementAdjacentConditionedSpace');
  const LEAN_TO: ConservatoryParameters = {
    footprint: [{ along: 1, out: 0 }, { along: 1, out: 3 }, { along: 4, out: 3 }, { along: 4, out: 0 }],
    roof: 'flat', conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5,
  };

  it("keeps a conservatory's span as an internal wall with the host wall's height and construction, which follows and goes with the part", () => {
    const { s } = setup();
    const wall = Object.values(s.getState().elementsById).find((e) => e.name === 'Wall (S)') as BuildingElementOpaque;
    // The host's layers (an external wall's) stay with the host.
    s.getState().updateElement(wall.id, { u_value: 0.3, areal_heat_capacity: 190000, mass_distribution_class: 'IE', extra_json: { ...wall.extra_json, vulcan_assembly_v1: { schemaVersion: 1 } } } as never);
    const placed = drawHemieBundle(s.getState(), 'conservatory', s.getState().elementsById[wall.id] as BuildingElementOpaque, LEAN_TO);
    if ('problem' in placed) throw new Error(placed.problem);
    const [kept] = internalWalls(s);
    expect(internalWalls(s)).toHaveLength(1);
    expect(kept).toMatchObject({
      name: 'Conservatory 1 internal wall', coordinates: [{ x: 1, y: 0 }, { x: 4, y: 0 }], height: 2.8, base_height: 0, pitch: 90, area: 16.8, parent_element: null,
      // Both faces of 3 m × 2.8 m, as the save writes it. The whole wall's construction: R = 1/U − Rsi − Rse = 1/0.3 − 0.1311 − 0.0414, not the U an
      // external wall's surfaces give it.
      extra_json: { thermal_resistance_construction: 3.1608, areal_heat_capacity: 190000, mass_distribution_class: 'IE', construction_basis: 'full' },
    });
    expect(kept).not.toHaveProperty('orientation360');
    expect(kept).not.toHaveProperty('u_value');
    expect(kept.extra_json).not.toHaveProperty('u_value');
    expect(kept.extra_json).not.toHaveProperty('vulcan_assembly_v1');
    expect(getHemieBundle(kept)).toMatchObject({ kind: 'conservatory', role: 'partition' });
    // The user's own value stays through a reshape; the wall follows the span.
    s.getState().updateElement(kept.id, { extra_json: { ...kept.extra_json, areal_heat_capacity: 75000 } });
    const anchor = s.getState().elementsById[placed.anchorId];
    const all = Object.values(s.getState().elementsById);
    const moved = drawHemieBundle(s.getState(), 'conservatory', hemieBundleHost(anchor, all)!, {
      ...LEAN_TO, footprint: [{ along: 2, out: 0 }, { along: 2, out: 3 }, { along: 5, out: 3 }, { along: 5, out: 0 }],
    }, anchor);
    if ('problem' in moved) throw new Error(moved.problem);
    expect(internalWalls(s)).toEqual([expect.objectContaining({ id: kept.id, coordinates: [{ x: 2, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }], extra_json: expect.objectContaining({ areal_heat_capacity: 75000 }) })]);
    s.getState().removeElements(deletionSet(s.getState().elementsById, [placed.anchorId]).ids);
    expect(internalWalls(s)).toEqual([]);
  });

  it('deletes the kept internal wall alone: the conservatory stays, one undo brings the wall back, and a redraw draws no wall', () => {
    const { s, wall } = setup();
    const placed = drawHemieBundle(s.getState(), 'conservatory', wall, LEAN_TO);
    if ('problem' in placed) throw new Error(placed.problem);
    const anchor = () => Object.values(s.getState().elementsById).find((e) => e.name === 'Conservatory 1 front')!;
    const members = () => getHemieBundleMembers(Object.values(s.getState().elementsById), getHemieBundle(anchor())!.bundle_id);
    const before = members().length;
    // The store sequence the canvas runs (GeometryCanvas, changeWithUndo), in one undo step. It tests that
    // sequence, not the canvas wiring.
    const remove = () => {
      s.getState().saveToHistory('before');
      const [kept] = internalWalls(s);
      const { ids, names, updates } = deletionSet(s.getState().elementsById, [kept!.id]);
      expect({ ids, names }).toEqual({ ids: [kept!.id], names: [] });
      expect(deletionMessage(s.getState().elementsById, [kept!.id])).toBe("Deleted 'Conservatory 1 internal wall'.");
      s.getState().updateElementsBulk(updates);
      s.getState().removeElements(ids);
      s.getState().saveToHistory('Deleted');
    };
    remove();
    expect(internalWalls(s)).toEqual([]);
    expect(members()).toHaveLength(before - 1);
    expect(getHemieBundle(anchor())!.parameters).toMatchObject({ keepWall: false });
    s.getState().undo();
    expect(internalWalls(s).map((e) => e.name)).toEqual(['Conservatory 1 internal wall']);
    expect(getHemieBundle(anchor())!.parameters).not.toHaveProperty('keepWall');
    // Deleted again and drawn again (a new footprint), it keeps no wall.
    remove();
    const all = Object.values(s.getState().elementsById);
    const moved = drawHemieBundle(s.getState(), 'conservatory', hemieBundleHost(anchor(), all)!, {
      ...hemieBundleParameters(anchor(), all) as ConservatoryParameters, footprint: [{ along: 2, out: 0 }, { along: 2, out: 3 }, { along: 5, out: 3 }, { along: 5, out: 0 }],
    }, anchor());
    if ('problem' in moved) throw new Error(moved.problem);
    expect(internalWalls(s)).toEqual([]);
    expect(members()).toHaveLength(before - 1);
    // A saved file keeps the choice.
    const opened = createGeometryStore({ defaultDefaultsPath: null });
    opened.getState().loadFromCSV(s.getState().generateCSV({ allowUnresolvedMigration: true }));
    const reopened = Object.values(opened.getState().elementsById).find((e) => e.name === 'Conservatory 1 front')!;
    expect(getHemieBundle(reopened)!.parameters).toMatchObject({ keepWall: false });
    expect(Object.values(opened.getState().elementsById).filter((e) => e.type === 'BuildingElementAdjacentConditionedSpace')).toEqual([]);
  });

  it('keeps no internal wall in a bay\'s opening, which is open to the bay', () => {
    const { s, wall } = setup();
    const placed = drawHemieBundle(s.getState(), 'bay', wall, { ...DRAWN_BAY, roof: 'flat' });
    if ('problem' in placed) throw new Error(placed.problem);
    expect(internalWalls(s)).toEqual([]);
  });

  it('refuses a part over a window in the wall', () => {
    const { s, wall } = setup([window('W mid', 2.5, 3.5)]);
    expect(drawHemieBundle(s.getState(), 'bay', wall, DRAWN_BAY)).toEqual({ problem: "'W mid' is in the part of 'Wall (S)' the bay adjoins: move or delete it first." });
    expect(walls(s)).toEqual([{ name: 'Wall (S)', x: [0, 6], base: 0, height: 2.8 }]);
  });

  it('places a part over a thermal bridge along the wall: the bridge is not an opening', () => {
    const { s, wall } = setup([{ ...window('E5 base', 2, 5), type: 'ThermalBridgeLinear' }]);
    expect(drawHemieBundle(s.getState(), 'conservatory', wall, { footprint: [{ along: 2, out: 0 }, { along: 2, out: 2 }, { along: 4, out: 2 }, { along: 4, out: 0 }], conservatoryType: 'non-separated' })).not.toHaveProperty('problem');
  });

  it('joins the wall again when the part is deleted, and splits it again on undo', () => {
    vi.useFakeTimers();
    try {
      const { s, wall } = setup([window('W east', 4.5, 5.5)]);
      vi.runAllTimers();
      const placed = drawHemieBundle(s.getState(), 'conservatory', wall, {
        footprint: [{ along: 1, out: 0 }, { along: 1, out: 3 }, { along: 4, out: 3 }, { along: 4, out: 0 }],
        roof: 'flat', conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5,
      });
      if ('problem' in placed) throw new Error(placed.problem);
      vi.runAllTimers();
      const split = walls(s);
      expect(split.map((w) => w.x)).toEqual([[0, 1], [4, 6]]);
      s.getState().removeElements(deletionSet(s.getState().elementsById, [placed.anchorId]).ids);
      vi.runAllTimers();
      expect(walls(s)).toEqual([{ name: 'Wall (S)', x: [0, 6], base: 0, height: 2.8 }]);
      expect(Object.values(s.getState().elementsById).find((e) => e.name === 'W east')).toMatchObject({
        parent_element: 'Wall (S)', coordinates: [{ x: 4.5 }, { x: 5.5 }],
      });
      expect(getHostSplit(Object.values(s.getState().elementsById).find((e) => e.name === 'Wall (S)'))).toBeNull();
      s.getState().undo();
      expect(walls(s)).toEqual(split);
    } finally {
      vi.useRealTimers();
    }
  });

  const redraw = (s: ReturnType<typeof setup>['s'], anchorId: string, change: Partial<BayParameters>) => {
    const all = Object.values(s.getState().elementsById);
    const anchor = s.getState().elementsById[anchorId];
    const result = drawHemieBundle(s.getState(), 'bay', hemieBundleHost(anchor, all)!, { ...(hemieBundleParameters(anchor, all) as BayParameters), ...change }, anchor);
    if ('problem' in result) throw new Error(result.problem);
  };

  it('moves a placed bay along the wall it split: the wall is split again at the new opening', () => {
    const { s, wall } = setup([window('W east', 4.5, 5.5)]);
    const placed = drawHemieBundle(s.getState(), 'bay', wall, DRAWN_BAY);
    if ('problem' in placed) throw new Error(placed.problem);
    redraw(s, placed.anchorId, { centre: 2.5 });
    expect(walls(s)).toEqual([
      { name: 'Wall (S)', x: [0, 1.5], base: 0, height: 2.8 },
      { name: 'Wall (S) (2)', x: [3.5, 6], base: 0, height: 2.8 },
    ]);
    expect(Object.values(s.getState().elementsById).find((e) => e.name === 'W east')).toMatchObject({ parent_element: 'Wall (S) (2)', coordinates: [{ x: 4.5 }, { x: 5.5 }] });
    expect(getHostSplit(Object.values(s.getState().elementsById).find((e) => e.name === 'Wall (S)'))).toMatchObject({ piece: 'start', host: true, line: [{ x: 0 }, { x: 6 }] });
  });

  it('resizes the opening of a placed bay', () => {
    const { s, wall } = setup();
    const placed = drawHemieBundle(s.getState(), 'bay', wall, DRAWN_BAY);
    if ('problem' in placed) throw new Error(placed.problem);
    redraw(s, placed.anchorId, { openingWidth: 3 });
    expect(walls(s).map((w) => w.x)).toEqual([[0, 1.5], [4.5, 6]]);
  });

  it('splits the wall again when its height changes, so the strip over a low bay fills the gap', () => {
    const { s, wall } = setup();
    const placed = drawHemieBundle(s.getState(), 'bay', wall, { ...DRAWN_BAY, wallHeight: 2.4 });
    if ('problem' in placed) throw new Error(placed.problem);
    s.getState().updateElement(wall.id, { height: 3 } as never);
    expect(walls(s)).toEqual([
      { name: 'Wall (S)', x: [0, 2], base: 0, height: 3 },
      { name: 'Wall (S) over the bay (2)', x: [2, 4], base: 2.4, height: 0.6 },
      { name: 'Wall (S) (2)', x: [4, 6], base: 0, height: 3 },
    ]);
  });

  it('takes no part on a wall that already holds one, split or not', () => {
    const { s, wall } = setup();
    const separated = drawHemieBundle(s.getState(), 'conservatory', wall, {
      footprint: [{ along: 0.5, out: 0 }, { along: 0.5, out: 2 }, { along: 2, out: 2 }, { along: 2, out: 0 }],
      roof: 'flat', conservatoryType: 'separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5,
    });
    if ('problem' in separated) throw new Error(separated.problem);
    const now = Object.values(s.getState().elementsById).find((e) => e.name === 'Wall (S)') as BuildingElementOpaque;
    expect(drawHemieBundle(s.getState(), 'bay', now, { ...DRAWN_BAY, centre: 4, openingWidth: 1 })).toEqual({
      problem: 'This wall already holds a bay or conservatory: place it on another wall, or delete that part first.',
    });
  });

  it('takes no second part on a wall it split, and the first part stays whole', () => {
    const { s, wall } = setup();
    const first = drawHemieBundle(s.getState(), 'bay', wall, { ...DRAWN_BAY, centre: 1.5 });
    if ('problem' in first) throw new Error(first.problem);
    const before = walls(s);
    const piece = Object.values(s.getState().elementsById).find((e) => e.name === 'Wall (S) (2)') as BuildingElementOpaque;
    expect(drawHemieBundle(s.getState(), 'bay', piece, { ...DRAWN_BAY, centre: 2 })).toEqual({
      problem: 'This wall already holds a bay or conservatory: place it on another wall, or delete that part first.',
    });
    expect(walls(s)).toEqual(before);
  });

  it('leaves a split part as it is through an edit elsewhere', () => {
    const { s, wall } = setup([window('W east', 4.5, 5.5)]);
    const placed = drawHemieBundle(s.getState(), 'bay', wall, DRAWN_BAY);
    if ('problem' in placed) throw new Error(placed.problem);
    const bundle = getHemieBundle(s.getState().elementsById[placed.anchorId])!.bundle_id;
    const members = () => getHemieBundleMembers(Object.values(s.getState().elementsById), bundle);
    const kept = members();
    const w = Object.values(s.getState().elementsById).find((e) => e.name === 'W east')!;
    s.getState().updateElement(w.id, { height: 1.0 });
    expect(members()).toEqual(kept);
    expect(members().every((m, i) => m === kept[i])).toBe(true);
  });

  it('undoes placing a part, and its split, in one step', () => {
    vi.useFakeTimers();
    try {
      const { s, wall } = setup([window('W east', 4.5, 5.5)]);
      vi.runAllTimers();
      const placed = drawHemieBundle(s.getState(), 'bay', wall, DRAWN_BAY);
      if ('problem' in placed) throw new Error(placed.problem);
      vi.runAllTimers();
      s.getState().undo();
      expect(walls(s)).toEqual([{ name: 'Wall (S)', x: [0, 6], base: 0, height: 2.8 }]);
      expect(Object.values(s.getState().elementsById).some((e) => getHemieBundle(e))).toBe(false);
      expect(Object.values(s.getState().elementsById).find((e) => e.name === 'W east')).toMatchObject({ parent_element: 'Wall (S)', coordinates: [{ x: 4.5 }, { x: 5.5 }] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('undoes a split in one step', () => {
    vi.useFakeTimers();
    try {
      const { s, wall } = setup([window('W east', 4.5, 5.5)]);
      vi.runAllTimers();
      const split = splitWallAt(s.getState(), wall, { x: 4, y: 0 });
      if ('problem' in split) throw new Error(split.problem);
      vi.runAllTimers();
      s.getState().undo();
      expect(walls(s)).toEqual([{ name: 'Wall (S)', x: [0, 6], base: 0, height: 2.8 }]);
      expect(Object.values(s.getState().elementsById).find((e) => e.name === 'W east')).toMatchObject({ parent_element: 'Wall (S)', coordinates: [{ x: 4.5 }, { x: 5.5 }] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('splits a wall where it is clicked, its openings past the point going with the new wall', () => {
    const { s, wall } = setup([window('W east', 4.5, 5.5)]);
    const split = splitWallAt(s.getState(), wall, { x: 4, y: 0.05 });
    if ('problem' in split) throw new Error(split.problem);
    expect(walls(s)).toEqual([
      { name: 'Wall (S)', x: [0, 4], base: 0, height: 2.8 },
      { name: 'Wall (S) (2)', x: [4, 6], base: 0, height: 2.8 },
    ]);
    expect(s.getState().elementsById[split.id].name).toBe('Wall (S) (2)');
    expect(Object.values(s.getState().elementsById).find((e) => e.name === 'W east')).toMatchObject({
      parent_element: 'Wall (S) (2)', coordinates: [{ x: 4.5 }, { x: 5.5 }],
    });
    const again = Object.values(s.getState().elementsById).find((e) => e.name === 'Wall (S) (2)') as BuildingElementOpaque;
    expect(splitWallAt(s.getState(), again, { x: 5, y: 0 })).toEqual({ problem: "'W east' is where the wall would split: split it beside the opening." });
  });

  it('leaves the wall split when the part is detached', () => {
    const { s, wall } = setup();
    const placed = drawHemieBundle(s.getState(), 'bay', wall, DRAWN_BAY);
    if ('problem' in placed) throw new Error(placed.problem);
    detachHemieBundle(s.getState(), getHemieBundle(s.getState().elementsById[placed.anchorId])!.bundle_id);
    expect(walls(s).filter((w) => w.name.startsWith('Wall (S)')).map((w) => w.x)).toEqual([[0, 2], [4, 6]]);
    expect(Object.values(s.getState().elementsById).some((e) => getHostSplit(e))).toBe(false);
  });
});

describe('bundle walls after a CSV round trip', () => {
  it('leave the storey height at the host wall height', () => {
    const source = createGeometryStore({ defaultDefaultsPath: null });
    source.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
    const zoneId = source.getState().zones[0]!.id;
    const wall = { ...host(), zoneId };
    const bay = buildBayBundleDraft({
      host: wall,
      parameters: { ...bayParameters(SAVED_BAY as never), centre: 1.5 },
      existingNames: [wall.name],
      globalOrientationOffset: 0,
    });
    const conservatory = buildConservatoryBundleDraft({
      host: wall,
      parameters: { ...FILLED, centre: 4.5, wallHeight: 2.8 },
      existingNames: [wall.name],
      globalOrientationOffset: 0,
    });
    source.getState().addElements([
      wall,
      ...[...bay.members, ...conservatory.members].map((m) => ({
        ...m.updates, name: m.name, type: m.type, zoneId, parent_element: m.parent_element,
      })),
    ] as never);
    // Its roof: the default lean-to, so its sides rise to the wall.
    const roof = drawRoofPart(source.getState(), partRoofParameters(Object.values(source.getState().elementsById), conservatory.bundleId)!);
    if ('problem' in roof) throw new Error(roof.problem);

    const loaded = createGeometryStore({ defaultDefaultsPath: null });
    loaded.getState().loadFromCSV(source.getState().generateCSV({ allowUnresolvedMigration: true }));
    const elements = Object.values(loaded.getState().elementsById);
    // The profiled side walls come back with their mean height, above the host's.
    const side = elements.find((element) => element.name === 'Conservatory 1 left side')!;
    expect(side.height).toBeGreaterThan(2.8);
    expect(getMaxLineWallHeightOnFloor(0, elements)).toBe(2.8);
  });
});

describe('window sections', () => {
  it('states an opening angle on each part of a section, and reads it back', () => {
    const window = { extra_json: {} } as unknown as Element;
    const extra = withWindowSections(window, [
      { windowType: 'closed', widthFraction: 0.4 },
      { windowType: 'top dual air flow path', openingAngle: 'restricted' },
      { windowType: 'full opening', openingAngle: 'standard' },
    ]);
    expect(extra.window_sections).toEqual([
      { window_type: 'closed', width_fraction: 0.4 },
      { window_type: 'top dual air flow path', window_part_list: [{ opening_angle_category: 'restricted' }, { opening_angle_category: 'restricted' }] },
      { window_type: 'full opening' },
    ]);
    expect(windowSections({ extra_json: extra } as unknown as Element)).toEqual([
      { windowType: 'closed', widthFraction: 0.4 },
      { windowType: 'top dual air flow path', openingAngle: 'restricted' },
      { windowType: 'full opening' },
    ]);
  });
});

describe("a conservatory's roof part", () => {
  it('gives a window the open area of the window as saved: a width to 2 decimals, rounded down', () => {
    // A 45° facet √2 m wide saves as 1.41 m: 1.41 × 1.61 = 2.2701, not √2 × 1.61 = 2.277.
    expect(openAreaOf(Math.SQRT2, 1.61)).toBe(2.27);
    // Rounded down, never up past the window: 1.2 × 0.468 = 0.5616.
    expect(openAreaOf(1.2, 0.468)).toBe(0.561);
    // An exact product stays (no float shortfall): 1.25 × 0.9 = 1.125.
    expect(openAreaOf(1.25, 0.9)).toBe(1.125);
  });

  it('keeps its rooflight on its slope\'s storey through an edit (the slope is shown with the storey below)', () => {
    const c = conservatoryWithRoof(FILLED);
    const [slope, light] = c.roof();
    expect(partOfRoof(light)).toBe(c.bundleId);
    expect(light.coordinates[0].z).toBe(1);
    // An edit that writes its coordinates: the parent-controlled floor rule would put it on storey 0.
    c.s.getState().updateElement(light.id, { coordinates: light.coordinates.map((q) => ({ ...q })) });
    const after = c.s.getState().elementsById[light.id];
    expect(after.coordinates.map((q) => q.z)).toEqual([1, 1]);
    expect(after.floorId).toBe(slope.floorId);
  });

  it('stops before drawing a roof over a conservatory that cannot be drawn, and says why', () => {
    const c = conservatoryWithRoof(FILLED);
    const before = c.roof().map((m) => m.id);
    // A saved fraction the conservatory's own check refuses (as a hand-edited file holds).
    const anchor = c.s.getState().elementsById[c.anchorId];
    const tag = getHemieBundle(anchor)!;
    c.s.getState().updateElement(anchor.id, { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, dwarfWallHeight: 2.5 } } } });
    const roofAnchor = c.roof().find((m) => roofParameters(m))!;
    const drawn = drawRoofPart(c.s.getState(), { ...roofParameters(roofAnchor)!, pitchChoice: 30 }, roofAnchor);
    expect(drawn).toEqual({ problem: expect.stringMatching(/dwarf wall/) });
    // Nothing drawn: the roof as it was.
    expect(c.roof().map((m) => m.id)).toEqual(before);
    expect(c.roof().every((m) => m.type !== 'BuildingElementOpaque' || m.pitch === 20)).toBe(true);
  });
});

describe('openings in a part wall on an existing building', () => {
  /** A bay (a window in each facet) or a conservatory on the south wall, and a window or door drawn by hand. */
  const placed = (kind: 'bay' | 'conservatory') => {
    const { s, wall } = wallStore();
    const p = kind === 'bay' ? { ...DRAWN_BAY, frontWidth: 0.8, ...bayWindowsAtPlacement('canted') } : FILLED;
    const done = drawHemieBundle(s.getState(), kind, wall, p);
    if ('problem' in done) throw new Error(done.problem);
    const all = () => Object.values(s.getState().elementsById);
    const members = () => getHemieBundleMembers(all(), getHemieBundle(s.getState().elementsById[done.anchorId])!.bundle_id);
    const member = (r: string) => members().find((m) => getHemieBundle(m)!.role === r)!;
    const drawByHand = (name: string, on: Element, door = false) => {
      s.getState().addElements([{
        name, type: door ? 'BuildingElementOpaque' : 'BuildingElementTransparent', zoneId: on.zoneId, parent_element: on.name,
        coordinates: on.coordinates, width: 0.4, height: 1, base_height: 0.5, pitch: 90, ...(door ? { is_external_door: true } : {}),
      }] as never);
      return all().find((e) => e.name === name)!;
    };
    return { s, wall, all, members, member, drawByHand };
  };

  it('refuses a window or a door on a conservatory wall, and names the field to set', () => {
    const { all, member } = placed('conservatory');
    const front = member('front-wall');
    expect(partOpeningRefusal(front, 'window', all(), true)).toBe(CONSERVATORY_WALL_WINDOW);
    expect(partOpeningRefusal(front, 'door', all(), true)).toBe(CONSERVATORY_WALL_DOOR);
    expect(CONSERVATORY_WALL_WINDOW).toBe('On an existing building, a conservatory wall is glass above its dwarf wall. Set the dwarf wall on the conservatory.');
    expect(BAY_WALL_SECOND_WINDOW).toMatch(/Window width and Height/);
  });

  it('takes a window or a door in the internal wall a conservatory leaves of its host', () => {
    const { s, wall } = wallStore();
    const done = drawHemieBundle(s.getState(), 'conservatory', wall, FILLED, undefined, true);
    if ('problem' in done) throw new Error(done.problem);
    const all = Object.values(s.getState().elementsById);
    const partition = all.find((e) => getHemieBundle(e)?.role === 'partition');
    expect(partition).toBeDefined();
    expect(isPartDrawnWall(partition)).toBe(true);
    expect(partOpeningRefusal(partition, 'window', all, true)).toBeNull();
    expect(partOpeningRefusal(partition, 'door', all, true)).toBeNull();
  });

  it('locks a part wall\'s shape unless the whole part moves, for a bay and a dormer', () => {
    const { s, all, members, member } = placed('bay');
    const byId = s.getState().elementsById;
    expect(isPartGeometry(member('front-wall'))).toBe(true);
    expect(partGeometryLocked([member('front-wall').id], byId)).toBe(true);
    expect(partGeometryLocked(members().map((m) => m.id), byId)).toBe(false);
    const other = all().find((e) => !getHemieBundle(e) && e.type === 'BuildingElementOpaque')!;
    expect(partGeometryLocked([other.id], byId)).toBe(false);
    const dormer = (id: string, role: string) => ({
      id, name: id, type: 'BuildingElementOpaque', coordinates: [],
      extra_json: { dormer_bundle: { kind: 'dormer', bundle_id: 'd1', host_element_name: 'Roof', role } },
    }) as unknown as Element;
    const withDormer = { ...byId, a: dormer('a', 'front-wall-anchor'), b: dormer('b', 'left-cheek-wall') };
    expect(isPartGeometry(withDormer.b)).toBe(true);
    expect(partGeometryLocked(['b'], withDormer)).toBe(true);
    expect(partGeometryLocked(['a', 'b'], withDormer)).toBe(false);
  });

  it('refuses to duplicate a part member, or an opening its part wall cannot take again', () => {
    const { s, all, member, drawByHand } = placed('bay');
    const byId = () => s.getState().elementsById;
    expect(partDuplicateRefusal([member('front-wall').id], byId(), false)).toBe(PART_NOT_COPIED);
    expect(partDuplicateRefusal([member('front-window').id], byId(), true)).toBe(PART_NOT_COPIED);
    s.getState().removeElements([member('left-window').id]);
    const hand = drawByHand('Hand', member('left-wall'));
    expect(partDuplicateRefusal([hand.id], byId(), true)).toBe(BAY_WALL_SECOND_WINDOW);
    expect(partDuplicateRefusal([hand.id], byId(), false)).toBeNull();
    const other = all().find((e) => !getHemieBundle(e) && e.type === 'BuildingElementOpaque')!;
    expect(partDuplicateRefusal([other.id], byId(), true)).toBeNull();
  });

  it('refuses a door on a bay wall, and a second window on a facet that has one', () => {
    const { s, all, member, drawByHand } = placed('bay');
    expect(partOpeningRefusal(member('front-wall'), 'door', all(), true)).toBe(BAY_WALL_DOOR);
    expect(partOpeningRefusal(member('front-wall'), 'window', all(), true)).toBe(BAY_WALL_SECOND_WINDOW);
    expect(partOpeningRefusal(member('left-wall'), 'window', all(), true)).toBe(BAY_WALL_SECOND_WINDOW);
    // A side with no window of its own takes one; then it has one.
    s.getState().removeElements([member('left-window').id]);
    expect(partOpeningRefusal(member('left-wall'), 'window', all(), true)).toBeNull();
    drawByHand('Hand', member('left-wall'));
    expect(partOpeningRefusal(member('left-wall'), 'window', all(), true)).toBe(BAY_WALL_SECOND_WINDOW);
  });

  it('refuses nothing off the existing building, nor on a wall that is not a part\'s', () => {
    const { all, member, wall } = placed('bay');
    expect(partOpeningRefusal(member('front-wall'), 'door', all(), false)).toBeNull();
    expect(partOpeningRefusal(member('front-wall'), 'window', all(), false)).toBeNull();
    const pieces = all().filter((e) => e.type === 'BuildingElementOpaque' && !getHemieBundle(e));
    expect(pieces.length).toBeGreaterThan(0);
    for (const piece of pieces) expect(partOpeningRefusal(piece, 'door', all(), true)).toBeNull();
    expect(isPartDrawnWall(wall)).toBe(false);
  });

  it('lists the windows and doors drawn by hand in its walls with its members, and deletes those a fix names', () => {
    const { all, members, member, drawByHand } = placed('bay');
    const hand = drawByHand('Hand', member('front-wall'));
    const door = drawByHand('Door', member('right-wall'), true);
    expect(partIssueElements(members(), all()).map((e) => e.name)).toEqual([...members().map((m) => m.name), 'Hand', 'Door']);
    // On the wall: the window drawn by hand goes, the bay's own window stays.
    expect(partFixDeletes(member('front-wall'), all())).toEqual([hand]);
    // On the opening: that opening.
    expect(partFixDeletes(door, all())).toEqual([door]);
  });
});
