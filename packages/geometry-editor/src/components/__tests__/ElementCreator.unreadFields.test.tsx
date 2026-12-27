// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { ElementCreator } from '../ElementCreator';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

beforeAll(async () => {
  configure({ asyncUtilTimeout: 10_000 });
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
  await import('../AdvancedFieldsEditor');
});
afterAll(() => resetGeometrySchemaAssetsForTests());
afterEach(() => cleanup());

// Form rows an existing building's conversion never reads are not shown; their stored values stay.
async function renderForm(element: Element, constructionBands: boolean, extra: Element[] = [], modelProfile: 'core' | 'fhs' | 'epc' = 'epc') {
  // As HEM:EPC's rules give an existing building (`editorTargetRules`): the vent's own height and facing are unread,
  // and so is a floor's wall-floor junction psi.
  const hiddenFields: Record<string, string[]> = constructionBands ? { Vents: ['mid_height_air_flow_path', 'orientation360', 'pitch'], BuildingElementGround: ['total_area', 'perimeter', 'psi_wall_floor_junc'] } : {};
  const derivedFields: Record<string, string[]> = constructionBands ? { Vents: ['mid_height_air_flow_path', 'orientation360', 'pitch'], BuildingElementGround: ['total_area', 'perimeter'] } : {};
  const port = { ...canonicalGeometrySchemaPort, targetRules: () => ({ hemDatabaseProducts: constructionBands, constructionBands, hiddenFields, derivedFields, modelProfile, targetLabel: 'HEM:EPC 0.13.2' }) };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  const all = [element, ...extra];
  store.setState({ elementsById: Object.fromEntries(all.map((e) => [e.id, e])), elementIds: all.map((e) => e.id), defaultsLoading: false } as never);
  store.getState().setComplianceSettings({ IsExistingBuilding: constructionBands });
  render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: element.type === 'OnSiteGeneration' ? 'global' : 'element', id: element.id } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return store;
}
const labels = () => [...document.querySelectorAll('.element-label')].map((label) => label.textContent ?? '');
async function openMore() {
  await screen.findByText('More');
  const summary = [...document.querySelectorAll('summary')].find((node) => node.textContent?.includes('More')) as HTMLElement;
  fireEvent.click(summary);
}
const has = (pattern: RegExp) => labels().some((label) => pattern.test(label));

const vent = {
  id: 'v', type: 'Vents', name: 'Vent 1', zoneId: 'z', mid_height_air_flow_path: 1.5, area_cm2: 50, pitch: 90, orientation360: 180,
  coordinates: [{ x: 0, y: 0, z: 1 }], extra_json: {},
} as unknown as Element;

describe('Vents form', () => {
  it('shows the pitch on a new build', async () => {
    await renderForm(vent, false);
    expect(has(/Pitch/)).toBe(true);
    expect(has(/Orientation/)).toBe(true);
  });

  it('leaves the fields the target hides out of an existing building, which places a vent by its host and area, and keeps their values', async () => {
    const store = await renderForm(vent, true);
    expect(has(/Pitch/)).toBe(false);
    expect(has(/Orientation/)).toBe(false);
    expect(has(/Mid height/)).toBe(false);
    expect(has(/Area/)).toBe(true);
    expect(store.getState().elementsById.v).toMatchObject({ pitch: 90, orientation360: 180, mid_height_air_flow_path: 1.5 });
    // They follow the drawing: the kept-values line does not list them.
    expect(document.querySelector('[data-kept-values]')).toBeNull();
  });
});

describe('Kept values on the element panel', () => {
  const floor = {
    id: 'g', type: 'BuildingElementGround', name: 'Floor', zoneId: 'z', floor_type: 'Slab_no_edge_insulation', perimeter: 28, total_area: 48,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }, { x: 8, y: 6, z: 0 }, { x: 0, y: 6, z: 0 }], extra_json: { psi_wall_floor_junc: 0.16, u_value: 0.2 },
  } as unknown as Element;

  it('lists a stated value the target does not read after the fields, and clears it', async () => {
    const store = await renderForm(floor, true);
    const line = await waitFor(() => document.querySelector<HTMLElement>('[data-kept-values]')!);
    expect(line).toHaveTextContent('Not used by HEM:EPC 0.13.2 (existing building): wall-floor junction psi 0.16 W/m·K. The model keeps it for other HEM versions. Clear it');
    fireEvent.click(screen.getByRole('button', { name: 'Clear it' }));
    expect(store.getState().elementsById.g!.extra_json).toEqual({ u_value: 0.2 });
    await waitFor(() => expect(document.querySelector('[data-kept-values]')).toBeNull());
  });

  it('shows no line where the target reads every stated value', async () => {
    await renderForm(floor, false);
    expect(document.querySelector('[data-kept-values]')).toBeNull();
  });
});

const windowEl = { id: 'w', type: 'BuildingElementTransparent', name: 'Window 1', zoneId: 'z', extra_json: {}, coordinates: [{ x: 0, y: 0, z: 1 }, { x: 2, y: 0, z: 1 }] } as unknown as Element;
const obstacle = { id: 's', type: 'WindowShading', name: 'Shade 1', zoneId: 'z', parent_element: 'Window 1', shading_type: 'object', coordinates: [{ x: 1, y: 0, z: 1 }], height: 2, distance: 3, transparency: 0.5, extra_json: {} } as unknown as Element;
const overhang = { ...obstacle, shading_type: 'overhang', depth: 0.4 } as unknown as Element;

describe('Window shading form', () => {
  it('asks a new build for an obstacle\'s height, distance and transparency', async () => {
    await renderForm(obstacle, false, [windowEl]);
    expect(has(/Height/)).toBe(true);
    expect(has(/Distance/)).toBe(true);
    expect(has(/Transparency/)).toBe(true);
  });

  it('asks an existing building for the kind alone, which the conversion reads, and keeps the values', async () => {
    const store = await renderForm(obstacle, true, [windowEl]);
    expect(has(/Height/)).toBe(false);
    expect(has(/Distance/)).toBe(false);
    expect(has(/Transparency/)).toBe(false);
    expect(store.getState().elementsById.s).toMatchObject({ height: 2, distance: 3, transparency: 0.5 });
  });

  it('still asks an existing building for an overhang\'s depth and distance', async () => {
    await renderForm(overhang, true, [windowEl]);
    expect(has(/Depth/)).toBe(true);
    expect(has(/Distance/)).toBe(true);
  });
});

const pv = {
  id: 'pv', type: 'OnSiteGeneration', name: 'PV South', pitch: 35, orientation360: 180, width: 4, height: 2,
  coordinates: [{ x: 0, y: 0, z: 5 }, { x: 4, y: 0, z: 5 }, { x: 4, y: 2, z: 5 }, { x: 0, y: 2, z: 5 }],
  extra_json: {},
} as unknown as Element;

describe('Existing-building PV size', () => {
  it('shows the width and height under More while no panel count is typed', async () => {
    await renderForm(pv, true);
    await openMore();
    await waitFor(() => expect(has(/Width/)).toBe(true));
    expect(has(/Height/)).toBe(true);
  });

  it('leaves them out once a panel count is typed, which the conversion takes in their place, and keeps their values', async () => {
    const store = await renderForm({ ...pv, extra_json: { panel_count: 10 } } as unknown as Element, true);
    await openMore();
    await waitFor(() => expect(has(/Base height/i)).toBe(true));
    expect(has(/Width/)).toBe(false);
    expect(has(/Height/)).toBe(false);
    expect(store.getState().elementsById.pv).toMatchObject({ width: 4, height: 2 });
  });

  it('keeps them on a new build whatever the panel count', async () => {
    await renderForm({ ...pv, extra_json: { panel_count: 10 } } as unknown as Element, false);
    expect(has(/Width/)).toBe(true);
  });
});

const lighting = { id: 'l', type: 'Lighting', name: 'Lights', zoneId: 'z', count: 4, efficacy: 185, power: 10, extra_json: { _lighting_entry_mode: 'guided', _lighting_grade: 'B', _lighting_lamp_type: 'LED' } } as unknown as Element;

describe('Guided lighting', () => {
  it('shows no efficacy or power readout, which the grade and lamp type labels already give', async () => {
    await renderForm(lighting, false);
    expect(has(/Efficiency grade/)).toBe(true);
    expect(has(/Lamp type/)).toBe(true);
    expect(has(/Efficacy/)).toBe(false);
    expect(has(/Power/)).toBe(false);
    expect(screen.queryByText('from the grade')).toBeNull();
  });
});

const fan = { id: 'f', type: 'MechanicalVentilation', name: 'Fan 1', zoneId: 'z', vent_type: 'Intermittent MEV', extra_json: {} } as unknown as Element;

describe('Mechanical ventilation fan parent', () => {
  it.each([['a new build', false], ['an existing building', true]])('on %s the On line says that the fan has no wall, and offers one', async (_, existing) => {
    await renderForm(fan, existing);
    const on = document.querySelector('[data-window-wall-link]')!;
    expect(on.textContent).toContain('No wall');
    expect(on.querySelector('select')).toHaveDisplayValue('Put on a wall or roof');
  });
});

describe('Pipework form', () => {
  const pipe = (pipework_type: string) => ({ id: 'p', type: 'WaterPipework', name: 'Pipe', pipework_type, location: 'internal', length: 4,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }], extra_json: {} }) as unknown as Element;
  const choices = async () => {
    fireEvent.click(document.getElementById(document.querySelector('label[for$="pipework_type"]')!.getAttribute('for')!)!);
    return (await screen.findAllByRole('option')).map((option) => option.textContent);
  };

  // The HEM:FHS wrapper writes its own distribution pipes over the model's (`create_hot_water_distribution`).
  it.each([['fhs', 'primary', false], ['epc', 'primary', false], ['core', 'primary', true], ['fhs', 'distribution', true]] as const)(
    'on %s with a %s pipe, Distribution is a choice: %s', async (profile, type, offered) => {
      await renderForm(pipe(type), false, [], profile);
      expect((await choices()).includes('Distribution')).toBe(offered);
    });
});
