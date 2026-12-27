// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * "Thermal values from" shows only the chosen method's inputs (UI conventions §4), on every form
 * that has the switch: under U-value the U-value is an input and the layers do not show; under
 * Layers the layers show and the U-value is their result, read-only (§1), never an input; under
 * the age band neither shows.
 */
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import type { AssemblyElementMode, AssemblyExample, MaterialRow } from '../../lib/assemblyTypes';
import type { BundledAssemblyLibrary } from '../../lib/assemblyLibrary';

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
vi.mock('../../lib/assemblyLibrary', () => ({ loadBundledAssemblyLibrary: vi.fn(async () => library), upsertUserAssembly: vi.fn() }));

import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { createGeometryStore, GeometryStoreProvider, type GeometryStoreApi } from '../../stores/geometryStore';
import type { BuildingElementAdjacentUnconditionedSpace_Simple, BuildingElementOpaque, BuildingElementPartyWall, Element } from '../../geometry/types';
import { ElementCreator } from '../ElementCreator';
import { ASSEMBLY_SET_ASIDE_KEY } from '../../lib/assemblyAppliedUi';
import { computePatchFromSavedAssembly } from '../../lib/multiSelectAssemblyApply';
import { registerFakeAssemblyFabric } from '../../lib/__tests__/fakeAssemblyFabric';
import { setGroundUValueCalculator } from '../../lib/groundFloor';

beforeAll(async () => {
  configure({ asyncUtilTimeout: 10_000 });
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
  await Promise.all([import('../AdvancedFieldsEditor'), import('../AssemblyLayers')]);
  // The host's floor calculation (the Rust one through WASM): a fixed answer is enough here.
  setGroundUValueCalculator(() => 0.2345);
});
afterAll(() => {
  setGroundUValueCalculator(null);
  resetGeometrySchemaAssetsForTests();
});
afterEach(() => cleanup());

const lib = library as unknown as BundledAssemblyLibrary & { materialsById: Map<string, MaterialRow> };
const wallBuildUp: AssemblyExample = {
  id: 'calculator:layered', name: '', elementType: 'wall',
  layers: [{ kind: 'solid', materialId: 'insulation', thickness_m: 0.15 }, { kind: 'solid', materialId: 'brick', thickness_m: 0.1 }],
};
const layered = (type: AssemblyElementMode, pitch: number) => computePatchFromSavedAssembly(wallBuildUp, lib, type, pitch);

const square = [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }, { x: 6, y: 5, z: 0 }, { x: 0, y: 5, z: 0 }];
const elements: Record<string, Element> = {
  wall: { type: 'BuildingElementOpaque', name: 'Wall', pitch: 90, orientation360: 180, width: 4, height: 2.4, area: 9.6,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] },
  roof: { type: 'BuildingElementOpaque', name: 'Roof', pitch: 35, orientation360: 180, area: 20,
    coordinates: square.map((p) => ({ ...p, z: 5 })) },
  door: { type: 'BuildingElementOpaque', name: 'Door', pitch: 90, orientation360: 180, width: 1, height: 2, area: 2, is_external_door: true,
    coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }] },
  sheltered: { type: 'BuildingElementAdjacentUnconditionedSpace_Simple', name: 'Garage wall', pitch: 90, orientation360: 90, width: 4, height: 2.4, area: 9.6,
    coordinates: [{ x: 6, y: 0, z: 0 }, { x: 6, y: 4, z: 0 }] },
  party: { type: 'BuildingElementPartyWall', name: 'Party wall', pitch: 90, orientation360: 270, width: 5, height: 2.4, area: 12,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 5, z: 0 }] },
  ground: { type: 'BuildingElementGround', name: 'Floor', pitch: 180, floor_type: 'Slab_no_edge_insulation', area: 30, perimeter: 22,
    coordinates: square, extra_json: { thermal_resistance_floor_construction: 3, thickness_walls: 0.3 } },
} as unknown as Record<string, Element>;

function open(element: Element, constructionBands = false): GeometryStoreApi {
  const port = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands }) };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.setState({
    elementsById: { e: { zoneId: 'z', floorId: '0', ...element, id: 'e' } }, elementIds: ['e'], defaultsLoading: false,
    zones: [{ id: 'z', name: 'Zone', floorArea: 30, height: 2.4 }],
  } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: 'e' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return store;
}

const methodButton = (label: string) => within(screen.getByRole('group', { name: 'Thermal values from' })).getByRole('button', { name: label });
const choose = async (label: string) => {
  await waitFor(() => expect(screen.getByRole('group', { name: 'Thermal values from' })).toBeInTheDocument());
  fireEvent.click(methodButton(label));
  await waitFor(() => expect(methodButton(label)).toHaveAttribute('aria-pressed', 'true'));
};
const U_KEYS = ['u_value', 'thermal_resistance_construction', 'u_value_whole_wall'];
/** The U-value inputs that take typing: none under Layers or the age band. */
const uInputs = () => U_KEYS.flatMap((key) => [...document.querySelectorAll(`[data-field-key="${key}"] input`)]);
const uReadout = () => document.querySelector('[data-field-key="u_value"] output, [data-field-key="thermal_resistance_construction"] output');
const layerTable = () => document.querySelector('[data-assembly-layers]');
const calculatorButton = () => screen.queryByRole('button', { name: /Calculate U-value|Edit calculation|ground U-value calculator/i });
const settle = async () => {
  await waitFor(() => expect(document.querySelector('[data-field-key]')).toBeTruthy());
};

describe('each method shows only its own fields (new build)', () => {
  registerFakeAssemblyFabric();

  it.each(['wall', 'roof', 'door', 'sheltered', 'party'])('%s: U-value is an input with no layers; Layers shows the layers and no U-value input', async (name) => {
    open(elements[name]!);
    await choose('U-value');
    await settle();
    // The fields load with the editor's lazy part: the first case waits for it.
    await waitFor(() => expect(uInputs().length).toBeGreaterThan(0));
    expect(layerTable()).not.toBeInTheDocument();

    await choose('Layers');
    await waitFor(() => expect(layerTable()).toBeTruthy());
    expect(uInputs()).toHaveLength(0);
    // No layers yet: no default U-value stands in for them; one line says what the run takes.
    expect(uReadout()).toBeNull();
    expect(screen.queryByText(/0\.1[38]/)).not.toBeInTheDocument();
    expect(screen.getByText('Until you add layers, the run uses the default U-value.')).toBeInTheDocument();
  });

  it.each(['wall', 'roof', 'sheltered', 'party'])('%s with layers: the U-value is a read-only result from the layers', async (name) => {
    const element = elements[name] as BuildingElementOpaque | BuildingElementAdjacentUnconditionedSpace_Simple | BuildingElementPartyWall;
    const { patch, preview } = layered(element.type, element.pitch as number);
    open({ ...element, extra_json: patch } as Element);
    await waitFor(() => expect(methodButton('Layers')).toHaveAttribute('aria-pressed', 'true'));
    await waitFor(() => expect(uReadout()).toBeTruthy());
    expect(uInputs()).toHaveLength(0);
    const field = uReadout()!.closest('[data-field-key]') as HTMLElement;
    expect(within(field).getByText('from the layers')).toBeInTheDocument();
    // A party wall's run takes the layers' resistance; any other the layers' U-value.
    if (name !== 'party') expect(uReadout()!.textContent).toContain(String(preview.u));
    // What else the layers give (heat capacity, mass class) reads as their result too: typing one would set them aside.
    const more = [...document.querySelectorAll('summary')].find((summary) => summary.textContent?.includes('More'));
    if (more && !(more.parentElement as HTMLDetailsElement).open) fireEvent.click(more);
    const given = ['areal_heat_capacity', 'mass_distribution_class'].flatMap((key) => {
      const row = document.querySelector(`[data-field-key="${key}"]`);
      return row && within(row as HTMLElement).queryByText('from the layers') ? [row] : [];
    });
    expect(given.length).toBeGreaterThan(0);
    for (const row of given) expect(row.querySelector('input, select, button[aria-haspopup]')).toBeNull();
  });

  it('ground floor: Layers gives a read-only U-value from the floor calculation, with no calculator button; U-value takes typing', async () => {
    const store = open(elements.ground!);
    await waitFor(() => expect(methodButton('Layers')).toHaveAttribute('aria-pressed', 'true'));
    await waitFor(() => expect(layerTable()).toBeTruthy());
    await waitFor(() => expect(document.querySelector('[data-field-key="u_value"] output')).toBeTruthy());
    expect(document.querySelector('[data-field-key="u_value"] input')).toBeNull();
    expect(document.querySelector('[data-field-key="u_value"] output')!.textContent).toContain('0.23');
    expect(within(document.querySelector('[data-field-key="u_value"]') as HTMLElement).getByText('from the floor calculation')).toBeInTheDocument();
    expect(calculatorButton()).not.toBeInTheDocument();

    await choose('U-value');
    await waitFor(() => expect(document.querySelector('[data-field-key="u_value"] input')).toBeTruthy());
    expect(layerTable()).not.toBeInTheDocument();
    // On U-value a typed value equal to the calculation's is still the user's: it stays.
    fireEvent.change(document.querySelector('[data-field-key="u_value"] input')!, { target: { value: '0.2345' } });
    await waitFor(() => expect((store.getState().elementsById.e!.extra_json as Record<string, unknown>).u_value).toBe(0.2345));
  });
});

describe('a ground floor on Layers with nothing to calculate from', () => {
  registerFakeAssemblyFabric();

  it('shows no U-value, and says the run takes the default', async () => {
    open({ ...elements.ground!, extra_json: { thickness_walls: 0.3 } } as Element);
    await waitFor(() => expect(methodButton('Layers')).toHaveAttribute('aria-pressed', 'true'));
    expect(await screen.findByText('Until you add layers, the run uses the default U-value.')).toBeInTheDocument();
    expect(document.querySelector('[data-field-key="u_value"]')).toBeNull();
    expect(calculatorButton()).not.toBeInTheDocument();
  });
});

describe('each method shows only its own fields (existing building)', () => {
  registerFakeAssemblyFabric();

  it.each(['roof', 'sheltered'])('%s: the age band shows no U-value and no layers; U-value shows no layers; Layers no U-value input', async (name) => {
    open(elements[name]!, true);
    await choose('Age band');
    await settle();
    expect(uInputs()).toHaveLength(0);
    expect(layerTable()).not.toBeInTheDocument();

    await choose('U-value');
    await waitFor(() => expect(uInputs().length).toBeGreaterThan(0));
    expect(layerTable()).not.toBeInTheDocument();

    await choose('Layers');
    await waitFor(() => expect(layerTable()).toBeTruthy());
    expect(uInputs()).toHaveLength(0);
    // A wall shows the host's layers of its age band, with their U-value, in place of this line.
    const line = screen.queryByText('Until you add layers, the run uses the U-value from the age band.');
    if (name === 'sheltered') expect(line).toBeNull();
    else expect(line).toBeInTheDocument();
  });

  it('ground floor on Layers: a read-only U-value from the floor calculation', async () => {
    open(elements.ground!, true);
    await choose('Layers');
    await waitFor(() => expect(document.querySelector('[data-field-key="u_value"] output')).toBeTruthy());
    expect(document.querySelector('[data-field-key="u_value"] input')).toBeNull();
    expect(calculatorButton()).not.toBeInTheDocument();
  });
});

describe('a U-value typed over layers in a saved model', () => {
  registerFakeAssemblyFabric();

  it('opens on U-value, which the run takes; Layers brings the layers back and drops the typed U-value', async () => {
    const { patch } = layered('BuildingElementOpaque', 90);
    const extra = { u_value: 0.3, [ASSEMBLY_SET_ASIDE_KEY]: patch.vulcan_assembly_v1 };
    const store = open({ ...elements.wall!, extra_json: extra } as Element);
    await waitFor(() => expect(methodButton('U-value')).toHaveAttribute('aria-pressed', 'true'));
    await waitFor(() => expect(document.querySelector('[data-field-key="u_value"] input')).toHaveValue('0.3'));
    expect(layerTable()).not.toBeInTheDocument();

    await choose('Layers');
    const saved = () => store.getState().elementsById.e!.extra_json as Record<string, unknown>;
    await waitFor(() => expect(saved().vulcan_assembly_v1).toBeTruthy());
    expect(saved().u_value).toBeUndefined();
    expect(saved()[ASSEMBLY_SET_ASIDE_KEY]).toBeUndefined();
    await waitFor(() => expect(uReadout()).toBeTruthy());
    expect(uInputs()).toHaveLength(0);
  });
});

describe('one "Thermal values from" control: Age band, U-value, R-value, Layers', () => {
  registerFakeAssemblyFabric();

  it('offers R-value beside U-value; a switch clears the value in the other unit, and names it on the hint', async () => {
    const store = open({ ...elements.wall!, extra_json: { u_value: 0.3 } } as Element);
    await waitFor(() => expect(methodButton('U-value')).toHaveAttribute('aria-pressed', 'true'));
    const group = screen.getByRole('group', { name: 'Thermal values from' });
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['U-value', 'R-value', 'Layers']);
    await waitFor(() => expect(methodButton('R-value')).toHaveAccessibleDescription('Clears U-value.'));
    // No second U / R switch on the field.
    expect(screen.queryByRole('group', { name: 'Enter as' })).toBeNull();
    await choose('R-value');
    expect(store.getState().elementsById.e!.extra_json).toEqual({});
    await waitFor(() => expect(document.querySelector('[data-field-key="thermal_resistance_construction"] input')).toBeTruthy());
    expect(document.querySelector('[data-field-key="u_value"] input')).toBeNull();
  });

  it('opens a stated resistance on R-value; an existing wall lists Age band first', async () => {
    open({ ...elements.wall!, extra_json: { thermal_resistance_construction: 2 } } as Element);
    await waitFor(() => expect(methodButton('R-value')).toHaveAttribute('aria-pressed', 'true'));
    cleanup();
    open({ ...elements.wall!, extra_json: { age_band: 'D' } } as Element, true);
    await waitFor(() => expect(methodButton('Age band')).toHaveAttribute('aria-pressed', 'true'));
    expect(within(screen.getByRole('group', { name: 'Thermal values from' })).getAllByRole('button').map((b) => b.textContent))
      .toEqual(['Age band', 'U-value', 'R-value', 'Layers']);
  });

  it('sets the build-up aside when the switch leaves Layers, and Layers brings it back', async () => {
    const { patch } = layered('BuildingElementOpaque', 90);
    const store = open({ ...elements.wall!, extra_json: { vulcan_assembly_v1: patch.vulcan_assembly_v1 } } as Element);
    await waitFor(() => expect(methodButton('Layers')).toHaveAttribute('aria-pressed', 'true'));
    expect(methodButton('U-value')).toHaveAccessibleDescription('');
    await choose('U-value');
    const saved = () => store.getState().elementsById.e!.extra_json as Record<string, unknown>;
    expect(saved().vulcan_assembly_v1).toBeUndefined();
    expect(saved()[ASSEMBLY_SET_ASIDE_KEY]).toEqual(patch.vulcan_assembly_v1);
    await choose('Layers');
    await waitFor(() => expect(saved().vulcan_assembly_v1).toEqual(patch.vulcan_assembly_v1));
  });
});
