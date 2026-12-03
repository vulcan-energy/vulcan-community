// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it } from 'vitest';
import type { FabricPreset } from '../../../lib/fabricPreset';
import { registerFakeFabricPresets } from '../../../lib/__tests__/fakeFabricPresets';
import epcSchema from '../../../../../../data/schemas/hem_epc_orchestrator_input.schema.json';
import { canonicalGeometrySchemaPort } from '../../../lib/geometrySchemaPort';
import { __setSchemaObjectForTests } from '../../../lib/schemaCache';
import type { GeometrySchemaPort, TargetRules } from '../../../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../../types';
import { validateElementCore } from '../validateElement';

afterEach(() => __setSchemaObjectForTests(null as never));

// The HEM:EPC schema requires inputs the converter builds from others; no panel asks for them.
function fieldsAskedFor(element: Partial<Element>, rules: Partial<TargetRules> = {}): string[] {
  __setSchemaObjectForTests(epcSchema as never);
  const port: GeometrySchemaPort = { ...canonicalGeometrySchemaPort, targetSchemaMode: () => 'core', targetRules: () => rules };
  const el = { id: 'x', name: 'x', zoneId: 'z', ...element } as Element;
  return validateElementCore(el, { schemaPort: port, elementsById: { x: el } }).issues.map((issue) => issue.fieldKey ?? '');
}

it('asks a window for no shading or part list: drawn shading, categories and its openings give them', () => {
  const fields = fieldsAskedFor({
    type: 'BuildingElementTransparent', width: 1, height: 1, base_height: 1, pitch: 90, orientation360: 0, frame_area_fraction: 0.1,
    free_area_height: 0.9, mid_height: 1.5, max_window_open_area: 0.8, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
    extra_json: { g_value: 0.7, u_value: 1.2, security_risk: false },
  } as Partial<Element>);
  expect(fields).not.toContain('shading');
  expect(fields).not.toContain('window_part_list');
});

it('asks a hot water outlet for none of the outlet sections', () => {
  expect(fieldsAskedFor({ type: 'HotWaterDemand', subcategory: 'OtherWaterUseDetails', flowrate: 6 } as Partial<Element>)).toEqual([]);
});

it('asks a light for its count, power and efficacy, not the bulbs list they make', () => {
  expect(fieldsAskedFor({ type: 'Lighting', efficacy: 80, count: 1, power: 10 } as Partial<Element>)).not.toContain('bulbs');
});

describe('a window that follows its preset', () => {
  registerFakeFabricPresets();
  it('is checked with the values its preset gives it, as it runs: no free area height or g-value is asked for', () => {
    __setSchemaObjectForTests(epcSchema as never);
    const port: GeometrySchemaPort = { ...canonicalGeometrySchemaPort, targetSchemaMode: () => 'core', targetRules: () => ({ modelProfile: 'epc' }) };
    const window = {
      id: 'x', name: 'x', zoneId: 'z', type: 'BuildingElementTransparent', width: 1, height: 1, base_height: 1, pitch: 90, orientation360: 0,
      frame_area_fraction: 0.1, mid_height: 1.5, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
      extra_json: { u_value: 1.2, security_risk: false, preset_id: 'w' },
    } as unknown as Element;
    const asked = (fabricPreset: FabricPreset | null) => validateElementCore(window, { schemaPort: port, elementsById: { x: window }, fabricPreset })
      .issues.map((issue) => issue.fieldKey ?? '');
    expect(asked(null)).toEqual(expect.arrayContaining(['free_area_height', 'g_value']));
    const preset: FabricPreset = { name: 'S', family: 'epc', version: 3, values: {},
      presets: [{ id: 'w', row: 'window', name: 'Plot 7 window', values: { g_value: 0.63, free_area_height: 0.9 } }] };
    expect(asked(preset)).not.toContain('free_area_height');
    expect(asked(preset)).not.toContain('max_window_open_area');
    expect(asked(preset)).not.toContain('g_value');
  });
});
