// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, it } from 'vitest';
import epcSchema from '../../../../../../data/schemas/hem_epc_orchestrator_input.schema.json';
import { canonicalGeometrySchemaPort } from '../../../lib/geometrySchemaPort';
import { __setSchemaObjectForTests } from '../../../lib/schemaCache';
import type { GeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../../types';
import { validateElementCore } from '../validateElement';

afterEach(() => __setSchemaObjectForTests(null as never));

// An existing building's conversion never reads some inputs the form no longer shows: no check asks for them.
function fieldsAskedFor(element: Partial<Element>, constructionBands: boolean): string[] {
  __setSchemaObjectForTests(epcSchema as never);
  // As HEM:EPC's rules give an existing building (`editorTargetRules`): a vent's own height and facing are unread.
  const hiddenFields: Record<string, string[]> = constructionBands ? { Vents: ['mid_height_air_flow_path', 'orientation360', 'pitch'] } : {};
  const port: GeometrySchemaPort = { ...canonicalGeometrySchemaPort, targetSchemaMode: () => 'core', targetRules: () => ({ constructionBands, hiddenFields }) };
  const el = { id: 'x', name: 'x', zoneId: 'z', ...element } as Element;
  return validateElementCore(el, { schemaPort: port, elementsById: { x: el } }).issues.map((issue) => issue.fieldKey ?? '');
}

const obstacle = { type: 'WindowShading', parent_element: 'Window 1', shading_type: 'object', extra_json: {} } as Partial<Element>;
const overhang = { type: 'WindowShading', parent_element: 'Window 1', shading_type: 'overhang', extra_json: {} } as Partial<Element>;

it('asks a new build for an obstacle\'s distance, height and transparency', () => {
  expect(fieldsAskedFor(obstacle, false)).toEqual(expect.arrayContaining(['distance', 'height', 'transparency']));
});

it('does not ask an existing building for an obstacle\'s distance, height or transparency, which its conversion does not read', () => {
  const fields = fieldsAskedFor(obstacle, true);
  for (const field of ['distance', 'height', 'transparency']) expect(fields).not.toContain(field);
});

it('still asks an existing building for an overhang\'s depth and distance', () => {
  expect(fieldsAskedFor(overhang, true)).toEqual(expect.arrayContaining(['distance', 'depth']));
});

const vent = { type: 'Vents', mid_height_air_flow_path: 1.5, area_cm2: 50, orientation360: 180, coordinates: [{ x: 0, y: 0, z: 1 }], extra_json: {} } as Partial<Element>;

it('asks a new build for a vent\'s pitch', () => {
  expect(fieldsAskedFor(vent, false)).toContain('pitch');
});

it('does not ask an existing building for a vent\'s pitch or mid height, which its conversion does not read', () => {
  const fields = fieldsAskedFor({ ...vent, mid_height_air_flow_path: undefined } as Partial<Element>, true);
  expect(fields).not.toContain('pitch');
  expect(fields).not.toContain('mid_height_air_flow_path');
  expect(fieldsAskedFor({ ...vent, mid_height_air_flow_path: undefined } as Partial<Element>, false)).toContain('mid_height_air_flow_path');
});

it('names a wrong heat capacity on a window only in a party wall, where its field shows and the run reads it', () => {
  __setSchemaObjectForTests(epcSchema as never);
  const port: GeometrySchemaPort = { ...canonicalGeometrySchemaPort, targetSchemaMode: () => 'core', targetRules: () => ({ constructionBands: true }) };
  const asked = (wall: string) => {
    const host = { id: 'h', name: 'Wall', zoneId: 'z', type: wall, coordinates: [], extra_json: {} } as unknown as Element;
    const window = { id: 'w', name: 'Window', zoneId: 'z', type: 'BuildingElementTransparent', parent_element: 'Wall', coordinates: [], extra_json: { areal_heat_capacity: 'heavy' } } as unknown as Element;
    return validateElementCore(window, { schemaPort: port, elementsById: { h: host, w: window } }).issues.some((issue) => issue.fieldKey === 'areal_heat_capacity');
  };
  expect(asked('BuildingElementPartyWall')).toBe(true);
  expect(asked('BuildingElementOpaque')).toBe(false);
});

const guidedLight = (grade: string, efficacy?: number) => ({
  type: 'Lighting', count: 4, power: 10, ...(efficacy === undefined ? {} : { efficacy }),
  extra_json: { _lighting_entry_mode: 'guided', _lighting_grade: grade, _lighting_lamp_type: 'LED' },
}) as Partial<Element>;

function lightingMessages(element: Partial<Element>): string[] {
  const port: GeometrySchemaPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({}) };
  const el = { id: 'x', name: 'x', zoneId: 'z', ...element } as Element;
  return validateElementCore(el, { schemaPort: port, elementsById: { x: el } }).issues.map((issue) => issue.message.replace(/^x \(Lighting\): /, ''));
}

it('names the grade, not the hidden efficacy, for a guided light with grade G or no grade', () => {
  expect(lightingMessages(guidedLight('G', 0))).toContain('Choose an efficiency grade above G.');
  expect(lightingMessages(guidedLight('unknown'))).toContain('Choose an efficiency grade.');
  expect(lightingMessages(guidedLight('G', 0)).join()).not.toMatch(/Efficacy/);
});

it('still names the efficacy for a detailed light', () => {
  expect(lightingMessages({ type: 'Lighting', count: 4, power: 10, extra_json: {} } as Partial<Element>)).toContain('Enter the efficacy.');
});
