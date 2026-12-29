// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * An element's layers sit in its panel: each row edit applies at once, with undo, and the U-value
 * shows read-only as the layers' result (a typed U-value is the U-value method's).
 */
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import type { BundledAssemblyLibrary } from '../../lib/assemblyLibrary';
import type { AssemblyExample, MaterialRow } from '../../lib/assemblyTypes';

const library = vi.hoisted(() => {
  const material = (id: string, name: string, lambda: number) =>
    ({ id, name, shortName: name, lambda_W_mK: lambda, density_kg_m3: 500, specific_heat_J_kg_K: 1500 });
  return {
    materialsById: new Map([['insulation', material('insulation', 'Insulation', 0.04)], ['brick', material('brick', 'Brick', 0.77)]]),
    cavityResistanceByType: new Map(),
    cavityRows: [],
    examples: [],
    materialCategories: [],
  };
});
vi.mock('../../lib/assemblyLibrary', async (original) => ({ ...(await original<object>()), loadBundledAssemblyLibrary: vi.fn(async () => library), upsertUserAssembly: vi.fn() }));

import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { createGeometryStore, GeometryStoreProvider, type GeometryStoreApi } from '../../stores/geometryStore';
import type { Element } from '../../geometry/types';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { ElementCreator } from '../ElementCreator';
import { computePatchFromSavedAssembly } from '../../lib/multiSelectAssemblyApply';
import { ownMaterial } from '../../lib/assemblyUserLibrary';
import { replaceMaterial } from '../../lib/ownMaterialChange';
import { ASSEMBLY_SET_ASIDE_KEY, layersRemovedPatch } from '../../lib/assemblyAppliedUi';
import { PRESET_ID_KEY } from '../../lib/fabricPreset';
import { elementFabricU } from '../../lib/assemblyFabric';
import { SUSPENDED_GROUND_DEFAULT_HEIGHT_UPPER_SURFACE_M } from '../../geometry/constants';
import { registerFakeAssemblyFabric } from '../../lib/__tests__/fakeAssemblyFabric';

beforeAll(async () => {
  // The first render of the element panel takes 1-3 s on a loaded machine; the default wait is 1 s.
  configure({ asyncUtilTimeout: 10_000 });
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
  // ElementCreator lazy-loads these two. Loading them here keeps the cold import out of the
  // first findBy's 1 s wait, which a loaded machine can exceed.
  await Promise.all([import('../AdvancedFieldsEditor'), import('../AssemblyLayers')]);
});
afterAll(() => resetGeometrySchemaAssetsForTests());
afterEach(() => cleanup());

const lib = library as unknown as BundledAssemblyLibrary & { materialsById: Map<string, MaterialRow> };
const buildUp = (insulationM: number): AssemblyExample => ({
  id: 'calculator:layered', name: '', elementType: 'wall',
  layers: [{ kind: 'solid', materialId: 'insulation', thickness_m: insulationM }, { kind: 'solid', materialId: 'brick', thickness_m: 0.1 }],
});
const applied = (insulationM: number) => computePatchFromSavedAssembly(buildUp(insulationM), lib, 'BuildingElementOpaque', 90);

function renderPanel(store: GeometryStoreApi, id: string) {
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
}

function openWall({ extra_json = applied(0.15).patch, library: bundledAssemblyLibrary = lib, other = {} } = {}): GeometryStoreApi {
  const wall = {
    id: 'w', type: 'BuildingElementOpaque', name: 'Wall (S)', zoneId: 'z', floorId: '0', pitch: 90, orientation360: 180,
    width: 4, height: 2.4, area: 9.6, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
    extra_json, ...other,
  } as unknown as Element;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({
    elementsById: { w: wall }, elementIds: ['w'], defaultsLoading: false, bundledAssemblyLibrary,
    zones: [{ id: 'z', name: 'Zone', floorArea: 20, height: 2.4 }],
  } as never);
  renderPanel(store, 'w');
  return store;
}

/** A roof with a dormer on it (`bungalow_flat_dormer.csv`), whose front wall has one layer: in the dormer's own values, or on the wall alone. */
async function openDormer(inOverride: boolean, typed?: object): Promise<{ store: GeometryStoreApi; frontWall: () => Record<string, unknown> }> {
  const drawing = parseCsvToGeometry(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/roofs/bungalow_vault_dormer.csv'), 'utf8'));
  const one = computePatchFromSavedAssembly({ ...buildUp(0.15), layers: buildUp(0.15).layers.slice(0, 1) }, lib, 'BuildingElementOpaque', 90).patch;
  const values = typed ? { ...typed, [ASSEMBLY_SET_ASIDE_KEY]: one.vulcan_assembly_v1 } : one;
  const isFront = (e: Element) => e.name === 'Roof 1 Wall (S) slope Dormer Front Wall';
  const elements = (drawing.elements as Element[]).map((e) => {
    const bundle = e.extra_json?.dormer_bundle as { thermal_overrides?: object } | undefined;
    return { ...e, extra_json: { ...e.extra_json, ...(isFront(e) ? values : {}),
      ...(inOverride && bundle ? { dormer_bundle: { ...bundle, thermal_overrides: { ...bundle.thermal_overrides, front_wall: values } } } : {}) } } as Element;
  });
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id), defaultsLoading: false, bundledAssemblyLibrary: lib } as never);
  renderPanel(store, elements.find(isFront)!.id);
  return { store, frontWall: () => Object.values(store.getState().elementsById).find(isFront)!.extra_json as Record<string, unknown> };
}

const extra = (store: GeometryStoreApi) => store.getState().elementsById.w!.extra_json as Record<string, unknown>;
const uField = () => document.querySelector<HTMLElement>('[data-field-key="u_value"]')!;

describe('element panel layers', () => {
  registerFakeAssemblyFabric();
  const thickness = (store: GeometryStoreApi) =>
    (extra(store).vulcan_assembly_v1 as { assemblySnapshot: { layers: { thickness_m: number }[] } }).assemblySnapshot.layers[0]!.thickness_m;

  it('shows the rows in the panel and the U-value from the layers, with no applied card or Update element', async () => {
    openWall();
    expect(await screen.findByRole('button', { name: 'Insulation' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Brick' })).toBeInTheDocument();
    for (const name of ['Edit layers', 'Change assembly', 'Assembly calculator', 'Update element']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByText('Opaque element')).not.toBeInTheDocument();
    await waitFor(() => expect(uField()).toBeTruthy());
    expect(within(uField()).getByText('from the layers')).toBeInTheDocument();
    // Derived, not stored: the field reads the layers' U-value and takes no typing.
    expect(within(uField()).queryByRole('textbox')).not.toBeInTheDocument();
    expect(uField().querySelector('output')).toHaveTextContent(String(applied(0.15).preview.u));
  });

  it('a row edit applies at once, and undo brings the old layers back', async () => {
    const store = openWall();
    await screen.findByRole('button', { name: 'Insulation' });
    act(() => store.getState().saveToHistory('opened'));
    fireEvent.change(screen.getByLabelText('Layer 1 thickness (mm)'), { target: { value: '250' } });
    await waitFor(() => expect(thickness(store)).toBe(0.25));
    expect(extra(store).u_value).toBeUndefined();
    act(() => store.getState().saveToHistory('edit'));
    act(() => store.getState().undo());
    expect(thickness(store)).toBe(0.15);
    await waitFor(() => expect(screen.getByLabelText('Layer 1 thickness (mm)')).toHaveValue('150'));
  });

  const removeLayer = (name: string) => {
    fireEvent.click(screen.getByRole('button', { name }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove layer' }));
  };
  const open = async (props: Parameters<typeof openWall>[0]) => {
    const store = openWall(props);
    await screen.findByRole('button', { name: 'Insulation' });
    act(() => store.getState().saveToHistory('opened'));
    return store;
  };
  const layerIds = (store: GeometryStoreApi) =>
    (extra(store).vulcan_assembly_v1 as { assemblySnapshot: { layers: { materialId?: string }[] } }).assemblySnapshot.layers.map((layer) => layer.materialId);
  const isStated = (store: GeometryStoreApi) => Object.entries(extra(store)).filter(([, value]) => value !== undefined).map(([key]) => key).sort();

  it('layers that are all removed stay removed, with each value that they gave, and Undo brings them back', async () => {
    const store = await open({});
    removeLayer('Insulation');
    removeLayer('Brick');
    expect(isStated(store)).toEqual([]);
    // The panel stays on Layers, for the next one.
    expect(screen.getByRole('button', { name: 'Add a layer at the inside' })).toBeInTheDocument();
    act(() => store.getState().saveToHistory('removed'));
    act(() => store.getState().undo());
    expect(layerIds(store)).toEqual(['insulation', 'brick']);
    // As a model that opens has it: the heat capacity is a band.
    expect(extra(store)).toMatchObject({ areal_heat_capacity: 'Heavy' });
    removeLayer('Insulation');
    removeLayer('Brick');
    expect(isStated(store)).toEqual([]);
  });

  it('what the assessor typed stays when the layers go: a heat capacity they did not give, and a U-value over layers set aside', async () => {
    const { density_kg_m3: _, ...light } = lib.materialsById.get('insulation')!;
    const own = { ...lib, materialsById: new Map([['insulation', light]]) } as unknown as typeof lib;
    const one = { ...buildUp(0.15), layers: buildUp(0.15).layers.slice(0, 1) };
    const { patch } = computePatchFromSavedAssembly(one, own, 'BuildingElementOpaque', 90);
    let store = await open({ extra_json: { ...patch, areal_heat_capacity: 75000 }, library: own });
    removeLayer('Insulation');
    expect(extra(store)).toMatchObject({ areal_heat_capacity: 75000 });
    expect(extra(store).vulcan_assembly_v1).toBeUndefined();
    cleanup();
    const { vulcan_assembly_v1: aside } = patch;
    store = openWall({ extra_json: { u_value: 0.2, [ASSEMBLY_SET_ASIDE_KEY]: aside }, library: own });
    fireEvent.click(within(await screen.findByRole('group', { name: 'Thermal values from' })).getByRole('button', { name: 'Layers' }));
    await screen.findByRole('button', { name: 'Insulation' });
    removeLayer('Insulation');
    expect(isStated(store)).toEqual([]);
  });

  it.each([true, false])('the only layer of a part of a dormer stays removed (in the values of the dormer: %s)', async (inOverride) => {
    const { frontWall } = await openDormer(inOverride);
    fireEvent.click(await screen.findByRole('button', { name: 'Front' }));
    await screen.findByRole('button', { name: 'Insulation' });
    expect(frontWall().vulcan_assembly_v1).toBeDefined();
    removeLayer('Insulation');
    expect(frontWall().vulcan_assembly_v1).toBeUndefined();
  });

  it('the layers aside under the typed U-value of a part of a dormer stay removed, and the U-value stays', async () => {
    const { frontWall } = await openDormer(true, { u_value: 0.2 });
    fireEvent.click(await screen.findByRole('button', { name: 'Front' }));
    await screen.findByRole('button', { name: 'Insulation' });
    removeLayer('Insulation');
    expect(frontWall()).toMatchObject({ u_value: 0.2 });
    expect(frontWall()).not.toHaveProperty(ASSEMBLY_SET_ASIDE_KEY);
  });

  it('the layers of a suspended floor take their resistances and the void height with them', () => {
    const [insulation, brick] = buildUp(0.15).layers;
    const { patch } = computePatchFromSavedAssembly(
      { ...buildUp(0.15), layers: [brick!, { kind: 'cavity', ventilation: 'well_ventilated', gap_thickness_m: 0.3, surface_emissivity: 'high' }, insulation!] },
      lib, 'BuildingElementGround', 180, { groundFloorType: 'Suspended_floor' });
    expect(patch).toMatchObject({ height_upper_surface: 0.3, thermal_resist_insul: 3.75 });
    const left = { ...patch, psi_wall_floor_junc: 0.1, ...layersRemovedPatch(patch) };
    expect(JSON.parse(JSON.stringify(left))).toEqual({ psi_wall_floor_junc: 0.1 });
  });

  it('a removed void takes its height from the floor, and a typed height stays', async () => {
    const [insulation, brick] = buildUp(0.15).layers;
    const { patch } = computePatchFromSavedAssembly(
      { ...buildUp(0.15), layers: [brick!, { kind: 'cavity', ventilation: 'well_ventilated', gap_thickness_m: 0.3, surface_emissivity: 'high' }, insulation!] },
      lib, 'BuildingElementGround', 180, { groundFloorType: 'Suspended_floor' });
    const FLOOR = { type: 'BuildingElementGround', floor_type: 'Suspended_floor', pitch: 180, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }] };
    // With no height, the floor has the default.
    for (const [height, left] of [[0.3, SUSPENDED_GROUND_DEFAULT_HEIGHT_UPPER_SURFACE_M], [0.45, 0.45]]) {
      const store = await open({ extra_json: { ...patch, height_upper_surface: height }, other: FLOOR });
      fireEvent.click(screen.getByRole('button', { name: /air gap|cavity/i }));
      fireEvent.click(screen.getByRole('button', { name: 'Remove layer' }));
      expect(extra(store).vulcan_assembly_v1).toBeDefined();
      expect(extra(store).height_upper_surface).toBe(left);
      cleanup();
    }
  });

  it('a removal stays also where what is left gives no U-value, and the wall then has none', async () => {
    const row: AssemblyExample = { ...buildUp(0.15), layers: [buildUp(0.15).layers[0]!, { kind: 'cavity', ventilation: 'well_ventilated', gap_thickness_m: 0.05, surface_emissivity: 'high' }, buildUp(0.15).layers[1]!] };
    const store = await open({ extra_json: computePatchFromSavedAssembly(row, lib, 'BuildingElementOpaque', 90).patch });
    removeLayer('Insulation');
    expect(layerIds(store)).toEqual([undefined, 'brick']);
    expect(extra(store)).not.toHaveProperty('u_value', expect.anything());
    expect(elementFabricU(store.getState().elementsById.w!)).toBeUndefined();
  });

  /** The wall with a layer of an own material, and what changes that material as the list does. */
  const openWithOwn = async () => {
    const hemp = ownMaterial({ name: 'Hemp', lambda_W_mK: 0.05 });
    const better = ownMaterial({ name: 'Hemp board', lambda_W_mK: 0.02 });
    const own = { ...lib, materialsById: new Map(lib.materialsById).set(hemp.id, hemp) } as typeof lib;
    const row = { ...buildUp(0.15), layers: [{ kind: 'solid' as const, materialId: hemp.id, thickness_m: 0.15 }, buildUp(0.15).layers[1]!] };
    const store = openWall({ extra_json: computePatchFromSavedAssembly(row, own, 'BuildingElementOpaque', 90).patch, library: own });
    await screen.findByRole('button', { name: 'Hemp' });
    const change = () => act(() => replaceMaterial({ store, port: unavailableGeometryWorkspaceResourcePort, schemaPort: canonicalGeometrySchemaPort }, hemp, better, ''));
    return { store, change, hemp, better };
  };

  it('a change of an own material is in the open panel, and a layer with no material yet stays', async () => {
    const { store, change, better } = await openWithOwn();
    fireEvent.click(screen.getByRole('button', { name: 'Add a layer at the inside' }));
    expect(screen.getByLabelText('Layer 1 thickness (mm)')).toBeInTheDocument();
    change();
    expect(screen.getByRole('button', { name: 'Hemp board' })).toBeInTheDocument();
    expect(screen.getByLabelText('Layer 3 thickness (mm)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hemp' })).not.toBeInTheDocument();
    // The layers that a U-value sets aside are those of now.
    fireEvent.click(within(screen.getByRole('group', { name: 'Thermal values from' })).getByRole('button', { name: 'U-value' }));
    expect(JSON.stringify(extra(store)[ASSEMBLY_SET_ASIDE_KEY])).toContain(better.id);
  });

  it('a stud with a material and no numbers yet has the material of now', async () => {
    const { store, change, hemp, better } = await openWithOwn();
    fireEvent.click(screen.getByRole('button', { name: 'Brick' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Rafters or studs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Layer 2 rafters or studs material' }));
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: /^Hemp/ }));
    change();
    fireEvent.change(screen.getByLabelText('Layer 2 framing fraction'), { target: { value: '0.1' } });
    expect(JSON.stringify(extra(store))).toContain(`"bridgeMaterialId":"${better.id}"`);
    expect(JSON.stringify(extra(store))).not.toContain(hemp.id);
  });

  it('the element\'s More holds the fasteners', async () => {
    const store = openWall();
    await screen.findByRole('button', { name: 'Insulation' });
    const more = moreSummary();
    expect(more).toHaveTextContent('fasteners');
    fireEvent.click(more);
    const nf = await screen.findByLabelText('How many per square metre of face?');
    fireEvent.change(nf, { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText(/Heat loss per fastener/), { target: { value: '0.05' } });
    await waitFor(() => expect((extra(store).vulcan_assembly_v1 as { annexF_v1?: unknown }).annexF_v1)
      .toMatchObject({ fastenerNf_per_m2: 4, fastenerChi_W_per_m2K: 0.05 }));
  });
});

/** The line that gives a wall's layers to the walls with none: its place, its words and its one undo step. */
describe('the layers of a wall, for the walls with none', () => {
  registerFakeAssemblyFabric();
  const wallAt = (id: string, y: number, extra_json: Record<string, unknown> = {}) => ({
    id, type: 'BuildingElementOpaque', name: `Wall ${id}`, zoneId: 'z', floorId: '0', pitch: 90, orientation360: 180,
    width: 4, height: 2.4, area: 9.6, coordinates: [{ x: 0, y, z: 0 }, { x: 4, y, z: 0 }], extra_json,
  }) as unknown as Element;
  const openWalls = (others: Element[], mode: 'core' | 'fhs', constructionBands: boolean) => {
    const port = { ...canonicalGeometrySchemaPort, targetSchemaMode: () => mode, targetRules: () => ({ constructionBands }) };
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
    const walls = [wallAt('w', 0, applied(0.15).patch), ...others];
    store.setState({
      elementsById: Object.fromEntries(walls.map((wall) => [wall.id, wall])), elementIds: walls.map((wall) => wall.id), defaultsLoading: false,
      zones: [{ id: 'z', name: 'Zone', floorArea: 20, height: 2.4 }], bundledAssemblyLibrary: library,
    } as never);
    act(() => store.getState().seedHistory('opened'));
    render(
      <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id: 'w' } as never} setSelection={vi.fn()} useCard={false}
            inspectorContributions={emptyGeometryInspectorContributions} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    return store;
  };
  const extraOf = (store: GeometryStoreApi, id: string) => store.getState().elementsById[id]!.extra_json as Record<string, unknown>;

  it.each([
    ['Core', 'core', false, 'Layers · Apply to 2 other external walls with no layers'],
    ['HEM:FHS, new', 'fhs', false, 'Layers · Apply to 2 other external walls with no layers'],
    ['HEM:EPC, existing', 'core', true, 'Layers · Apply to 2 other external walls with no layers, in place of their age band U-values'],
  ] as const)('%s: one press gives them, and one undo takes them back', async (_name, mode, bands, words) => {
    const store = openWalls([wallAt('a', 4), wallAt('b', 8, { [PRESET_ID_KEY]: 'north' }), wallAt('typed', 12, { u_value: 0.3 })], mode, bands);
    await screen.findByRole('button', { name: 'Insulation' });
    expect(screen.getByText(words)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(elementFabricU(store.getState().elementsById.a!)).toBe(applied(0.15).preview.u);
    expect(elementFabricU(store.getState().elementsById.b!)).toBe(applied(0.15).preview.u);
    // As layers entered on the wall alone: it still names its preset, for its other values.
    expect(extraOf(store, 'b')[PRESET_ID_KEY]).toBe('north');
    expect(extraOf(store, 'typed')).toEqual({ u_value: 0.3 });
    expect(screen.queryByText(/^Layers · Apply/)).toBeNull();
    act(() => store.getState().undo());
    expect(extraOf(store, 'a')).toEqual({});
    expect(extraOf(store, 'b')).toEqual({ [PRESET_ID_KEY]: 'north' });
    expect(extraOf(store, 'w').vulcan_assembly_v1).toBeDefined();
    expect(screen.getByText(words)).toBeInTheDocument();
  });

  it('shows no line in a model with one wall', async () => {
    openWalls([], 'core', false);
    await screen.findByRole('button', { name: 'Insulation' });
    expect(screen.queryByText(/^Layers · Apply/)).toBeNull();
  });
});

const moreSummary = () => [...document.querySelectorAll('summary')].find((summary) => summary.textContent?.includes('More')) as HTMLElement;
/**
 * Files saved before cavities were materials and the corrections moved to More: a layer's
 * Solid/Cavity kind, a legacy cavity preset, the fastener and inverted-roof include checkboxes
 * (stored as their values) and the main cavity of two. Opening them, their rows and More, writes
 * nothing: the file saves (and so converts) exactly as it loaded.
 */
const OLD_ENVELOPE = {
  schemaVersion: 1, assemblyId: 'calculator:layered', appliedAt: '2026-10-01T10:00:00.000Z', calculationEngineVersion: 'old',
  uncorrectedU_W_m2K: 0.2, correctedU_W_m2K: 0.2, combinedMethodU_W_m2K: 0.2, thermalResistanceConstruction_m2K_W: 4.8,
  rConstructionLowerLimit_m2K_W: 4.7, rConstructionUpperLimit_m2K_W: 4.9, massDistributionClass: 'D: Mass equally distributed',
  arealHeatCapacity_J_m2K: 150000, uValueWrittenToElement_W_m2K: 0.2,
};
const OLD_ELEMENTS: Array<[name: string, pitch: number, extra: Record<string, unknown>, check: () => Promise<void>]> = [
  ['Cavity wall', 90, {
    u_value: 0.29, thermal_resistance_construction: 3.27, construction_basis: 'full', mass_distribution_class: 'IE: Mass divided over internal and external side',
    vulcan_assembly_v1: {
      ...OLD_ENVELOPE,
      assemblySnapshot: { pitchDegrees: 90, elementMode: 'BuildingElementOpaque', layers: [
        { kind: 'solid', materialId: 'insulation', thickness_m: 0.12 },
        { kind: 'cavity', cavityType: 'unventilated_wall_cavity_high_emissivity', fixedResistance_m2K_W: 0.18 },
        { kind: 'solid', materialId: 'brick', thickness_m: 0.1 },
      ] },
      annexF_v1: { airVoidLevel: 0, airVoidLayerIndex: 1, fastenerNf_per_m2: 4, fastenerChi_W_per_m2K: 0.05, invertedRoof: false,
        p_mm_per_day: 2, f_times_x: 0.04, deltaU_g_W_m2K: 0, deltaU_f_W_m2K: 0.004, deltaU_r_W_m2K: 0,
        uBeforeAnnexF_W_m2K: 0.283, uAfterAnnexF_beforeRounding_W_m2K: 0.287 },
    },
  }, async () => {
    expect(await screen.findByRole('button', { name: 'Air gap, unventilated' })).toBeInTheDocument();
    expect((moreSummary().parentElement as HTMLDetailsElement).open).toBe(true);
    expect(await screen.findByLabelText('How many per square metre of face?')).toHaveValue('4');
    expect(screen.getByLabelText(/Heat loss per fastener/)).toHaveValue('0.05');
  }],
  ['Two cavity wall', 90, {
    u_value: 0.2, thermal_resistance_construction: 4.8, construction_basis: 'full', mass_distribution_class: 'D: Mass equally distributed',
    vulcan_assembly_v1: {
      ...OLD_ENVELOPE,
      assemblySnapshot: { pitchDegrees: 90, elementMode: 'BuildingElementOpaque', annexFPrimaryCavityLayerIndex: 3, layers: [
        { kind: 'solid', materialId: 'brick', thickness_m: 0.1 },
        { kind: 'cavity', ventilation: 'unventilated', gap_thickness_m: 0.05, surface_emissivity: 'high' },
        { kind: 'solid', materialId: 'insulation', thickness_m: 0.15 },
        { kind: 'cavity', ventilation: 'unventilated', gap_thickness_m: 0.025, surface_emissivity: 'low', annexFAirVoidLevelOverride: 2 },
        { kind: 'solid', materialId: 'brick', thickness_m: 0.1 },
      ] },
      annexF_v1: { airVoidLevel: 2, airVoidLayerIndex: 3, fastenerNf_per_m2: 0, fastenerChi_W_per_m2K: 0, invertedRoof: false,
        p_mm_per_day: 2, f_times_x: 0.04, deltaU_g_W_m2K: 0.01, deltaU_f_W_m2K: 0, deltaU_r_W_m2K: 0,
        uBeforeAnnexF_W_m2K: 0.19, uAfterAnnexF_beforeRounding_W_m2K: 0.2 },
    },
  }, async () => {
    const gaps = await screen.findAllByRole('button', { name: 'Air gap, unventilated' });
    fireEvent.click(gaps[1]!);
    expect(screen.getByLabelText('Optional extra air-gap effect')).toHaveValue('2');
    expect(screen.getByLabelText('Cavity emissivity')).toHaveValue('low');
    fireEvent.click(gaps[0]!);
    expect(screen.getByLabelText('Optional extra air-gap effect')).toHaveValue('none');
  }],
  ['Inverted roof', 5, {
    u_value: 0.18, thermal_resistance_construction: 5.2, construction_basis: 'full', mass_distribution_class: 'E: Mass concentrated at external side',
    vulcan_assembly_v1: {
      ...OLD_ENVELOPE,
      assemblySnapshot: { pitchDegrees: 5, elementMode: 'BuildingElementOpaque', layers: [
        { kind: 'solid', materialId: 'brick', thickness_m: 0.15 },
        { kind: 'solid', materialId: 'insulation', thickness_m: 0.2 },
      ] },
      annexF_v1: { airVoidLevel: 0, airVoidLayerIndex: 0, fastenerNf_per_m2: 0, fastenerChi_W_per_m2K: 0, invertedRoof: true,
        p_mm_per_day: 2.5, f_times_x: 0.04, deltaU_g_W_m2K: 0, deltaU_f_W_m2K: 0, deltaU_r_W_m2K: 0.02,
        uBeforeAnnexF_W_m2K: 0.16, uAfterAnnexF_beforeRounding_W_m2K: 0.18 },
    },
  }, async () => {
    await screen.findByRole('button', { name: 'Insulation' });
    expect((moreSummary().parentElement as HTMLDetailsElement).open).toBe(true);
    expect(await screen.findByLabelText(/Drainage \/ system factor/)).toHaveValue('0.04');
    // The saved default shows as the placeholder.
    expect(screen.getByLabelText(/Heating-season rainfall/)).toHaveValue('');
    expect(screen.queryByLabelText('How many per square metre of face?')).toHaveValue('');
  }],
];

const csvCell = (value: unknown) => `"${JSON.stringify(value).replace(/"/g, '""')}"`;
const OLD_CSV = `Metadata,,
VulcanCsvVersion,5

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Living,Zone,60,25,2.4,FALSE

Exposed Elements,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
${OLD_ELEMENTS.map(([name, pitch, extra], i) => `${name},Living,BuildingElementOpaque,10,${pitch},4,2.5,180,0,FALSE,FALSE,,"${i * 5},0,0|${i * 5 + 4},0,0",${csvCell(extra)}`).join('\n')}
`;

describe('files saved before cavities were materials', () => {
  it.each(OLD_ELEMENTS)('%s opens, rows and More open, and saves as it loaded', async (name, _pitch, extraJson, check) => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    store.getState().loadFromCSV(OLD_CSV);
    const saved = store.getState().generateCSV({ allowUnresolvedMigration: true });
    const element = Object.values(store.getState().elementsById).find((candidate) => candidate.name === name)!;
    expect(element.extra_json).toEqual(extraJson);
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id: element.id } as never} setSelection={vi.fn()} useCard={false}
            inspectorContributions={emptyGeometryInspectorContributions} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    await check();
    expect(store.getState().elementsById[element.id]!.extra_json).toEqual(extraJson);
    expect(store.getState().generateCSV({ allowUnresolvedMigration: true })).toBe(saved);
  });
});
