// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, screen } from '@testing-library/react';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { ElementCreator } from '../ElementCreator';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

const line = (x1: number, y1: number, x2: number, y2: number) => [{ x: x1, y: y1, z: 0 }, { x: x2, y: y2, z: 0 }];
const point = [{ x: 1, y: 1, z: 0 }];
const square = (z = 0) => [{ x: 0, y: 0, z }, { x: 4, y: 0, z }, { x: 4, y: 4, z }, { x: 0, y: 4, z }];
const wall = (name: string, fields: Record<string, unknown> = {}) =>
  ({ type: 'BuildingElementOpaque', name, coordinates: line(0, 0, 4, 0), height: 2.5, pitch: 90, ...fields });

/** How a case opens: an existing building (its own target rules), what the user does once it shows, and the text that proves the case reached its branch. */
type Setup = { existing?: boolean; then?: () => void; shows?: string };

function open(elements: readonly Record<string, unknown>[], name: string | null, setup: Setup = {}) {
  const port = setup.existing
    ? { ...canonicalGeometrySchemaPort, targetRules: () => ({ hemDatabaseProducts: true, constructionBands: true }) }
    : canonicalGeometrySchemaPort;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 2.5, volume: 40 });
  if (setup.existing) store.getState().setComplianceSettings({ IsExistingBuilding: true });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements(elements.map((element) => ({ zoneId, ...element })) as never);
  const idOf = (wanted: string) => store.getState().elementIds.find((candidate) => store.getState().elementsById[candidate]?.name === wanted)!;
  // A panel on a roof follows it: the roof is its host.
  for (const id of store.getState().elementIds) {
    const host = (store.getState().elementsById[id] as { _host?: string })._host;
    if (host) store.getState().updateElement(id, { _pvHostRoofId: idOf(host) } as never);
  }
  // No name: the zone.
  const selection = name === null ? { type: 'zone', id: zoneId } : { type: 'element', id: idOf(name) };
  const view = render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={selection as never} setSelection={vi.fn()}
          useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  setup.then?.();
  return view;
}

/** A node as a failure names it: its tag, id and the text of the row it sits in. */
const describeNode = (node: Element) =>
  `<${node.tagName.toLowerCase()} id="${node.id}"> in "${(node.closest('.element-input')?.previousElementSibling?.textContent ?? '').trim()}"`;

/** The elements a `<label for>` can name (HTML "labelable elements"). */
const LABELABLE = new Set(['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'OUTPUT', 'METER', 'PROGRESS']);

/**
 * Field labels with no help text yet. This list only shrinks: remove an entry when its help text is written, never add
 * one. A new field with no help fails, and so does a listed field that has gained help.
 */
const FIELDS_WITHOUT_HELP: string[] = [];

const roof = { type: 'BuildingElementOpaque', name: 'Roof', coordinates: square(1), pitch: 35, orientation360: 180 };

/**
 * Every element form: each input, list, text box, value and group has a name a screen reader reads (WCAG 4.1.2), each
 * field label names a control that can take a label, and each `aria-labelledby` names a node that is there. The field
 * label (`renderFieldLabel`) is a `<label>` tied to its control, so a form that leaves a control without one fails here.
 */
describe('every field in an element form has a name', () => {
  const cases: Array<[string, Record<string, unknown>[], (string | null)?, Setup?]> = [
    ['Zone', [], null],
    ['Floor', [{ type: 'BuildingElementGround', name: 'Floor', coordinates: square(), total_area: 16, perimeter: 16 }]],
    ['Internal floor', [
      { type: 'BuildingElementGround', name: 'Ground', coordinates: square(), total_area: 16, perimeter: 16 },
      { type: 'BuildingElementAdjacentConditionedSpace', name: 'Internal floor', coordinates: square(1), pitch: 0 },
    ], undefined, { shows: 'Internal floor. Counts as treated floor area.' }],
    ['Wall', [wall('Wall')]],
    ['Wall with shape rows', [wall('Wall with shape rows')], undefined, {
      then: () => fireEvent.click(screen.getByRole('button', { name: /^Shape: / })), shows: 'Top (m above base)',
    }],
    ['Wall with a face', [wall('Wall with a face', { extra_json: { geometry_face: {
      kind: 'profiled-line-face', top_mode: 'custom', top_profile: [{ t: 0, h: 2 }, { t: 0.5, h: 3 }, { t: 1, h: 2 }],
      bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } } })], undefined, {
      then: () => fireEvent.click(screen.getByRole('button', { name: /^Shape: / })), shows: 'Top (m above base)',
    }],
    ['Roof', [wall('Roof', { pitch: 30 })]],
    ['Door', [wall('Host'), { type: 'BuildingElementOpaque', name: 'Door', coordinates: line(1, 0, 2, 0), height: 2, pitch: 90, is_external_door: true, parent_element: 'Host' }]],
    ['Window', [wall('Host'), { type: 'BuildingElementTransparent', name: 'Window', coordinates: line(1, 0, 2, 0), pitch: 90 }]],
    ['Party', [{ type: 'BuildingElementPartyWall', name: 'Party', coordinates: line(0, 0, 4, 0), pitch: 90 }]],
    ['Adjacent', [{ type: 'BuildingElementAdjacentConditionedSpace', name: 'Adjacent', coordinates: line(0, 0, 4, 0), pitch: 90 }]],
    ['Unheated', [{ type: 'BuildingElementAdjacentUnconditionedSpace_Simple', name: 'Unheated', coordinates: line(0, 0, 4, 0), pitch: 90 }]],
    ['Shade', [{ type: 'ContextShading', name: 'Shade', coordinates: line(0, -5, 4, -5), start_angle: 0, end_angle: 90, distance: 5 }]],
    ['Window shade', [wall('Host'), { type: 'BuildingElementTransparent', name: 'Window', coordinates: line(1, 0, 2, 0), pitch: 90 },
      { type: 'WindowShading', name: 'Window shade', coordinates: point, parent_element: 'Window', shading_type: 'overhang' }]],
    ['Bridge', [{ type: 'ThermalBridgeLinear', name: 'Bridge', coordinates: line(0, 0, 4, 0), length: 4 }]],
    ['Point', [{ type: 'ThermalBridgePoint', name: 'Point', coordinates: point }]],
    ['Light', [{ type: 'Lighting', name: 'Light', coordinates: point, count: 1 }]],
    ['Duct', [{ type: 'MechanicalVentilationDuctwork', name: 'Duct', coordinates: line(0, 0, 2, 0) }]],
    ['Terminal', [{ type: 'MechanicalVentilationTerminal', name: 'Terminal', coordinates: point }]],
    ['Fan', [{ type: 'MechanicalVentilation', name: 'Fan', coordinates: point, vent_type: 'Decentralised continuous MEV' }]],
    ['Vent', [{ type: 'Vents', name: 'Vent', coordinates: point, mid_height_air_flow_path: 1.5, area_cm2: 30 }]],
    ['Pipe', [{ type: 'WaterPipework', name: 'Pipe', coordinates: line(0, 0, 2, 0) }]],
    ['Radiator', [{ type: 'WetEmitter', name: 'Radiator', coordinates: point, subcategory: 'radiator' }]],
    ['Underfloor', [{ type: 'WetEmitter', name: 'Underfloor', coordinates: point, subcategory: 'ufh', area: 4 }]],
    ['Shower', [{ type: 'HotWaterDemand', name: 'Shower', coordinates: point }]],
    ['Oven', [{ type: 'Appliance', name: 'Oven', coordinates: point, appliancekey: 'Oven' }]],
    ['PV', [{ type: 'OnSiteGeneration', name: 'PV', coordinates: square() }]],
    ['PV on a roof, existing building', [roof, { type: 'OnSiteGeneration', name: 'PV on a roof, existing building',
      coordinates: square(1), pitch: 35, orientation360: 180, _host: 'Roof', extra_json: {} }], undefined, { existing: true, shows: 'from Roof' }],
    ['Battery', [{ type: 'ElectricBattery', name: 'Battery', coordinates: point }]],
    ['System', [{ type: 'System', name: 'System', coordinates: point }]],
  ];

  const missingHelp = new Set<string>();
  afterAll(() => {
    expect([...missingHelp].sort()).toEqual(FIELDS_WITHOUT_HELP);
  });

  it.each(cases)('%s', (name, elements, selected = name, setup) => {
    const { container } = open(elements, selected, setup);
    if (setup?.shows) expect(container.textContent).toContain(setup.shows);
    const controls = [...container.querySelectorAll<HTMLElement>('input:not([type="hidden"]), select, textarea')];
    expect(controls.length, 'the form shows its fields').toBeGreaterThan(0);
    for (const control of controls) expect.soft(control, describeNode(control)).toHaveAccessibleName();
    // A group, and a value shown as text in a field's place, have a name too.
    for (const node of container.querySelectorAll<HTMLElement>('[role="group"], .element-input output')) {
      expect.soft(node, describeNode(node)).toHaveAccessibleName();
    }
    // A label names a control that is there and can take a label.
    for (const label of container.querySelectorAll('label[for]')) {
      const target = document.getElementById(label.getAttribute('for')!);
      expect.soft(target?.tagName, `label "${label.textContent}" names a control`).toSatisfy((tag: string | undefined) => !!tag && LABELABLE.has(tag));
    }
    // Each id a node is named by is there.
    for (const node of container.querySelectorAll('[aria-labelledby]')) {
      for (const id of node.getAttribute('aria-labelledby')!.split(/\s+/).filter(Boolean)) {
        expect.soft(document.getElementById(id), `${describeNode(node)} is named by #${id}`).not.toBeNull();
      }
    }
    // Help: each field label's words open its help (helpRegistry.ts), except the fields that have no help text yet.
    for (const label of container.querySelectorAll('.element-label')) {
      // The label's own words, without a source link beside them ("from Roof").
      const words = ((label.querySelector('label, span[id]') ?? label).firstChild?.textContent ?? '').trim();
      if (words && !label.querySelector('.help-trigger')) missingHelp.add(words);
    }
    // The element editor's title opens the panel's help.
    if (selected !== null) expect(screen.getByRole('heading', { name: 'Edit' }).querySelector('.help-trigger')).not.toBeNull();
    // Ids are unique in the form, so each label names one control.
    const ids = [...container.querySelectorAll('[id]')].map((node) => node.id);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });
});
