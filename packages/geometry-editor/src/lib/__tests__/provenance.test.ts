// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { nestedField, parseProvenanceMetadataValue, provenanceMetadataValue, provenanceOf, recordProvenance, type ProvenanceTable } from '../provenance';
import type { Element } from '../../geometry/types';

it('provenanceOf reads a stated value that differs from its source as the user\'s', () => {
  const at = (source: number | null, current: number | '') => provenanceOf({}, { kind: 'element', id: 'w' }, 'perimeter', { source, current });
  expect(at(10, 12)).toBe('user');
  expect(at(10, 10.004)).toBe('source');
  expect(at(10, '')).toBe('source');
  expect(at(null, 12)).toBe('source');
});

it('provenanceOf takes a recorded source over the value', () => {
  const table: ProvenanceTable = { w: { u_value: 'user', colour: 'preset:Cavity' } };
  const of = (field: string) => provenanceOf(table, { kind: 'element', id: 'w' }, field, { source: 0.18, current: 0.18 });
  expect(of('u_value')).toBe('user');
  expect(of('colour')).toBe('source');
  expect(of('areal_heat_capacity')).toBe('source');
});

it('records a value inside an extra_json object by its path, and keeps it whatever the value', () => {
  const system = (circuits: Record<string, unknown>) => ({ id: 's', type: 'System', name: 'Heating', extra_json: { SpaceHeatSystem: circuits } }) as unknown as Element;
  const before = { s: system({ 'Zone 1/a~b': { thermal_mass: 0.05, emitters: [1] } }) };
  const after = { s: system({ 'Zone 1/a~b': { thermal_mass: 0.14, emitters: [2] }, Added: { thermal_mass: 0.1 } }) };
  const table = recordProvenance({}, before, after, 'user', () => 0.14);
  const field = nestedField('SpaceHeatSystem', 'Zone 1/a~b', 'thermal_mass');
  expect(field).toBe('/SpaceHeatSystem/Zone 1~1a~0b/thermal_mass');
  expect(table).toEqual({ s: { [field]: 'user' } });
  expect(provenanceMetadataValue(table, [after.s], new Map(), () => 0.14)).toBe(`{"e:System/Heating":{"${field}":"user"}}`);
});

it('records no type, name or drawn dimension, on the element or at the top of extra_json', () => {
  const floor = (floor_type: string, area: number) => ({ id: 'f', type: 'BuildingElementGround', name: 'Floor', area, extra_json: { floor_type, area } }) as unknown as Element;
  expect(recordProvenance({}, { f: floor('Slab_no_edge_insulation', 40) }, { f: floor('Suspended_floor', 50) }, 'user', null)).toEqual({});
});

it('an estimate entry, a drawn dimension\'s too, saves and reads back, and any change drops it', () => {
  const window = (width: number, glazing = 'Double') => ({ id: 'w', type: 'Window', name: 'Window 1', zoneId: 'z', width, extra_json: { glazing } }) as unknown as Element;
  const estimated: ProvenanceTable = { w: { width: 'estimate:similar-homes', glazing: 'estimate:epc' } };
  const saved = provenanceMetadataValue(estimated, [window(1.2)], new Map([['z', 'Zone 1']]), null)!;
  expect(parseProvenanceMetadataValue(saved)).toEqual({ 'e:Zone 1/Window 1': { glazing: 'estimate:epc', width: 'estimate:similar-homes' } });
  // The user types a width: it is theirs, and a drawn dimension keeps no user entry.
  expect(recordProvenance(estimated, { w: window(1.2) }, { w: window(1.5) }, 'user', null)).toEqual({ w: { glazing: 'estimate:epc' } });
  expect(recordProvenance(estimated, { w: window(1.2) }, { w: window(1.2, 'Triple') }, 'user', null)).toEqual({ w: { width: 'estimate:similar-homes', glazing: 'user' } });
});

it('atEditorDefaultCoords uses the converter\'s 0.0015 tolerance', async () => {
  const { atEditorDefaultCoords } = await import('../overrideProvenance');
  const at = (x: number) => atEditorDefaultCoords({ coordinates: [{ x, y: 2, z: 0 }], extra_json: { _default_coords: [[1, 2, 0]] } });
  expect(at(1)).toBe(true);
  expect(at(1.001)).toBe(true);
  expect(at(1.002)).toBe(false);
});
