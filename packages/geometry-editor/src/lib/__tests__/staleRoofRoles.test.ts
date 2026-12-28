// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A model saved after a rename by an editor that left the wall's old name in the role of a roof part's
// glazing, loft slopes and closing walls: its open puts the roles right (staleRoofRolesOnOpen), so the
// next redraw keeps the members' names and fabric.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { fakeFabricPresetRules } from './fakeFabricPresets';
import { setFabricPresetRules } from '../fabricPreset';
import { createGeometryStore } from '../../stores/geometryStore';
import { drawHemieBundle, getHemieBundle, planBundleRename } from '../hemieBundles';
import { drawRoofPart, partRoofParameters, roofParameters } from '../roofPart';
import { signedPolygonArea } from '../polygonWinding';
import { asOlderWriter } from './olderWriter';

type Store = ReturnType<typeof createGeometryStore>;
const BAYS = resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/bay_roofs');
const all = (store: Store) => Object.values(store.getState().elementsById);
const named = (store: Store, name: string) => all(store).find((e) => e.name === name)!;
const role = (store: Store, name: string) => getHemieBundle(named(store, name))?.role;
const open = (csv: string) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  return { store, notice: store.getState().loadFromCSV(csv).notices.join('\n') };
};
const rename = (store: Store, from: string, to: string) => store.getState().updateElement(named(store, from).id, { name: to });
const uOf = (store: Store, name: string) => named(store, name).extra_json?.u_value;
const setU = (store: Store, name: string, u: number) => store.getState().updateElement(named(store, name).id, { extra_json: { ...named(store, name).extra_json, u_value: u } });
/** The model as the older editor saved it: `keep` renames with the roles of `kinds` left as they were. */
const savedStale = (store: Store, kinds: RegExp, renames: () => void) => {
  const before = new Map(all(store).flatMap((e) => (kinds.test(getHemieBundle(e)?.role ?? '') ? [[e.id, getHemieBundle(e)!.role]] : [])));
  expect(before.size).toBeGreaterThan(0);
  renames();
  store.getState().updateElementsBulk(Object.fromEntries([...before].map(([id, was]) => {
    const e = store.getState().elementsById[id];
    return [id, { extra_json: { ...e.extra_json, hemie_bundle: { ...getHemieBundle(e)!, role: was } } } as Partial<Element>];
  })));
  return asOlderWriter(store.getState().generateCSV({ allowUnresolvedMigration: true }));
};
const redraw = (store: Store, part: string) => {
  const anchor = all(store).find((e) => getHemieBundle(e)?.bundle_name === part)!;
  const drawn = drawRoofPart(store.getState(), roofParameters(anchor)!, anchor);
  if ('problem' in drawn) throw new Error(drawn.problem);
};

const conservatory = () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
  const zoneId = store.getState().zones[0]!.id;
  const ring = [[0, 0], [6, 0], [6, 6], [0, 6]] as const;
  store.getState().addElements(['S', 'E', 'N', 'W'].map((side, i) => ({
    name: `Wall (${side})`, type: 'BuildingElementOpaque', zoneId, parent_element: null, width: 6, height: 2.8, area: 16.8, pitch: 90, orientation360: [180, 90, 0, 270][i], base_height: 0,
    coordinates: [ring[i]!, ring[(i + 1) % 4]!].map(([x, y]) => ({ x, y, z: 0 })),
  })) as never);
  const drawn = drawHemieBundle(store.getState(), 'conservatory', named(store, 'Wall (S)') as never, { centre: 3, width: 3, depth: 2, conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5 } as never);
  if ('problem' in drawn) throw new Error(drawn.problem);
  if (!all(store).some((e) => getHemieBundle(e)?.kind === 'roof')) {
    const id = getHemieBundle(store.getState().elementsById[drawn.anchorId])!.bundle_id;
    const roof = drawRoofPart(store.getState(), partRoofParameters(all(store), id)!);
    if ('problem' in roof) throw new Error(roof.problem);
  }
  return store;
};

// Each line of the notice a sentence; compared without its full stop.
const updates = (notice: string) => notice.split('\n').filter((line) => line.includes('is now linked to wall')).map((line) => line.replace(/\.$/, ''));

describe('roof part members an earlier rename left with a wall\'s old name', () => {
  it('the open puts the glazing of a renamed conservatory right, lists it, and a redraw keeps its name and U-value', () => {
    const saved = conservatory();
    rename(saved, 'Conservatory 1 roof front slope glazing', 'Rooflight');
    setU(saved, 'Rooflight', 1.1);
    const csv = savedStale(saved, /^glazing:/, () => {
      const anchor = named(saved, 'Conservatory 1 front');
      const plan = planBundleRename(anchor, 'Garden room', all(saved));
      if (!plan || 'problem' in plan) throw new Error('no rename');
      for (const { id, name } of plan.renamed) saved.getState().updateElement(id, { name });
    });
    const { store, notice } = open(csv);
    expect(role(store, 'Rooflight')).toBe('glazing:Garden room front');
    expect(updates(notice)).toEqual(["Rooflight is now linked to wall 'Garden room front', because an earlier version did not update the link when the wall was renamed"]);
    redraw(store, getHemieBundle(all(store).find((e) => getHemieBundle(e)?.kind === 'roof' && roofParameters(e)))!.bundle_name!);
    expect(uOf(store, 'Rooflight')).toBe(1.1);
    expect(all(store).filter((e) => getHemieBundle(e)?.role.startsWith('glazing:'))).toHaveLength(1);
    // Saved by this editor, it opens with nothing to correct.
    expect(updates(open(store.getState().generateCSV({ allowUnresolvedMigration: true })).notice)).toEqual([]);
  });

  const bay = () => {
    const { store } = open(readFileSync(resolve(BAYS, 'bungalow_mono_cold_loft.csv'), 'utf8'));
    rename(store, 'Bay 1 roof front slope over the loft', 'Loft piece');
    rename(store, 'Bay 1 roof wall to the loft', 'Loft wall');
    setU(store, 'Loft piece', 0.31);
    setU(store, 'Loft wall', 0.42);
    return store;
  };
  const renames = (store: Store) => () => {
    rename(store, 'Bay 1 front', 'Bay face');
    rename(store, 'Wall (S)', 'Garden wall');
  };

  it('the open puts a bay roof\'s loft slope and closing wall right, lists both, and a redraw keeps their names and U-values', () => {
    const saved = bay();
    const { store, notice } = open(savedStale(saved, /^(loft|cheek):/, renames(saved)));
    expect([role(store, 'Loft piece'), role(store, 'Loft wall')]).toEqual(['loft:Bay face', 'cheek:Garden wall']);
    expect(updates(notice)).toEqual([
      "Loft piece is now linked to wall 'Bay face', because an earlier version did not update the link when the wall was renamed",
      "Loft wall is now linked to wall 'Garden wall', because an earlier version did not update the link when the wall was renamed",
    ]);
    redraw(store, 'Bay 1 roof');
    expect(uOf(store, 'Loft piece')).toBe(0.31);
    expect(uOf(store, 'Loft wall')).toBe(0.42);
    expect(all(store).filter((e) => /^(loft|cheek):/.test(getHemieBundle(e)?.role ?? ''))).toHaveLength(2);
  });

  it('a model that also has one roof over walls at two heights: one open corrects both, with a notice for each, and the bay roof\'s members keep their names and U-values', () => {
    const saved = bay();
    // An extension on the north wall's east 3.74 m, under one fitted roof with the house, then its walls lowered: as an earlier editor left it.
    const { id: _n, ...north } = named(saved, 'Wall (N)') as unknown as Record<string, unknown>;
    const { id: _f, ...ground } = named(saved, 'Floor') as unknown as Record<string, unknown>;
    const ext = (name: string, a: [number, number], b: [number, number]) => ({ ...north, name, width: Math.hypot(b[0] - a[0], b[1] - a[1]), coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }] });
    saved.getState().updateElement(named(saved, 'Wall (N)').id, { coordinates: [{ x: 1, y: 2.46, z: 0 }, { x: -6.34, y: 2.46, z: 0 }], width: 7.34 } as Partial<Element>);
    saved.getState().addElements([
      ext('Wall (N) east', [4.74, 2.46], [1, 2.46]), ext('Ext E', [4.74, 2.46], [4.74, 5.46]), ext('Ext N', [4.74, 5.46], [1, 5.46]), ext('Ext W', [1, 5.46], [1, 2.46]),
      { ...ground, name: 'Ext floor', coordinates: [[1, 2.46], [4.74, 2.46], [4.74, 5.46], [1, 5.46]].map(([x, y]) => ({ x, y, z: 0 })) },
    ] as never);
    const houseRoof = (s: Store) => all(s).filter((e) => roofParameters(e) && !roofParameters(e)!.part);
    const [roof] = houseRoof(saved);
    const refit = drawRoofPart(saved.getState(), { ...roofParameters(roof!)!, outline: undefined, eaves: undefined }, roof);
    if ('problem' in refit) throw new Error(refit.problem);
    saved.setState((s) => ({ elementsById: Object.fromEntries(Object.entries(s.elementsById).map(([id, e]) => [id, /^Ext .$/.test(e.name) ? { ...e, height: 2.1 } as Element : e])) }));
    expect(houseRoof(saved)).toHaveLength(1);

    const { store, notice } = open(savedStale(saved, /^(loft|cheek):/, renames(saved)));
    // The house's roof is over the house only, not the bay: 11.08 m by 7.12 m. The extension is 3.74 m by 3 m.
    expect(houseRoof(store).map((e) => Math.abs(signedPolygonArea(roofParameters(e)!.outline!))).sort((a, b) => a - b)).toEqual([expect.closeTo(11.22, 2), expect.closeTo(78.89, 2)]);
    expect(notice).toContain('drew Roof 2 over the other part');
    expect(updates(notice)).toHaveLength(2);
    expect([role(store, 'Loft piece'), role(store, 'Loft wall')]).toEqual(['loft:Bay face', 'cheek:Garden wall']);
    expect([uOf(store, 'Loft piece'), uOf(store, 'Loft wall')]).toEqual([0.31, 0.42]);
    expect(all(store).filter((e) => getHemieBundle(e)?.bundle_id === getHemieBundle(named(store, 'Loft piece'))!.bundle_id && /^(loft|cheek):/.test(getHemieBundle(e)!.role))).toHaveLength(2);
    // Saved by this editor, it opens with nothing to correct.
    const again = open(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(updates(again.notice)).toEqual([]);
    expect(again.notice).not.toContain('over the other part');
  });

  it('a member the fit draws nothing in the place of stays as saved', () => {
    const saved = bay();
    const csv = savedStale(saved, /^(loft|cheek):/, () => {
      renames(saved)();
      const piece = named(saved, 'Loft piece');
      saved.getState().updateElement(piece.id, { coordinates: piece.coordinates.map((q) => ({ ...q, y: q.y - 6 })) });
    });
    const { store, notice } = open(csv);
    expect([role(store, 'Loft piece'), role(store, 'Loft wall')]).toEqual(['loft:Bay 1 front', 'cheek:Garden wall']);
    expect(updates(notice)).toHaveLength(1);
  });

  it.each(['bungalow_rir_wing', 'bungalow_rir_length'])('%s: North turned 90°, so walls take each other\'s names: every loft slope is put right, and keeps its U-value through a redraw', async (name) => {
    setFabricPresetRules(fakeFabricPresetRules);
    const { store: saved } = open(readFileSync(resolve(BAYS, `../floor_over/${name}.csv`), 'utf8'));
    const lofts = (s: Store) => all(s).filter((e) => getHemieBundle(e)?.role.startsWith('loft:'));
    const at = (e: Element) => e.coordinates.map((q) => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).sort().join(' ');
    lofts(saved).forEach((e, i) => setU(saved, e.name, 0.2 + i / 100));
    const us = (s: Store) => Object.fromEntries(lofts(s).map((e) => [at(e), e.extra_json!.u_value]));
    const uBefore = us(saved);
    const wallsWere = lofts(saved).map((e) => getHemieBundle(e)!.role);
    let right = '';
    let renamed = 0;
    const csv = savedStale(saved, /^loft:/, () => {
      saved.getState().setGlobalOrientationOffset(90);
      right = JSON.stringify(Object.fromEntries(lofts(saved).map((e) => [at(e), getHemieBundle(e)!.role])));
      renamed = lofts(saved).filter((e, i) => getHemieBundle(e)!.role !== wallsWere[i]).length;
      expect(renamed).toBeGreaterThan(2);
    });
    const { store, notice } = open(csv);
    expect(JSON.stringify(Object.fromEntries(lofts(store).map((e) => [at(e), getHemieBundle(e)!.role])))).toBe(right);
    expect(updates(notice)).toHaveLength(renamed);
    redraw(store, 'Roof 1');
    expect(us(store)).toEqual(uBefore);
  });

  it.each([0, 1, 2])('North turned 90° and loft slope %i moved off its place, so it keeps its role: no two members end with one role', (stuck) => {
    setFabricPresetRules(fakeFabricPresetRules);
    const { store: saved } = open(readFileSync(resolve(BAYS, '../floor_over/bungalow_rir_wing.csv'), 'utf8'));
    const lofts = (s: Store) => all(s).filter((e) => getHemieBundle(e)?.role.startsWith('loft:'));
    let name = '';
    const csv = savedStale(saved, /^loft:/, () => {
      saved.getState().setGlobalOrientationOffset(90);
      const piece = lofts(saved)[stuck]!;
      name = piece.name;
      saved.getState().updateElement(piece.id, { coordinates: piece.coordinates.map((q) => ({ ...q, y: q.y - 30 })) });
    });
    const { store } = open(csv);
    expect(role(store, name)).toBe(role(saved, name));
    const roles = lofts(store).map((e) => getHemieBundle(e)!.role);
    expect(roles.length).toBeGreaterThan(2);
    expect(new Set(roles).size).toBe(roles.length);
  });

  it.each([10, 30, 45, 60])('a plan turned %i°, whose fit can gain a corner: the open puts the loft slope and closing wall right', (turn) => {
    const saved = bay();
    saved.getState().rotateSelectedElements([...saved.getState().elementIds], turn);
    const front = named(saved, 'Bay 1 front').coordinates;
    const { store, notice } = open(savedStale(saved, /^(loft|cheek):/, renames(saved)));
    // The roof is the fit's but for the corners' rounding: the open draws nothing again, and the bay stays where it was turned to.
    expect(notice).not.toContain('fitted Bay 1 roof again');
    expect(named(store, 'Bay face').coordinates.map((q, i) => Math.hypot(q.x - front[i]!.x, q.y - front[i]!.y) < 0.001)).toEqual([true, true]);
    expect([role(store, 'Loft piece'), role(store, 'Loft wall')]).toEqual(['loft:Bay face', 'cheek:Garden wall']);
    redraw(store, 'Bay 1 roof');
    expect([uOf(store, 'Loft piece'), uOf(store, 'Loft wall')]).toEqual([0.31, 0.42]);
  });

  it('loading another version of the open model corrects it too, and lists it', () => {
    const saved = bay();
    const csv = savedStale(saved, /^(loft|cheek):/, renames(saved));
    const store = bay();
    store.getState().replaceDocumentFromCsv(csv, { currentFloorId: null, floors: store.getState().floors });
    expect(role(store, 'Loft piece')).toBe('loft:Bay face');
    expect(store.getState().lateLoadNotice).toContain('Vulcan updated 2 values in this version of the model.');
    expect(updates(store.getState().lateLoadNotice!)).toHaveLength(2);
  });

  it('a roof whose outline the user changed since its fit keeps the roles that name its walls', () => {
    const { store: saved } = open(readFileSync(resolve(BAYS, '../floor_over/bungalow_rir_length.csv'), 'utf8'));
    const roles = (s: Store) => all(s).flatMap((e) => (getHemieBundle(e)?.role.startsWith('loft:') ? [`${e.name}|${getHemieBundle(e)!.role}`] : []));
    const before = roles(saved);
    // The house made 6 m deeper, its roof left for Refit: the ridge of a fit now is north of the saved north slopes' middles.
    const north = Math.max(...named(saved, 'Wall (N)').coordinates.map((q) => q.y));
    saved.getState().updateElementsBulk(Object.fromEntries(all(saved).filter((e) => /^Wall \(.\)$/.test(e.name))
      .map((e) => [e.id, { coordinates: e.coordinates.map((q) => (q.y === north ? { ...q, y: q.y + 6 } : q)) }])));
    const { store, notice } = open(asOlderWriter(saved.getState().generateCSV({ allowUnresolvedMigration: true })));
    expect(roles(store)).toEqual(before);
    expect(updates(notice)).toEqual([]);
  });
});
