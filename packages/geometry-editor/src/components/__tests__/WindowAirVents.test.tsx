// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { MultiSelectPanel } from '../MultiSelectPanel';
import { WindowAirVents } from '../WindowAirVents';
import { opensToOutsideAir } from '../../lib/snapUtils';
import { asOlderWriter } from '../../lib/__tests__/olderWriter';

// A window's trickle vent is a vent drawn in it: the window form adds one there, and the vent form takes its area.
const wall = { id: 'wall', name: 'Wall 1', type: 'BuildingElementOpaque', zoneId: 'z', pitch: 90, orientation360: 180, height: 2.5, width: 5, base_height: 0,
  coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }] } as unknown as Element;
const window = { id: 'win', name: 'Window 1', type: 'BuildingElementTransparent', zoneId: 'z', parent_element: 'Wall 1', pitch: 90, width: 1, height: 1.2,
  base_height: 0.9, mid_height: 1.5, coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }] } as unknown as Element;

function renderVents(extra: Element[] = []) {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const all = [wall, window, ...extra];
  store.setState({ elementsById: Object.fromEntries(all.map((e) => [e.id, e])), elementIds: all.map((e) => e.id) } as never);
  render(<GeometryStoreProvider store={store}><WindowAirVents window={window} /></GeometryStoreProvider>);
  return store;
}

it('adds an air vent in the window, at its mid height, and selects it for its area', async () => {
  const store = renderVents();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Add trickle vent' }));
  const vents = Object.values(store.getState().elementsById).filter((e) => e.type === 'Vents');
  expect(vents).toHaveLength(1);
  expect(vents[0]).toMatchObject({ parent_element: 'Window 1', mid_height_air_flow_path: 1.5, area_cm2: undefined });
  expect(vents[0]!.coordinates[0]).toMatchObject({ x: 1.5, y: 0 });
  expect(store.getState().selection).toMatchObject({ id: vents[0]!.id });
});

it('names the air vents already in the window; each selects its vent', async () => {
  const vent = { id: 'v1', name: 'Vent 1', type: 'Vents', parent_element: 'Window 1', area_cm2: 25, mid_height_air_flow_path: 1.5,
    coordinates: [{ x: 1.5, y: 0, z: 0 }] } as unknown as Element;
  const store = renderVents([vent]);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Vent 1' }));
  expect(store.getState().selection).toMatchObject({ id: 'v1' });
});

describe('several windows selected', () => {
  const windowAt = (id: string, x: number, of: object = {}) => ({ ...window, id, name: id, coordinates: [{ x, y: 0, z: 0 }, { x: x + 1, y: 0, z: 0 }], ...of }) as Element;
  const vent = { id: 'v1', name: 'Vent 1', type: 'Vents', parent_element: 'A', area_cm2: 25, mid_height_air_flow_path: 1.5, coordinates: [{ x: 0.5, y: 0, z: 0 }] } as unknown as Element;
  const upstairs = { ...wall, id: 'up', name: 'Upstairs', base_height: 2.5, coordinates: [{ x: 0, y: 0, z: 1 }, { x: 5, y: 0, z: 1 }] } as Element;
  const party = { ...wall, id: 'party', name: 'Party', type: 'BuildingElementPartyWall' } as Element;
  const open = (all: Element[], selected: string[], constructionBands = true) => {
    const schemaPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands }) } as never;
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort });
    store.getState().addZone({ name: 'Zone 1', floorArea: 20, height: 2.5, volume: 50 });
    const zoneId = store.getState().zones[0]!.id;
    store.setState({ elementsById: Object.fromEntries(all.map((e) => [e.id, { ...e, zoneId }])), elementIds: all.map((e) => e.id), selectedElementIds: selected, defaultsLoading: false } as never);
    store.getState().saveToHistory('opened');
    const panel = (ids: string[]) => (
      <GeometryEditorServicePortsProvider schemaPort={schemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}><MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} /></GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    const view = render(panel(selected));
    return { store, vents: () => Object.values(store.getState().elementsById).filter((e) => e.type === 'Vents'), show: () => view.rerender(panel(store.getState().selectedElementIds)) };
  };
  const all = [wall, upstairs, party, windowAt('A', 0), windowAt('B', 1.5),
    windowAt('C', 3, { parent_element: 'Upstairs', base_height: 3.4, mid_height: 4, coordinates: [{ x: 3, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }] }),
    windowAt('D', 4), windowAt('E', 1, { parent_element: 'Party' }), vent];

  it.each([true, false])('adds one, on a click only, to each that has none and takes one; then their area is typed once (existing home: %s)', async (existing) => {
    const user = userEvent.setup();
    // D is not selected. E is in a party wall.
    const { store, vents, show } = open(all, ['A', 'B', 'C', 'E'], existing);
    expect(screen.getByText('1 of 3 windows')).toBeInTheDocument();
    expect(vents()).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Add trickle vent to 2 windows' }));
    const added = vents().filter((e) => e.id !== 'v1');
    expect(added.map((e) => [e.parent_element, (e as { mid_height_air_flow_path?: number }).mid_height_air_flow_path])).toEqual([['B', 1.5], ['C', 4]]);
    expect(store.getState().selectedElementIds).toEqual(added.map((e) => e.id));
    show();
    const area = screen.getByRole('textbox', { name: /^Area/ });
    expect(area).toHaveValue('');
    // No area was invented: each new vent says that it is missing.
    for (const { id } of added) expect(store.getState().elementsById[id]).toMatchObject({ area_cm2: undefined });
    await user.type(area, '40{Enter}');
    expect(added.map(({ id }) => (store.getState().elementsById[id] as { area_cm2?: number }).area_cm2)).toEqual([40, 40]);
    expect(vents().find((e) => e.id === 'v1')).toMatchObject({ area_cm2: 25 });
  });

  it('takes every new vent back with one undo', async () => {
    const { store, vents } = open(all, ['A', 'B', 'C']);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add trickle vent to 2 windows' }));
    expect(vents()).toHaveLength(3);
    act(() => store.getState().undo());
    expect(vents().map((e) => e.id)).toEqual(['v1']);
  });

  it('has no button where each has one, and no row where none takes one', () => {
    open([...all, { ...vent, id: 'v2', name: 'Vent 2', parent_element: 'B' } as Element], ['A', 'B']);
    expect(screen.getByText('2 of 2 windows')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Add trickle vent/ })).toBeNull();
  });
});

it('a window opens to outside air unless its wall is a party wall or a wall to an unheated space', () => {
  const all = (type: string) => [{ ...wall, type } as Element, window];
  expect(opensToOutsideAir(window, all('BuildingElementOpaque'))).toBe(true);
  expect(opensToOutsideAir(window, all('BuildingElementPartyWall'))).toBe(false);
  expect(opensToOutsideAir(window, all('BuildingElementAdjacentUnconditionedSpace_Simple'))).toBe(false);
  expect(opensToOutsideAir({ ...window, parent_element: null } as Element, [])).toBe(true);
  // Its wall is found by name in its own zone: a wall of the same name in another zone is not its host.
  expect(opensToOutsideAir(window, [{ ...wall, type: 'BuildingElementPartyWall', zoneId: 'other' } as Element, window])).toBe(true);
  // Conservatory glazing is the conservatory's: no air vent goes in it.
  const conservatoryWall = { ...wall, extra_json: { hemie_bundle: { bundle_id: 'c1', kind: 'conservatory', role: 'wall', bundle_name: 'Conservatory 1' } } } as unknown as Element;
  expect(opensToOutsideAir(window, [conservatoryWall, window])).toBe(false);
});

// An earlier editor saved a Trickle vent Yes/No on the window, which no engine reads: the vent drawn in the window counts.
describe('a window an earlier editor marked as having a trickle vent', () => {
  const marked = { ...window, extra_json: { has_trickle_vent: true } } as unknown as Element;
  const opened = (elements: Element[]) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Zone 1', floorArea: 20, height: 2.5, volume: 50 });
    const zoneId = store.getState().zones[0]!.id;
    store.setState({ elementsById: Object.fromEntries(elements.map((e) => [e.id, { ...e, ...(e.type === 'Vents' ? {} : { zoneId }) }])), elementIds: elements.map((e) => e.id) } as never);
    const csv = asOlderWriter(store.getState().generateCSV());
    expect(csv).toContain('has_trickle_vent');
    const out = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = out.getState().loadFromCSV(csv);
    return { win: Object.values(out.getState().elementsById).find((e) => e.name === 'Window 1')!, notices: notices.join('\n') };
  };

  it('with no vent in it: the mark is cleared, and the notice says to add the vent with its area', () => {
    const { win, notices } = opened([wall, marked]);
    expect(win.extra_json).not.toHaveProperty('has_trickle_vent');
    expect(notices).toContain('Window 1 was marked as having a trickle vent. Add a trickle vent to Window 1, with its area.');
  });

  it('with several windows and no vents: one notice line names them all', () => {
    const second = { ...marked, id: 'win2', name: 'Window 2', coordinates: [{ x: 3, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] } as unknown as Element;
    const { notices } = opened([wall, marked, second]);
    expect(notices).toContain('Window 1 and Window 2 were marked as having a trickle vent. Add a trickle vent to each, with its area.');
    expect(notices.match(/trickle/g)).toHaveLength(2);
  });

  it('with a vent in it: the mark is cleared with no notice, as the vent gives the same model', () => {
    const vent = { id: 'v1', name: 'Vent 1', type: 'Vents', parent_element: 'Window 1', area_cm2: 25, mid_height_air_flow_path: 1.5,
      coordinates: [{ x: 1.5, y: 0, z: 0 }] } as unknown as Element;
    const { win, notices } = opened([wall, marked, vent]);
    expect(win.extra_json).not.toHaveProperty('has_trickle_vent');
    expect(notices).not.toMatch(/trickle/);
  });
});
