// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The type the user gives a part's member stays when the part is drawn again or opened; a type the draw gave does not.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import type { BuildingElementOpaque, Element, ElementType } from '../../geometry/types';
import { CURRENT_VULCAN_WRITER, OPEN_FIXES, withWriterRow } from '../../geometry/io/openFixes';
import { getDormerBundleElementIds, getDormerBundleInfo } from '../../lib/dormerGeometry';
import { deleteWithUndo } from '../../lib/deletionSet';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { drawHemieBundle, getHemieBundle, planBundleUpdate, type BayParameters } from '../../lib/hemieBundles';
import { getRoofCover } from '../../lib/elementArea';
import { isRoofPlane } from '../../lib/roofElement';
import { drawRoofPart, partRoofParameters, roofParameters, roofRefitOffered } from '../../lib/roofPart';
import { typeChangePatch } from '../../lib/shapeUtils';
import { configureGeometrySchemaAssetSource } from '../../lib/schemaCache';
import { ElementCreator } from '../ElementCreator';
import { HemieBundleEditor } from '../HemieBundleEditor';
import { proposeAutoThermalBridges, proposeAutoThermalBridgesWithRaw } from '../../geometry/thermalBridge/autoThermalBridgePipeline';
import { proposePartyWallToFlatRoofP4ThermalBridges } from '../../geometry/thermalBridge/proposePartyWallToFlatRoofP4';
import { proposePartyWallToSlopedRoofP4P5ThermalBridges } from '../../geometry/thermalBridge/proposePartyWallToSlopedRoofP4P5';
import { proposeRoomInRoofRoofToWallR8R9ThermalBridges } from '../../geometry/thermalBridge/proposeRoomInRoofRoofToWallR8R9';
import { proposeDormerWallToHostRoofR8R9ThermalBridges } from '../../geometry/thermalBridge/proposeDormerWallToHostRoofR8R9';
import { proposeSlopedRoofEavesGableThermalBridges } from '../../geometry/thermalBridge/proposeSlopedRoofEavesGable';
import { createGeometryStore, GeometryStoreProvider, type GeometryStoreApi } from '../../stores/geometryStore';

beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => readFileSync(join(import.meta.dirname, '../../../../../data/schemas',
    mode === 'fhs' ? 'input_fhs.schema.json' : 'core-input.schema.json'), 'utf8') });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
});
afterEach(cleanup);

const opened = (csv: string) => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = store.getState().loadFromCSV(csv);
  store.setState({ defaultsLoading: false });
  return { store, notices: notices.join('\n') };
};
const csvOf = (store: GeometryStoreApi) => store.getState().generateCSV({ allowUnresolvedMigration: true });
const file = (path: string) => readFileSync(join(import.meta.dirname, '../../../../..', path), 'utf8');
const roofs = (name: string) => opened(file(`packages/geometry-editor/src/geometry/__fixtures__/roofs/${name}.csv`)).store;
const bayRoofs = (name: string) => opened(file(`crates/vulcan-model-transform/tests/fixtures/bay_roofs/${name}.csv`)).store;
const all = (store: GeometryStoreApi) => Object.values(store.getState().elementsById);
const named = (store: GeometryStoreApi, name: string) => all(store).find((e) => e.name === name) as Element & { area: number };
const typesByName = (store: GeometryStoreApi) => Object.fromEntries(all(store).map((e) => [e.name, e.type]));
// As the user sets a type: the element form and the bulk editor write `typeChangePatch`.
const retype = (store: GeometryStoreApi, name: string, type: ElementType) => store.getState().updateElement(named(store, name).id, typeChangePatch(named(store, name), type));
const anchors = (store: GeometryStoreApi) => all(store).filter((e) => roofParameters(e)).sort((a, b) => a.name.localeCompare(b.name));
const redraw = (store: GeometryStoreApi, anchor: Element) => expect(drawRoofPart(store.getState(), roofParameters(anchor)!, anchor)).not.toHaveProperty('problem');

describe('a roof drawn again', () => {
  it.each(['bungalow_rir_gable', 'bungalow_vault'])('%s: a party wall drawn in place of a wall gives a party gable; a type the user gave the gable stays', (name) => {
    const gable = (store: GeometryStoreApi) => all(store).filter((e) => getHemieBundle(e)?.role.startsWith('gable:') && e.coordinates[0]!.x > 4);
    for (const [given, wall, want] of [
      [undefined, 'BuildingElementPartyWall', 'BuildingElementPartyWall'],
      ['BuildingElementAdjacentUnconditionedSpace_Simple', 'BuildingElementOpaque', 'BuildingElementAdjacentUnconditionedSpace_Simple'],
    ] as const) {
      const store = roofs(name);
      const [old] = gable(store);
      if (given) retype(store, old!.name, given);
      const { id, ...east } = named(store, 'Wall (E)');
      store.getState().removeElement(id);
      store.getState().addElements([{ ...east, name: 'New wall', type: wall }] as never);
      const anchor = anchors(store)[0]!;
      const p = roofParameters(anchor)!;
      expect(drawRoofPart(store.getState(), { ...p, edges: { ...p.edges, 'New wall': 'gable' } }, anchor)).not.toHaveProperty('problem');
      expect(gable(store).map((e) => e.type)).toEqual([want]);
    }
  });

  it.each(['bungalow_rir_gable', 'bungalow_vault'])('%s: a wall made a party wall in place gives its gable the party wall\'s type; a gable drawn before that offers Refit', (name) => {
    const store = roofs(name);
    const gable = () => all(store).find((e) => getHemieBundle(e)?.role.startsWith('gable:') && e.coordinates[0]!.x > 4)!;
    const anchor = () => store.getState().elementsById[anchors(store)[0]!.id]!;
    expect(gable().type).toBe('BuildingElementOpaque');
    retype(store, 'Wall (E)', 'BuildingElementPartyWall');
    expect(gable().type).toBe('BuildingElementPartyWall');
    expect(roofRefitOffered(anchor(), all(store))).toBe(false);
    // A model saved before the fix holds an opaque gable on the party wall: Refit is offered and fixes it.
    store.setState((s) => ({ elementsById: { ...s.elementsById, [gable().id]: { ...gable(), type: 'BuildingElementOpaque' } as Element } }));
    expect(roofRefitOffered(anchor(), all(store))).toBe(true);
    redraw(store, anchor());
    expect(gable().type).toBe('BuildingElementPartyWall');
    expect(roofRefitOffered(anchor(), all(store))).toBe(false);
    // A gable the user gave another type keeps it.
    retype(store, gable().name, 'BuildingElementAdjacentUnconditionedSpace_Simple');
    expect(roofRefitOffered(anchor(), all(store))).toBe(false);
    redraw(store, anchor());
    expect(gable().type).toBe('BuildingElementAdjacentUnconditionedSpace_Simple');
  });

  it('keeps a type the user gave a closing wall or a gable on an edge with no wall when the member takes another role in its place', () => {
    const at = (x: number) => [{ x, y: 0, z: 0 }, { x, y: 3, z: 0 }];
    const member = (role: string, name: string, type: ElementType) => ({ id: role, name, type, _typeUserOverride: true, zoneId: 'z', coordinates: at(0), extra_json: { hemie_bundle: { kind: 'roof', bundle_id: 'r', role } } }) as unknown as Element;
    const draft = (role: string, type: ElementType) => ({ bundleId: 'r', members: [{ role, name: `new ${role}`, type, parent_element: null, updates: { coordinates: at(0.01), extra_json: { hemie_bundle: { kind: 'roof', bundle_id: 'r', role } } } }] }) as never;
    for (const [old, now, type] of [
      [member('cheek:Wall A', 'Bay 1 roof Wall A wall', 'BuildingElementAdjacentUnconditionedSpace_Simple'), 'cheek:Wall B', 'BuildingElementOpaque'],
      [member('gable:edge 2', 'Roof 1 edge 2 gable', 'BuildingElementPartyWall'), 'gable:edge 3', 'BuildingElementOpaque'],
    ] as const) {
      const plan = planBundleUpdate([old], draft(now, type));
      expect(plan.ids[now], old.name).toBe(old.id);
      expect(plan.remove).toEqual([]);
    }
  });

  it.each([
    ['bungalow_run_on_cold_loft', 'Roof 1 Wall (S) slope'],
    ['bungalow_run_on_cold_loft', 'Bay 1 roof front slope'],
    ['bungalow_run_on_warm', 'Roof 1 Wall (S) slope'],
    ['bungalow_run_on_warm', 'Bay 1 roof front slope'],
    ['bungalow_rir_setin', 'Roof 1 Wall (S) void slope'],
    ['bungalow_mono_run_on_warm', 'Bay 1 roof front slope'],
  ])('%s: %s made a window stays one through a save, an open and a redraw, and no other plane changes', (name, changed) => {
    const make = () => {
      if (name !== 'bungalow_rir_setin') return bayRoofs(name);
      // A bay on the house, its roof at 20° run on into the void's slope.
      const store = roofs(name);
      const host = named(store, 'Wall (S)') as BuildingElementOpaque;
      const bay = drawHemieBundle(store.getState(), 'bay', host, { centre: 2, openingWidth: 2.4, depth: 0.8 } as BayParameters);
      if ('problem' in bay) throw new Error(bay.problem);
      const bundle = getHemieBundle(store.getState().elementsById[bay.anchorId])!.bundle_id;
      expect(drawRoofPart(store.getState(), { ...partRoofParameters(all(store), bundle)!, pitchChoice: 20 })).not.toHaveProperty('problem');
      expect(all(store).filter((e) => getHemieBundle(e)?.run_on === 'loft')).toHaveLength(3);
      return store;
    };
    const redrawAll = (s: GeometryStoreApi) => { for (const anchor of anchors(s)) redraw(s, s.getState().elementsById[anchor.id]!); };
    const store = make();
    const refits = anchors(store).map((a) => [a.name, roofRefitOffered(a, all(store))]);
    expect(refits.map(([, offered]) => offered)).toEqual([false, false]);
    // What the roof planes give, read as the rules read them: each other element's roof cover, and
    // the roof junctions. A junction of the window itself is the window's; no junction of another
    // element is lost or added.
    const derived = (s: GeometryStoreApi) => {
      const { elementsById, floors, globalOrientationOffset } = s.getState();
      const id = named(s, changed).id;
      const junctions = proposeAutoThermalBridges(all(s), floors, globalOrientationOffset).filter((p) => /^[RP]/.test(p.junctionCode ?? ''));
      const row = (p: (typeof junctions)[number]) => `${p.junctionCode} ${p.suggestedLengthM}`;
      return {
        covers: all(s).filter((e) => (e.coordinates?.length ?? 0) >= 3).map((e) => [e.name, getRoofCover(e, elementsById, floors, globalOrientationOffset)?.area]).sort(),
        all: junctions.map(row),
        others: junctions.filter((p) => !JSON.stringify(p).includes(id)).map(row),
      };
    };
    const was = derived(store);
    const same = (now: ReturnType<typeof derived>) => {
      expect(now.covers).toEqual(was.covers);
      const missing = (from: string[], to: string[]) => from.filter((r, i) => from.slice(0, i).filter((x) => x === r).length >= to.filter((x) => x === r).length);
      expect(missing(was.others, now.all)).toEqual([]);
      expect(missing(now.others, was.all)).toEqual([]);
    };
    // Every other row of the file, against the same model redrawn with no type change.
    // Key order in a row's extra JSON follows the edit history, so it is read in sorted order.
    const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sorted(x)])) : v);
    const rows = (s: GeometryStoreApi) => csvOf(s).split('\n').filter((row) => !row.startsWith(`${changed},`) && !row.startsWith('Provenance,'))
      .map((row) => row.replace(/"(\{.*\})"$/, (_, json: string) => JSON.stringify(sorted(JSON.parse(json.replaceAll('""', '"'))))));
    const twin = make();
    redrawAll(twin);
    const control = rows(twin);
    const reopened = opened(csvOf(make())).store;
    redrawAll(reopened);
    const openedControl = rows(reopened);
    retype(store, changed, 'BuildingElementTransparent');
    const { area } = named(store, changed);
    const before = typesByName(store);
    same(derived(store));
    const { store: open, notices } = opened(csvOf(store));
    expect(typesByName(open)).toEqual(before);
    // Each plane reads as it did before the save, the window included: its roof cover and its own junctions.
    expect(derived(open)).toEqual(derived(store));
    expect(named(open, changed).area).toBeCloseTo(area, 2);
    expect(notices).not.toMatch(/drew|fitted/);
    for (const [s, want] of [[store, control], [open, openedControl]] as const) {
      redrawAll(s);
      expect(typesByName(s)).toEqual(before);
      expect(anchors(s).map((a) => [a.name, roofRefitOffered(a, all(s))])).toEqual(refits);
      expect(rows(s)).toEqual(want);
      same(derived(s));
    }
  });
});

describe('a part\'s slope made a window', () => {
  type Rule = (elements: Element[], floors: ReturnType<GeometryStoreApi['getState']>['floors'], offset: number) => { junctionCode?: string }[];
  const r10: Rule = (e, f, o) => proposeAutoThermalBridgesWithRaw(e, f, o).rawProposals.filter((p) => p.junctionCode === 'R10');
  it.each([
    ['R8/R9', proposeRoomInRoofRoofToWallR8R9ThermalBridges as Rule, () => roofs('bungalow_rir_gable'), 'Roof 1 Wall (S) slope'],
    ['R8/R9, over a cold ceiling,', proposeRoomInRoofRoofToWallR8R9ThermalBridges as Rule, () => roofs('bungalow_rir_gable'), 'Roof 1 Wall (S) slope over ceiling'],
    ['eaves and gable', proposeSlopedRoofEavesGableThermalBridges as Rule, () => roofs('bungalow_rir_gable'), 'Roof 1 Wall (S) slope'],
    ['R10', r10, () => bayRoofs('box_hipped'), 'Bay 1 roof front slope'],
    ['P4/P5', proposePartyWallToSlopedRoofP4P5ThermalBridges as Rule, () => { const s = roofs('bungalow_vault'); retype(s, 'Wall (E)', 'BuildingElementPartyWall'); return s; }, 'Roof 1 Wall (N) slope'],
    ['P4', proposePartyWallToFlatRoofP4ThermalBridges as Rule, () => { const s = bayRoofs('box_flat'); retype(s, 'Bay 1 left side', 'BuildingElementPartyWall'); return s; }, 'Bay 1 roof front flat'],
    ['dormer R8/R9', proposeDormerWallToHostRoofR8R9ThermalBridges as Rule, () => roofs('bungalow_vault_dormer'), 'Roof 1 Wall (S) slope'],
    ['R10 valley', r10, () => bayRoofs('bungalow_run_on_warm'), 'Bay 1 roof left side slope'],
    ['eaves and gable, over a cold loft,', proposeSlopedRoofEavesGableThermalBridges as Rule, () => bayRoofs('bungalow_run_on_cold_loft'), 'Roof 1 Wall (S) slope'],
    ['P4/P5, over a cold loft,', proposePartyWallToSlopedRoofP4P5ThermalBridges as Rule, () => { const s = bayRoofs('bungalow_run_on_cold_loft'); retype(s, 'Wall (E)', 'BuildingElementPartyWall'); return s; }, 'Roof 1 Wall (N) slope'],
    ['eaves and gable, over a cold loft, of a slope renamed,', proposeSlopedRoofEavesGableThermalBridges as Rule, () => { const s = bayRoofs('bungalow_run_on_cold_loft'); s.getState().updateElement(named(s, 'Roof 1 Wall (S) slope').id, { name: 'South glazing' }); return s; }, 'South glazing'],
    ['P4/P5, over a cold loft, of a slope renamed,', proposePartyWallToSlopedRoofP4P5ThermalBridges as Rule, () => { const s = bayRoofs('bungalow_run_on_cold_loft'); retype(s, 'Wall (E)', 'BuildingElementPartyWall'); s.getState().updateElement(named(s, 'Roof 1 Wall (N) slope').id, { name: 'North glazing' }); return s; }, 'North glazing'],
  ] as const)('keeps its %s junctions, also through a save and an open', (_, rule, make, plane) => {
    const store = make();
    const rows = (s: GeometryStoreApi) => {
      const { floors, globalOrientationOffset } = s.getState();
      const host = named(s, plane);
      // Each row, and where it lies.
      return rule(all(s), floors, globalOrientationOffset).filter((p) => JSON.stringify(p).includes(host.id)).map((p) => [p.junctionCode, ((p as { coordinates?: Array<{ x: number; y: number; z: number }> }).coordinates ?? []).map((c) => [c.x, c.y, c.z].join()).sort().join(' ')]).sort();
    };
    const was = rows(store);
    expect(was.length).toBeGreaterThan(0);
    retype(store, plane, 'BuildingElementTransparent');
    expect(rows(store)).toEqual(was);
    expect(rows(opened(csvOf(store)).store)).toEqual(was);
  });

  // A window row saves no cold flag: each reads the plane's cold from the roof, the same before and after an open.
  it('a cold slope a dormer stands on, made a window, gives the dormer no junction at the slope, also after an open', () => {
    const store = roofs('bungalow_loft_dormer');
    const rows = (s: GeometryStoreApi) => {
      const { floors, globalOrientationOffset } = s.getState();
      return proposeDormerWallToHostRoofR8R9ThermalBridges(all(s), floors, globalOrientationOffset).map((p) => p.junctionCode);
    };
    expect(rows(store)).toEqual([]);
    retype(store, 'Roof 1 Wall (S) slope', 'BuildingElementTransparent');
    expect(rows(store)).toEqual([]);
    expect(rows(opened(csvOf(store)).store)).toEqual([]);
  });

  it('a bay\'s slope set over an unheated space, made a window, meets the house wall the same way after an open', () => {
    // Saved before bay roofs were closed against the house roof: the open closes it with an end wall over the flat roof, at
    // its saved 20° (`faultyRoofsOnOpen`), so its front slope's ridge and each hip side's top edge meet that wall.
    const store = bayRoofs('box_hipped');
    expect(all(store).filter((e) => /^Bay 1 roof .* slope$/.test(e.name)).map((e) => (e as { pitch?: number }).pitch)).toEqual([20, 20, 20]);
    const rows = (s: GeometryStoreApi) => {
      const { floors, globalOrientationOffset } = s.getState();
      return proposeAutoThermalBridgesWithRaw(all(s), floors, globalOrientationOffset).rawProposals.filter((p) => /runs into the host wall/.test((p as { reason?: string }).reason ?? '')).map((p) => p.junctionCode);
    };
    expect(rows(store)).toEqual(['R8', 'R8', 'R8']);
    for (const slope of all(store).filter((e) => isRoofPlane(e) && !!getHemieBundle(e)?.role.startsWith('slope:') && /^Bay/.test(e.name))) {
      store.getState().updateElement(slope.id, { is_unheated_pitched_roof: true } as never);
      retype(store, slope.name, 'BuildingElementTransparent');
    }
    expect(rows(store)).toEqual(['R8', 'R8', 'R8']);
    expect(rows(opened(csvOf(store)).store)).toEqual(['R8', 'R8', 'R8']);
  });

  it('a house slope made a window keeps the valleys a bay roof runs into it at', () => {
    const store = bayRoofs('bungalow_run_on_warm');
    const house = () => {
      const { floors, globalOrientationOffset } = store.getState();
      const { id } = named(store, 'Roof 1 Wall (S) slope');
      return proposeAutoThermalBridgesWithRaw(all(store), floors, globalOrientationOffset).rawProposals.filter((p) => p.junctionCode === 'R10' && p.hostElementIds?.includes(id) && p.openingId !== id).map((p) => p.openingName);
    };
    const was = house();
    expect(was).toHaveLength(2);
    retype(store, 'Roof 1 Wall (S) slope', 'BuildingElementTransparent');
    expect(house()).toEqual(was);
  });

  it('a corner of a slope made a window moved by hand marks the roof as drawn', () => {
    const store = roofs('bungalow_rir_gable');
    retype(store, 'Roof 1 Wall (S) slope', 'BuildingElementTransparent');
    expect(roofParameters(anchors(store)[0]!)!.drawn).toBeUndefined();
    const e = named(store, 'Roof 1 Wall (S) slope');
    store.getState().updateElement(e.id, { coordinates: e.coordinates.map((q, i) => (i === 0 ? { ...q, x: q.x + 0.3 } : q)) });
    expect(roofParameters(anchors(store)[0]!)!.drawn).toBe(true);
  });

  it('keeps the PV on it where it was', () => {
    const make = () => opened(file('crates/vulcan-model-transform/tests/fixtures/epc_full_input/existing/combi_weather_curve_surfaces.csv')).store;
    // Its roof, and its row as the save writes it (its height above the roof).
    const pv = (s: GeometryStoreApi) => all(s).filter((e) => e.type === 'OnSiteGeneration').map((e) => [
      s.getState().elementsById[(e as { _pvHostRoofId?: string })._pvHostRoofId ?? '']?.name, csvOf(s).split('\n').find((row) => row.startsWith(`${e.name},`))]);
    const redrawAll = (s: GeometryStoreApi) => { for (const anchor of anchors(s)) redraw(s, s.getState().elementsById[anchor.id]!); };
    const twin = make();
    redrawAll(twin);
    const store = make();
    retype(store, 'Roof 1 Wall (S) 1 slope', 'BuildingElementTransparent');
    const open = opened(csvOf(store)).store;
    redrawAll(open);
    expect(pv(open)).toEqual(pv(twin));
  });

  it('takes no part in the fabric new slopes of its kind take', () => {
    const make = () => opened(file('crates/vulcan-model-transform/tests/fixtures/rooms_per_part/lean_to_against_a_gable.csv')).store;
    const redrawAll = (s: GeometryStoreApi) => { for (const anchor of anchors(s)) redraw(s, s.getState().elementsById[anchor.id]!); };
    const fabric = (s: GeometryStoreApi) => Object.fromEntries(all(s).filter((e) => / slope$/.test(e.name) && e.type === 'BuildingElementOpaque').map((e) => [e.name, [e.extra_json?.u_value, e.extra_json?.mass_distribution_class]]));
    const twin = make();
    redrawAll(twin);
    const store = make();
    retype(store, 'Roof 1', 'BuildingElementTransparent');
    redrawAll(store);
    expect(fabric(store)['Roof 3 Up S slope']).toEqual([0.19, expect.any(String)]);
    expect(fabric(store)).toEqual(fabric(twin));
  });

  it('still counts as a slope on its bay\'s editor', () => {
    const store = bayRoofs('box_hipped');
    retype(store, 'Bay 1 roof front slope', 'BuildingElementTransparent');
    const noop = () => {};
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <HemieBundleEditor anchor={named(store, 'Bay 1 front')} markedId="" onEditMembers={noop} onRedrawn={noop} onDone={noop} onDelete={noop} onOpenPart={noop} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    expect(screen.getByText(/· 3 slopes$/)).toBeTruthy();
  });
});

describe('a type change', () => {
  const window = 'BuildingElementTransparent';
  it.each([
    ['a part\'s slope made a window', () => bayRoofs('bungalow_run_on_warm'), 'Roof 1 Wall (S) slope', window],
    ['a wall made a window', () => roofs('bungalow_rir_gable'), 'Wall (N)', window],
  ] as const)('drops the values the new type reads another way: %s', (_, make, name, type) => {
    const store = make();
    // By id: a wall that follows its type takes the new type's name.
    const { id } = named(store, name);
    const el = () => store.getState().elementsById[id]!;
    const opaque = { u_value: 0.19, areal_heat_capacity: 110000, mass_distribution_class: 'IE' };
    store.getState().updateElement(id, { extra_json: { ...el().extra_json, ...opaque } });
    store.getState().updateElement(id, typeChangePatch(el(), type));
    const extra = el().extra_json ?? {};
    expect(Object.keys(opaque).filter((key) => key in extra)).toEqual([]);
    // And back: the window's U-value is the whole window's, frame included.
    store.getState().updateElement(id, { extra_json: { ...el().extra_json, u_value: 1.4 } });
    store.getState().updateElement(id, typeChangePatch(el(), 'BuildingElementOpaque'));
    expect(el().extra_json?.u_value).toBeUndefined();
  });

  it('drops the U-value into or out of a ground floor, whose U-value takes in the ground', () => {
    const store = roofs('bungalow_rir_gable');
    const { id } = all(store).find((e) => e.type === 'BuildingElementGround')!;
    const el = () => store.getState().elementsById[id]!;
    store.getState().updateElement(id, { extra_json: { ...el().extra_json, u_value: 0.15, _ground_u_value_manual: true } });
    store.getState().updateElement(id, typeChangePatch(el(), 'BuildingElementOpaque'));
    expect(el().extra_json?.u_value).toBeUndefined();
    expect(el().extra_json?._ground_u_value_manual).toBeUndefined();
    store.getState().updateElement(id, { extra_json: { ...el().extra_json, u_value: 0.2 } });
    store.getState().updateElement(id, typeChangePatch(el(), 'BuildingElementGround'));
    expect(el().extra_json?.u_value).toBeUndefined();
  });
});

describe('a wall\'s type changed in the bulk editor', () => {
  it('a wall made a party wall with others, and renamed for its type, still gives the roof a party gable', () => {
    const store = roofs('bungalow_rir_gable');
    const walls = ['Wall (E)', 'Wall (W)'].map((name) => named(store, name));
    // As the bulk editor's Type writes it (MultiSelectPanel): the walls take the new type's names.
    store.getState().updateElementsBulk(Object.fromEntries(walls.map((w) => [w.id, typeChangePatch(w, 'BuildingElementPartyWall')])));
    expect(walls.map((w) => store.getState().elementsById[w.id]!.name)).not.toContain('Wall (E)');
    const gables = all(store).filter((e) => getHemieBundle(e)?.role.startsWith('gable:'));
    expect(gables.map((g) => g.type)).toEqual(gables.map(() => 'BuildingElementPartyWall'));
    expect(gables.length).toBe(2);
  });
});

describe('a type the user gave a gable', () => {
  const gable = (store: GeometryStoreApi) => all(store).find((e) => getHemieBundle(e)?.role.startsWith('gable:') && e.coordinates[0]!.x > 4)!;
  const anchor = (store: GeometryStoreApi) => store.getState().elementsById[anchors(store)[0]!.id]!;

  it('stays when it is the type the draw gave before: opaque on a wall made a party wall', () => {
    const store = roofs('bungalow_rir_gable');
    retype(store, 'Wall (E)', 'BuildingElementPartyWall');
    expect(gable(store).type).toBe('BuildingElementPartyWall');
    retype(store, gable(store).name, 'BuildingElementOpaque');
    expect(roofRefitOffered(anchor(store), all(store))).toBe(false);
    redraw(store, anchor(store));
    expect(gable(store).type).toBe('BuildingElementOpaque');
    const open = opened(csvOf(store)).store;
    redraw(open, anchor(open));
    expect(gable(open).type).toBe('BuildingElementOpaque');
  });

  it('in a file an earlier editor saved stays as that editor read it; with no mark in a file saved now, the draw gives its type', () => {
    const store = roofs('bungalow_rir_gable');
    retype(store, gable(store).name, 'BuildingElementAdjacentUnconditionedSpace_Simple');
    const unmarked = csvOf(store).replaceAll(/""_type_user_override"":true,|,""_type_user_override"":true/g, '');
    expect(unmarked).not.toBe(csvOf(store));
    // The writer before the mark, and this one: a writer that fixed something else since is not the mark's.
    for (const [writer, want] of [[OPEN_FIXES.typedPartMembersOnOpen.fixedInWriter - 1, 'BuildingElementAdjacentUnconditionedSpace_Simple'], [CURRENT_VULCAN_WRITER, 'BuildingElementOpaque']] as const) {
      const open = opened(withWriterRow(unmarked, writer)).store;
      redraw(open, anchor(open));
      expect(gable(open).type, String(writer)).toBe(want);
    }
  });

  it('a party gable left on a wall made an ordinary wall again in an earlier version is offered Refit, with a notice, and Refit gives it its wall\'s type', () => {
    const store = roofs('bungalow_rir_gable');
    // As the draw before the mark left it: the gable a party wall, unmarked, its wall an ordinary wall.
    store.getState().updateElement(gable(store).id, { type: 'BuildingElementPartyWall' } as never);
    expect(gable(store)._typeUserOverride).toBeUndefined();
    const { store: open, notices } = opened(withWriterRow(csvOf(store), OPEN_FIXES.typedPartMembersOnOpen.fixedInWriter - 1));
    expect(gable(open).type).toBe('BuildingElementPartyWall');
    expect(gable(open)._typeUserOverride).toBeUndefined();
    expect(roofRefitOffered(anchor(open), all(open))).toBe(true);
    expect(notices).toContain(`'${gable(open).name}' is a party wall and the wall under it is not. Refit Roof 1.`);
    redraw(open, anchor(open));
    expect(gable(open).type).toBe('BuildingElementOpaque');
    expect(roofRefitOffered(anchor(open), all(open))).toBe(false);
    expect(opened(withWriterRow(csvOf(open), OPEN_FIXES.typedPartMembersOnOpen.fixedInWriter - 1)).notices).not.toContain('Refit');
  });
});


describe('a dormer with a party side wall', () => {
  const dormer = 'Roof 1 Wall (S) slope Dormer';
  const cheek = `${dormer} Left Cheek`;
  const front = `${dormer} Front Wall`;
  const party = () => {
    const store = roofs('bungalow_vault_dormer');
    retype(store, cheek, 'BuildingElementPartyWall');
    return store;
  };
  const midX = (e: Element) => (e.coordinates[0]!.x + e.coordinates[1]!.x) / 2;
  const show = (store: GeometryStoreApi, name: string, type: 'element' | 'dormer' = 'element') => render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: named(store, name).id }} selectionContext={type === 'dormer' ? { type, id: getDormerBundleInfo(named(store, name))!.bundle_id } : undefined} setSelection={store.getState().setSelection} useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const editHeight = async (store: GeometryStoreApi, value: string) => {
    show(store, front);
    const height = (await screen.findByText('Front height')).closest('.part-editor__field')!.querySelector('input')!;
    fireEvent.change(height, { target: { value } });
    fireEvent.blur(height);
    expect((named(store, front) as Element & { height: number }).height).toBeCloseTo(Number(value));
    cleanup();
  };

  it('keeps it through an edit of the dormer, a save and an open', async () => {
    const store = party();
    const { area } = named(store, cheek);
    await editHeight(store, '0.7');
    const drawn = named(store, cheek);
    expect(drawn.type).toBe('BuildingElementPartyWall');
    expect(drawn.area).toBeLessThan(area);
    expect(named(opened(csvOf(store)).store, cheek)).toMatchObject({ type: drawn.type, area: drawn.area });
  });

  it('copies it with the dormer, and a delete of the dormer takes it', async () => {
    const store = party();
    const ids = Object.keys(store.getState().elementsById);
    show(store, front, 'dormer');
    fireEvent.click(await screen.findByRole('button', { name: 'Duplicate' }));
    const copy = all(store).filter((e) => !ids.includes(e.id));
    expect(copy.filter((e) => getDormerBundleInfo(e)!.role.endsWith('cheek-wall')).map((e) => e.type).sort()).toEqual(['BuildingElementOpaque', 'BuildingElementPartyWall']);
    // The canvas's Delete: a dormer goes whole.
    const { bundle_id: bundle } = getDormerBundleInfo(named(store, front))!;
    deleteWithUndo(store, getDormerBundleElementIds(store.getState().elementsById, bundle), { part: dormer });
    expect(all(store).filter((e) => getDormerBundleInfo(e) && ids.includes(e.id))).toEqual([]);
  });

  it.each(['left-right', 'top-bottom'] as const)('keeps it on its side through a %s mirror of the house and an edit, and a model an earlier mirror saved opens right', async (direction) => {
    const store = party();
    const was = structuredClone(store.getState().elementsById);
    store.getState().mirrorSelectedElements(Object.keys(store.getState().elementsById), direction);
    const at = midX(named(store, cheek));
    // As the earlier mirror left it: the members moved, their tags' sides as before.
    const old = createGeometryStore({ defaultDefaultsPath: null });
    const { elementIds, zones, floors, floorIds, globalOrientationOffset } = store.getState();
    old.setState({ elementIds, zones, floors, floorIds, globalOrientationOffset, elementsById: Object.fromEntries(all(store).map((e) => {
      const [now, then] = [e, was[e.id]!].map((x) => x.extra_json?.dormer_bundle as Record<string, unknown> | undefined);
      return [e.id, now ? { ...e, extra_json: { ...e.extra_json, dormer_bundle: { ...now, role: then!.role, cheek_wall_names: then!.cheek_wall_names, roof_name: then!.roof_name, roof_names: then!.roof_names } } } : e];
    })) as never });
    const { store: open, notices } = opened(withWriterRow(csvOf(old), OPEN_FIXES.dormerSidesOnOpen.fixedInWriter - 1));
    expect(notices).toContain(`${dormer} 1: its left and right side walls now match the side each stands on. Each keeps its values.`);
    expect(opened(csvOf(open)).notices).not.toContain('side walls');
    for (const s of [store, open]) {
      expect(getDormerBundleInfo(named(s, cheek))!.role).toBe('right-cheek-wall');
      await editHeight(s, '0.7');
      expect(named(s, cheek).type).toBe('BuildingElementPartyWall');
      expect(midX(named(s, cheek))).toBeCloseTo(at, 1);
    }
  });
});
