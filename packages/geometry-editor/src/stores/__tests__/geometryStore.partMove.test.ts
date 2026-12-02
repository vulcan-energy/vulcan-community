// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { HISTORY_CAPTURE_QUIET_MS } from '../geometryStore/slices/historySlice';
import { drawHemieBundle, getHemieBundle, getHostSplit, hemieBundleHost, hemieBundleParameters, HOST_SPLIT_KEY, partRoofMembers, partStoreyMovePatch, redrawBayFloorsOnOpen } from '../../lib/hemieBundles';
import { drawRoofPart, partRoofParameters, roofParameters } from '../../lib/roofPart';
import { getDormerBundleInfo } from '../../lib/dormerGeometry';
import { getElementCanvasFloorZValue } from '../../lib/elementCanvasFloor';
import { currentUndoToast } from '../../lib/undoToast';
import type { Element } from '../../geometry/types';
import { unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';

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
const part = (kind: 'bay' | 'conservatory', { level = 0, unsplit = false, epc = false } = {}) => () => {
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
    ? { centre: 3, openingWidth: 2, depth: 0.6 }
    : { centre: 3, width: 3, depth: 3, conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 }, undefined, epc);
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
    expect(redrawBayFloorsOnOpen(store.getState)).toEqual([expect.stringMatching(/^Bay 1 floor changed from ground floor .* to exposed floor /)]);
    expect(named(store, 'Bay 1 floor')).toMatchObject({ type: 'BuildingElementOpaque', pitch: 180 });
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
  it.each(['ContextShading', 'Vents', 'Appliance', 'WaterPipework', 'MechanicalVentilation', 'CombustionAppliances'] as const)(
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
