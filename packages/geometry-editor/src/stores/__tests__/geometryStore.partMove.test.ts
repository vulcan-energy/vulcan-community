// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { HISTORY_CAPTURE_QUIET_MS } from '../geometryStore/slices/historySlice';
import { drawHemieBundle, getHemieBundle, getHostSplit, hemieBundleHost, hemieBundleHostProblem, hemieBundleParameters, HOST_SPLIT_KEY, partRoofMembers, partStoreyMovePatch, redrawBayFloorsOnOpen } from '../../lib/hemieBundles';
import { drawRoofPart, partRoofParameters, roofParameters } from '../../lib/roofPart';
import { getDormerBundleInfo } from '../../lib/dormerGeometry';
import { getElementCanvasFloorZValue } from '../../lib/elementCanvasFloor';
import { currentUndoToast } from '../../lib/undoToast';
import type { Element } from '../../geometry/types';
import { PART_NOT_COPIED, partDuplicateRefusal } from '../../lib/partGeometryLock';
import { unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { withWriterRow } from '../../geometry/io/openFixes';

type Store = ReturnType<typeof createGeometryStore>;

const inPart = (e: Element) => !!getHemieBundle(e) || !!getHostSplit(e) || !!getDormerBundleInfo(e);
const elements = (store: Store) => Object.values(store.getState().elementsById);
const named = (store: Store, name: string) => elements(store).find((e) => e.name === name)!;
const floorOf = (store: Store, e: Element) => getElementCanvasFloorZValue(e, store.getState().floors);
const otherZone = (store: Store, e: Element) => store.getState().zones.find((z) => z.id !== e.zoneId)!.id;
const wallAt = (name: string, zoneId: string, a: { x: number; y: number }, b: { x: number; y: number }, z: number, orientation360: number) => ({
  name, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ ...a, z }, { ...b, z }],
  width: 6, height: 2.8, area: 16.8, pitch: 90, orientation360, base_height: z * 2.8,
});

/**
 * A bay or conservatory with its roof on the south wall (`level`), which it splits in two; the
 * rest of the house on the ground floor and the first floor; a second zone to move it to. `unsplit`:
 * as released models hold one, its opening netted from the whole wall.
 */
const part = (kind: 'bay' | 'conservatory', { level = 0, unsplit = false, epc = false, centre = 3 } = {}) => () => {
  // `epc`: an existing building on HEM:EPC, whose target takes a bay above the ground only on a bay below.
  const store = createGeometryStore({ defaultDefaultsPath: null, ...(epc ? { schemaPort: { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } as never } : {}) });
  store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 5.6, volume: 201.6 });
  store.getState().addZone({ name: 'Other', floorArea: 10, height: 2.8, volume: 28 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([
    wallAt('Wall (S)', zoneId, { x: 0, y: 0 }, { x: 6, y: 0 }, level, 180),
    // The rest of the house, which stays: it keeps each storey's height.
    wallAt('Wall (N)', zoneId, { x: 6, y: 6 }, { x: 0, y: 6 }, 0, 0),
    wallAt('Wall (N) 1', zoneId, { x: 6, y: 6 }, { x: 0, y: 6 }, 1, 0),
  ] as never);
  const placed = drawHemieBundle(store.getState(), kind, named(store, 'Wall (S)') as never, kind === 'bay'
    ? { centre, openingWidth: 2, depth: 0.6 }
    : { centre, width: 3, depth: 3, conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 }, undefined, epc);
  if ('problem' in placed) throw new Error(placed.problem);
  const partId = getHemieBundle(store.getState().elementsById[placed.anchorId])!.bundle_id;
  const roof = drawRoofPart(store.getState(), partRoofParameters(Object.values(store.getState().elementsById), partId)!);
  if ('problem' in roof) throw new Error(roof.problem);
  if (unsplit) {
    // As a released model holds it: the whole wall, with no pieces.
    const pieces = elements(store).filter((e) => getHostSplit(e));
    const host = pieces.find((e) => getHostSplit(e)!.host)!;
    const extra = { ...host.extra_json };
    delete extra[HOST_SPLIT_KEY];
    const kept = Object.fromEntries(Object.entries(store.getState().elementsById).filter(([id]) => !pieces.some((e) => e.id === id && e !== host)));
    store.getState().asDocumentLoad(() => store.setState({
      elementsById: { ...kept, [host.id]: { ...host, coordinates: getHostSplit(host)!.line, extra_json: extra } as Element },
      elementIds: store.getState().elementIds.filter((id) => kept[id]),
    }));
  }
  return store;
};
const bay = part('bay');

/** The loft bungalow with a dormer on its south slope, and a second zone. */
const dormer = () => {
  const store = createGeometryStore();
  store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/roofs/bungalow_loft_dormer.csv'), 'utf8'));
  store.getState().addZone({ name: 'Other', floorArea: 10, height: 2.8, volume: 28 });
  store.getState().ensureFloorForZ(2);
  return store;
};

/** The names of the part (members, its roof, its host and the wall pieces; a dormer's bundle and its roof) and what they host. */
const partNames = (store: Store) => {
  const hosts = elements(store).flatMap((e) => (getHemieBundle(e)?.role === 'front-wall' ? [hemieBundleHost(e, elements(store))!.id] : []));
  const ids = new Set([...hosts, ...elements(store).flatMap((e) => (inPart(e) ? [e.id] : []))]);
  for (let size = -1; size !== ids.size;) {
    size = ids.size;
    for (const e of elements(store)) if (e.parent_element && elements(store).some((p) => ids.has(p.id) && p.name === e.parent_element && p.zoneId === e.zoneId)) ids.add(e.id);
  }
  return [...ids].map((id) => store.getState().elementsById[id]!.name);
};

const byName = (name: string) => (store: Store) => named(store, name);
const role = (r: string) => (store: Store) => elements(store).find((e) => getHemieBundle(e)?.role === r || getDormerBundleInfo(e)?.role === r)!;
const cases: Array<[string, () => Store, (store: Store) => Element]> = [
  ['a bay, from its host wall', bay, byName('Wall (S)')],
  ['a bay, from the wall piece past it', bay, byName('Wall (S) (2)')],
  ['a bay, from its floor', bay, byName('Bay 1 floor')],
  ['a bay, from its roof', bay, byName('Bay 1 roof front slope')],
  ['an unsplit bay, from its host wall', part('bay', { unsplit: true }), byName('Wall (S)')],
  ['an unsplit bay, from a side wall', part('bay', { unsplit: true }), role('left-wall')],
  ['a conservatory, from its host wall', part('conservatory'), byName('Wall (S)')],
  ['a conservatory, from a side wall', part('conservatory'), role('left-wall')],
  // A dormer takes its slope, and so the roof the slope is part of, as a delete does.
  ['a dormer, from its host slope', dormer, byName('Roof 1 Wall (S) slope')],
  ['a dormer, from its front wall', dormer, role('front-wall-anchor')],
];
// A conservatory stands only on the ground: it does not move up a floor.
const floorCases = cases.filter(([name]) => !name.startsWith('a conservatory'));

const notice = () => currentUndoToast()?.message;

/** Keeps the model as it is, as the open does, and returns what puts it back. */
const keep = (store: ReturnType<typeof createGeometryStore>) => () => {
  const { elementsById, elementIds, zones, floors, floorIds } = store.getState();
  return () => store.setState({ elementsById, elementIds, zones, floors, floorIds });
};

describe('moving any element of a part moves the whole part', () => {
  it.each(cases)('%s, to another zone', (_, build, from) => {
    const store = build();
    const names = partNames(store);
    const moved = from(store);
    const to = otherZone(store, moved);
    store.getState().updateElement(moved.id, { zoneId: to });
    expect(names.filter((name) => named(store, name).zoneId !== to)).toEqual([]);
  });

  it.each(floorCases)('%s, to another floor (the multi-select floor)', (_, build, from) => {
    const store = build();
    const names = partNames(store);
    const moved = from(store);
    const to = floorOf(store, moved)! + 1;
    store.getState().updateElementsFloor([moved.id], to);
    expect(names.filter((name) => floorOf(store, named(store, name)) !== to)).toEqual([]);
  });

  it('says what else the move takes, as a delete says it', () => {
    const store = bay();
    const wall = named(store, 'Wall (S)');
    const others = partNames(store).length - 1;
    store.getState().updateElement(wall.id, { zoneId: otherZone(store, wall) });
    expect(notice()).toBe(`Moved 'Wall (S)' and ${others} elements with it.`);
    const floorStore = bay();
    floorStore.getState().updateElementsFloor([named(floorStore, 'Wall (S)').id], 1);
    expect(notice()).toBe(`Moved 'Wall (S)' and ${others} elements with it.`);
  });

  it("a conservatory's kept internal wall moves alone, as it is deleted alone", () => {
    const store = part('conservatory')();
    const wall = role('partition')(store);
    const to = otherZone(store, wall);
    store.getState().updateElement(wall.id, { zoneId: to });
    expect(elements(store).filter((e) => e.zoneId === to).map((e) => e.name)).toEqual([wall.name]);
  });
});

describe('a part moved to another floor is drawn as it would be placed there', () => {
  it('a bay moved up stands on the upper storey, its floor exposed and its roof refitted', () => {
    const store = bay();
    store.getState().updateElementsFloor([named(store, 'Wall (S)').id], 1);
    for (const name of ['Wall (S)', 'Wall (S) (2)', 'Bay 1 front', 'Bay 1 left side', 'Bay 1 right side']) {
      expect((named(store, name) as { base_height?: number }).base_height).toBeCloseTo(2.8, 6);
    }
    // Over outside air its floor is an exposed floor, not a ground floor.
    expect(named(store, 'Bay 1 floor')).toMatchObject({ type: 'BuildingElementOpaque', pitch: 180 });
    // The roof sits on the bay's walls a storey up: eaves at 2.8 + 2.8 m, at the top of storey 1.
    for (const slope of ['Bay 1 roof front slope', 'Bay 1 roof left side slope', 'Bay 1 roof right side slope']) {
      const e = named(store, slope) as Element & { base_height?: number };
      expect(e.base_height).toBeCloseTo(5.6, 6);
      expect(e.coordinates.every((q) => Math.floor(q.z) === 2)).toBe(true);
    }
    expect(roofParameters(elements(store).find((e) => getHemieBundle(e)?.kind === 'roof' && roofParameters(e))!)!.level).toBe(1);
  });

  it('a bay moved down to the ground takes a ground floor', () => {
    const store = part('bay', { level: 1 })();
    expect(named(store, 'Bay 1 floor')).toMatchObject({ type: 'BuildingElementOpaque', pitch: 180 });
    store.getState().updateElementsFloor([named(store, 'Wall (S)').id], 0);
    const floor = named(store, 'Bay 1 floor') as Element & { pitch?: number };
    expect(floor.type).toBe('BuildingElementGround');
    expect(floor.pitch).not.toBe(180);
    expect(floorOf(store, floor)).toBe(0);
  });

  it('opening a model whose upper bay kept a ground floor draws that floor again as an exposed floor', () => {
    const store = part('bay', { level: 1 })();
    // As a move saved before this fix left it: a ground floor over outside air.
    const floor = named(store, 'Bay 1 floor');
    const ground = { ...floor, type: 'BuildingElementGround' } as Element & { pitch?: number };
    delete ground.pitch;
    store.getState().asDocumentLoad(() => store.setState({ elementsById: { ...store.getState().elementsById, [floor.id]: ground } }));
    expect(redrawBayFloorsOnOpen(store.getState, keep(store))).toEqual({ lines: [expect.stringMatching(/^Bay 1 floor changed from ground floor .* to exposed floor /)], problems: [] });
    expect(named(store, 'Bay 1 floor')).toMatchObject({ type: 'BuildingElementOpaque', pitch: 180 });
  });

  it('a bay floor the store refuses to draw again stays as saved, and the open says why', () => {
    const store = part('bay', { level: 1 })();
    const floor = named(store, 'Bay 1 floor');
    const ground = { ...floor, type: 'BuildingElementGround' } as Element & { pitch?: number };
    delete ground.pitch;
    store.getState().asDocumentLoad(() => store.setState({ elementsById: { ...store.getState().elementsById, [floor.id]: ground } }));
    const saved = store.getState().elementsById;
    // The one refusal an add has (applyWallStackCascade: the floor zone cannot be read).
    const refusing = () => ({ ...store.getState(), addElements: () => [] });
    // Inside the load, as the open runs it.
    expect(store.getState().asDocumentLoad(() => redrawBayFloorsOnOpen(refusing, keep(store)))).toEqual({ lines: [], problems: [expect.stringMatching(/^Vulcan could not draw Bay 1 floor again\. Vulcan cannot read the floor zone.* It stays as saved\.$/)] });
    expect(store.getState().elementsById).toBe(saved);
  });

  it('opening such a saved file says so in the open notice, and the file saved again opens with none', () => {
    const store = part('bay', { level: 1 })();
    const floor = named(store, 'Bay 1 floor');
    const ground = { ...floor, type: 'BuildingElementGround' } as Element & { pitch?: number };
    delete ground.pitch;
    store.getState().asDocumentLoad(() => store.setState({ elementsById: { ...store.getState().elementsById, [floor.id]: ground } }));
    const saved = store.getState().generateCSV({ allowUnresolvedMigration: true });
    const opened = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = opened.getState().loadFromCSV(saved);
    expect(notices).toEqual(expect.arrayContaining([expect.stringMatching(/^Opening the model updated[\s\S]*Bay 1 floor changed from ground floor .* to exposed floor /)]));
    expect(named(opened, 'Bay 1 floor')).toMatchObject({ type: 'BuildingElementOpaque', pitch: 180 });
    const again = createGeometryStore({ defaultDefaultsPath: null }).getState().loadFromCSV(opened.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(again.notices.join('\n')).not.toContain('Bay 1 floor');
  });

  it('a conservatory does not move up a floor: nothing moves, and the editor says why', () => {
    const store = part('conservatory')();
    const before = store.getState().elementsById;
    store.getState().updateElementsFloor([named(store, 'Wall (S)').id], 1);
    expect(store.getState().elementsById).toBe(before);
    expect(notice()).toBe('A conservatory is a single storey on the ground: place it on a ground-floor wall.');
  });

  it('on an existing building, a bay does not move up with no bay below it', () => {
    const store = part('bay', { epc: true })();
    const before = store.getState().elementsById;
    store.getState().updateElementsFloor([named(store, 'Wall (S)').id], 1);
    expect(store.getState().elementsById).toBe(before);
    expect(notice()).toBe('On an existing building, a bay above the ground floor needs a bay below it.');
  });

  it('no part goes below the ground floor', () => {
    const store = bay();
    const before = store.getState().elementsById;
    store.getState().updateElementsFloor([named(store, 'Wall (S)').id], -1);
    expect(store.getState().elementsById).toBe(before);
    expect(notice()).toBe('A bay, conservatory, dormer or roof part cannot go below the ground floor.');
  });

  it("moves what a part stores of its storey: a split wall's line and a roof's storey", () => {
    const store = bay();
    const piece = named(store, 'Wall (S)');
    expect(getHostSplit({ ...piece, ...partStoreyMovePatch(piece, 1) } as Element)!.line.map((q) => q.z)).toEqual([1, 1]);
    const anchor = elements(store).find((e) => getHemieBundle(e)?.kind === 'roof' && roofParameters(e))!;
    expect(roofParameters({ ...anchor, ...partStoreyMovePatch(anchor, 1) } as Element)!.level).toBe(roofParameters(anchor)!.level + 1);
    expect(partStoreyMovePatch(named(store, 'Wall (N)'), 1)).toBeNull();
  });
});

describe('one undo puts the whole part back', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each([
    ['zone', (store: Store, e: Element) => store.getState().updateElement(e.id, { zoneId: otherZone(store, e) })],
    // Drawn again on the upper storey, the bay's floor is replaced: the redraw adds and removes a member.
    ['floor', (store: Store, e: Element) => store.getState().updateElementsFloor([e.id], 1)],
  ])('%s, captured as the editor captures an edit', (_, move) => {
    const store = bay();
    vi.advanceTimersByTime(HISTORY_CAPTURE_QUIET_MS * 2);
    const before = Object.fromEntries(partNames(store).map((name) => [name, named(store, name)]));
    move(store, named(store, 'Wall (S)'));
    vi.advanceTimersByTime(HISTORY_CAPTURE_QUIET_MS * 2);
    expect(Object.entries(before).filter(([name, was]) => named(store, name) === was)).toEqual([]);
    store.getState().undo();
    for (const [name, was] of Object.entries(before)) {
      const now = named(store, name);
      expect([now.type, now.zoneId, now.coordinates]).toEqual([was.type, was.zoneId, was.coordinates]);
    }
  });
});

describe('a part with a fitted roof, drawn again where it meets its wall', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const anchorOf = (store: Store) => elements(store).find((e) => getHemieBundle(e)?.role === 'front-wall' && getHemieBundle(e)?.kind !== 'roof')!;
  /** A panel edit: the part drawn with one parameter changed, as `HemieBundleEditor` commits it. */
  const panel = (change: Record<string, number>) => (store: Store) => {
    const anchor = anchorOf(store);
    const host = hemieBundleHost(anchor, elements(store))!;
    const drawn = drawHemieBundle(store.getState(), getHemieBundle(anchor)!.kind, host, { ...hemieBundleParameters(anchor, elements(store))!, ...change } as never, anchor);
    if ('problem' in drawn) throw new Error(drawn.problem);
  };
  const hostHeight = (store: Store) => store.getState().updateElement(named(store, 'Wall (S)').id, { height: 3 } as never);

  it.each([
    ['a bay, its host wall height', bay, hostHeight],
    ['a bay, its centre', bay, panel({ centre: 2.5 })],
    ['a bay, its opening width', bay, panel({ openingWidth: 2.4 })],
    ['a conservatory, its host wall height', part('conservatory'), hostHeight],
    ['a conservatory, its centre', part('conservatory'), panel({ centre: 2.5 })],
    ['a conservatory, its width', part('conservatory'), panel({ width: 3.5 })],
  ])('%s: one wall piece past it, the roof refitted, and one undo puts it back', (_, build, edit) => {
    const store = build();
    vi.advanceTimersByTime(HISTORY_CAPTURE_QUIET_MS * 2);
    const partId = getHemieBundle(anchorOf(store))!.bundle_id;
    const before = Object.fromEntries(elements(store).map((e) => [e.name, e.coordinates]));
    expect(() => edit(store)).not.toThrow();
    vi.advanceTimersByTime(HISTORY_CAPTURE_QUIET_MS * 2);
    const names = elements(store).map((e) => e.name);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
    expect(names.filter((name) => name.startsWith('Wall (S) ('))).toEqual(['Wall (S) (2)']);
    expect(partRoofMembers(elements(store), partId).length).toBeGreaterThan(0);
    store.getState().undo();
    expect(Object.fromEntries(elements(store).map((e) => [e.name, e.coordinates]))).toEqual(before);
  });
});

describe('an element with no coordinates yet beside a part', () => {
  // A placeholder of a type drawn later (External shading, a vent, an appliance) has no
  // coordinates until it is drawn; each edit with a part in the model reads every element.
  it.each(['ContextShading', 'Vents', 'Appliance', 'WaterPipework', 'MechanicalVentilation'] as const)(
    'creating a %s placeholder and drawing it does not throw', (type) => {
      for (const build of [bay, part('bay', { level: 1 }), part('conservatory')]) {
        const store = build();
        const zoneId = store.getState().zones[0]!.id;
        const id = store.getState().createPlaceholderElement(zoneId, type);
        expect(store.getState().elementsById[id]).toBeDefined();
        store.getState().updateElement(id, { name: `${type} drawn` });
        // A renamed host redraws the part, which reads the elements on its host wall.
        store.getState().updateElement(named(store, 'Wall (S)').id, { name: 'South wall' } as never);
        if (type === 'ContextShading') {
          store.getState().updateElement(id, { coordinates: [{ x: -3, y: -5.5, z: 0 }, { x: 3, y: -5.5, z: 0 }, { x: 3, y: -6.5, z: 0 }, { x: -3, y: -6.5, z: 0 }] } as never);
        }
      }
    });
});

describe('a whole bay or conservatory copies as a new part', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const anchors = (store: Store, kind = 'bay') => elements(store).filter((e) => getHemieBundle(e)?.kind === kind && getHemieBundle(e)?.role === 'front-wall');
  const idOfPart = (anchor: Element) => getHemieBundle(anchor)!.bundle_id;
  /** Every element of the part and its wall, as the user selects it whole. */
  const whole = (store: Store) => partNames(store).map((name) => named(store, name).id);

  it.each([['bay'], ['conservatory']] as const)('Duplicate of a whole %s and its wall: a new part on the copied wall, the first unchanged', (kind) => {
    const store = part(kind)();
    const stem = kind === 'bay' ? 'Bay' : 'Conservatory';
    const before = Object.fromEntries(elements(store).map((e) => [e.id, e]));
    store.getState().duplicateElements(whole(store));
    const [first, copy] = anchors(store, kind);
    expect(copy.name).toBe(`${stem} 2 front`);
    expect(getHemieBundle(copy)!.bundle_name).toBe(`${stem} 2`);
    expect(idOfPart(copy)).not.toBe(idOfPart(first));
    // The copy stands on the copy of the wall, split for the copy alone.
    const host = hemieBundleHost(copy, elements(store))!;
    expect(host.name).toBe('Wall (S) 1');
    expect(elements(store).filter((e) => getHostSplit(e)?.bundle_id === idOfPart(copy)).map((e) => e.name).sort()).toEqual(['Wall (S) (2) 1', 'Wall (S) 1']);
    expect(host.coordinates[0]).toMatchObject({ x: 0.5, y: 0.5 });
    // Its members and its roof are its own, named after it; their windows sit in its walls.
    const members = elements(store).filter((e) => getHemieBundle(e)?.bundle_id === idOfPart(copy));
    expect(members.every((e) => e.name.startsWith(`${stem} 2 `))).toBe(true);
    for (const m of members) if (m.parent_element && m !== copy) expect(members.map((w) => w.name)).toContain(m.parent_element);
    const roof = partRoofMembers(elements(store), idOfPart(copy));
    expect(roof.length).toBe(partRoofMembers(elements(store), idOfPart(first)).length);
    expect(roof.every((e) => e.name.startsWith(`${stem} 2 roof`))).toBe(true);
    const names = elements(store).map((e) => e.name);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
    // The first part is as it was.
    const kept = (e: Element) => [e.name, e.parent_element, e.extra_json, e.coordinates];
    for (const [id, e] of Object.entries(before)) expect(kept(store.getState().elementsById[id]!)).toEqual(kept(e));
  });

  /** A bay as one click selects it (its members) and its host wall. */
  const clicked = (store: Store) => [...elements(store).filter((e) => getHemieBundle(e)?.kind === 'bay').map((e) => e.id), named(store, 'Wall (S)').id];

  it.each([['new build', bay], ['existing building on HEM:EPC', part('bay', { epc: true })]] as const)(
    '%s: the bay as one click selects it, with its wall, copies whole (its roof and wall pieces too); one undo takes the copy away', (_, build) => {
      const store = build();
      vi.advanceTimersByTime(HISTORY_CAPTURE_QUIET_MS * 2);
      const before = elements(store).map((e) => e.name).sort();
      expect(partDuplicateRefusal(clicked(store), store.getState().elementsById, true)).toBeNull();
      store.getState().duplicateElements(clicked(store));
      vi.advanceTimersByTime(HISTORY_CAPTURE_QUIET_MS * 2);
      const copy = anchors(store).find((e) => e.name === 'Bay 2 front')!;
      expect(getHemieBundle(copy)!.bundle_id).toBe('bay-1');
      expect(partRoofMembers(elements(store), idOfPart(copy)).length).toBeGreaterThan(0);
      expect(elements(store).filter((e) => getHostSplit(e)?.bundle_id === idOfPart(copy))).toHaveLength(2);
      store.getState().undo();
      expect(elements(store).map((e) => e.name).sort()).toEqual(before);
    });

  it('a copy of the copy is Bay 3', () => {
    const store = bay();
    store.getState().duplicateElements(clicked(store));
    const second = elements(store).filter((e) => getHemieBundle(e)?.bundle_id === idOfPart(named(store, 'Bay 2 front')) || e.name === 'Wall (S) 1').map((e) => e.id);
    store.getState().duplicateElements(second);
    expect(anchors(store).map((e) => getHemieBundle(e)!.bundle_name).sort()).toEqual(['Bay 1', 'Bay 2', 'Bay 3']);
  });

  it('refuses a bay without its wall, says how, and copies nothing', () => {
    const store = bay();
    const members = elements(store).filter((e) => getHemieBundle(e)?.kind === 'bay').map((e) => e.id);
    for (const chosen of [[role('front-wall')(store).id], members]) {
      expect(partDuplicateRefusal(chosen, store.getState().elementsById, false)).toBe(PART_NOT_COPIED);
      const before = store.getState().elementsById;
      store.getState().duplicateElements(chosen);
      expect(store.getState().elementsById).toBe(before);
      expect(notice()).toBe(PART_NOT_COPIED);
    }
    expect(PART_NOT_COPIED).toBe('Select the bay or conservatory and the wall it is on to copy it.');
  });

  it.each([['Wall (S)'], ['Wall (S) (2)']] as const)('a piece of a split wall copied alone is that piece, an ordinary wall: %s', (name) => {
    const store = bay();
    store.getState().duplicateElements([named(store, name).id]);
    const copy = elements(store).find((e) => e.name !== name && e.name.startsWith(name) && !getHostSplit(e))!;
    expect(getHostSplit(copy)).toBeNull();
    const [a, b] = copy.coordinates;
    expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(Math.hypot(named(store, name).coordinates[1].x - named(store, name).coordinates[0].x, named(store, name).coordinates[1].y - named(store, name).coordinates[0].y), 6);
  });

  it.each([['new build', bay], ['existing building on HEM:EPC', part('bay', { epc: true })]] as const)('%s: Copy of F1 takes its bay: a new bay on the copied wall on F2, over the first, which loses its roof; one undo puts it back', (_, build) => {
    const store = build();
    store.getState().removeElement(named(store, 'Wall (N) 1').id);
    vi.advanceTimersByTime(HISTORY_CAPTURE_QUIET_MS * 2);
    const before = Object.fromEntries(elements(store).map((e) => [e.name, e.coordinates]));
    const [first] = anchors(store);
    expect(store.getState().copyStorey(0, 1)).toEqual([]);
    vi.advanceTimersByTime(HISTORY_CAPTURE_QUIET_MS * 2);
    const copy = anchors(store).find((e) => e !== store.getState().elementsById[first.id])!;
    expect(copy.name).toBe('Bay 2 front');
    expect(floorOf(store, copy)).toBe(1);
    const host = hemieBundleHost(copy, elements(store))!;
    expect(host.name).toBe('Wall (S) F2');
    expect(floorOf(store, host)).toBe(1);
    // The first bay has a bay above it: no roof of its own. The new bay has its roof, and no floor over the bay below.
    expect(partRoofMembers(elements(store), idOfPart(first))).toEqual([]);
    expect(partRoofMembers(elements(store), idOfPart(copy)).length).toBeGreaterThan(0);
    expect(elements(store).filter((e) => getHemieBundle(e)?.bundle_id === idOfPart(copy) && getHemieBundle(e)!.role === 'floor')).toEqual([]);
    expect(elements(store).some((e) => getHemieBundle(e)?.bundle_id === idOfPart(first) && getHemieBundle(e)!.role === 'floor')).toBe(true);
    // Saved and opened, the copy needs no change.
    const { notices } = createGeometryStore({ defaultDefaultsPath: null }).getState().loadFromCSV(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(notices.join('\n')).not.toMatch(/Bay/);
    store.getState().undo();
    expect(Object.fromEntries(elements(store).map((e) => [e.name, e.coordinates]))).toEqual(before);
  });

  it('a member the user renamed copies with a name of its own, and its links name the copies', () => {
    const store = bay();
    const [first] = anchors(store);
    store.getState().updateElement(role('left-wall')(store).id, { name: 'Kitchen wall' });
    store.getState().updateElement(first.id, { name: 'Porch front' });
    store.getState().duplicateElements(clicked(store));
    const names = elements(store).map((e) => e.name);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
    const copy = idOfPart(anchors(store).find((e) => idOfPart(e) !== idOfPart(first))!);
    const members = elements(store).filter((e) => getHemieBundle(e)?.bundle_id === copy);
    const wall = members.find((e) => getHemieBundle(e)!.role === 'left-wall')!;
    expect(wall.name).not.toBe('Kitchen wall');
    expect(members.find((e) => getHemieBundle(e)!.role === 'front-wall')!.name).not.toBe('Porch front');
    expect(hemieBundleHost(members.find((e) => getHemieBundle(e)!.role === 'front-wall')!, elements(store))).not.toBeNull();
    // The copy's roof names the copy's walls, not the first bay's.
    const roofNames = partRoofMembers(elements(store), copy).map((e) => JSON.stringify(e.extra_json));
    expect(roofNames.join()).not.toMatch(/Kitchen wall"|Porch front"/);
  });

  it('Copy of F1 with a bay whose wall is gone: the bay stays and the notice says why; the rest copies', () => {
    const store = bay();
    store.getState().removeElement(named(store, 'Wall (N) 1').id);
    // As a saved file can hold it: the host renamed outside the editor.
    const host = named(store, 'Wall (S)');
    store.getState().asDocumentLoad(() => store.setState({ elementsById: { ...store.getState().elementsById, [host.id]: { ...host, name: 'Old wall' } } }));
    expect(hemieBundleHost(named(store, 'Bay 1 front'), elements(store))).toBeNull();
    store.getState().copyStorey(0, 1);
    expect(notice()).toBe('Copied F1 to F2. Bay 1 stays on F1: its wall is missing.');
    expect(anchors(store)).toHaveLength(1);
    expect(elements(store).some((e) => e.name === 'Wall (N) F2')).toBe(true);
  });

  it('Copy of F1 with a same-named wall in another zone: the copied bay stands on the copy of its own zone\'s wall; the copies selected exist', () => {
    const store = bay();
    store.getState().removeElement(named(store, 'Wall (N) 1').id);
    const other = store.getState().zones[1]!.id;
    store.getState().addElements([wallAt('Wall (S)', other, { x: 10, y: 0 }, { x: 16, y: 0 }, 0, 180)] as never);
    store.getState().copyStorey(0, 1);
    vi.advanceTimersByTime(HISTORY_CAPTURE_QUIET_MS * 2);
    const copy = anchors(store).find((e) => e.name === 'Bay 2 front')!;
    const host = hemieBundleHost(copy, elements(store))!;
    expect(host).not.toBeNull();
    expect(host.zoneId).toBe(copy.zoneId);
    expect(getHemieBundle(copy)!.host_wall).toBe(host.name);
    expect(floorOf(store, host)).toBe(1);
    expect(store.getState().selectedElementIds.every((id) => store.getState().elementsById[id])).toBe(true);
  });

  it('Copy of F1 at a typed 3.2 m: the copied bay stands on its copied wall at 3.2 m', () => {
    const store = bay();
    store.getState().removeElement(named(store, 'Wall (N) 1').id);
    const f1 = store.getState().floors.find((floor) => floor.zIndex === 0)!;
    store.getState().updateFloor(f1.id, { height: 3.2, heightUserOverride: true });
    store.getState().copyStorey(0, 1);
    const copy = anchors(store).find((e) => e.name === 'Bay 2 front')!;
    expect((hemieBundleHost(copy, elements(store)) as { base_height?: number }).base_height).toBeCloseTo(3.2, 6);
    expect((copy as { base_height?: number }).base_height).toBeCloseTo(3.2, 6);
    expect(partRoofMembers(elements(store), idOfPart(anchors(store).find((e) => e.name === 'Bay 1 front')!))).toEqual([]);
  });

  it('Copy of F1 leaves a conservatory, says so, and copies its wall whole', () => {
    const store = part('conservatory')();
    store.getState().removeElement(named(store, 'Wall (N) 1').id);
    expect(store.getState().copyStorey(0, 1).length).toBeGreaterThan(0);
    expect(notice()).toBe('Copied F1 to F2. Conservatories stay on F1: a conservatory is on the ground floor only.');
    expect(anchors(store, 'conservatory')).toHaveLength(1);
    const walls = elements(store).filter((e) => floorOf(store, e) === 1 && e.name.startsWith('Wall (S)'));
    expect(walls.map((e) => [e.name, getHostSplit(e), e.coordinates.map(({ x, y }) => ({ x, y }))])).toEqual([['Wall (S) F2', null, [{ x: 0, y: 0 }, { x: 6, y: 0 }]]]);
  });
});

describe('turning, mirroring or moving a whole house moves its parts with it', () => {
  type P = { x: number; y: number };
  const key = (points: P[]) => points.map(({ x, y }) => `${x.toFixed(3)},${y.toFixed(3)}`).sort().join(' ');
  const anchorOf = (store: Store) => elements(store).find((e) => getHemieBundle(e)?.role === 'front-wall' && getHemieBundle(e)?.kind !== 'roof')!;
  /** Each gesture on the whole plan, with where it takes a point; `centre`: the middle of the plan's bounds. */
  const gestures: Array<[string, (store: Store, ids: string[]) => void, (p: P, centre: P) => P]> = [
    ['turned 90° clockwise', (store, ids) => store.getState().rotateSelectedElements(ids, 90), (p, c) => ({ x: c.x + (p.y - c.y), y: c.y - (p.x - c.x) })],
    ['turned 30° counter-clockwise', (store, ids) => store.getState().rotateSelectedElements(ids, -30), (p, c) => {
      const r = (30 * Math.PI) / 180;
      return { x: c.x + (p.x - c.x) * Math.cos(r) - (p.y - c.y) * Math.sin(r), y: c.y + (p.x - c.x) * Math.sin(r) + (p.y - c.y) * Math.cos(r) };
    }],
    ['mirrored top to bottom', (store, ids) => store.getState().mirrorSelectedElements(ids, 'top-bottom'), (p, c) => ({ x: p.x, y: 2 * c.y - p.y })],
    ['mirrored left to right', (store, ids) => store.getState().mirrorSelectedElements(ids, 'left-right'), (p, c) => ({ x: 2 * c.x - p.x, y: p.y })],
    // The group-centre drag and the arrow nudge.
    ['moved', (store, ids) => store.getState().moveSelectedElements(ids, 1.25, -0.5), (p) => ({ x: p.x + 1.25, y: p.y - 0.5 })],
  ];
  const builds: Array<[string, () => Store]> = [
    ['a bay', part('bay', { centre: 2 })],
    ['a conservatory', part('conservatory', { centre: 2 })],
  ];
  // As released models hold one: no split, its wall whole.
  const unsplit: Array<[string, () => Store]> = [['an unsplit bay', part('bay', { centre: 2, unsplit: true })]];
  const layout = (store: Store) => elements(store).map((e) => `${e.name}: ${key(e.coordinates)}`).sort();

  it.each([...builds, ...unsplit].flatMap(([what, build]) => gestures.map(([how, gesture, to]) => [`${what}, ${how}`, build, gesture, to] as const)))('%s', (_, build, gesture, to) => {
    const store = build();
    const all = elements(store);
    const xs = all.flatMap((e) => e.coordinates.map((p) => p.x));
    const ys = all.flatMap((e) => e.coordinates.map((p) => p.y));
    const centre = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    const expected = Object.fromEntries(all.map((e) => [e.name, key(e.coordinates.map((p) => to(p, centre)))]));
    gesture(store, all.map((e) => e.id));
    // Every element is where the gesture takes it: it keeps its place in the part, so it keeps its values there.
    expect(Object.fromEntries(elements(store).map((e) => [e.name, key(e.coordinates)]))).toEqual(expected);
    const anchor = anchorOf(store);
    expect(hemieBundleHostProblem(anchor, elements(store))).toBeNull();
    // The part is on its wall: drawn again from what it stores, nothing moves.
    const before = layout(store);
    const drawn = drawHemieBundle(store.getState(), getHemieBundle(anchor)!.kind, hemieBundleHost(anchor, elements(store))!, hemieBundleParameters(anchor, elements(store))!, anchor, false);
    expect(drawn).not.toHaveProperty('problem');
    expect(layout(store)).toEqual(before);
  });

  /** The model an earlier editor saved after the gesture: the line, parameters and roles its part stores as they were. */
  const savedByEarlierEditor = (store: Store, gesture: (store: Store, ids: string[]) => void) => {
    const stored = (e: Element) => !!getHostSplit(e) || (!!getHemieBundle(e) && getHemieBundle(e)?.kind !== 'roof');
    const before = Object.fromEntries(elements(store).filter(stored).map((e) => [e.id, e.extra_json]));
    gesture(store, elements(store).map((e) => e.id));
    const now = store.getState().elementsById;
    store.getState().asDocumentLoad(() => store.setState({ elementsById: { ...now, ...Object.fromEntries(Object.entries(before).map(([id, extra]) => [id, { ...now[id]!, extra_json: extra }])) } }));
    return withWriterRow(store.getState().generateCSV({ allowUnresolvedMigration: true }), 13);
  };

  it.each(builds.flatMap(([what, build]) => gestures.map(([how, gesture]) => [`${what}, ${how}`, build, gesture] as const)))(
    'opening %s by an earlier editor puts its wall where the house went, and says so once',
    (_, build, gesture) => {
      const drawnNow = build();
      gesture(drawnNow, elements(drawnNow).map((e) => e.id));
      const saved = savedByEarlierEditor(build(), gesture);
      const opened = createGeometryStore({ defaultDefaultsPath: null });
      const { notices } = opened.getState().loadFromCSV(saved);
      const label = elements(opened).some((e) => getHemieBundle(e)?.kind === 'bay') ? 'Bay 1' : 'Conservatory 1';
      expect(notices.join('\n')).toContain(`${label} is now on its wall 'Wall (S)', because an earlier version kept the wall's old place after a turn, mirror or move`);
      const anchor = anchorOf(opened);
      expect(hemieBundleHostProblem(anchor, elements(opened))).toBeNull();
      // The wall's line is the one the gesture gives now.
      const line = (s: Store) => key(getHostSplit(named(s, 'Wall (S)'))!.line);
      expect(line(opened)).toBe(line(drawnNow));
      const before = layout(opened);
      const drawn = drawHemieBundle(opened.getState(), getHemieBundle(anchor)!.kind, hemieBundleHost(anchor, elements(opened))!, hemieBundleParameters(anchor, elements(opened))!, anchor, false);
      expect(drawn).not.toHaveProperty('problem');
      expect(layout(opened)).toEqual(before);
      const again = createGeometryStore({ defaultDefaultsPath: null }).getState().loadFromCSV(opened.getState().generateCSV({ allowUnresolvedMigration: true }));
      expect(again.notices.join('\n')).not.toContain("kept the wall's old place");
    },
  );

  it('a wall piece the user dragged alone stays where it is on open: the part is still on its line', () => {
    const store = part('bay', { centre: 2 })();
    const piece = named(store, 'Wall (S) (2)');
    store.getState().updateElement(piece.id, { coordinates: piece.coordinates.map((p) => ({ ...p, y: p.y + 0.5 })) });
    const saved = withWriterRow(store.getState().generateCSV({ allowUnresolvedMigration: true }), 13);
    const opened = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = opened.getState().loadFromCSV(saved);
    expect(notices.join('\n')).not.toContain("kept the wall's old place");
    expect(key(named(opened, 'Wall (S) (2)').coordinates)).toBe(key(named(store, 'Wall (S) (2)').coordinates));
  });

  /** A bay or an L-shaped conservatory whose walls and windows each hold their own values. */
  const typed = (kind: 'bay' | 'conservatory') => () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([
      wallAt('Wall (S)', zoneId, { x: 0, y: 0 }, { x: 6, y: 0 }, 0, 180),
      wallAt('Wall (N)', zoneId, { x: 6, y: 6 }, { x: 0, y: 6 }, 0, 0),
    ] as never);
    const placed = drawHemieBundle(store.getState(), kind, named(store, 'Wall (S)') as never, (kind === 'bay'
      ? { centre: 2, openingWidth: 2, depth: 0.6, frontWidth: 1.2, frontWindow: { width: 1 }, leftWindow: { width: 0.3 }, rightWindow: { width: 0.4 } }
      : {
        conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5,
        footprint: [{ along: 0.5, out: 0 }, { along: 0.5, out: 1 }, { along: 1.5, out: 2 }, { along: 3.5, out: 2 }, { along: 3.5, out: 0 }],
      }) as never, undefined, false);
    if ('problem' in placed) throw new Error(placed.problem);
    const members = elements(store).filter((e) => getHemieBundle(e) && getHemieBundle(e)!.role !== 'floor');
    members.forEach((m, i) => store.getState().updateElement(m.id, { u_value: 0.5 + i / 10 } as never));
    return store;
  };
  const glazedWidth = (store: Store) => elements(store).filter((e) => /-(window|glazing)$/.test(getHemieBundle(e)?.role ?? '')).reduce((sum, e) => sum + (e as { width: number }).width, 0);

  it.each([['a bay', typed('bay')], ['an L-shaped conservatory', typed('conservatory')]] as const)('%s mirrored: each wall and window keeps its values where the mirror puts it, and the glazing keeps its size', (_, build) => {
    for (const direction of ['left-right', 'top-bottom'] as const) {
      const store = build();
      const values = (s: Store) => Object.fromEntries(elements(s).filter((e) => getHemieBundle(e)).map((e) => [e.name, (e as { u_value?: number }).u_value]));
      const before = values(store);
      const glazing = glazedWidth(store);
      const sizes = Object.fromEntries(elements(store).filter((e) => /-(window|glazing)$/.test(getHemieBundle(e)?.role ?? '')).map((e) => [e.name, Math.round((e as { width: number }).width * 1000)]));
      const all = elements(store);
      const xs = all.flatMap((e) => e.coordinates.map((p) => p.x));
      const ys = all.flatMap((e) => e.coordinates.map((p) => p.y));
      const c = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
      const to = (p: P) => (direction === 'left-right' ? { x: 2 * c.x - p.x, y: p.y } : { x: p.x, y: 2 * c.y - p.y });
      store.getState().mirrorSelectedElements(all.map((e) => e.id), direction);
      expect(Object.fromEntries(elements(store).map((e) => [e.name, key(e.coordinates)]))).toEqual(Object.fromEntries(all.map((e) => [e.name, key(e.coordinates.map(to))])));
      expect(values(store)).toEqual(before);
      expect(glazedWidth(store)).toBeCloseTo(glazing, 3);
      // Each window and glazing keeps its size, to the millimetre, after a mirror and after a second one.
      const widths = (s: Store) => Object.fromEntries(elements(s).filter((e) => /-(window|glazing)$/.test(getHemieBundle(e)?.role ?? '')).map((e) => [e.name, Math.round((e as { width: number }).width * 1000)]));
      expect(widths(store)).toEqual(sizes);
      store.getState().mirrorSelectedElements(elements(store).map((e) => e.id), direction);
      expect(widths(store)).toEqual(sizes);
      expect(hemieBundleHostProblem(anchorOf(store), elements(store))).toBeNull();
    }
  });

  it.each(gestures)('one piece of a split wall, %s, moves alone: the line stays, and a moved host piece says so', (_, gesture) => {
    for (const name of ['Wall (S)', 'Wall (S) (2)']) {
      const store = part('bay', { centre: 2 })();
      const piece = named(store, name);
      const others = elements(store).filter((e) => e.id !== piece.id).map((e) => [e.name, e.coordinates, getHostSplit(e)?.line]);
      const line = getHostSplit(piece)!.line;
      gesture(store, [piece.id]);
      expect(getHostSplit(named(store, name))!.line).toEqual(line);
      expect(elements(store).filter((e) => e.id !== piece.id).map((e) => [e.name, e.coordinates, getHostSplit(e)?.line])).toEqual(others);
      // Each piece off the line (a mirror keeps it on) says so, by its name.
      const offLine = named(store, name).coordinates.some((p) => Math.abs(p.y - line[0]!.y) > 1e-6);
      expect(hemieBundleHostProblem(anchorOf(store), elements(store))?.message ?? null).toBe(offLine ? `'${name}' moved off the line the bay was drawn on. Delete the bay and place it again.` : null);
      // Saved by an earlier editor and opened: nothing changes, and the open says nothing of it.
      const opened = createGeometryStore({ defaultDefaultsPath: null });
      const { notices } = opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV({ allowUnresolvedMigration: true }), 13));
      expect(notices.join('\n')).not.toContain("kept the wall's old place");
      expect(getHostSplit(named(opened, name))!.line).toEqual(line);
    }
  });

  it('a piece slid along the line (a gap, an overlap, past its end) says so, by its name', () => {
    for (const [name, dx] of [['Wall (S)', 0.3], ['Wall (S)', -0.3], ['Wall (S) (2)', 0.3], ['Wall (S) (2)', -0.3]] as const) {
      const store = part('bay', { centre: 2 })();
      const piece = named(store, name);
      store.getState().updateElement(piece.id, { coordinates: piece.coordinates.map((p) => ({ ...p, x: p.x + dx })) });
      expect([name, dx, hemieBundleHostProblem(anchorOf(store), elements(store))?.message]).toEqual([name, dx, `'${name}' moved off the line the bay was drawn on. Delete the bay and place it again.`]);
    }
  });

  it('a mirror writes a part measured from the other end without float noise', () => {
    const store = part('bay', { centre: 4.8 })();
    store.getState().mirrorSelectedElements(elements(store).map((e) => e.id), 'left-right');
    expect((hemieBundleParameters(anchorOf(store), elements(store)) as { centre: number }).centre).toBe(1.2);
    expect(store.getState().generateCSV({ allowUnresolvedMigration: true })).not.toMatch(/\d\.\d*0000000000\d/);
  });

  it('a turn or mirror of a plain wall, window and floor keeps their widths and areas', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([
      wallAt('Wall (S)', zoneId, { x: 0, y: 0 }, { x: 6, y: 0 }, 0, 180),
      { name: 'W1', type: 'BuildingElementTransparent', zoneId, parent_element: 'Wall (S)', coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2.414, y: 0, z: 0 }], width: 1.414, height: 1.2, area: 1.697, pitch: 90, base_height: 0.9 },
      { name: 'Floor', type: 'BuildingElementGround', zoneId, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }, { x: 6, y: 6, z: 0 }, { x: 0, y: 6, z: 0 }], area: 36, pitch: 180 },
    ] as never);
    const sizes = () => elements(store).map((e) => [e.name, (e as { width?: number }).width, (e as { area?: number }).area]);
    const before = sizes();
    store.getState().rotateSelectedElements(elements(store).map((e) => e.id), 30);
    expect(sizes()).toEqual(before);
    store.getState().mirrorSelectedElements(elements(store).map((e) => e.id), 'left-right');
    expect(sizes()).toEqual(before);
  });

  it('a selection with no part moves element by element, as one undo step', () => {
    vi.useFakeTimers();
    try {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100 });
      const zoneId = store.getState().zones[0]!.id;
      store.getState().addElements([wallAt('A', zoneId, { x: 0, y: 0 }, { x: 6, y: 0 }, 0, 180), wallAt('B', zoneId, { x: 6, y: 0 }, { x: 6, y: 6 }, 0, 90)] as never);
      vi.advanceTimersByTime(HISTORY_CAPTURE_QUIET_MS * 2);
      const was = elements(store).map((e) => [e.name, key(e.coordinates)]);
      store.getState().moveSelectedElements(elements(store).map((e) => e.id), 0.1, -0.2);
      vi.advanceTimersByTime(HISTORY_CAPTURE_QUIET_MS * 2);
      expect(elements(store).map((e) => [e.name, key(e.coordinates)])).toEqual([['A', '0.100,-0.200 6.100,-0.200'], ['B', '6.100,-0.200 6.100,5.800']]);
      store.getState().undo();
      expect(elements(store).map((e) => [e.name, key(e.coordinates)])).toEqual(was);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opening a dormer an earlier nudge left behind puts its window centre and cutout with its walls, and says so once", () => {
    const store = dormer();
    const ids = elements(store).filter((e) => getDormerBundleInfo(e)).map((e) => e.id);
    const saved = Object.fromEntries(ids.map((id) => [id, store.getState().elementsById[id]!.extra_json]));
    const centre = (s: Store) => (elements(s).find((e) => getDormerBundleInfo(e)?.role === 'front-wall-anchor')!.extra_json!.dormer_bundle as { parameters: { windowCenterPlanPoint: P } }).parameters.windowCenterPlanPoint;
    const cutout = (s: Store) => key(getDormerBundleInfo(elements(s).find((e) => getDormerBundleInfo(e)?.role === 'front-wall-anchor'))!.cutout_polygon);
    const fresh = createGeometryStore({ defaultDefaultsPath: null });
    expect(fresh.getState().loadFromCSV(withWriterRow(store.getState().generateCSV({ allowUnresolvedMigration: true }), 13)).notices.join('\n')).not.toContain('window centre');
    const nudged = { ...centre(store) };
    const holes = getDormerBundleInfo(elements(store).find((e) => getDormerBundleInfo(e)?.role === 'front-wall-anchor'))!.cutout_polygon;
    store.getState().moveSelectedElements(ids, 0.5, 0);
    // As the earlier nudge saved it: the walls moved, the points the dormer stores did not.
    store.getState().asDocumentLoad(() => store.setState({ elementsById: { ...store.getState().elementsById, ...Object.fromEntries(ids.map((id) => [id, { ...store.getState().elementsById[id]!, extra_json: saved[id] }])) } }));
    const opened = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV({ allowUnresolvedMigration: true }), 13));
    expect(notices.join('\n')).toMatch(/window centre is now in the middle of its front wall, because an earlier version kept the centre's old place after a nudge/);
    expect(centre(opened)).toEqual({ x: nudged.x + 0.5, y: nudged.y });
    expect(cutout(opened)).toBe(key(holes.map((p) => ({ x: p.x + 0.5, y: p.y }))));
    const again = createGeometryStore({ defaultDefaultsPath: null }).getState().loadFromCSV(opened.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(again.notices.join('\n')).not.toContain('window centre');
  });

  it.each(gestures)("a dormer's window centre, cutout and 3D faces, %s", (_, gesture, to) => {
    const store = dormer();
    const all = elements(store).filter((e) => e.zoneId === elements(store).find((d) => getDormerBundleInfo(d))!.zoneId);
    const xs = all.flatMap((e) => e.coordinates.map((p) => p.x));
    const ys = all.flatMap((e) => e.coordinates.map((p) => p.y));
    const centre = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    const anchor = () => elements(store).find((e) => getDormerBundleInfo(e)?.role === 'front-wall-anchor')!;
    const was = getDormerBundleInfo(anchor())!;
    const faces = () => elements(store).flatMap((e) => {
      const face = e.extra_json?.geometry_face as { kind?: string; points?: P[] } | undefined;
      return getDormerBundleInfo(e) && face?.kind === 'planar-face-3d' ? face.points! : [];
    });
    expect(faces().length).toBeGreaterThan(0);
    const movedFaces = key(faces().map((p) => to(p, centre)));
    const params = anchor().extra_json!.dormer_bundle as { parameters: { windowCenterPlanPoint: P } };
    const expected = [key(was.cutout_polygon.map((p) => to(p, centre))), key([to(params.parameters.windowCenterPlanPoint, centre)])];
    gesture(store, all.map((e) => e.id));
    const now = anchor().extra_json!.dormer_bundle as { parameters: { windowCenterPlanPoint: P } };
    expect([key(getDormerBundleInfo(anchor())!.cutout_polygon), key([now.parameters.windowCenterPlanPoint])]).toEqual(expected);
    // Left behind, the cheeks and roofs are drawn in the air where the house was.
    expect(key(faces())).toBe(movedFaces);
  });
});
