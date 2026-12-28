// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A redraw that takes a member away takes the thermal bridges that join it, as Delete does: their heat loss goes to HEM.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createThermalBridgeLinearFromAutoProposal, enrichAutoThermalBridgeCandidates } from '../../geometry/thermalBridge/autoThermalBridgeCandidates';
import { proposeAutoThermalBridges } from '../../geometry/thermalBridge/autoThermalBridgePipeline';
import { thermalBridgeSourceHostIds, THERMAL_BRIDGE_JUNCTION_HOST_ID_KEYS } from '../../geometry/thermalBridge/tbLinkage';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { drawHemieBundle, getHemieBundle, hemieBundleHost, hemieBundleParameters } from '../hemieBundles';
import { drawRoofPart, roofParameters } from '../roofPart';
import { currentUndoToast, dismissUndoToast } from '../undoToast';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { dismissUndoToast(); vi.useRealTimers(); });

type Store = ReturnType<typeof createGeometryStore>;
const all = (store: Store) => Object.values(store.getState().elementsById);
const named = (store: Store, name: string) => all(store).find((e) => e.name === name)!;
const drawn = <T extends object>(result: T | { problem: string }): T => {
  if ('problem' in result) throw new Error(result.problem as string);
  return result as T;
};
/** An 11.08 × 7.12 m bungalow with a flat roof drawn by hand, and no window in its south wall. */
const bungalow = () => {
  const store = createGeometryStore();
  store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../../../../apps/cli/src/__tests__/fixtures/epc_existing_building.csv'), 'utf8'));
  store.getState().removeElements(all(store).filter((e) => e.type === 'BuildingElementTransparent' && e.parent_element === 'Wall (S)').map((e) => e.id));
  return store;
};
const withBay = (parameters: object) => {
  const store = bungalow();
  drawn(drawHemieBundle(store.getState(), 'bay', named(store, 'Wall (S)') as BuildingElementOpaque, { centre: 4, openingWidth: 2.4, depth: 0.8, frontWindow: {}, leftWindow: {}, rightWindow: {}, ...parameters }));
  return store;
};
const withConservatory = (footprint: Array<[number, number]>, parameters: object = {}) => {
  const store = bungalow();
  drawn(drawHemieBundle(store.getState(), 'conservatory', named(store, 'Wall (S)') as BuildingElementOpaque, { footprint: points(footprint), conservatoryType: 'non-separated', ...parameters }));
  return store;
};
const points = (footprint: Array<[number, number]>) => footprint.map(([along, out]) => ({ along, out }));
const withRoof = (parameters: object) => {
  const store = bungalow();
  store.getState().removeElement(named(store, 'Flat Roof').id);
  drawn(drawRoofPart(store.getState(), { level: 0, at: { x: -0.8, y: -1.1 }, use: 'vaulted', ...parameters }));
  return store;
};
const redrawPart = (parameters: object) => (store: Store) => {
  const anchor = all(store).find((e) => getHemieBundle(e)?.parameters)!;
  const next = Object.fromEntries(Object.entries({ ...hemieBundleParameters(anchor, all(store)), ...parameters }).filter(([, value]) => value !== undefined));
  drawn(drawHemieBundle(store.getState(), getHemieBundle(anchor)!.kind, hemieBundleHost(anchor, all(store))!, next as never, anchor));
};
const redrawRoof = (parameters: object) => (store: Store) => {
  const anchor = all(store).find((e) => roofParameters(e))!;
  drawn(drawRoofPart(store.getState(), { ...roofParameters(anchor)!, ...parameters }, anchor));
};
const fitOverDrawn = (store: Store) => { drawn(drawRoofPart(store.getState(), { level: 0, at: { x: -0.8, y: -1.1 } }, undefined, [named(store, 'Flat Roof')])); };

/** Adds every suggested bridge, named by its junction and the element it is suggested for. */
const suggestAll = (store: Store) => {
  const { elementsById, floors } = store.getState();
  const rows = enrichAutoThermalBridgeCandidates(proposeAutoThermalBridges(all(store), floors, 0), { elements: all(store), existingThermalBridges: [], floors } as never);
  store.getState().addElements(rows.filter((row) => !row.addabilityError).map((row, i) => ({ ...createThermalBridgeLinearFromAutoProposal(row, elementsById, floors), name: `${row.junctionCode} ${i}` })) as never);
};
const bridges = (store: Store) => all(store).filter((e) => e.type === 'ThermalBridgeLinear');
const hostsOf = (bridge: Element) => thermalBridgeSourceHostIds(bridge, THERMAL_BRIDGE_JUNCTION_HOST_ID_KEYS);
const count = (elements: Element[]) => {
  const sum: Record<string, number> = {};
  for (const e of elements) { const code = e.name.split(' ')[0]!; sum[code] = (sum[code] ?? 0) + 1; }
  return sum;
};

const FIVE_SIDED: Array<[number, number]> = [[2.5, 0], [2.5, 2], [4, 3], [5.5, 2], [5.5, 0]];
const GABLES = { 'Wall (E)': 'gable', 'Wall (W)': 'gable' } as const;
it.each<[string, () => Store, (store: Store) => void, Record<string, number>]>([
  // Each window has a lintel, a sill and two jambs.
  ['a bay without its side windows', () => withBay({}), redrawPart({ leftWindow: undefined, rightWindow: undefined }), { E1: 2, E3: 2, E4: 4 }],
  // Two facets go, each with its window and the foot of its wall.
  ['a bow bay made a box', () => withBay({ facets: 5 }), redrawPart({ facets: undefined }), { E1: 2, E3: 2, E4: 4, E5: 2 }],
  // One wall goes, with its foot and the corner at each of its ends.
  ['a conservatory with a wall less', () => withConservatory(FIVE_SIDED), redrawPart({ footprint: points([[2.5, 0], [2.5, 3], [5.5, 3], [5.5, 0]]) }), { E5: 1, E16: 2 }],
  // The four hips go with the two end slopes, but for the one drawn on an end slope: the notice names that one.
  ['a hipped roof made a gable', () => withRoof({}), redrawRoof({ edges: GABLES }), { R10: 3 }],
  // The edges of the flat roof go with it.
  ['a drawn flat roof replaced by a fitted one', bungalow, fitOverDrawn, { E14: 4 }],
])('%s takes the bridges of what goes, and one Undo brings them back', (_, draw, redraw, taken) => {
  const store = draw();
  suggestAll(store);
  vi.runAllTimers();
  const before = store.getState().elementsById;
  const names = all(store).map((e) => e.name).sort();
  redraw(store);
  vi.runAllTimers();
  const now = store.getState().elementsById;
  const gone = bridges({ getState: () => ({ elementsById: before }) } as Store).filter((e) => !now[e.id]);
  expect(count(gone)).toEqual(taken);
  // Each that went joined an element that went.
  for (const bridge of gone) expect(hostsOf(bridge).some((id) => !now[id]), bridge.name).toBe(true);
  store.getState().undo();
  expect(all(store).map((e) => e.name).sort()).toEqual(names);
});

/** The assessor's own work on each element `onto`: a window, a door, a vent and a shading, and a bridge with a typed ψ that joins it and one round the window. */
const drawByHand = (store: Store, onto: Element[]) => {
  const own = onto.flatMap((on) => {
    const at = { zoneId: on.zoneId, parent_element: on.name, coordinates: on.coordinates.slice(0, 2) };
    const line = (name: string, junction: string, parent: string | null) => ({ ...at, name: `${name} ${on.name}`, type: 'ThermalBridgeLinear', parent_element: parent, length: 1, linear_thermal_transmittance: 0.77, extra_json: { junction_type: junction } });
    const shading = { ...at, name: `Shading ${on.name}`, type: 'WindowShading', shading_type: 'overhang', depth: 0.3, distance: 0.1 };
    if (on.type === 'BuildingElementTransparent') return [shading, line('Typed', 'E4', on.name)];
    return [
      { ...at, name: `Window ${on.name}`, type: 'BuildingElementTransparent', width: 0.3, height: 0.5, base_height: 1, pitch: 90 },
      { ...at, name: `Door ${on.name}`, type: 'BuildingElementOpaque', is_external_door: true, width: 0.3, height: 2, area: 0.6, base_height: 0, pitch: 90 },
      { ...at, name: `Vent ${on.name}`, type: 'Vents', mid_height_air_flow_path: 1.5, area_cm2: 25, coordinates: [on.coordinates[0]!] },
      { ...shading, parent_element: `Window ${on.name}` },
      line('Typed', 'E5', on.name), line('Lintel', 'E2', on.name),
    ];
  });
  store.getState().addElements(own as never);
  // The lintel hangs on the wall and joins the window, as the jamb of a window can.
  for (const on of onto) {
    const [lintel, window] = [named(store, `Lintel ${on.name}`), named(store, `Window ${on.name}`)];
    if (lintel) store.getState().updateElement(lintel.id, { extra_json: { ...lintel.extra_json, thermal_bridge_source: { host_wall_id: window.id } } } as Partial<Element>);
  }
  return own.map((e) => e.name);
};

it.each<[string, () => Store, (store: Store) => void]>([
  ['a bow of 5 facets made 3', () => withBay({ facets: 5 }), redrawPart({ facets: 3 })],
  ['a bow of 5 facets made 7', () => withBay({ facets: 5 }), redrawPart({ facets: 7 })],
  ['a bay without its side windows', () => withBay({}), redrawPart({ leftWindow: undefined, rightWindow: undefined })],
  ['a conservatory whose dwarf wall is blank', () => withConservatory(FIVE_SIDED, { dwarfWallHeight: 0.6 }), redrawPart({ dwarfWallHeight: undefined })],
  ['a conservatory with a corner less', () => withConservatory(FIVE_SIDED), redrawPart({ footprint: points([[2.5, 0], [2.5, 3], [5.5, 3], [5.5, 0]]) })],
])("%s keeps what the assessor drew on what goes, takes only its bridges, and says how many", (_, draw, redraw) => {
  // What this redraw takes away, from the same redraw of the same part with nothing on it.
  const bare = draw();
  const members = all(bare).map((e) => e.name);
  redraw(bare);
  const store = draw();
  const going = members.filter((name) => !named(bare, name)).map((name) => named(store, name));
  expect(going.length).toBeGreaterThan(0);
  const own = drawByHand(store, going);
  vi.runAllTimers();
  const names = all(store).map((e) => e.name).sort();
  const typed = own.filter((name) => name.startsWith('Typed'));
  dismissUndoToast();
  redraw(store);
  vi.runAllTimers();
  expect(names.filter((name) => !named(store, name))).toEqual([...going.map((e) => e.name), ...typed].sort());
  expect(currentUndoToast()?.message).toContain(`Vulcan deleted ${typed.length} thermal bridge${typed.length > 1 ? 's' : ''} (${typed.join(', ')}): `);
  store.getState().undo();
  expect(all(store).map((e) => e.name).sort()).toEqual(names);
});

it('a roof refit names the bridges it takes, and keeps the ones it moves', () => {
  const store = withRoof({});
  suggestAll(store);
  const eaves = bridges(store).filter((e) => e.name.startsWith('E11'));
  const hips = bridges(store).filter((e) => e.name.startsWith('R10'));
  redrawRoof({ edges: GABLES })(store);
  const now = store.getState().elementsById;
  for (const line of eaves) expect(now[line.id]?.parent_element, line.name).toBeTruthy();
  const [taken, left] = [hips.filter((e) => !now[e.id]), hips.filter((e) => now[e.id])];
  expect(currentUndoToast()?.message).toContain(`Vulcan deleted 3 thermal bridges (${taken.map((e) => e.name).join(', ')}): 'Roof 1' no longer has what they join.`);
  expect(currentUndoToast()?.message).toContain(`Vulcan could not place ${left[0]!.name} on the new roof.`);
});
