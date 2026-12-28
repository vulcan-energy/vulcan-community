// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { ElementCreator } from '../ElementCreator';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

function renderElement(element: Element, selectionType: 'element' | 'global' = 'element') {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({
    zones: [{ id: 'z1', name: 'Zone 1', floorArea: 80, height: 2.5 }],
    floors: [{ id: 'ground', name: 'Ground', zIndex: 0 }],
    elementsById: { [element.id]: element }, elementIds: [element.id], defaultsLoading: false,
  } as never);
  render(
    <GeometryEditorServicePortsProvider
      schemaPort={canonicalGeometrySchemaPort}
      workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}
    >
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: selectionType, id: element.id } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return store;
}

const inputAfterLabel = (label: RegExp) => {
  const node = screen.getAllByText(label)[0];
  let next: Element | null = node.closest('label, .element-label, div') as never;
  for (let i = 0; i < 6 && next; i += 1) {
    const input = (next as unknown as HTMLElement).nextElementSibling?.querySelector('input');
    if (input) return input as HTMLInputElement;
    next = (next as unknown as HTMLElement).parentElement as never;
  }
  throw new Error(`no input after ${label}`);
};

// Underfloor heating drawn as an outline takes its area from the drawing (the store derives it):
// a typed area showed as set while the model kept the outline's.
it('underfloor heating drawn as an outline shows the drawn area, not a box that keeps no value', async () => {
  const radiator = {
    id: 'r1', type: 'WetEmitter', name: 'Radiator 1', zoneId: 'z1', floorId: 'ground', subcategory: 'radiator', unit_number: 1,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
  } as Element;
  const store = renderElement(radiator);
  const subcategory = screen.getAllByRole('combobox').find((s) => [...(s as HTMLSelectElement).options].some((o) => o.value === 'ufh'))!;
  await userEvent.setup().selectOptions(subcategory, 'ufh');
  const stored = store.getState().elementsById.r1 as Element & { area: number };
  expect(stored.coordinates.length).toBeGreaterThanOrEqual(3);
  expect(screen.getByRole('status', { name: 'Area' }).textContent).toContain(stored.area.toFixed(2));
  expect(screen.getByText('from the drawing')).toBeInTheDocument();
  // Not a thin strip along the old line, kept as drawn: the default outline, centred on the line and
  // marked as the editor's, so the converter asks the assessor to draw it (E_UFH_NOT_DRAWN).
  expect(stored.area).toBeCloseTo(2, 2);
  const xs = stored.coordinates.map((p) => p.x);
  expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(0.5, 3);
  expect(stored.extra_json?._default_coords).toEqual(stored.coordinates.map(({ x, y, z }) => [x, y, z].map((v) => Number(v.toFixed(3)))));
});

// Underfloor heating created from its heating system starts beside it, not drawn: the CSV keeps the
// mark on the coords it writes, so the converter asks for the outline (E_UFH_NOT_DRAWN) until it is moved.
it('underfloor heating created from its heating system is saved as not drawn', async () => {
  const system = {
    id: 's1', type: 'System', name: 'Zone 1 circuit', zoneId: 'z1', floorId: 'ground', subcategory: 'SpaceHeatSystem',
    coordinates: [{ x: 1.2345, y: 2, z: 0 }], extra_json: { SpaceHeatSystem: { 'Zone 1 circuit': { type: 'WetDistribution' } } },
  } as unknown as Element;
  const store = renderElement(system);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /emitters linked|Select linked emitters/ }));
  await user.click(await screen.findByRole('button', { name: 'Create underfloor heating' }));
  const ufh = Object.values(store.getState().elementsById).find((e) => e.type === 'WetEmitter')!;
  expect(ufh.coordinates).toHaveLength(4);
  const row = store.getState().generateCSV().split('\n').find((line) => line.includes(',WetEmitter,ufh,'))!;
  const written = /"([-\d.,|]+)","(\{.*\})"$/.exec(row)!;
  const marked = JSON.parse(written[2]!.replace(/""/g, '"'))._default_coords as number[][];
  expect(written[1]!.split('|').map((p) => p.split(',').map(Number))).toEqual(marked);
});

// A saved underfloor heating with an area but no outline keeps its area when edited, and stays
// undrawn: reopening the file gives no outline, so an edit invents none.
it('underfloor heating saved with no outline keeps its area when edited', async () => {
  const ufh = { id: 'u1', type: 'WetEmitter', name: 'UFH', zoneId: 'z1', floorId: 'ground', subcategory: 'ufh', area: 40, coordinates: [] } as unknown as Element;
  const store = renderElement(ufh);
  store.getState().updateElement('u1', { name: 'UFH lounge' });
  const stored = store.getState().elementsById.u1 as Element & { area: number };
  expect(stored.name).toBe('UFH lounge');
  expect(stored.coordinates).toEqual([]);
  expect(stored.area).toBeCloseTo(40, 2);
});

it('a decentralised fan stores the orientation and pitch typed, and shows none it does not store', async () => {
  const fan = {
    id: 'f1', type: 'MechanicalVentilation', name: 'Fan', zoneId: 'z1', floorId: 'ground', vent_type: 'Decentralised continuous MEV',
    coordinates: [{ x: 0, y: 0, z: 0 }],
  } as Element;
  const store = renderElement(fan, 'global');
  const orientation = inputAfterLabel(/^Orientation/);
  const pitch = inputAfterLabel(/^Pitch/);
  expect(orientation.value).toBe('');
  expect(pitch.value).toBe('');
  await userEvent.setup().type(pitch, '90');
  await userEvent.setup().type(orientation, '0');
  expect(store.getState().elementsById.f1.extra_json).toMatchObject({ pitch: 90, orientation360: 0 });
  await userEvent.setup().clear(pitch);
  expect(store.getState().elementsById.f1.extra_json).not.toHaveProperty('pitch');
});

// The wall that holds a fan is first in its form, as a window's and a vent's wall is.
it('a fan names its wall on the On line at the top of its form, and moves and leaves the wall there', async () => {
  const wall = (id: string, name: string, y: number) => ({ id, name, type: 'BuildingElementOpaque', zoneId: 'z1', floorId: 'ground', pitch: 90, height: 2.5,
    width: 5, base_height: 0, coordinates: [{ x: 0, y, z: 0 }, { x: 5, y, z: 0 }] });
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({
    zones: [{ id: 'z1', name: 'Zone 1', floorArea: 80, height: 2.5 }], floors: [{ id: 'ground', name: 'Ground', zIndex: 0 }], defaultsLoading: false,
    elementsById: { w1: wall('w1', 'Wall (S)', 0), w2: wall('w2', 'Wall (N)', 5),
      f1: { id: 'f1', type: 'MechanicalVentilation', name: 'Fan', vent_type: 'Intermittent MEV', parent_element: 'Wall (S)', coordinates: [{ x: 1, y: 0, z: 0 }] } },
    elementIds: ['w1', 'w2', 'f1'],
  } as never);
  const { container } = render(
    <GeometryStoreProvider store={store}><ElementCreator selection={{ type: 'global', id: 'f1' } as never} setSelection={vi.fn()} useCard={false} /></GeometryStoreProvider>,
  );
  const on = container.querySelector('[data-window-wall-link]') as HTMLElement;
  const type = screen.getByRole('combobox', { name: /^Ventilation type/ });
  expect(on.compareDocumentPosition(type) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(on).toHaveTextContent('Wall (S)');
  expect(screen.queryByText(/Parent element/)).toBeNull();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Move to another wall or roof' }));
  await user.selectOptions(on.querySelector('select')!, 'Wall (N)');
  expect((store.getState().elementsById.f1 as { parent_element?: string }).parent_element).toBe('Wall (N)');
  await user.click(screen.getByRole('button', { name: 'Detach' }));
  expect((store.getState().elementsById.f1 as { parent_element?: string | null }).parent_element).toBeNull();
});

// The Part F count row adds one more fan of the type it counts, with the fan settings of one in the model.
it('the decentralised MEV count row adds a decentralised fan like the others, with no position', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  const fan = {
    id: 'f1', type: 'MechanicalVentilation', name: 'Fan 1', parent_element: null, vent_type: 'Decentralised continuous MEV', coordinates: [{ x: 0, y: 0, z: 0 }],
    extra_json: { EnergySupply: 'mains elec', design_outdoor_air_flow_rate: 80, SFP: 0.2, mid_height_air_flow_path: 2, orientation360: 90, pitch: 90 },
  } as Element;
  store.setState({
    zones: [{ id: 'z1', name: 'Zone 1', floorArea: 80, height: 2.5 }],
    floors: [{ id: 'ground', name: 'Ground', zIndex: 0 }],
    elementsById: { f1: fan }, elementIds: ['f1'], defaultsLoading: false,
  } as never);
  const id = store.getState().addMissingElement(
    { type: 'MechanicalVentilation', path: '/InfiltrationVentilation/decentralised_cmev_count' },
    { x: 1, y: 1, z: 0 },
  )!;
  const added = store.getState().elementsById[id] as Element & { vent_type: string };
  expect(added.vent_type).toBe('Decentralised continuous MEV');
  expect(added.extra_json).toMatchObject({ EnergySupply: 'mains elec', design_outdoor_air_flow_rate: 80, SFP: 0.2 });
  for (const key of ['mid_height_air_flow_path', 'orientation360', 'pitch']) expect(added.extra_json).not.toHaveProperty(key);
});

// An unhosted vent is a global object: its own orientation and pitch store what is typed, and show none it does not hold.
it('an unhosted vent stores the orientation and pitch typed', async () => {
  const vent = { id: 'v1', type: 'Vents', name: 'Vent', mid_height_air_flow_path: 1.5, area_cm2: 30, coordinates: [{ x: 0, y: 0, z: 0 }] } as unknown as Element;
  const store = renderElement(vent, 'global');
  const orientation = inputAfterLabel(/^Orientation/);
  const pitch = inputAfterLabel(/^Pitch/);
  expect([orientation.value, pitch.value]).toEqual(['', '']);
  await userEvent.setup().type(orientation, '180');
  await userEvent.setup().type(pitch, '90');
  expect(store.getState().elementsById.v1).toMatchObject({ orientation360: 180, pitch: 90 });
});

// A fan coil states its number of units (the converter's E_FAN_COIL_UNITS): a blank one is marked
// required at the field until the live check has run. A blank radiator is one unit and is not marked.
it('a fan coil with no unit number is marked required at the field', () => {
  const fanCoil = {
    id: 'fc1', type: 'WetEmitter', name: 'Fan coil 1', zoneId: 'z1', floorId: 'ground', subcategory: 'fancoil',
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
  } as Element;
  renderElement(fanCoil);
  expect(screen.getByText('Required, no default')).toBeInTheDocument();
});

it('a radiator with no unit number is one unit, not required', () => {
  const radiator = {
    id: 'r1', type: 'WetEmitter', name: 'Radiator 1', zoneId: 'z1', floorId: 'ground', subcategory: 'radiator',
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
  } as Element;
  renderElement(radiator);
  expect(screen.queryByText('Required, no default')).toBeNull();
});

// Only underfloor heating has an area, from its outline: a change to a fan coil keeps none.
it('underfloor heating changed to a fan coil keeps no area', async () => {
  const ufh = {
    id: 'u1', type: 'WetEmitter', name: 'UFH', zoneId: 'z1', floorId: 'ground', subcategory: 'ufh', area: 2,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 2, y: 1, z: 0 }, { x: 0, y: 1, z: 0 }],
  } as unknown as Element;
  const store = renderElement(ufh);
  const subcategory = screen.getAllByRole('combobox').find((s) => [...(s as HTMLSelectElement).options].some((o) => o.value === 'fancoil'))!;
  await userEvent.setup().selectOptions(subcategory, 'fancoil');
  const stored = store.getState().elementsById.u1 as Element & { area?: number };
  expect(stored.coordinates).toHaveLength(2);
  expect(stored.area).toBeUndefined();
});
