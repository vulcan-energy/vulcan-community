// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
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
