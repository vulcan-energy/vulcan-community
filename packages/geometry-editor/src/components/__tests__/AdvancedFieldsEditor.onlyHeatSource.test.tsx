// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort, type GeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { createGeometryStore, GeometryStoreProvider, useGeometryStore } from '../../stores/geometryStore';
import { AdvancedFieldsEditor } from '../AdvancedFieldsEditor';
import { ElementCreator } from '../ElementCreator';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import type { Element } from '../../geometry/types';
import { withSystemPlantType } from '../../lib/systemSchemaFlatten';

beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
});
afterAll(() => resetGeometrySchemaAssetsForTests());
afterEach(() => cleanup());

const heatSource = (id: string, name: string) => ({
  id, type: 'System', name, zoneId: 'z1', floorId: 'ground', subcategory: 'HeatSourceWet', coordinates: [{ x: 0, y: 0, z: 0 }],
  extra_json: { HeatSourceWet: { [name]: { type: 'Boiler', EnergySupply: 'mains gas' } } },
}) as unknown as Element;

const readText = vi.fn(async () => JSON.stringify({ HotWaterSource: { 'hw cylinder': { type: 'CombiBoiler', HeatSourceWet: 'boiler' } } }));
/** A workspace that holds the combi preset file, as the shipped library does: it names its sample heat source. */
const presetWorkspace: GeometryWorkspaceResourcePort = {
  ...unavailableGeometryWorkspaceResourcePort,
  availability: 'available',
  readText: () => readText(),
};

/** The HEM:FHS hot water form of a combi linked to `link`, in a model with these heat sources. */
function renderCombi(link: string, sources: Element[], preset?: string) {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({
    zones: [{ id: 'z1', name: 'Zone 1', floorArea: 80, height: 2.5 }], floors: [{ id: 'ground', name: 'Ground', zIndex: 0 }],
    elementsById: Object.fromEntries(sources.map((element) => [element.id, element])), elementIds: sources.map((element) => element.id),
    defaultsLoading: false,
  } as never);
  const data = { type: 'System', subcategory: 'HotWaterSource', ...(preset ? { system_preset: preset } : {}),
    extra_json: { HotWaterSource: { 'hw cylinder': { type: 'CombiBoiler', HeatSourceWet: link } } } };
  return render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <AdvancedFieldsEditor elementType="System" subtype="HotWaterSource" currentData={data as never} collapsible={false} useFHSSchema onChange={() => {}}
          workspaceResourcePort={preset ? presetWorkspace : unavailableGeometryWorkspaceResourcePort} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
}

const linkRow = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-field-key="HeatSourceWet"]');

describe('a hot water heat source link (UI conventions §2)', () => {
  it('says it is the only heat source when the model has one', async () => {
    const { container } = renderCombi('Boiler 1', [heatSource('h1', 'Boiler 1')]);
    await waitFor(() => expect(linkRow(container)?.textContent).toContain('the only heat source'));
  });

  it('never offers the preset\'s sample heat source back as a Sample default', async () => {
    const { container } = renderCombi('Boiler 2', [heatSource('h1', 'Boiler 1'), heatSource('h2', 'Boiler 2')], 'combi_boiler');
    await waitFor(() => expect(readText).toHaveBeenCalled());
    // The baseline is the system's own link: no reset to the preset's sample name (`boiler`).
    await waitFor(() => expect(within(linkRow(container)!).getByRole('combobox')).toHaveValue('Boiler 2'));
    expect(linkRow(container)!.innerHTML).not.toContain('use default');
    expect(linkRow(container)!.querySelector('.field-source-note')).toBeNull();
    // Nor does the link say the preset gave it.
    expect(linkRow(container)!.textContent).not.toContain('from Combi boiler');
  });

  it('says nothing with two heat sources: the assessor chose', async () => {
    const { container } = renderCombi('Boiler 1', [heatSource('h1', 'Boiler 1'), heatSource('h2', 'Boiler 2')]);
    await waitFor(() => expect(linkRow(container)).not.toBeNull());
    expect(linkRow(container)!.textContent).not.toContain('the only heat source');
  });
});

/** The space heating panel of a wet circuit linked to `link`, in a model with these heat sources. */
function renderCircuit(link: string, sources: Element[]) {
  const circuit = {
    id: 's1', type: 'System', name: 'Heating', zoneId: 'z1', floorId: 'ground', subcategory: 'SpaceHeatSystem', coordinates: [{ x: 0, y: 0, z: 0 }],
    extra_json: { SpaceHeatSystem: { Heating: { type: 'WetDistribution', Zone: 'Zone 1', emitters: [], HeatSource: { name: link } } } },
  } as unknown as Element;
  const elements = [circuit, ...sources];
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({
    zones: [{ id: 'z1', name: 'Zone 1', floorArea: 80, height: 2.5 }], floors: [{ id: 'ground', name: 'Ground', zIndex: 0 }],
    elementsById: Object.fromEntries(elements.map((element) => [element.id, element])), elementIds: elements.map((element) => element.id),
    defaultsLoading: false,
  } as never);
  const view = render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: 's1' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return { ...view, store };
}

describe('a space heating heat source link (UI conventions §2)', () => {
  it('says it is the only heat source when the model has one, and not with two', async () => {
    const one = renderCircuit('Boiler 1', [heatSource('h1', 'Boiler 1')]);
    await waitFor(() => expect(one.getByText('the only heat source')).toBeInTheDocument());
    cleanup();
    const two = renderCircuit('Boiler 1', [heatSource('h1', 'Boiler 1'), heatSource('h2', 'Boiler 2')]);
    await waitFor(() => expect(two.getByText('Create heat source')).toBeInTheDocument());
    expect(two.queryByText('the only heat source')).not.toBeInTheDocument();
  });

  it('offers the heat sources the run reads: each key of a two-key element, and one with nothing chosen yet', async () => {
    const twoKeys = {
      ...heatSource('h1', 'Plant'),
      extra_json: { HeatSourceWet: { 'Boiler A': { type: 'Boiler' }, 'Boiler B': { type: 'Boiler' } } },
    } as unknown as Element;
    const noMap = { ...heatSource('h2', 'Empty source'), extra_json: { HeatSourceWet: { 'Empty source': {} } } } as unknown as Element;
    const view = renderCircuit('Boiler A', [twoKeys, noMap]);
    await waitFor(() => expect(view.getByText('Create heat source')).toBeInTheDocument());
    const offered = view.getAllByRole('option').map((option) => option.getAttribute('value'));
    expect(offered).toEqual(expect.arrayContaining(['Boiler A', 'Boiler B', 'Empty source']));
    expect(view.queryByText('the only heat source')).not.toBeInTheDocument();
  });
});

// A link names something the model holds: a list, never a box to type in, and a name that nothing has is no choice.
describe('a hot water link with no heat source to name', () => {
  /** The HEM:FHS form of a hot water system in the model, its changes saved to it. */
  function renderHotWater(source: Record<string, unknown>, sources: Element[] = []) {
    const hotWater = {
      id: 'hw', type: 'System', name: 'Hot water', zoneId: 'z1', floorId: 'ground', subcategory: 'HotWaterSource', coordinates: [{ x: 1, y: 1, z: 0 }],
      extra_json: { HotWaterSource: { 'hw cylinder': source } },
    } as unknown as Element;
    const elements = [hotWater, ...sources];
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    store.setState({
      zones: [{ id: 'z1', name: 'Zone 1', floorArea: 80, height: 2.5 }], floors: [{ id: 'ground', name: 'Ground', zIndex: 0 }],
      elementsById: Object.fromEntries(elements.map((element) => [element.id, element])), elementIds: elements.map((element) => element.id),
      defaultsLoading: false,
    } as never);
    const Form = () => {
      const element = useGeometryStore((state) => state.elementsById.hw)!;
      return <AdvancedFieldsEditor elementType="System" subtype="HotWaterSource" currentData={element as never} collapsible={false} useFHSSchema
        onChange={(patch) => store.getState().updateElement('hw', { extra_json: (patch as { extra_json: Record<string, unknown> }).extra_json } as never)}
        workspaceResourcePort={unavailableGeometryWorkspaceResourcePort} />;
    };
    const view = render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}><Form /></GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    return { ...view, store };
  }
  const combi = (link?: string) => ({ type: 'CombiBoiler', ...(link ? { HeatSourceWet: link } : {}) });
  const cylinder = (link?: string) => ({ type: 'StorageTank', volume: 200, HeatSource: { coil: { type: 'HeatSourceWet', ...(link ? { name: link } : {}) } } });
  const row = (container: HTMLElement, key: string) => container.querySelector<HTMLElement>(`[data-field-key="${key}"]`)!;

  it.each([['a combi', 'HeatSourceWet', combi], ['a cylinder coil', '/HotWaterSource/hw cylinder/HeatSource/coil/name', cylinder]] as const)('%s offers to create one, links it and opens it', async (_, key, source) => {
    const { container, store } = renderHotWater(source());
    await waitFor(() => expect(row(container, key)).not.toBeNull());
    const field = row(container, key);
    expect(within(field).queryByRole('textbox')).toBeNull();
    expect(field.textContent).toContain('Heat source');
    expect(field.textContent).not.toMatch(/heat source wet/i);
    expect(within(field).getAllByRole('option').map((option) => option.textContent)).toEqual(['Create a heat source first', 'Create heat source']);
    fireEvent.change(within(field).getByRole('combobox'), { target: { value: (within(field).getByRole('option', { name: 'Create heat source' }) as HTMLOptionElement).value } });
    await waitFor(() => expect(store.getState().selection?.id).toBeTruthy());
    const created = store.getState().elementsById[store.getState().selection!.id]!;
    expect(created).toMatchObject({ type: 'System', subcategory: 'HeatSourceWet', zoneId: 'z1', floorId: 'ground' });
    // Vulcan chose its place, so the primary pipework waits until the assessor moves it (`at_default_coords`).
    expect(created.extra_json).toHaveProperty('_default_coords');
    expect((within(row(container, key)).getByRole('combobox') as HTMLSelectElement).value).toBe(Object.keys((created.extra_json as { HeatSourceWet: object }).HeatSourceWet)[0]);
    // It is a heat source of the model from the start; renamed, then given its type as the Type list does, it stays linked.
    const linked = () => (within(row(container, key)).getByRole('combobox') as HTMLSelectElement).selectedOptions[0]!.textContent;
    expect(linked()).toBe(created.name);
    act(() => store.getState().updateElement(created.id, { name: 'Kitchen boiler' }));
    await waitFor(() => expect(linked()).toBe('Kitchen boiler'));
    const renamed = store.getState().elementsById[created.id]!;
    act(() => store.getState().updateElement(created.id, { extra_json: withSystemPlantType(renamed.extra_json, 'HeatSourceWet', renamed.name, 'Boiler') } as never));
    await waitFor(() => expect(JSON.stringify(store.getState().elementsById[created.id]!.extra_json)).toContain('"type":"Boiler"'));
    expect(linked()).toBe('Kitchen boiler');
  });

  const heatPump = (id: string, name: string) => ({ ...heatSource(id, name), extra_json: { HeatSourceWet: { [name]: { type: 'HeatPump' } } } }) as unknown as Element;

  it('a combi shows a heat source it cannot take off, with the reason; a cylinder coil takes any', async () => {
    const electric = { ...heatPump('h3', 'Direct electric boiler'), extra_json: { HeatSourceWet: { 'Direct electric boiler': { type: 'DirectElectricBoiler' } } } } as unknown as Element;
    const sources = [heatPump('h1', 'Heat pump'), heatSource('h2', 'Boiler 1'), electric];
    const options = (view: ReturnType<typeof renderHotWater>, key: string) => within(row(view.container, key)).getAllByRole('option')
      .map((option) => [option.textContent, (option as HTMLOptionElement).disabled]);
    const one = renderHotWater(combi(), sources);
    await waitFor(() => expect(row(one.container, 'HeatSourceWet')).not.toBeNull());
    expect(options(one, 'HeatSourceWet')).toEqual(expect.arrayContaining([
      ['Heat pump · not for a combi boiler', true], ['Boiler 1', false], ['Direct electric boiler · not for a combi boiler', true]]));
    cleanup();
    const coil = '/HotWaterSource/hw cylinder/HeatSource/coil/name';
    const two = renderHotWater(cylinder(), sources);
    await waitFor(() => expect(row(two.container, coil)).not.toBeNull());
    expect(options(two, coil)).toEqual(expect.arrayContaining([['Heat pump', false], ['Boiler 1', false]]));
  });

  it.each([['a combi', 'HeatSourceWet', combi], ['a cylinder coil', '/HotWaterSource/hw cylinder/HeatSource/coil/name', cylinder]] as const)('%s shows a saved name that nothing has as missing, and it is no choice', async (_, key, source) => {
    const { container, store } = renderHotWater(source('Gas combi'), [heatSource('h1', 'Boiler 1')]);
    await waitFor(() => expect(row(container, key)).not.toBeNull());
    const missing = within(row(container, key)).getByRole('option', { name: 'Gas combi (missing)' }) as HTMLOptionElement;
    expect(missing.selected && missing.disabled).toBe(true);
    fireEvent.change(within(row(container, key)).getByRole('combobox'), { target: { value: 'Boiler 1' } });
    await waitFor(() => expect(within(row(container, key)).queryByRole('option', { name: 'Gas combi (missing)' })).toBeNull());
    expect(JSON.stringify(store.getState().elementsById.hw!.extra_json)).toContain('"Boiler 1"');
  });
});

it('a space heating link that nothing has reads as missing, as on hot water', async () => {
  const view = renderCircuit('Old boiler', [heatSource('h1', 'Boiler 1')]);
  const missing = await view.findByRole('option', { name: 'Old boiler (missing)' }) as HTMLOptionElement;
  expect(missing.selected && missing.disabled).toBe(true);
  expect(missing.closest('[data-field-key="HeatSource"]')).not.toBeNull();
});

it('a heat source with no type yet shows no field but its type', async () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  const form = (plant: Record<string, unknown>) => (
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <AdvancedFieldsEditor elementType="System" subtype="HeatSourceWet" currentData={{ type: 'System', subcategory: 'HeatSourceWet', extra_json: { HeatSourceWet: { source: plant } } } as never}
          collapsible={false} useFHSSchema onChange={() => {}} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>
  );
  const view = render(form({ type: 'Boiler' }));
  await waitFor(() => expect(view.container.querySelector('[data-field-key="EnergySupply"]')).not.toBeNull());
  view.rerender(form({}));
  await waitFor(() => expect(view.container.querySelector('[data-field-key]')).toBeNull());
  expect(view.container).not.toHaveTextContent('is missing');
});

it('a heat source created from space heating stays linked through a rename and its type', async () => {
  const view = renderCircuit('', []);
  const select = () => document.querySelector<HTMLSelectElement>('[data-field-key="HeatSource"] select')!;
  await waitFor(() => expect(select()).not.toBeNull());
  fireEvent.change(select(), { target: { value: (within(select()).getByRole('option', { name: 'Create heat source' }) as HTMLOptionElement).value } });
  const { store } = view;
  const created = () => Object.values(store.getState().elementsById).find((element) => element.type === 'System' && element.subcategory === 'HeatSourceWet')!;
  await waitFor(() => expect(select().selectedOptions[0]!.textContent).toBe(created().name));
  act(() => store.getState().updateElement(created().id, { name: 'Kitchen boiler' }));
  act(() => store.getState().updateElement(created().id, { extra_json: withSystemPlantType(created().extra_json, 'HeatSourceWet', created().name, 'Boiler') } as never));
  await waitFor(() => expect(select().selectedOptions[0]!.textContent).toBe('Kitchen boiler'));
});
