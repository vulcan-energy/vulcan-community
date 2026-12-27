// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A field's help is written for one element's field. These tests hold both places help text comes from to that:
// a shared override entry reaches only the kinds it names, and the schema lookup reads only the field's own kind.
// `fieldPresentation.test.ts` checks how one resolved text becomes a tooltip; this file checks which text is chosen.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createElement, Fragment } from 'react';
import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import { resolveFieldPresentation } from '../fieldPresentation';
import { getContextPathForElementType, isElementKindSchemaDef, ownSchemaDefs } from '../fieldTooltipMap';
import { __setFHSSchemaObjectForTests, __setSchemaObjectForTests } from '../schemaCache';
import { getFieldMetadata, TOOLTIP_OVERRIDES } from '../schemaDescriptionOverrides';
import { findParameterInSchema } from '../schemaUtils';
import type { SchemaNode } from '../schemaTypes';
import { formatSchemaInfoForTooltip } from '../../utils/schemaTooltipHelpers';

/** A key that names no element kind: the entry is shared by every field of that name or label. */
const isShared = (key: string) => !key.includes(':') || /^(\*|label|core:\*|fhs:\*):/.test(key);
const carriesHelp = (key: string) => {
  const info = TOOLTIP_OVERRIDES[key]!;
  return Boolean(info.description?.trim() || info.units || info.unitSemantic);
};
const propertyLookupOf = (key: string, elementType: string) =>
  ({ propertyKey: key.replace(/^(core:|fhs:)?\*:/, ''), elementType, mode: key.startsWith('fhs:') ? 'fhs' as const : 'core' as const });
const lookupOf = (key: string, elementType: string) => key.startsWith('label:')
  ? { propertyKey: '', label: key.slice('label:'.length), elementType }
  : propertyLookupOf(key, elementType);

/** Every element kind a help key or a shared entry names, and every kind the schema lookup knows. */
const KINDS = [...new Set([
  ...Object.keys(TOOLTIP_OVERRIDES).filter((key) => !isShared(key)).map((key) => key.replace(/^(core|fhs):/, '').split(':')[0]!),
  ...Object.values(TOOLTIP_OVERRIDES).flatMap((info) => (Array.isArray(info.kinds) ? info.kinds : [])),
])].sort();

describe('shared help entries', () => {
  it('name the kinds they were written for', () => {
    const undeclared = Object.keys(TOOLTIP_OVERRIDES).filter((key) => isShared(key) && carriesHelp(key) && TOOLTIP_OVERRIDES[key]!.kinds === undefined);
    expect(undeclared).toEqual([]);
  });

  it('never reach a kind they do not name', () => {
    const leaks: string[] = [];
    for (const [key, info] of Object.entries(TOOLTIP_OVERRIDES)) {
      if (!isShared(key) || !carriesHelp(key) || info.kinds === 'any') continue;
      for (const kind of KINDS) {
        if (info.kinds?.includes(kind)) continue;
        if (getFieldMetadata(lookupOf(key, kind))?.key === key) leaks.push(`${key} -> ${kind}`);
      }
    }
    expect(leaks).toEqual([]);
  });

  it('give a field with no element kind their unit only, and never a help trigger with an empty tip', () => {
    const wrong: string[] = [];
    for (const [key, info] of Object.entries(TOOLTIP_OVERRIDES)) {
      if (!isShared(key) || key.startsWith('label:') || info.kinds === 'any' || !carriesHelp(key)) continue;
      const { propertyKey, mode } = propertyLookupOf(key, '');
      const resolved = resolveFieldPresentation({ mode, propertyKey });
      if (resolved.description) wrong.push(`${key}: text "${resolved.description}"`);
      const tip = resolved.tooltipInfo
        ? (render(createElement(Fragment, null, formatSchemaInfoForTooltip(resolved.tooltipInfo))).container.textContent ?? '').trim()
        : null;
      if (tip === '') wrong.push(`${key}: empty tip`);
    }
    expect(wrong).toEqual([]);
  });

  it('give a ground floor its own edge insulation Depth and Width, not a window shading text', () => {
    for (const subtype of ['Slab_edge_insulation', undefined]) {
      for (const propertyKey of ['depth', 'width']) {
        const text = resolveFieldPresentation({ mode: 'fhs', propertyKey, elementType: 'BuildingElementGround', subtype }).description ?? '';
        expect(text, `${propertyKey} ${subtype}`).not.toMatch(/shading|glass|building element/i);
      }
    }
  });
});

const SCHEMAS = join(import.meta.dirname, '../../../../../data/schemas');
const read = (file: string) => JSON.parse(readFileSync(join(SCHEMAS, file), 'utf8')) as SchemaNode;

/** Each top-level property of each `$defs` entry, by name. */
function propertyNames(root: SchemaNode): string[] {
  const names = new Set<string>();
  for (const def of Object.values(root.$defs ?? {})) for (const name of Object.keys(def?.properties ?? {})) names.add(name);
  return [...names];
}

/** The `$defs` entry a result path reads through, when it reads through one. */
const defOf = (jsonPath: string) => /^#\/\$defs\/([^/]+)\//.exec(jsonPath)?.[1];

describe.each([
  ['core', 'core-input.schema.json'],
  ['fhs', 'input_fhs.schema.json'],
  ['HEM:EPC', 'hem_epc_orchestrator_input.schema.json'],
])('the %s schema lookup', (_name, file) => {
  const root = read(file);
  beforeAll(() => {
    __setSchemaObjectForTests(root);
    __setFHSSchemaObjectForTests(root);
  });
  afterAll(() => {
    __setSchemaObjectForTests(null);
    __setFHSSchemaObjectForTests(null);
  });

  it("reads a field's text only from its own kind's definition, by its exact name", () => {
    const foreign: string[] = [];
    const names = propertyNames(root);
    for (const kind of [...KINDS, 'Global', 'System', 'Zone']) {
      const ownDefs = ownSchemaDefs(kind);
      for (const name of names) {
        const found = findParameterInSchema(name, getContextPathForElementType(kind), kind);
        if (!found) continue;
        const def = defOf(found.jsonPath);
        const own = def === undefined ? found.jsonPath === `#/${name}` : ownDefs.has(def) || !isElementKindSchemaDef(def)
          || (kind === 'BuildingElementGround' && def.startsWith('BuildingElementGround'));
        if (found.name !== name || !own) foreign.push(`${kind}.${name} <- ${found.jsonPath}`);
      }
    }
    expect(foreign).toEqual([]);
  });

  it('reads a System field from the top-level input its subtype names', () => {
    const foreign: string[] = [];
    for (const [subtype, node] of Object.entries(root.properties ?? {})) {
      const ref = typeof node?.$ref === 'string' ? /^#\/\$defs\/(.+)$/.exec(node.$ref)?.[1] : undefined;
      const def = ref ? root.$defs?.[ref] : node;
      for (const [name, field] of Object.entries(def?.properties ?? {})) {
        if (!field?.description) continue; // No text of its own to find.
        const found = resolveFieldPresentation({ mode: 'core', propertyKey: name, elementType: 'System', subtype }, canonicalGeometrySchemaPort).schemaInfo;
        if (!found?.jsonPath.startsWith(`#/properties/${subtype}/`)) foreign.push(`${subtype}.${name} <- ${found?.jsonPath ?? 'nothing'}`);
      }
    }
    expect(foreign).toEqual([]);
  });

  it("gives a window's Area and a zone's Height no text written for another field", () => {
    const area = resolveFieldPresentation({ mode: 'core', propertyKey: 'area', elementType: 'BuildingElementTransparent' }, canonicalGeometrySchemaPort);
    expect(area.description ?? '').not.toMatch(/frame/i);
    const height = resolveFieldPresentation({ mode: 'core', propertyKey: 'height', elementType: 'Zone' }, canonicalGeometrySchemaPort);
    expect(height.description ?? '').not.toMatch(/building element/i);
    const category = resolveFieldPresentation({ mode: 'core', propertyKey: 'category', elementType: 'System' }, canonicalGeometrySchemaPort);
    expect(category.description ?? '').not.toMatch(/tank/i);
  });
});

describe('the FHS schema lookup reads a node whole', () => {
  const root = read('input_fhs.schema.json');
  beforeAll(() => __setFHSSchemaObjectForTests(root));
  afterAll(() => __setFHSSchemaObjectForTests(null));
  const systemField = (subtype: string, propertyKey: string) =>
    resolveFieldPresentation({ mode: 'fhs', propertyKey, elementType: 'System', subtype }, canonicalGeometrySchemaPort);

  it('finds the cold water source fields beside its oneOf, and gives the Global setting its own text', () => {
    for (const name of ['header tank', 'mains water']) {
      expect(systemField('ColdWaterSource', name).schemaInfo?.jsonPath).toBe(`#/properties/ColdWaterSource/${name}`);
    }
    // The schema has no text for it; the Global setting takes its own.
    const global = resolveFieldPresentation({ mode: 'fhs', propertyKey: 'ColdWaterSource', elementType: 'Global' }, canonicalGeometrySchemaPort);
    expect(global.description).toMatch(/^Choose Mains water or Header tank/);
  });

  it("finds a hybrid heat pump's boiler beside its oneOf, and a WWHRS field beside its anyOf", () => {
    const boiler = systemField('HeatSourceWet', 'boiler');
    expect(boiler.schemaInfo?.jsonPath).toMatch(/^#\/properties\/HeatSourceWet\/.*\/boiler$/);
    expect(boiler.description).toBe('Boiler used as backup for heat pump systems');
    expect(systemField('WWHRS', 'system_a_utilisation_factor').schemaInfo?.jsonPath).toBe('#/properties/WWHRS/system_a_utilisation_factor');
  });
});
