// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Each piece of a split wall keeps the edge type and the typed pitch of the wall it came from, so a refit or a reopen
// of a fitted roof draws the roof it was. No other test splits a typed edge and refits without naming the new piece.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BuildingElementOpaque } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { bayWindowsAtPlacement, drawHemieBundle, getHemieBundle, splitWallAt } from '../hemieBundles';
import { drawRoofPart, roofBlankNotice, roofOutline, roofParameters, type RoofParameters, type StoreyOutline } from '../roofPart';
import { byName, wall } from './fittedRoofFixtures';

type Store = ReturnType<typeof createGeometryStore>;
const all = (store: Store) => Object.values(store.getState().elementsById);
const anchorOf = (store: Store) => all(store).find((e) => roofParameters(e))!;
const parameters = (store: Store) => roofParameters(anchorOf(store))!;

/** A house 8 × 5 with its gables on the 5 m walls East and West. */
function house(p: Partial<RoofParameters> = {}): Store {
  const store = createGeometryStore();
  store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 5]), wall('Rear', [8, 5], [0, 5]), wall('West', [0, 5], [0, 0])]
    .map((e) => ({ ...e, id: undefined, zoneId })) as never);
  const drawn = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 2.5 }, use: 'vaulted', edges: { East: 'gable', West: 'gable' }, ...p });
  if ('problem' in drawn) throw new Error(drawn.problem);
  store.getState().saveToHistory();
  vi.runAllTimers();
  return store;
}
const split = (store: Store, name: string, x: number, y: number) => {
  expect(splitWallAt(store.getState(), byName(store, name) as BuildingElementOpaque, { x, y })).toHaveProperty('id');
  vi.runAllTimers();
};
const refit = (store: Store, p: Partial<RoofParameters> = {}) => {
  const drawn = drawRoofPart(store.getState(), { ...parameters(store), ...p }, anchorOf(store));
  if ('problem' in drawn) throw new Error(drawn.problem);
  vi.runAllTimers();
};
const reopened = (store: Store): Store => {
  const next = createGeometryStore();
  next.getState().loadFromCSV(store.getState().generateCSV());
  vi.runAllTimers();
  return next;
};
/** The roof's planes and its walls: how many of each kind, and their area in all. */
const drawn = (store: Store) => {
  const kinds: Record<string, number> = {};
  for (const e of all(store)) {
    const role = getHemieBundle(e)?.role.split(':')[0];
    if (role) kinds[role] = (kinds[role] ?? 0) + (store.getState().getEffectiveArea?.(e.id) ?? 0);
  }
  return Object.fromEntries(Object.entries(kinds).map(([kind, area]) => [kind, Math.round(area * 10) / 10]));
};

describe('a fitted roof over a wall split in two', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([['from its start', 1.5], ['from its end', 3.5]])('30/70 %s: a gable stays a gable through a refit and a reopen', (_, y) => {
    const store = house();
    const before = drawn(store);
    // Two gables of 5 m wide and 2.5 m high at 45°: 2 × 5 × 2.5 / 2 = 12.5 m².
    expect(before.gable).toBe(12.5);
    split(store, 'East', 8, y);
    expect(parameters(store).edges).toMatchObject({ East: 'gable', 'East (2)': 'gable', West: 'gable' });
    expect(drawn(reopened(store))).toEqual(before);
    refit(store);
    expect(drawn(store)).toEqual(before);
  });

  it('split twice, each piece is a gable; one undo step each', () => {
    const store = house();
    const before = drawn(store);
    split(store, 'East', 8, 1);
    split(store, 'East (2)', 8, 2.2);
    for (let i = 0; i < 2; i += 1) store.getState().undo();
    expect(byName(store, 'East (2)')).toBeUndefined();
    expect(parameters(store).edges).toEqual({ East: 'gable', West: 'gable' });
    for (let i = 0; i < 2; i += 1) store.getState().redo();
    refit(store);
    expect(drawn(store)).toEqual(before);
  });

  it('a piece made a party wall is still a gable, and an eaves wall stays eaves', () => {
    const store = house();
    const before = drawn(store);
    split(store, 'Front', 2.4, 0);
    split(store, 'East', 8, 1.5);
    store.getState().updateElement(byName(store, 'East (2)').id, { type: 'BuildingElementPartyWall' } as never);
    vi.runAllTimers();
    refit(store);
    expect(drawn(store)).toEqual(before);
  });

  it('a half-hip stays a half-hip, and a slope keeps its typed pitch', () => {
    const store = house({ edges: { East: 'half-hip', West: 'gable' }, halfHipHeight: 1, edgePitch: { Front: 35 } });
    const before = drawn(store);
    split(store, 'East', 8, 1.5);
    split(store, 'Front', 2.4, 0);
    refit(store);
    expect(drawn(store)).toEqual(before);
    expect(roofBlankNotice('Roof 1', roofOutline(all(store), parameters(store)) as StoreyOutline, parameters(store))).toBeNull();
  });

  it('a bay that cuts the gable wall near one end leaves the gable', () => {
    const store = house();
    const bay = drawHemieBundle(store.getState(), 'bay', byName(store, 'East') as BuildingElementOpaque, { centre: 1.2, openingWidth: 1.2, depth: 0.5, frontWidth: 0.6, ...bayWindowsAtPlacement('canted') });
    if ('problem' in bay) throw new Error(bay.problem);
    vi.runAllTimers();
    const names = all(store).filter((e) => /^East/.test(e.name) && !getHemieBundle(e)).map((e) => e.name);
    expect(names.length).toBeGreaterThan(1);
    refit(store);
    expect(drawn(store).gable).toBe(12.5);
  });
});
