// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, it } from 'vitest';
import fhsSchema from '../../../../../../data/schemas/input_fhs.schema.json';
import { canonicalGeometrySchemaPort } from '../../../lib/geometrySchemaPort';
import { __setFHSSchemaObjectForTests } from '../../../lib/schemaCache';
import type { GeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../../types';
import { validateElementCore } from '../validateElement';

afterEach(() => __setFHSSchemaObjectForTests(null));

const FHS_OPTIONAL = { 'WetEmitter:radiator': ['n', 'frac_convective'], BuildingElementTransparent: ['frame_area_fraction'] };

function fieldsAskedFor(element: Partial<Element>, optionalFields: Record<string, string[]> = FHS_OPTIONAL): string[] {
  __setFHSSchemaObjectForTests(fhsSchema as never);
  // The FHS target's rules (`editorTargetRules`): the converter applies a blank radiator's n and
  // convective fraction, and a blank window frame area fraction.
  const port: GeometrySchemaPort = { ...canonicalGeometrySchemaPort, targetSchemaMode: () => 'fhs',
    targetRules: () => ({ optionalFields }) };
  const el = { id: 'x', name: 'x', zoneId: 'z', ...element } as Element;
  return validateElementCore(el, { schemaPort: port, elementsById: { x: el } })
    .issues.map((issue) => issue.fieldKey ?? '');
}

const radiator = (extra_json: Record<string, unknown>) =>
  ({ type: 'WetEmitter', subcategory: 'radiator', unit_number: 1, extra_json }) as Partial<Element>;

it('asks a radiator for neither n nor its convective fraction where the target applies them', () => {
  const fields = fieldsAskedFor(radiator({ c: 0.01, thermal_mass: 0.01 }));
  expect(fields).not.toContain('n');
  expect(fields).not.toContain('frac_convective');
});

it('takes a radiator\'s output at ΔT50 in place of c, and asks for c without it', () => {
  expect(fieldsAskedFor(radiator({ heat_output_dt50: 1500 }))).not.toContain('c');
  expect(fieldsAskedFor(radiator({}))).toContain('c');
});

it('still asks underfloor heating for its convective fraction', () => {
  expect(fieldsAskedFor({ type: 'WetEmitter', subcategory: 'ufh', area: 20, extra_json: {} } as Partial<Element>)).toContain('frac_convective');
});

it('asks a ventilation system with no type for its type alone', () => {
  expect(fieldsAskedFor({ type: 'MechanicalVentilation', extra_json: {} } as Partial<Element>)).toEqual(['vent_type']);
});

it('does not ask a window for its frame area fraction where the target applies the default', () => {
  const window = { type: 'BuildingElementTransparent', width: 1, height: 1.2, base_height: 0.9, pitch: 90, orientation360: 180, extra_json: {} } as Partial<Element>;
  expect(fieldsAskedFor(window)).not.toContain('frame_area_fraction');
  expect(fieldsAskedFor(window, {})).toContain('frame_area_fraction');
});

it("takes a radiator's c from its type over a drawn line, not over the line the editor added", () => {
  const line = [{ x: 0, y: 0, z: 0 }, { x: 1.2, y: 0, z: 0 }];
  const drawn = { ...radiator({}), coordinates: line } as Partial<Element>;
  expect(fieldsAskedFor(drawn)).not.toContain('c');
  // Still the editor's own line (`_default_coords`): the converter asks for a drawing.
  const added = { ...radiator({ _default_coords: [[0, 0, 0], [1.2, 0, 0]] }), coordinates: line } as Partial<Element>;
  expect(fieldsAskedFor(added)).toContain('c');
});
