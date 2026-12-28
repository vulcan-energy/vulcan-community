// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A lower extension gets its own fitted roof: the storey outline splits where its walls stand at
// different heights (`wallTopRegions`), a Roof click fits the part it lands in, and the lower part's
// roof runs on into the house roof (`intoHouseRoof`). Nothing is stored for it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import { drawHemieBundle, getHemieBundle, refitRoof } from '../hemieBundles';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { drawRoofPart, fitRoofPart, roofParameters, roofRefitOffered, roofToolHover, roofToolTarget, partRoofParameters, rooflessParts, topOver, type RoofParameters, type RoofToolTarget, type StoreyOutline } from '../roofPart';
import { roofHeightAt } from '../fitRoof';
import { buildDormerBundleDraft, getDormerBundleMetadata } from '../dormerGeometry';
import { getRoofCover } from '../elementArea';
import { roofOutline } from './drawnOutline';
import { createGeometryStore } from '../../stores/geometryStore';
import { currentUndoToast, dismissUndoToast } from '../undoToast';
import { registerFakeFabricPresets } from './fakeFabricPresets';
import { asOlderWriter } from './olderWriter';
import { LOWER_PLANS, turnedPlan } from './lowerPlans';
import { elementIssueActions } from '../elementIssueActions';
import { compactElementMessage } from '../../geometry/validation/types';

registerFakeFabricPresets();
afterEach(() => dismissUndoToast());

type Store = ReturnType<typeof createGeometryStore>;
const wall = (name: string, a: [number, number], b: [number, number], height = 2.5, type = 'BuildingElementOpaque') => ({
  name, type, parent_element: null,
  coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
  width: Math.hypot(b[0] - a[0], b[1] - a[1]), height, area: 1, pitch: 90, orientation360: 0, base_height: 0,
});
const floor = (name: string, ring: Array<[number, number]>, floorType = 'Slab_no_edge_insulation') => ({
  name, type: 'BuildingElementGround', parent_element: null, pitch: 180, orientation360: 0, base_height: 0, area: 1, floor_type: floorType,
  coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })),
});

/** A bungalow 8 × 5, its party wall on the west, its rear wall in two (the extension meets the east half). */
const house = () => [
  wall('Front', [0, 0], [8, 0]),
  wall('East', [8, 0], [8, 5]),
  wall('Rear east', [8, 5], [4, 5]),
  wall('Rear west', [4, 5], [0, 5]),
  wall('Party', [0, 5], [0, 0], 2.5, 'BuildingElementPartyWall'),
  floor('Main floor', [[0, 0], [8, 0], [8, 5], [0, 5]]),
];
/** An extension 4 × 3 on the rear with its own floor, its walls `height` high. */
const extension = (height = 2.2, floorType?: string) => [
  wall('Ext east', [8, 5], [8, 8], height),
  wall('Ext rear', [8, 8], [4, 8], height),
  wall('Ext west', [4, 8], [4, 5], height),
  floor('Ext floor', [[4, 5], [8, 5], [8, 8], [4, 8]], floorType),
];

const inMain = { x: 2, y: 2.5 };
const inExtension = { x: 6, y: 6.5 };

const planArea = (ring: Array<{ x: number; y: number }>) => Math.abs(ring.reduce((s, p, i) => {
  const q = ring[(i + 1) % ring.length]!;
  return s + p.x * q.y - q.x * p.y;
}, 0)) / 2;

const store = (): Store => {
  const s = createGeometryStore();
  s.getState().addZone({ name: 'Zone 1', floorArea: 52, height: 2.5, volume: 130 });
  return s;
};
const add = (s: Store, els: object[]) => {
  const zoneId = s.getState().zones[0]!.id;
  s.getState().addElements(els.map((e) => ({ ...e, zoneId })) as never);
};
const all = (s: Store) => Object.values(s.getState().elementsById);
/** The Roof tool's click on F1, as `GeometryCanvas` places it. */
const click = (s: Store, at: { x: number; y: number }) => {
  const target = roofToolTarget(all(s), 0, at) as RoofToolTarget;
  if (!target || 'problem' in target) throw new Error(`no target: ${JSON.stringify(target)}`);
  if (target.taken) return { target, anchorId: null };
  const placed = drawRoofPart(s.getState(), { level: target.level, at } as RoofParameters);
  if ('problem' in placed) throw new Error(placed.problem);
  return { target, anchorId: placed.anchorId };
};
const anchorAt = (s: Store, at: { x: number; y: number }) => all(s).find((e) => {
  const p = roofParameters(e);
  return p && Math.hypot(p.at.x - at.x, p.at.y - at.y) < 1e-6;
})!;
/** The plan area a roof part's slopes cover. */
const slopePlan = (s: Store, anchorId: string) => {
  const id = getHemieBundle(s.getState().elementsById[anchorId])!.bundle_id;
  return all(s).filter((e) => getHemieBundle(e)?.bundle_id === id && e.type === 'BuildingElementOpaque' && (e.coordinates?.length ?? 0) >= 3
    && ((e as { pitch?: number }).pitch ?? 0) < 90).reduce((sum, e) => sum + planArea(e.coordinates), 0);
};
/** A roof's fitted faces at their heights above the ground. */
const facesOf = (s: Store, at: { x: number; y: number }) => {
  const p = roofParameters(anchorAt(s, at))!;
  const outline = roofOutline(all(s), p) as StoreyOutline;
  const fit = fitRoofPart(outline, p);
  if ('problem' in fit) throw new Error(fit.problem);
  return fit.faces.map((f) => ({ ...f, ring: f.ring.map((q) => ({ ...q, z: q.z + outline.eaves })) }));
};

describe('a lower extension gets its own fitted roof', () => {
  it('house roof first, then the extension and its roof, which runs on into the house roof with no gap', () => {
    const s = store();
    add(s, house());
    const main = click(s, inMain).anchorId!;
    expect(slopePlan(s, main)).toBeCloseTo(40, 0);

    add(s, extension());
    const { target, anchorId } = click(s, inExtension);
    expect(target.taken).toBe(false);
    expect(planArea(target.outline.edges.map((e) => e.a))).toBeCloseTo(12, 1);
    // It meets the house wall, which is taller; its eaves are on its own walls.
    expect(target.outline.edges.find((e) => e.wall === 'Rear east')?.fixed).toBe('abuts');
    expect(target.outline.eaves).toBeCloseTo(2.2, 2);
    expect(target.outline.houseRoof?.length).toBeGreaterThan(0);
    // Its slopes run on past the house wall line up the house slope: every point behind the wall
    // line is on the house roof, and the slopes reach over the 2.5 m wall head.
    const houseFaces = facesOf(s, inMain);
    const ext = facesOf(s, inExtension);
    const behind = ext.flatMap((f) => f.ring).filter((q) => q.y < 5 - 1e-3);
    expect(behind.length).toBeGreaterThan(0);
    for (const q of behind) expect(Math.abs(q.z - roofHeightAt(houseFaces, q))).toBeLessThan(0.01);
    expect(Math.max(...ext.flatMap((f) => f.ring).map((q) => q.z))).toBeGreaterThan(2.5);
    expect(slopePlan(s, anchorId!)).toBeGreaterThan(12);
    // The house roof is as it was, and a second click on the extension finds its roof.
    expect(slopePlan(s, main)).toBeCloseTo(40, 0);
    expect(click(s, inExtension).target.taken).toBe(true);
  });

  it('extension roof first: the house roof is fitted to the house only, and the extension roof follows it', () => {
    const s = store();
    add(s, [...house(), ...extension()]);
    const hover = roofToolHover(all(s), 0);
    expect(planArea(hover(inExtension)!.ring)).toBeCloseTo(12, 1);
    expect(planArea(hover(inMain)!.ring)).toBeCloseTo(40, 1);
    const ext = click(s, inExtension).anchorId!;
    const before = slopePlan(s, ext);
    const { target } = click(s, inMain);
    expect(planArea(target.outline.edges.map((e) => e.a))).toBeCloseTo(40, 1);
    // The extension roof runs on into the house roof now drawn.
    expect(slopePlan(s, ext)).toBeGreaterThan(before + 0.5);
    expect(roofRefitOffered(s.getState().elementsById[ext]!, all(s))).toBe(false);
  });

  it('save, reopen and Refit keep both roofs', () => {
    const s = store();
    add(s, [...house(), ...extension()]);
    click(s, inMain);
    click(s, inExtension);
    const saved = s.getState().generateCSV({ allowUnresolvedMigration: true });
    const opened = createGeometryStore();
    opened.getState().loadFromCSV(saved);
    const again = opened.getState().generateCSV({ allowUnresolvedMigration: true });
    // The roofs open as saved (this file's walls take their derived areas on open).
    const roofLines = (t: string) => t.split('\n').filter((l) => l.includes('""kind"":""roof""'));
    expect(roofLines(saved).length).toBeGreaterThan(0);
    expect(roofLines(again)).toEqual(roofLines(saved));
    for (const at of [inMain, inExtension]) {
      const anchor = anchorAt(opened, at);
      expect(roofRefitOffered(anchor, all(opened))).toBe(false);
      const plan = slopePlan(opened, anchor.id);
      const refit = drawRoofPart(opened.getState(), { ...roofParameters(anchor)!, outline: undefined }, anchor);
      if ('problem' in refit) throw new Error(refit.problem);
      expect(slopePlan(opened, anchor.id)).toBeCloseTo(plan, 2);
    }
  });

  it('a pasted copy of the house and extension, and a mirrored house, each get the two roofs', () => {
    const s = store();
    add(s, [...house(), ...extension()]);
    const originals = all(s).map((e) => e.id);
    s.getState().duplicateElements(originals);
    s.getState().removeElements(originals);
    // The copy lands 0.5 m along each axis.
    const shift = (q: { x: number; y: number }) => ({ x: q.x + 0.5, y: q.y + 0.5 });
    click(s, shift(inMain));
    const { target } = click(s, shift(inExtension));
    expect(planArea(target.outline.edges.map((e) => e.a))).toBeCloseTo(12, 1);
    expect(target.outline.lower).toBe(true);
    // Mirrored with its roofs: each roof still fits the part it was fitted to.
    s.getState().mirrorSelectedElements(Object.keys(s.getState().elementsById), 'left-right');
    const roofs = all(s).filter((e) => roofParameters(e));
    expect(roofs).toHaveLength(2);
    for (const anchor of roofs) expect(roofRefitOffered(anchor, all(s))).toBe(false);
  });

  it('an extension open to the house, on its own floor: its own roof, with eaves where no wall is under it', () => {
    const s = store();
    add(s, [...house().filter((e) => e.name !== 'Rear east'), ...extension()]);
    const { target, anchorId } = click(s, inExtension);
    expect(planArea(target.outline.edges.map((e) => e.a))).toBeCloseTo(12, 1);
    expect(target.outline.edges.every((e) => e.fixed !== 'abuts')).toBe(true);
    expect(planArea(click(s, inMain).target.outline.edges.map((e) => e.a))).toBeCloseTo(40, 1);
    // An end wall closes the 0.3 m between its eaves and the house's wall heads over the opening.
    const id = getHemieBundle(s.getState().elementsById[anchorId!])!.bundle_id;
    const ends = all(s).filter((e) => getHemieBundle(e)?.bundle_id === id && (e.coordinates?.length ?? 0) === 2);
    expect(ends.map((e) => ({ y: e.coordinates.map((q) => q.y), height: (e as { height?: number }).height, base: (e as { base_height?: number }).base_height })))
      .toEqual([{ y: [5, 5], height: 0.3, base: 2.2 }]);
  });

  it('a hall whose internal walls stand lower than its external walls is one part of the storey', () => {
    const s = store();
    add(s, [...house(), wall('Hall', [4, 0], [4, 5], 2.2, 'BuildingElementAdjacentConditionedSpace')]);
    const { target } = click(s, inMain);
    expect(planArea(target.outline.edges.map((e) => e.a))).toBeCloseTo(40, 1);
    expect(target.outline.lower).toBeUndefined();
  });

  it('a bungalow with two floor types and walls at one height is one roof', () => {
    const s = store();
    add(s, [...house(), ...extension(2.5, 'Suspended_floor')]);
    const { target } = click(s, inExtension);
    expect(planArea(target.outline.edges.map((e) => e.a))).toBeCloseTo(52, 1);
    expect(target.outline.lower).toBeUndefined();
    expect(click(s, inMain).target.taken).toBe(true);
  });
});

describe('a lower part that meets the house on more than one wall, or whose roof would pass over the house roof', () => {
  /** The house 10 × 6 with an extension 3 m deep round its rear and east sides, its walls 2.2 m. */
  const wrapped = () => {
    const s = store();
    add(s, [
      wall('Front', [0, 0], [10, 0]), wall('East', [10, 0], [10, 6]), wall('Rear', [10, 6], [0, 6]), wall('West', [0, 6], [0, 0]),
      floor('Main floor', [[0, 0], [10, 0], [10, 6], [0, 6]]),
      wall('Wrap front', [10, 0], [13, 0], 2.2), wall('Wrap east', [13, 0], [13, 9], 2.2), wall('Wrap rear', [13, 9], [0, 9], 2.2), wall('Wrap west', [0, 9], [0, 6], 2.2),
      floor('Wrap floor', [[10, 0], [13, 0], [13, 9], [0, 9], [0, 6], [10, 6]]),
    ]);
    return s;
  };
  const inWrap = { x: 11.5, y: 4 };
  const inHouse = { x: 3, y: 3 };
  /** The wrap's highest point on the house's wall lines, over the ground. */
  const atHouseWall = (s: Store) => Math.max(...facesOf(s, inWrap).flatMap((f) => f.ring).filter((q) => (q.x < 10.01 && q.y < 6.01)).map((q) => q.z));

  it('a roof with two wings that would stand open over the house wall is refused by name, and each fix it names works', () => {
    const s = wrapped();
    click(s, inHouse);
    const problem = 'Roof 2 is higher than the roof behind it, and Vulcan cannot join a roof with more than one wing to the roof behind it. Give Roof 2 a lower pitch, or set its Shape to Flat.';
    expect(drawRoofPart(s.getState(), { level: 0, at: inWrap, pitchChoice: 45 })).toEqual({ problem });
    expect(all(s).filter((e) => roofParameters(e))).toHaveLength(1);
    const flat = drawRoofPart(s.getState(), { level: 0, at: inWrap, flat: true });
    if ('problem' in flat) throw new Error(flat.problem);
    expect(slopePlan(s, flat.anchorId)).toBeCloseTo(57, 0);
    expect(drawRoofPart(s.getState(), { ...roofParameters(anchorAt(s, inWrap))!, flat: undefined, pitchChoice: 45 }, anchorAt(s, inWrap))).toEqual({ problem });
    const low = drawRoofPart(s.getState(), { ...roofParameters(anchorAt(s, inWrap))!, flat: undefined, pitchChoice: 5 }, anchorAt(s, inWrap));
    if ('problem' in low) throw new Error(low.problem);
    // 3 m at 5 degrees rises 0.26 m, under the 0.3 m to the house's wall heads.
    expect(atHouseWall(s)).toBeCloseTo(2.2 + 3 * Math.tan((5 * Math.PI) / 180), 2);
  });

  it('with no pitch chosen it takes the steepest pitch that stays under the house roof, as a default nothing stores', () => {
    const s = wrapped();
    click(s, inHouse);
    const { anchorId } = click(s, inWrap);
    const anchor = () => anchorAt(s, inWrap);
    const pitch = () => Math.max(...facesOf(s, inWrap).map((f) => f.pitch));
    expect(roofParameters(anchor())!.pitchChoice).toBeUndefined();
    // HEM:EPC is sent the pitch that is drawn, not the usual default's category.
    expect(getHemieBundle(anchor())!.pitch_choice).toBe(5);
    expect(pitch()).toBe(5);
    expect(currentUndoToast()?.message ?? '').not.toContain('pitch');
    expect(atHouseWall(s)).toBeLessThan(2.5);
    const row = s.getState().generateCSV({ allowUnresolvedMigration: true }).split('\n').find((l) => l.startsWith(`${anchor().name},`))!;
    expect(row).not.toContain('pitchChoice');
    // A typed pitch wins, until it is cleared.
    const set = (pitchChoice: number | undefined) => drawRoofPart(s.getState(), { ...roofParameters(anchor())!, pitchChoice }, anchor());
    expect(set(3)).toMatchObject({ anchorId });
    expect(pitch()).toBe(3);
    expect(set(45)).toHaveProperty('problem');
    expect(set(undefined)).toMatchObject({ anchorId });
    expect(pitch()).toBe(5);
  });

  it('the default pitch is worked out again when the roof behind changes', () => {
    const s = store();
    const ext = [wall('Ext east', [8, 5], [8, 8], 2.2), wall('Ext rear', [8, 8], [0, 8], 2.2), wall('Ext west', [0, 8], [0, 5], 2.2), floor('Ext floor', [[0, 5], [8, 5], [8, 8], [0, 8]])];
    add(s, [...house(), ...ext]);
    click(s, inMain);
    click(s, inExtension);
    const pitch = () => Math.max(...facesOf(s, inExtension).map((f) => f.pitch));
    const first = pitch();
    const main = anchorAt(s, inMain);
    const lower = drawRoofPart(s.getState(), { ...roofParameters(main)!, pitchChoice: 20 }, main);
    if ('problem' in lower) throw new Error(lower.problem);
    expect(lower.refitted).toEqual(['Roof 2']);
    expect(pitch()).toBeLessThan(first);
    expect(roofParameters(anchorAt(s, inExtension))!.pitchChoice).toBeUndefined();
    expect(roofRefitOffered(anchorAt(s, inExtension), all(s))).toBe(false);
    // The house roof raised again: Refit draws it at the new default, and chooses none.
    const raised = drawRoofPart(s.getState(), { ...roofParameters(anchorAt(s, inMain))!, pitchChoice: undefined }, anchorAt(s, inMain));
    if ('problem' in raised) throw new Error(raised.problem);
    const refitted = refitRoof(s, anchorAt(s, inExtension).id, false);
    if ('problem' in refitted) throw new Error(refitted.problem);
    expect(pitch()).toBe(first);
    expect(roofParameters(anchorAt(s, inExtension))!.pitchChoice).toBeUndefined();
  });

  it('where the storey above closes it, a roof with two wings keeps its default pitch', () => {
    const s = wrapped();
    const up = (w: object) => ({ ...w, base_height: 2.5, coordinates: (w as ReturnType<typeof wall>).coordinates.map((q) => ({ ...q, z: 1 })) });
    add(s, [up(wall('Front 1', [0, 0], [10, 0])), up(wall('East 1', [10, 0], [10, 6])), up(wall('Rear 1', [10, 6], [0, 6])), up(wall('West 1', [0, 6], [0, 0]))]);
    const placed = drawRoofPart(s.getState(), { level: 0, at: inWrap });
    if ('problem' in placed) throw new Error(placed.problem);
    expect(roofParameters(anchorAt(s, inWrap))!.pitchChoice).toBeUndefined();
    expect(atHouseWall(s)).toBeCloseTo(2.2 + 3, 1);
  });

  /** An L of two 4 m legs (walls 2.5 m) with a 4 × 4 m infill in its inside corner, walls 2.2 m. */
  const infilled = () => {
    const s = store();
    add(s, [
      wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 4]), wall('Inner south', [8, 4], [4, 4]), wall('Inner west', [4, 4], [4, 8]),
      wall('Rear', [4, 8], [0, 8]), wall('West', [0, 8], [0, 0]),
      floor('Main floor', [[0, 0], [8, 0], [8, 4], [4, 4], [4, 8], [0, 8]]),
      wall('Infill east', [8, 4], [8, 8], 2.2), wall('Infill rear', [8, 8], [4, 8], 2.2),
      floor('Infill floor', [[4, 4], [8, 4], [8, 8], [4, 8]]),
    ]);
    return s;
  };

  it('an infill in the inside corner of an L takes the top of its own walls, and its roof runs on over both house walls', () => {
    const s = infilled();
    const inInfill = { x: 6, y: 6 };
    const house = click(s, { x: 2, y: 2 });
    expect(planArea(house.target.outline.edges.map((e) => e.a))).toBeCloseTo(48, 1);
    expect(house.target.outline.eaves).toBe(2.5);
    const target = roofToolTarget(all(s), 0, inInfill) as RoofToolTarget;
    expect(target.outline.eaves).toBe(2.2);
    expect(target.outline.edges.filter((e) => e.fixed === 'abuts').map((e) => e.wall).sort()).toEqual(['Inner south', 'Inner west']);
    const placed = drawRoofPart(s.getState(), { level: 0, at: inInfill });
    if ('problem' in placed) throw new Error(placed.problem);
    // At this pitch its hip reaches the house ridge lines' corner (2, 2), 6 m from its eaves.
    expect(roofParameters(anchorAt(s, inInfill))!.pitchChoice).toBeUndefined();
    expect(Math.max(...facesOf(s, inInfill).map((f) => f.pitch))).toBe(Math.floor((Math.atan(2.3 / 6) * 180) / Math.PI));
    const faces = facesOf(s, inInfill);
    const houseFaces = facesOf(s, { x: 2, y: 2 });
    const behind = faces.flatMap((f) => f.ring).filter((q) => q.x < 4 - 1e-3 || q.y < 4 - 1e-3);
    expect(behind.some((q) => q.x < 3.9)).toBe(true);
    expect(behind.some((q) => q.y < 3.9)).toBe(true);
    // Beyond the wall heads, each point is on the house roof or under the line of its eaves.
    for (const q of behind) expect(Math.abs(q.z - roofHeightAt(houseFaces, q))).toBeLessThan(0.02);
    expect(slopePlan(s, placed.anchorId)).toBeGreaterThan(16.5);
  });

  it.each([['vaulted', 'loft'], ['vaulted', 'vaulted'], ['loft', 'vaulted']] as const)('a %s lower roof beside a %s house roof: no area is open and none is counted twice', (use, houseUse) => {
    const s = store();
    add(s, [...house(), ...extension()]);
    const main = drawRoofPart(s.getState(), { level: 0, at: inMain, ...(houseUse === 'vaulted' ? { use: 'vaulted' as const } : {}) });
    if ('problem' in main) throw new Error(main.problem);
    const ext = drawRoofPart(s.getState(), { level: 0, at: inExtension, ...(use === 'vaulted' ? { use: 'vaulted' as const } : {}) });
    if ('problem' in ext) throw new Error(ext.problem);
    const id = getHemieBundle(s.getState().elementsById[ext.anchorId])!.bundle_id;
    const closing = all(s).filter((e) => getHemieBundle(e)?.bundle_id === id && getHemieBundle(e)!.role.startsWith('cheek:'));
    // A wall closes the warm roof only against a cold loft.
    expect(closing.map((e) => [e.type, Math.round((e as { area: number }).area * 100) / 100])).toEqual(use === 'vaulted' && houseUse === 'loft'
      ? [['BuildingElementAdjacentUnconditionedSpace_Simple', 2.89]] : []);
    const covered = all(s).filter((e) => e.type === 'BuildingElementOpaque' && (e as { pitch?: number }).pitch === 45)
      .reduce((sum, e) => sum + (getRoofCover(e as never, s.getState().elementsById, s.getState().floors)?.area ?? 0), 0);
    // Over a warm slope the run-on covers it: 2.89 m² in plan at 45°.
    expect(covered).toBeCloseTo(use === 'vaulted' && houseUse === 'vaulted' ? 2.89 * Math.SQRT2 : 0, 1);
  });

  it('a roof over the ridge is refused with the name of the roof, not "the bay roof"', () => {
    const s = store();
    add(s, [...house(), ...extension()]);
    click(s, inMain);
    expect(drawRoofPart(s.getState(), { level: 0, at: inExtension, pitchChoice: 70 })).toEqual({
      problem: 'Roof 2 is higher than the ridge of the house roof. Give it a lower pitch.',
    });
  });

  it('raising the lower walls to the house height: Refit names the roof to delete, and then covers the storey once', () => {
    const s = store();
    add(s, [...house(), ...extension()]);
    click(s, inMain);
    click(s, inExtension);
    s.getState().updateElementsBulk(Object.fromEntries(all(s).filter((e) => e.name.startsWith('Ext ') && e.coordinates.length === 2).map((e) => [e.id, { height: 2.5 }])) as never);
    const before = s.getState().elementsById;
    const refit = (at: { x: number; y: number }) => drawRoofPart(s.getState(), { ...roofParameters(anchorAt(s, at))!, outline: undefined }, anchorAt(s, at));
    expect(refit(inMain)).toEqual({ problem: 'Roof 2 covers the same part of the storey now. Delete Roof 2. Refit Roof 1.' });
    expect(refit(inExtension)).toEqual({ problem: 'Roof 1 covers the same part of the storey now. Delete Roof 1. Refit Roof 2.' });
    expect(s.getState().elementsById).toBe(before);
    const roof2 = getHemieBundle(anchorAt(s, inExtension))!.bundle_id;
    s.getState().removeElements(all(s).filter((e) => getHemieBundle(e)?.bundle_id === roof2).map((e) => e.id));
    const done = refit(inMain);
    if ('problem' in done) throw new Error(done.problem);
    expect(slopePlan(s, done.anchorId)).toBeCloseTo(52, 0);
  });

  it('one undo takes a new lower roof back; deleting it leaves the house roof as it was', () => {
    const s = store();
    add(s, [...house(), ...extension()]);
    const main = click(s, inMain).anchorId!;
    const roofs = () => all(s).filter((e) => getHemieBundle(e)?.kind === 'roof').map((e) => [e.name, JSON.stringify(e.coordinates), (e as { area?: number }).area]);
    const alone = roofs();
    click(s, inExtension);
    const both = roofs();
    s.getState().undo();
    expect(roofs()).toEqual(alone);
    s.getState().redo();
    expect(roofs()).toEqual(both);
    const id = getHemieBundle(anchorAt(s, inExtension))!.bundle_id;
    s.getState().removeElements(all(s).filter((e) => getHemieBundle(e)?.bundle_id === id).map((e) => e.id));
    expect(roofs()).toEqual(alone);
    expect(roofRefitOffered(s.getState().elementsById[main]!, all(s))).toBe(false);
    // The place is free again.
    expect(click(s, inExtension).target.taken).toBe(false);
  });
});

describe('a roof an earlier version fitted over a storey with walls at two heights', () => {
  /**
   * As an earlier version left it: one roof fitted while the extension's walls stood at 2.5 m, then those walls
   * lowered to 2.2 m. That version drew each slope over the loft whole over both floors: the roof is drawn before
   * the extension's floor is put in.
   */
  const old = (edit: (p: RoofParameters) => RoofParameters = (p) => p) => {
    const s = store();
    const [extFloor, ...extWalls] = [...extension(2.5)].reverse();
    add(s, [...house(), ...extWalls.reverse()]);
    const anchorId = click(s, inMain).anchorId!;
    expect(slopePlan(s, anchorId)).toBeCloseTo(52, 0);
    const floorId = 'ext-floor';
    s.getState().writeAs('derived', () => s.setState((st) => ({ elementsById: { ...st.elementsById, [floorId]: { ...extFloor, id: floorId, zoneId: st.zones[0]!.id } as never }, elementIds: [...st.elementIds, floorId] })));
    s.setState((st) => ({ elementsById: Object.fromEntries(Object.entries(st.elementsById).map(([id, e]) => {
      if (id === anchorId) {
        const tag = getHemieBundle(e)!;
        return [id, { ...e, extra_json: { ...e.extra_json, hemie_bundle: { ...tag, parameters: edit(roofParameters(e)!) } } } as typeof e];
      }
      return [id, e.name.startsWith('Ext ') && e.coordinates?.length === 2 ? { ...e, height: 2.2 } as typeof e : e];
    })) }));
    return s;
  };
  const anchors = (s: Store) => all(s).filter((e) => roofParameters(e));

  it('opens as a roof over each part, the lower one run on into the house roof, with one notice line', () => {
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(asOlderWriter(old().getState().generateCSV({ allowUnresolvedMigration: true })));
    expect(notices.join('\n')).toContain('Vulcan fitted Roof 1 again over one part of its storey, and drew Roof 2 over the other part: an earlier version fitted one roof over walls of two heights.');
    expect(anchors(opened)).toHaveLength(2);
    expect(slopePlan(opened, anchorAt(opened, inMain).id)).toBeCloseTo(40, 0);
    const ext = anchors(opened).find((e) => e.id !== anchorAt(opened, inMain).id)!;
    expect(slopePlan(opened, ext.id)).toBeGreaterThan(12);
    expect(roofParameters(ext)!.eaves).toBeCloseTo(2.2, 2);
    for (const anchor of anchors(opened)) expect(roofRefitOffered(anchor, all(opened))).toBe(false);
    // This version's save opens with no notice for it.
    const again = createGeometryStore();
    expect(again.getState().loadFromCSV(opened.getState().generateCSV({ allowUnresolvedMigration: true })).notices.join('\n')).not.toMatch(/Roof 1/);
  });

  /** The old file with its elements edited, opened. */
  const open = (s: Store) => {
    const opened = createGeometryStore();
    const { notices, warnings } = opened.getState().loadFromCSV(asOlderWriter(s.getState().generateCSV({ allowUnresolvedMigration: true })));
    return { opened, text: [...notices, ...warnings].join('\n') };
  };
  const patch = (s: Store, name: string, updates: object) => s.setState((st) => ({ elementsById: Object.fromEntries(Object.entries(st.elementsById).map(([id, e]) => [id, e.name === name ? { ...e, ...updates } as typeof e : e])) }));
  const roof2 = (s: Store) => {
    const anchor = anchors(s).find((e) => e.id !== anchorAt(s, inMain).id)!;
    const id = getHemieBundle(anchor)!.bundle_id;
    return { anchor, members: all(s).filter((e) => getHemieBundle(e)?.bundle_id === id) };
  };

  it('the new roof takes the insulation, the edge pitch and the typed name of the old slopes', () => {
    const s = old((p) => ({ ...p, edgePitch: { 'Ext rear': 20 } }));
    for (const e of all(s).filter((e) => getHemieBundle(e)?.kind === 'roof')) patch(s, e.name, { extra_json: { ...e.extra_json, insulation_thickness: 270 } });
    patch(s, 'Roof 1 Ext rear slope', { name: 'My kitchen slope' });
    const { opened } = open(s);
    const { anchor, members } = roof2(opened);
    expect(members.length).toBeGreaterThan(2);
    expect(members.map((m) => [getHemieBundle(m)!.role, m.extra_json?.insulation_thickness])).toEqual(members.map((m) => [getHemieBundle(m)!.role, 270]));
    expect(roofParameters(anchor)!.edgePitch).toEqual({ 'Ext rear': 20 });
    const rear = members.find((m) => getHemieBundle(m)!.role === 'slope:Ext rear')!;
    expect([rear.name, (rear as { pitch?: number }).pitch]).toEqual(['My kitchen slope', 20]);
    // The others take the new roof's name.
    expect(members.filter((m) => m !== rear).every((m) => m.name.startsWith('Roof 2 '))).toBe(true);
    expect(getHemieBundle(anchor)!.bundle_name).toBe('Roof 2');
  });

  it('a value set on one slope goes to the same slope of the new roof, and to no other', () => {
    const s = old();
    const rear = all(s).find((e) => e.name === 'Roof 1 Ext rear slope')!;
    patch(s, rear.name, { extra_json: { ...rear.extra_json, u_value: 0.31 } });
    const { members } = roof2(open(s).opened);
    const by = (role: string) => members.find((m) => getHemieBundle(m)!.role === role)!.extra_json?.u_value;
    expect([by('slope:Ext rear'), by('slope:Ext east'), by('slope:Ext west')]).toEqual([0.31, undefined, undefined]);
  });

  it('an edge over the house wall and the extension wall in line is an edge of each roof: each takes its pitch, shape and fabric', () => {
    const s = old((p) => ({ ...p, edges: { East: 'gable' }, edgePitch: { East: 30 } }));
    const east = all(s).find((e) => getHemieBundle(e)?.role === 'slope:East')!;
    patch(s, east.name, { extra_json: { ...east.extra_json, u_value: 0.31 } });
    const { opened, text } = open(s);
    const { anchor, members } = roof2(opened);
    for (const [a, wallName] of [[anchor, 'Ext east'], [anchorAt(opened, inMain), 'East']] as const) {
      expect(roofParameters(a)).toMatchObject({ edges: { [wallName]: 'gable' }, edgePitch: { [wallName]: 30 } });
    }
    expect(members.map((m) => getHemieBundle(m)!.role)).not.toContain('slope:Ext east');
    expect(text).not.toMatch(/Roof 2: the new/);
  });

  it.each([
    ['mansard', { mansard: true, breakHeight: 0.5, upperPitch: 10 }],
    ['halfHipHeight', { edges: { 'Ext rear': 'half-hip' as const }, halfHipHeight: 0.4 }],
    ['vaulted', { use: 'vaulted' as const }],
    ['flat', { flat: true }],
  ])('the new roof keeps the old one\'s %s parameters', (_name, parameters) => {
    const { opened } = open(old((p) => ({ ...p, ...parameters })));
    expect(roofParameters(roof2(opened).anchor)).toMatchObject(parameters);
  });

  it('a roof window, a fan and a panel over the extension go to the new roof', () => {
    const s = old();
    const rear = 'Roof 1 Ext rear slope';
    const at = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x, y, z: 1 }));
    add(s, [
      { name: 'Roof window', type: 'BuildingElementTransparent', parent_element: rear, coordinates: at(5.6, 7.2, 6.2, 7.6), width: 0.6, height: 0.57, area: 0.34, pitch: 45, orientation360: 0, base_height: 2.6 },
      { name: 'Roof fan', type: 'Vents', parent_element: rear, host_element: rear, coordinates: [{ x: 6, y: 7.5, z: 1 }], area_cm2: 80, pitch: 45, orientation360: 0, mid_height_air_flow_path: 2.7 },
      { name: 'Panel', type: 'OnSiteGeneration', parent_element: null, coordinates: at(5.2, 7.2, 5.5, 7.6), width: 0.3, height: 0.57, peak_power: 1, pitch: 45, orientation360: 0, base_height: 2.6 },
    ]);
    const { opened, text } = open(s);
    const panel = all(opened).find((e) => e.name === 'Panel') as { _pvHostRoofId?: string };
    expect(opened.getState().elementsById[panel._pvHostRoofId!]?.name).toBe('Roof 2 Ext rear slope');
    const on = (name: string) => (all(opened).find((e) => e.name === name) as { parent_element?: string }).parent_element;
    expect([on('Roof window'), on('Roof fan')]).toEqual(['Roof 2 Ext rear slope', 'Roof 2 Ext rear slope']);
    expect(text).not.toMatch(/Roof window|Roof fan/);
  });

  it('a fan that no roof is under is named, with the two roofs', () => {
    const s = old();
    add(s, [{ name: 'Loose fan', type: 'Vents', parent_element: 'Roof 1 Ext rear slope', host_element: null, coordinates: [{ x: 6, y: 9, z: 1 }], area_cm2: 80, pitch: 45, orientation360: 0, mid_height_air_flow_path: 2.7 }]);
    expect(open(s).text).toContain('Loose fan roof (Roof 1 Ext rear slope) is left out, because no plane of Roof 1 or Roof 2 is under it now');
  });

  it('a dormer on the extension half goes to the new roof', () => {
    const dormered = (at: { x: number; y: number }, role: string) => {
      const s = old((p) => ({ ...p, use: 'vaulted' }));
      for (const e of all(s).filter((e) => getHemieBundle(e)?.kind === 'roof')) patch(s, e.name, { is_unheated_pitched_roof: false });
      const host = all(s).find((e) => getHemieBundle(e)?.role === role)!;
      const draft = buildDormerBundleDraft({ host: host as never, dormerType: 'mono-pitch', windowCenterPlanPoint: at, existingNames: all(s).map((e) => e.name), floors: s.getState().floors, globalOrientationOffset: 0, elements: all(s) })!;
      add(s, draft.members.map((m) => ({ ...m.updates, name: m.name, type: m.type, parent_element: (m as { parent_element?: string | null }).parent_element ?? null })));
      return s;
    };
    const { opened, text } = open(dormered({ x: 6, y: 7.5 }, 'slope:Ext rear'));
    const front = all(opened).find((e) => getDormerBundleMetadata(e))!;
    expect(front.parent_element).toBe('Roof 2 Ext rear slope');
    expect(getDormerBundleMetadata(front)!.host_element_name).toBe('Roof 2 Ext rear slope');
    expect(text).not.toMatch(/Dormer/);
  });

  it('a roof saved as drawn stays one roof, as the user edited it', () => {
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(asOlderWriter(old((p) => ({ ...p, drawn: true })).getState().generateCSV({ allowUnresolvedMigration: true })));
    expect(notices.join('\n')).not.toMatch(/over one part of its storey/);
    expect(anchors(opened)).toHaveLength(1);
  });
});

describe('the bungalow with a lower extension, saved for the converter test', () => {
  // The converter test (vulcan-model-transform tests/editor_parts.rs) converts this file as the editor saves it.
  const FIXTURES = join(import.meta.dirname, '../../../../../apps/cli/src/__tests__/fixtures');
  const EPC_PORT = { ...canonicalGeometrySchemaPort, targetRules: () => ({ requiredMetadataRows: ['IsExistingBuilding'], modelProfile: 'epc' as const }) };
  it('draws the extension and the two roofs as a user does, and saves the fixture', () => {
    // The bungalow of bungalow_conservatory_dual.csv with no conservatory and no flat roof; its north
    // wall in two, where the extension meets its east 3.74 m.
    const csv = readFileSync(join(FIXTURES, 'bungalow_conservatory_dual.csv'), 'utf8').split('\n')
      .filter((line) => !/^(Conservatory 1|Flat Roof|Wall \(S\) \(2\))/.test(line))
      .flatMap((line) => {
        // With no conservatory, its floor's perimeter is the whole outline.
        if (line.startsWith('Floor,')) return [line.replace(',32.8,', ',36.4,')];
        if (line.startsWith('Wall (S),')) return [line.replace(',4.14,', ',11.08,').replace('|-2.200,-4.660,0.000', '|4.740,-4.660,0.000')];
        if (line.startsWith('Wall (N),')) {
          return [
            line.replace('Wall (N),', 'Wall (N) east,').replace(',11.08,', ',3.74,').replace('|-6.340,2.460,0.000', '|1.000,2.460,0.000'),
            line.replace(',11.08,', ',7.34,').replace('4.740,2.460,0.000|', '1.000,2.460,0.000|'),
          ];
        }
        return [line];
      }).join('\n');
    const s = createGeometryStore({ defaultDefaultsPath: null, schemaPort: EPC_PORT });
    s.getState().loadFromCSV(csv);
    const like = (name: string) => all(s).find((e) => e.name === name)!;
    const { id: _w, ...wallRow } = like('Wall (E)') as unknown as Record<string, unknown>;
    const { id: _f, ...floorRow } = like('Floor') as unknown as Record<string, unknown>;
    const extWall = (name: string, a: [number, number], b: [number, number], orientation360: number) => ({ ...wallRow, name, orientation360,
      coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }], width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.1 });
    s.getState().addElements([
      extWall('Ext E', [4.74, 2.46], [4.74, 5.46], 90),
      extWall('Ext N', [4.74, 5.46], [1, 5.46], 0),
      extWall('Ext W', [1, 5.46], [1, 2.46], 270),
      { ...floorRow, name: 'Ext floor', coordinates: [[1, 2.46], [4.74, 2.46], [4.74, 5.46], [1, 5.46]].map(([x, y]) => ({ x, y, z: 0 })) },
    ] as never);
    click(s, { x: 0, y: 0 });
    const { target } = click(s, { x: 3, y: 4 });
    expect(target.outline.lower).toBe(true);
    const saved = s.getState().generateCSV({ allowUnresolvedMigration: true });
    expect(saved).toBe(readFileSync(join(FIXTURES, 'bungalow_lower_extension.csv'), 'utf8'));
  });
});

describe('a slope that a redraw keeps by its place keeps what is on it', () => {
  // A slope takes its role from the house wall under its eaves: with that wall renamed, Refit or an
  // open fix draws the slope in the same place under a new role, and it keeps its name.
  const at = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x, y, z: 1 }));
  const things = (slope: string) => [
    { name: 'Roof window', type: 'BuildingElementTransparent', parent_element: slope, coordinates: at(3.4, 0.8, 4, 1.2), width: 0.6, height: 0.57, area: 0.34, pitch: 45, orientation360: 0, base_height: 2.6 },
    { name: 'Roof fan', type: 'Vents', parent_element: slope, host_element: slope, coordinates: [{ x: 5, y: 1, z: 1 }], area_cm2: 80, pitch: 45, orientation360: 0, mid_height_air_flow_path: 2.7 },
    { name: 'Eaves bridge', type: 'ThermalBridgeLinear', parent_element: slope, length: 1, linear_thermal_transmittance: 0.1, coordinates: [{ x: 1.5, y: 0.5, z: 1 }, { x: 2.5, y: 0.5, z: 1 }] },
  ];
  const renameWall = (s: Store, from: string, to: string) => {
    const wallEl = all(s).find((e) => e.name === from)!;
    s.setState((st) => ({ elementsById: { ...st.elementsById, [wallEl.id]: { ...wallEl, name: to } } }));
  };
  /** Each thing on the roof names an element there, and the slope it names is the one under it, with its fields. */
  const holds = (s: Store) => {
    const names = new Set(all(s).map((e) => e.name));
    for (const name of ['Roof window', 'Roof fan', 'Eaves bridge']) {
      const e = all(s).find((x) => x.name === name) as Element & { host_element?: string | null };
      expect([name, e.parent_element && names.has(e.parent_element)]).toEqual([name, true]);
      if (e.host_element) expect(names.has(e.host_element)).toBe(true);
      expect(e.parent_element).toBe('Roof 1 Front slope');
    }
    const slope = all(s).find((e) => e.name === 'Roof 1 Front slope')!;
    expect([getHemieBundle(slope)!.role, slope.extra_json?.u_value]).toEqual(['slope:Front wall', 0.31]);
  };
  const reopened = (s: Store) => {
    const opened = createGeometryStore();
    opened.getState().loadFromCSV(s.getState().generateCSV({ allowUnresolvedMigration: true }));
    return opened;
  };
  const setUp = (s: Store) => {
    const slope = all(s).find((e) => e.name === 'Roof 1 Front slope')!;
    s.setState((st) => ({ elementsById: { ...st.elementsById, [slope.id]: { ...slope, extra_json: { ...slope.extra_json, u_value: 0.31 } } } }));
    add(s, things('Roof 1 Front slope'));
    renameWall(s, 'Front', 'Front wall');
  };

  it('through Refit, and after save and reopen', () => {
    const s = store();
    add(s, house());
    const anchorId = click(s, inMain).anchorId!;
    setUp(s);
    const anchor = s.getState().elementsById[anchorId]!;
    const refit = drawRoofPart(s.getState(), { ...roofParameters(anchor)!, outline: undefined }, anchor);
    if ('problem' in refit) throw new Error(refit.problem);
    expect(refit.anchorId).toBe(anchorId);
    holds(s);
    holds(reopened(s));
  });

  it('through the open fix, and after save and reopen', () => {
    const s = store();
    add(s, [...house(), ...extension(2.5)]);
    const anchorId = click(s, inMain).anchorId!;
    setUp(s);
    // As an earlier version left it: the extension's walls lowered after the fit, so opening fits the roof again.
    s.setState((st) => ({ elementsById: Object.fromEntries(Object.entries(st.elementsById).map(([id, e]) => [id, e.name.startsWith('Ext ') && e.coordinates?.length === 2 ? { ...e, height: 2.2 } as typeof e : e])) }));
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(asOlderWriter(s.getState().generateCSV({ allowUnresolvedMigration: true })));
    expect(notices.join('\n')).toContain('Vulcan fitted Roof 1 again');
    expect(anchorId).toBeTruthy();
    holds(opened);
    holds(reopened(opened));
  });
});

describe('a part of the storey that no roof covers stops the run, on its first wall', () => {
  const ROW = "The part of the storey inside walls 'e1', 'e2' and 'e3' has no roof drawn over it. Draw its roof.";
  // The rear extension of `LOWER_PLANS.rearExt`, its walls 0.7 m taller than the house's, or as drawn (0.2 m lower),
  // turned `bearing` degrees.
  const plan = (taller: boolean, bearing = 0) => {
    const { els, at } = turnedPlan({ ...LOWER_PLANS.rearExt, els: LOWER_PLANS.rearExt.els.map((e) => (taller && e.name.startsWith('e') && e.height ? { ...e, height: 3.1 } : e)) }, bearing, 3);
    return { els, house: at([2, 2]), ext: at([6, 7]), at };
  };
  /**
   * The plan with `settings` as Global Settings sets them (a house chosen as the Build type), on FHS or on HEM:EPC with
   * the app's rules for it: its converter works the built form out from the party walls (`editorTargetRules`).
   */
  const store = (els: ReturnType<typeof plan>['els'], settings: Record<string, unknown> = { build_type: 'house' }, epc = false) => {
    const s = epc
      ? createGeometryStore({ schemaPort: { ...canonicalGeometrySchemaPort, targetRules: (model) => ({ constructionBands: model.IsExistingBuilding === true, modelProfile: 'epc' as const, derivedMetadataRows: ['General_build_type'] }) } })
      : createGeometryStore();
    s.getState().addZone({ name: 'Zone 1', floorArea: 52, height: 2.5, volume: 130 });
    s.getState().addElements(els.map((e) => ({ ...e, zoneId: s.getState().zones[0]!.id })) as never);
    s.getState().setComplianceSettings({ ...s.getState().complianceSettings, ...settings } as never);
    return s;
  };
  const roofAt = (s: Store, at: { x: number; y: number }, more: Partial<RoofParameters> = {}) =>
    expect(drawRoofPart(s.getState(), { level: 0, at, ...more })).toHaveProperty('anchorId');
  // Each row as the Elements panel shows it.
  const rows = (s: Store) => Object.values(s.getState().elementsById).flatMap((e) => s.getState().validateElement(e).issues
    .map((i) => compactElementMessage(i.message, e)).filter((m) => m.includes('has no roof drawn over it')).map((m) => `${e.name}: ${m}`));

  it.each([['taller', true], ['lower', false]] as const)('a %s extension beside the house roof: one row; a roof placed in it clears it', (_, taller) => {
    const { els, house, ext } = plan(taller);
    const s = store(els);
    expect(rows(s)).toEqual([]);
    roofAt(s, house);
    expect(rows(s)).toEqual([`e1: ${ROW}`]);
    // The fix as the user makes it: the Roof tool clicked inside the extension.
    roofAt(s, ext);
    expect(rows(s)).toEqual([]);
  });

  it('Draw the roof on the row fits the roof the Roof tool fits there, in one undo step', () => {
    const { els, house, ext } = plan(true);
    const s = store(els);
    roofAt(s, house);
    const wall = Object.values(s.getState().elementsById).find((e) => e.name === 'e1')!;
    const result = s.getState().validateElement(wall);
    const button = [...elementIssueActions(s, wall, result, false).entries()];
    expect(button.map(([message, action]) => [message, action.label])).toEqual([[ROW, 'Draw the roof']]);
    button[0]![1].run();
    expect(rows(s)).toEqual([]);
    expect(roofToolTarget(Object.values(s.getState().elementsById), 0, ext)).toMatchObject({ taken: true });
    // One undo takes away the new roof alone.
    s.getState().undo();
    expect(roofToolTarget(Object.values(s.getState().elementsById), 0, ext)).toMatchObject({ taken: false });
    expect(roofToolTarget(Object.values(s.getState().elementsById), 0, house)).toMatchObject({ taken: true });
  });

  it('no Draw the roof button where the part holds a conservatory: the Roof tool roofs the conservatory there', () => {
    // A lower extension, and a conservatory on the house wall between them, out into the extension.
    const { els, house } = plan(false);
    const s = store(els);
    roofAt(s, house);
    const between = Object.values(s.getState().elementsById).find((e) => e.name === 'h2') as BuildingElementOpaque;
    expect(drawHemieBundle(s.getState(), 'conservatory', between, { centre: 2.05, width: 3, depth: 2.5, conservatoryType: 'non-separated',
      wallHeight: 2.2, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 } as never, undefined, false)).toHaveProperty('anchorId');
    const wall = Object.values(s.getState().elementsById).find((e) => e.name === 'e1')!;
    const result = s.getState().validateElement(wall);
    expect(result.issues.map((i) => compactElementMessage(i.message, wall))).toContain(ROW);
    expect([...elementIssueActions(s, wall, result, false).keys()]).toEqual([]);
  });

  it.each([0, 30, 37, 81])('each part roofed, turned %i degrees, hipped or gabled: no row', (bearing) => {
    for (const gable of [false, true]) {
      const { els, house, ext } = plan(true, bearing);
      const s = store(els);
      roofAt(s, house);
      roofAt(s, ext, gable ? { edges: { e1: 'gable', e3: 'gable' } } : {});
      expect(rows(s)).toEqual([]);
    }
  });

  // `area` m² of the extension open: the message says so, as the walls it names hold a covered part too (before, it
  // said the whole part has no roof).
  const part = (area: string) => `e1: ${ROW.replace('The part', `${area} m²`)}`;

  it('a lean-to drawn over half the extension leaves the row, with the area left open', () => {
    const { els, house, at } = plan(true);
    const s = store(els);
    roofAt(s, house);
    const corners = ([[4.1, 5.3], [8.2, 5.3], [8.2, 6.7], [4.1, 6.7]] as const).map((q) => ({ ...at(q), z: 1 }));
    s.getState().addElements([{ name: 'Lean-to', type: 'BuildingElementOpaque', parent_element: null, pitch: 15, orientation360: 180,
      base_height: 3.1, area: 5.9, coordinates: corners, zoneId: s.getState().zones[0]!.id }] as never);
    // By hand: 4.1 × (8.1 − 6.7).
    expect(rows(s)).toEqual([part('5.74')]);
    // The Roof tool there asks to replace the lean-to: no Draw the roof button, which would draw over it.
    const wall = Object.values(s.getState().elementsById).find((e) => e.name === 'e1')!;
    expect([...elementIssueActions(s, wall, s.getState().validateElement(wall), false).keys()]).toEqual([]);
  });

  it('a strip a roof leaves open counts from 1 m² less rounding: under it, no row', () => {
    // A lean-to over the extension up to 0.1 m (0.4 m²) or 0.4 m (1.6 m²) short of its far wall.
    for (const [gap, expected] of [[0.1, []], [0.4, [part('1.64')]]] as const) {
      const { els, house, at } = plan(true);
      const s = store(els);
      roofAt(s, house);
      const corners = ([[4.1, 5.3], [8.2, 5.3], [8.2, 8.1 - gap], [4.1, 8.1 - gap]] as const).map((q) => ({ ...at(q), z: 1 }));
      s.getState().addElements([{ name: 'Lean-to', type: 'BuildingElementOpaque', parent_element: null, pitch: 15, orientation360: 180,
        base_height: 3.1, area: 11, coordinates: corners, zoneId: s.getState().zones[0]!.id }] as never);
      expect(rows(s)).toEqual(expected);
    }
  });

  /** A house `w` x `d` m, its walls one height, with a flat roof on `roof` (x0, y0, x1, y1). */
  const box = (roofs: Array<[number, number, number, number]>, houses: Array<[number, number, number, number]> = [[0, 0, 8, 6]], bearing = 0, settings?: Record<string, unknown>, roofType = 'BuildingElementOpaque') => {
    const ring = ([a, b, c, d]: [number, number, number, number]) => [[a, b], [c, b], [c, d], [a, d]] as const;
    const turn = ([x, y]: readonly [number, number], z: number) => {
      const t = (bearing * Math.PI) / 180;
      return { x: +(x * Math.cos(t) - y * Math.sin(t)).toFixed(2), y: +(x * Math.sin(t) + y * Math.cos(t)).toFixed(2), z };
    };
    return store([
      ...houses.flatMap((house, h) => ring(house).map((p, i, all) => ({ name: `w${h}${i}`, type: 'BuildingElementOpaque', parent_element: null, pitch: 90,
        base_height: 0, height: 2.4, coordinates: [turn(p, 0), turn(all[(i + 1) % 4]!, 0)] }))),
      ...roofs.map((roof, i) => ({ name: `Roof ${i}`, type: roofType, parent_element: null, pitch: 0, base_height: 2.4,
        area: (roof[2] - roof[0]) * (roof[3] - roof[1]), coordinates: ring(roof).map((p) => turn(p, 1)) })),
    ] as never, settings);
  };
  const WALLS = (h: number) => `walls 'w${h}0', 'w${h}1', 'w${h}2' and 'w${h}3' has no roof drawn over it. Draw its roof.`;

  it.each(['BuildingElementOpaque', 'BuildingElementAdjacentConditionedSpace'])('a flat with a roof or party ceiling (%s) over only part of it: advice, and the run goes on; with none, or over all of it, nothing', (type) => {
    const flat = (roofs: Array<[number, number, number, number]>) => {
      const s = box(roofs, undefined, 0, { build_type: 'flat', storey_of_dwelling: 2, storeys_in_building: 4 }, type);
      expect(rows(s)).toEqual([]);
      return Object.values(s.getState().elementsById).flatMap((e) => s.getState().validateElement(e).warnings.map((w) => compactElementMessage(w.message, e)))
        .filter((m) => m.includes('drawn over it'));
    };
    // 1.5 m of the 6 m depth: 12 m².
    expect(flat([[0, 0, 8, 4.5]])).toEqual(["12 m² of the storey inside walls 'w00', 'w01', 'w02' and 'w03' has no roof or party ceiling drawn over it. Draw a roof or party ceiling there."]);
    expect(flat([])).toEqual([]);
    expect(flat([[0, 0, 8, 6]])).toEqual([]);
  });

  // The roof of a bay or a conservatory is over that part only: the rest of a mid-floor flat has a neighbour above.
  it.each([['a bay', ['bay']], ['a conservatory', ['conservatory']], ['a bay and a conservatory', ['bay', 'conservatory']]] as const)('a mid-floor flat with %s and no top of its own: nothing; with a ceiling over part of it, the advice', (_, kinds) => {
    const advice = (roofs: Array<[number, number, number, number]>) => {
      const s = box(roofs, undefined, 0, { build_type: 'flat', storey_of_dwelling: 2, storeys_in_building: 4 }, 'BuildingElementAdjacentConditionedSpace');
      kinds.forEach((kind) => {
        const wall = Object.values(s.getState().elementsById).find((e) => e.name === (kind === 'bay' ? 'w00' : 'w02')) as BuildingElementOpaque;
        const drawn = drawHemieBundle(s.getState(), kind, wall, (kind === 'bay' ? { centre: 4, openingWidth: 3, depth: 1 } : { centre: 4, width: 3, depth: 2.5, conservatoryType: 'non-separated', wallHeight: 2.2, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 }) as never, undefined, false) as { anchorId: string };
        const els = s.getState().elementsById;
        expect(drawRoofPart(s.getState(), partRoofParameters(Object.values(els), getHemieBundle(els[drawn.anchorId])!.bundle_id)!)).toHaveProperty('anchorId');
      });
      expect(Object.values(s.getState().elementsById).some((e) => topOver([], 0)(e) && getHemieBundle(e))).toBe(true);
      return Object.values(s.getState().elementsById).flatMap((e) => s.getState().validateElement(e).warnings.map((w) => w.message)).filter((m) => m.includes('drawn over it'));
    };
    expect(advice([])).toEqual([]);
    expect(advice([[0, 0, 8, 4.5]])).toHaveLength(1);
  });

  it('a maisonette with its internal floor drawn and nothing over the top storey: nothing, as for a flat with no top', () => {
    const s = box([[0, 0, 8, 6]], undefined, 0, { build_type: 'maisonette', storey_of_dwelling: 2, storeys_in_building: 5 }, 'BuildingElementAdjacentConditionedSpace');
    s.getState().addElements(([[0, 0], [8, 0], [8, 6], [0, 6]] as const).map(([x, y], i, all) => ({ name: `u${i}`, type: 'BuildingElementOpaque', parent_element: null, pitch: 90,
      base_height: 2.4, height: 2.4, zoneId: s.getState().zones[0]!.id, coordinates: [{ x, y, z: 1 }, { x: all[(i + 1) % 4]![0], y: all[(i + 1) % 4]![1], z: 1 }] })) as never);
    expect(Object.values(s.getState().elementsById).flatMap((e) => s.getState().validateElement(e).warnings.map((w) => w.message)).filter((m) => m.includes('drawn over it'))).toEqual([]);
  });

  it.each([0, 37])('a storey at one wall height with a roof over only half of it: the row, with the open area (turned %i degrees)', (bearing) => {
    // Before, a storey at one wall height was not read: 24 of its 48 m² ran open to the sky with no message.
    const [row, ...more] = rows(box([[0, 0, 8, 3]], undefined, bearing));
    expect(more).toEqual([]);
    expect(row).toMatch(/^w00: (23\.9\d*|24(\.0\d*)?) m² of the storey inside walls /);
  });

  it('a storey at one wall height: a whole roof, two halves, an overhang or a roof inside its walls by their thickness is no row; a detached piece with no roof is', () => {
    expect(rows(box([[0, 0, 8, 6]]))).toEqual([]);
    expect(rows(box([[0, 0, 8, 3], [0, 3, 8, 6]]))).toEqual([]);
    expect(rows(box([[-0.3, -0.3, 8.3, 6.3]]))).toEqual([]);
    expect(rows(box([[0.3, 0.3, 7.7, 5.7]]))).toEqual([]);
    expect(rows(box([[0, 0, 8, 6]], [[0, 0, 8, 6], [10, 0, 13, 3]]))).toEqual([`w10: The part of the storey inside ${WALLS(1)}`]);
    // A roof in the middle leaves the floor round it: 48 − 24.
    expect(rows(box([[1, 1, 7, 5]]))).toEqual([`w00: 24 m² of the storey inside ${WALLS(0)}`]);
  });

  /** A `w` m square house of `storeys` storeys round a yard at `yard` (x0, y0, x1, y1), its floors and flat roof in four pieces, `extra` with them. */
  const round = (w: number, [x0, y0, x1, y1]: [number, number, number, number], storeys: number, extra: object[] = []) => {
    const ring = (a: number, b: number, c: number, d: number, z: number) => [[a, b], [c, b], [c, d], [a, d]].map(([x, y]) => ({ x, y, z }));
    const wall = (name: string, at: ReturnType<typeof ring>) => at.map((p, i) => ({ name: `${name}${p.z}${i}`, type: 'BuildingElementOpaque', parent_element: null,
      pitch: 90, base_height: 2.4 * p.z, height: 2.4, coordinates: [p, at[(i + 1) % 4]] }));
    const pieces = (z: number, piece: object) => [[0, 0, w, y0], [0, y1, w, w], [0, y0, x0, y1], [x1, y0, w, y1]]
      .map(([a, b, c, d], i) => ({ name: `p${z}${i}`, parent_element: null, area: (c! - a!) * (d! - b!), coordinates: ring(a!, b!, c!, d!, z), ...piece }));
    return store([
      ...Array.from({ length: storeys }, (_, z) => [...wall('w', ring(0, 0, w, w, z)), ...wall('y', ring(x0, y0, x1, y1, z)),
        ...pieces(z, z ? { type: 'BuildingElementAdjacentConditionedSpace', pitch: 180 } : { type: 'BuildingElementGround', pitch: 180 })]).flat(),
      ...pieces(storeys, { type: 'BuildingElementOpaque', pitch: 0, base_height: 2.4 * storeys }), ...extra,
    ] as never);
  };

  it('an open yard inside the house is no row, on one storey or two; a room there with a floor and no roof is', () => {
    expect(rows(round(12, [4, 4, 8, 8], 1))).toEqual([]);
    expect(rows(round(12, [4, 4, 8, 8], 2))).toEqual([]);
    // A light well of 1.5 m.
    expect(rows(round(8, [3, 2, 4.5, 3.5], 1))).toEqual([]);
    const floor = { name: 'Room floor', type: 'BuildingElementGround', parent_element: null, pitch: 180, area: 16,
      coordinates: [[4, 4], [8, 4], [8, 8], [4, 8]].map(([x, y]) => ({ x, y, z: 0 })) };
    expect(rows(round(12, [4, 4, 8, 8], 1, [floor]))).toEqual([expect.stringMatching(/^w00: 16 m² of the storey /)]);
  });

  it('a ceiling to another dwelling drawn on the storey under it covers that part', () => {
    const s = box([[0, 0, 8, 3]]);
    s.getState().addElements([{ name: 'Ceiling', type: 'BuildingElementAdjacentConditionedSpace', parent_element: null, pitch: 0, area: 24,
      zoneId: s.getState().zones[0]!.id, coordinates: [[0, 3], [8, 3], [8, 6], [0, 6]].map(([x, y]) => ({ x, y, z: 0 })) }] as never);
    expect(rows(s)).toEqual([]);
  });

  it('a storey partly beside the one above it: the part with nothing over it is a row', () => {
    const s = box([]);
    const zoneId = s.getState().zones[0]!.id;
    const corners = [[5, 0], [13, 0], [13, 6], [5, 6]] as const;
    s.getState().addElements([
      ...corners.map(([x, y], i) => ({ name: `u${i}`, type: 'BuildingElementOpaque', parent_element: null, pitch: 90, base_height: 2.4, height: 2.4, zoneId,
        coordinates: [{ x, y, z: 1 }, { x: corners[(i + 1) % 4]![0], y: corners[(i + 1) % 4]![1], z: 1 }] })),
      { name: 'Flat', type: 'BuildingElementOpaque', parent_element: null, pitch: 0, base_height: 4.8, area: 48, zoneId, coordinates: corners.map(([x, y]) => ({ x, y, z: 2 })) },
    ] as never);
    expect(rows(s)).toEqual([`w00: 30 m² of the storey inside ${WALLS(0)}`]);
  });

  it('floors drawn side by side are no row: the plan does not say what is over the lower one', () => {
    const s = box([]);
    const zoneId = s.getState().zones[0]!.id;
    const corners = [[20, 0], [28, 0], [28, 6], [20, 6]] as const;
    s.getState().addElements([
      ...corners.map(([x, y], i) => ({ name: `u${i}`, type: 'BuildingElementOpaque', parent_element: null, pitch: 90, base_height: 2.4, height: 2.4, zoneId,
        coordinates: [{ x, y, z: 1 }, { x: corners[(i + 1) % 4]![0], y: corners[(i + 1) % 4]![1], z: 1 }] })),
      { name: 'Flat', type: 'BuildingElementOpaque', parent_element: null, pitch: 0, base_height: 4.8, area: 48, zoneId, coordinates: corners.map(([x, y]) => ({ x, y, z: 2 })) },
    ] as never);
    expect(rows(s)).toEqual([]);
  });

  it('a room in the roof drawn by hand on its own storey: its slopes there cover it', () => {
    // The knee and gable walls and the slopes are all on storey 1, as an assessor draws them.
    const s = box([]);
    const zoneId = s.getState().zones[0]!.id;
    const at = (x: number, y: number) => ({ x, y, z: 1 });
    const corners = [at(0, 0), at(8, 0), at(8, 6), at(0, 6)];
    s.getState().addElements([
      ...corners.map((p, i) => ({ name: `r${i}`, type: 'BuildingElementOpaque', parent_element: null, pitch: 90, base_height: 2.4, height: i % 2 ? 2.4 : 1, zoneId, coordinates: [p, corners[(i + 1) % 4]!] })),
      { name: 'South', type: 'BuildingElementOpaque', parent_element: null, pitch: 35, orientation360: 180, base_height: 3.4, area: 29.3, zoneId, coordinates: [at(0, 0), at(8, 0), at(8, 3), at(0, 3)] },
      { name: 'North', type: 'BuildingElementOpaque', parent_element: null, pitch: 35, orientation360: 0, base_height: 3.4, area: 29.3, zoneId, coordinates: [at(8, 6), at(0, 6), at(0, 3), at(8, 3)] },
    ] as never);
    expect(rows(s)).toEqual([]);
  });

  it('the row lists the walls the part stands in alone: not the house wall it shares, nor house walls that end on it', () => {
    const { els, house } = plan(true);
    const s = store(els);
    roofAt(s, house);
    const parts = rooflessParts(Object.values(s.getState().elementsById), 0);
    // h2 is the wall between the house and the extension; h1 and h3 end at its corners.
    expect(parts.map((part) => part.walls.map((w) => w.name))).toEqual([['e1', 'e2', 'e3']]);
  });

  it('on a first floor: the open part of that storey, with the ground floor\'s extension roofed', () => {
    // A full-width ground-floor extension, and over it the rear-extension plan on the first floor (z 1), its
    // extension there 0.7 m taller than the house.
    const upper = LOWER_PLANS.rearExt.els.filter((e) => e.type !== 'BuildingElementGround').map((e) => ({ ...e,
      name: `u${e.name}`, coordinates: e.coordinates.map((q) => ({ ...q, z: 1 })), height: e.name.startsWith('e') ? 3.1 : e.height }));
    const s = store([...LOWER_PLANS.fullExt.els, ...upper] as never);
    // The ground-floor extension's lean-to is drawn over all of it, under the first floor too: a roof below the storey
    // covers none of it.
    s.getState().addElements([{ name: 'Lean-to', type: 'BuildingElementOpaque', parent_element: null, pitch: 15, orientation360: 0,
      base_height: 2.2, area: 23, coordinates: [[0, 5.3], [8.2, 5.3], [8.2, 8.1], [0, 8.1]].map(([x, y]) => ({ x, y, z: 0 })),
      zoneId: s.getState().zones[0]!.id }] as never);
    expect(drawRoofPart(s.getState(), { level: 1, at: { x: 2, y: 2 } })).toHaveProperty('anchorId');
    expect(rows(s)).toEqual([`ue1: ${ROW.replace(/'e(\d)'/g, "'ue$1'")}`]);
    expect(drawRoofPart(s.getState(), { level: 1, at: { x: 6, y: 7 } })).toHaveProperty('anchorId');
    expect(rows(s)).toEqual([]);
  });

  it('the row follows the build type the saved model gives the converter', () => {
    const { els, house } = plan(true);
    const roofed = (settings: Record<string, unknown>, epc = false) => {
      const s = store(els, settings, epc);
      roofAt(s, house);
      return rows(s);
    };
    // No roof at all: the converter's one notice.
    expect(rows(store(els))).toEqual([]);
    // FHS: the Build type chosen; none chosen gives the converter none (the floors cannot tell house from flat).
    expect(roofed({ build_type: 'house' })).toEqual([`e1: ${ROW}`]);
    expect(roofed({ build_type: 'flat' })).toEqual([]);
    expect(roofed({})).toEqual([]);
    // HEM:EPC new build: none stated is worked out from the party walls, never a flat; the file's maisonette is a flat's.
    expect(roofed({ IsExistingBuilding: false }, true)).toEqual([`e1: ${ROW}`]);
    expect(roofed({ IsExistingBuilding: false, unreadMetadataRows: { General_build_type: 'maisonette' } }, true)).toEqual([]);
    expect(roofed({ IsExistingBuilding: false, unreadMetadataRows: { General_build_type: 'bungalow' } }, true)).toEqual([`e1: ${ROW}`]);
    // An existing building on HEM:EPC: its HEMIE form names a part with no roof itself.
    expect(roofed({ IsExistingBuilding: true }, true)).toEqual([]);
  });

  it('a Build type row in an opened file reads as the one chosen', () => {
    const { els, house } = plan(true);
    const s = store(els);
    roofAt(s, house);
    const csv = s.getState().generateCSV({ allowUnresolvedMigration: true });
    const opened = createGeometryStore();
    opened.getState().loadFromCSV(csv);
    expect(rows(opened)).toEqual([`e1: ${ROW}`]);
    // On HEM:EPC the file's row is the one the converter reads: a maisonette is a flat's.
    for (const [type, expected] of [['house', [`e1: ${ROW}`]], ['maisonette', []]] as const) {
      const epc = store([], {}, true);
      expect(csv).toContain('\nGeneral_build_type,house,');
      epc.getState().loadFromCSV(csv.replace('\nGeneral_build_type,house,', `\nGeneral_build_type,${type},`));
      expect(rows(epc)).toEqual(expected);
    }
  });
});
