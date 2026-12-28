// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { canonicalGeometrySchemaPort } from '../../../lib/geometrySchemaPort';
import { __setFHSSchemaObjectForTests, __setSchemaObjectForTests } from '../../../lib/schemaCache';
import { unavailableGeometrySchemaPort, type GeometrySchemaMode, type GeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../../types';
import { validateElementCore } from '../validateElement';

// While a host's schema loads, a check that reads it raises no issue: it cannot know what the target takes (the app's
// live check holds Run meanwhile). Once the schema is there, its issues show. A HEM:EPC model opened with its outlet
// schema still loading asked for Air Pressure Shower, which HEM:EPC does not take. A host with no schema (the command
// line's `check`) keeps its checks.

const read = (path: string) => JSON.parse(readFileSync(join(import.meta.dirname, '../../../../../..', path), 'utf8'));
const FHS = read('hem_fhs_upstream/schema/input_fhs.schema.json');
const EPC = read('data/schemas/hem_epc_orchestrator_input.schema.json');

afterEach(() => {
  __setFHSSchemaObjectForTests(null as never);
  __setSchemaObjectForTests(null as never);
});

type Schema = 'loading' | 'fhs' | 'epc' | 'none-fhs' | 'none-core';
/** The target's schema: none yet (loading), HEM:FHS, HEM:EPC (a Core-shaped schema), or a host with none in either mode. */
function port(schema: Schema): GeometrySchemaPort {
  const mode: GeometrySchemaMode = schema === 'fhs' || schema === 'none-fhs' ? 'fhs' : 'core';
  if (schema === 'none-fhs' || schema === 'none-core') return { ...unavailableGeometrySchemaPort, targetSchemaMode: () => mode };
  if (schema === 'fhs') __setFHSSchemaObjectForTests(FHS);
  if (schema === 'epc') __setSchemaObjectForTests(EPC);
  return { ...canonicalGeometrySchemaPort, targetSchemaMode: () => mode, targetRules: () => ({}) };
}

function issuesOf(element: Partial<Element>, schema: Schema) {
  const el = { id: 'x', name: 'x', zoneId: 'z', extra_json: {}, ...element } as Element;
  return validateElementCore(el, { schemaPort: port(schema), elementsById: { x: el } }).issues;
}
const fieldsAskedFor = (element: Partial<Element>, schema: Schema) =>
  issuesOf(element, schema).map((issue) => issue.fieldKey ?? '');
const refusesZones = (element: Partial<Element>, schema: Schema) =>
  issuesOf(element, schema).some((issue) => /cannot have unconditioned zones/.test(issue.message));

const mixerShower = { type: 'HotWaterDemand', subcategory: 'MixerShower' } as Partial<Element>;
const electricShower = { type: 'HotWaterDemand', subcategory: 'InstantElecShower' } as Partial<Element>;
const bath = { type: 'HotWaterDemand', subcategory: 'Bath' } as Partial<Element>;
const nextToGarage = {
  type: 'BuildingElementAdjacentUnconditionedSpace_Simple',
  extra_json: { ZoneUnconditioned: 'Garage' },
  coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
} as Partial<Element>;
const zoneRow = { type: 'System', subcategory: 'ZoneUnconditioned', extra_json: {} } as Partial<Element>;

it('asks nothing of an outlet while the target schema loads', () => {
  expect(fieldsAskedFor(mixerShower, 'loading')).not.toContain('allow_low_flowrate');
  expect(fieldsAskedFor(mixerShower, 'loading')).not.toContain('flowrate');
  expect(fieldsAskedFor(electricShower, 'loading')).not.toContain('rated_power');
  expect(fieldsAskedFor(bath, 'loading')).not.toContain('size');
});

it('asks for Air Pressure Shower and the flow rate once the HEM:FHS schema loads', () => {
  expect(fieldsAskedFor(mixerShower, 'fhs')).toEqual(expect.arrayContaining(['allow_low_flowrate', 'flowrate']));
});

it('never asks for Air Pressure Shower once the HEM:EPC schema loads, which does not take it', () => {
  expect(fieldsAskedFor(mixerShower, 'epc')).not.toContain('allow_low_flowrate');
});

it('does not refuse an unconditioned zone while the target schema loads', () => {
  expect(refusesZones(nextToGarage, 'loading')).toBe(false);
  expect(refusesZones(zoneRow, 'loading')).toBe(false);
});

it('refuses an unconditioned zone once a schema without them loads', () => {
  expect(refusesZones(nextToGarage, 'fhs')).toBe(true);
  expect(refusesZones(zoneRow, 'fhs')).toBe(true);
});

it.each(['none-fhs', 'none-core'] as const)('keeps every outlet and zone check on a host with no schema (%s)', (schema) => {
  expect(fieldsAskedFor(mixerShower, schema)).toEqual(expect.arrayContaining(['allow_low_flowrate', 'flowrate']));
  expect(fieldsAskedFor(electricShower, schema)).toContain('rated_power');
  expect(fieldsAskedFor(bath, schema)).toContain('size');
  expect(refusesZones(nextToGarage, schema)).toBe(true);
  expect(refusesZones(zoneRow, schema)).toBe(true);
});
