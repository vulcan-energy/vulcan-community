// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { fieldRowNode } from '../../lib/fieldKey';
import { bulkFieldIssues } from '../../lib/elementIssues';
import { fitted, moveEastWall } from '../../lib/__tests__/fittedRoofFixtures';
import { getHemieBundle } from '../../lib/hemieBundles';
import { MultiSelectPanel } from '../MultiSelectPanel';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

const square = (x: number) => [{ x, y: 0, z: 0 }, { x: x + 4, y: 0, z: 0 }, { x: x + 4, y: 4, z: 0 }, { x, y: 4, z: 0 }];
const floor = (name: string, x: number) => ({ type: 'BuildingElementGround', name, coordinates: square(x), total_area: 16, perimeter: 16 });

it('shows each problem of the selected elements once under its row, with how many have it, and counts them beside the title', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addZone({ name: 'Zone 1', floorArea: 48, height: 2.5, volume: 120 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([floor('F1', 0), floor('F2', 5), { ...floor('F3', 10), floor_type: 'Slab_no_edge_insulation' }].map((element) => ({ zoneId, ...element })) as never);
  // The live target check, as the converter reports a missing field on each floor that lacks it.
  const required = (name: string, field: string) => ({
    code: 'E026', path: `/Zone/Zone 1/BuildingElement/${name}`, keyword: 'required', message: `"${field}" is a required property`, source: 'schema',
  });
  act(() => store.setState({ targetValidation: { hemVersion: 'v', items: [
    ...['F1', 'F2', 'F3'].map((name) => required(name, 'thickness_walls')),
  ] } } as never));
  const { container } = render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel selectedElementIds={store.getState().elementIds} onDelete={() => {}} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const under = (fieldKey: string) => [...fieldRowNode(container, fieldKey)!.querySelectorAll('.field-issue-message')].map((node) => node.textContent);
  expect(under('thickness_walls')).toEqual([expect.stringMatching(/^Error: All 3: /)]);
  // The editor's own check: two floors have no floor type.
  expect(under('floor_type')).toEqual(['Error: 2 of 3: Choose the floor type.']);
  expect(screen.getByRole('button', { name: '2 errors to fix. Go to the next error.' })).toBeInTheDocument();
});

it('groups a message that names its element: it names the element only when one has it', () => {
  const fit = (name: string) => ({ name, issues: [{ message: `Move or resize '${name}' to fit on 'Main Roof'.`, fieldKey: 'coordinates', variant: 'error' as const }] });
  expect(bulkFieldIssues([fit('Rooflight 1'), fit('Rooflight 2'), { name: 'Rooflight 3', issues: [] }]).map((issue) => issue.message))
    .toEqual(["2 of 3: Move or resize it to fit on 'Main Roof'."]);
  expect(bulkFieldIssues([fit('Rooflight 1'), { name: 'Rooflight 2', issues: [] }]).map((issue) => issue.message))
    .toEqual(["1 of 2: Move or resize 'Rooflight 1' to fit on 'Main Roof'."]);
  // Only its own name, quoted or leading, reads "it": another name that holds it stays.
  const roof = (name: string) => ({ name, issues: [{ message: `Move or resize '${name}' to fit on 'Main Roof'.`, fieldKey: 'coordinates', variant: 'error' as const }] });
  expect(bulkFieldIssues([roof('Roof'), roof('Roof')]).map((issue) => issue.message)).toEqual(["All 2: Move or resize it to fit on 'Main Roof'."]);
});

it('offers Rest on walls once for the selected roofs above their walls, and puts them all down in one undo step', () => {
  // A two-storey house, 8 × 5, and a garage 3 × 3 against its east wall, its walls 2.3 m; its roof, in two planes, a storey copy left 0.25 m up.
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addZone({ name: 'Zone 1', floorArea: 80, height: 5.5, volume: 200 });
  const zoneId = store.getState().zones[0]!.id;
  const wall = (name: string, a: [number, number], b: [number, number], level: number, height: number) => ({ name, type: 'BuildingElementOpaque',
    parent_element: null, pitch: 90, orientation360: 0, coordinates: [{ x: a[0], y: a[1], z: level }, { x: b[0], y: b[1], z: level }],
    width: Math.hypot(b[0] - a[0], b[1] - a[1]), height, area: 1, base_height: 2.75 * level });
  const house = (level: number) => [wall(`Front ${level}`, [0, 0], [8, 0], level, 2.75), wall(`East ${level}`, [8, 0], [8, 5], level, 2.75),
    wall(`Rear ${level}`, [8, 5], [0, 5], level, 2.75), wall(`West ${level}`, [0, 5], [0, 0], level, 2.75)];
  const plane = (name: string, xs: [number, number]) => ({ name, type: 'BuildingElementOpaque', parent_element: null, pitch: 0, orientation360: 0,
    base_height: 2.55, coordinates: [[xs[0], 0], [xs[1], 0], [xs[1], 3], [xs[0], 3]].map(([x, y]) => ({ x, y, z: 1 })), width: 3, height: 3, area: 4.5 });
  store.getState().addElements([...house(0), ...house(1), wall('Garage S', [8, 0], [11, 0], 0, 2.3), wall('Garage E', [11, 0], [11, 3], 0, 2.3),
    wall('Garage N', [11, 3], [8, 3], 0, 2.3), plane('Roof A', [8, 9.5]), plane('Roof B', [9.5, 11])].map((element) => ({ zoneId, ...element })) as never);
  act(() => store.getState().saveToHistory('fixture baseline'));
  const roofs = store.getState().elementIds.filter((id) => store.getState().elementsById[id]!.name.startsWith('Roof'));
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel selectedElementIds={roofs} onDelete={() => {}} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  expect(screen.getByText('All 2: It sits 0.25 m above its walls. Lower the roof onto its walls.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Rest on walls' }));
  const bases = () => roofs.map((id) => (store.getState().elementsById[id] as { base_height?: number }).base_height);
  expect(bases()).toEqual([2.3, 2.3]);
  act(() => store.getState().undo());
  expect(bases()).toEqual([2.55, 2.55]);
});

it('offers the single editor\'s Refit on a fitted roof its walls have left, in one undo step', () => {
  const schemaPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) };
  const store = fitted({ defaultDefaultsPath: null, schemaPort });
  const roofIds = () => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof').map((e) => e.id);
  const eastmost = () => Math.max(...roofIds().flatMap((id) => store.getState().elementsById[id]!.coordinates.map((p) => p.x)));
  act(() => moveEastWall(store));
  act(() => store.getState().saveToHistory('moved'));
  const before = eastmost();
  render(
    <GeometryEditorServicePortsProvider schemaPort={schemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel selectedElementIds={roofIds()} onDelete={() => {}} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'Refit' })); });
  expect(eastmost()).toBeCloseTo(9, 3);
  act(() => store.getState().undo());
  expect(eastmost()).toBeCloseTo(before, 3);
});

it('shows a U-value problem under "Thermal values from" while the walls\' methods differ and the U-value row is hidden', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 2.5, volume: 40 });
  const zoneId = store.getState().zones[0]!.id;
  const wall = (name: string, x: number, extra: object) => ({ type: 'BuildingElementOpaque', name, pitch: 90, height: 2.5, base_height: 0,
    coordinates: [{ x, y: 0, z: 0 }, { x: x + 2, y: 0, z: 0 }], extra_json: extra });
  const assembly = { schemaVersion: 1, assemblyId: 'a', appliedAt: 't', thermalResistanceConstruction_m2K_W: 4 };
  store.getState().addElements([wall('W1', 0, { u_value: 0.3 }), wall('W2', 3, { vulcan_assembly_v1: assembly })].map((element) => ({ zoneId, ...element })) as never);
  act(() => store.setState({ targetValidation: { hemVersion: 'v', items: [{
    code: 'E026', path: '/Zone/Zone 1/BuildingElement/W1', keyword: 'required', message: '"u_value" is a required property', source: 'schema',
  }] } } as never));
  const { container } = render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel selectedElementIds={store.getState().elementIds} onDelete={() => {}} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  expect([...fieldRowNode(container, '_vulcan_ui_thermal_method')!.querySelectorAll('.field-issue-message')].map((node) => node.textContent))
    .toEqual([expect.stringMatching(/^Error: 1 of 2: /)]);
});
