// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, expect, it } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { defineGeometryInspectorContributions, type GeometryInspectorElementFieldsContext } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { ElementCreator } from '../ElementCreator';
import type { Element } from '../../geometry/types';
import type { TargetValidation } from '../../types/buildErrors';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

// A two-storey house with a one-storey rear extension, as the converter's fixtures draw it: apart,
// and with one L-shaped floor and one west wall along both parts. The parts are the conversion's
// (`building_parts`), from the fixture the converter's own test checks against its output.
const fixtures = join(import.meta.dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures');
const converted = JSON.parse(readFileSync(join(fixtures, 'hemie_rear_extension_parts.json'), 'utf8')) as Record<'separate' | 'shared', { name: string; elements: string[] }[]>;
const drawings = {
  separate: parseCsvToGeometry(readFileSync(join(fixtures, 'hemie_rear_extension.csv'), 'utf8')),
  shared: parseCsvToGeometry(readFileSync(join(fixtures, 'hemie_rear_extension_shared.csv'), 'utf8')),
};
let elements = drawings.separate.elements as Element[];
const id = (name: string) => elements.find((e) => e.name === name)!.id;
const paths = (names: string[]) => names.map((name) => `/Zone/Z/BuildingElement/${name}`);
const asParts = (list: { name: string; elements: string[] }[]): NonNullable<TargetValidation['buildingParts']> =>
  list.map((part) => ({ name: part.name, elements: paths(part.elements) }));
const parts = asParts(converted.separate);
const extension = converted.separate[1]!.elements;

// A wall's host fields sit in its advanced fields, which read the schema.
beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
  // ElementCreator lazy-loads these two. Loading them here keeps the cold import out of the
  // first findBy's 1 s wait, which a loaded machine can exceed.
  await Promise.all([import('../AdvancedFieldsEditor'), import('../AssemblyLayers')]);
});
afterAll(() => resetGeometrySchemaAssetsForTests());

// The host's element fields: the age band, then the note the editor puts under it.
function AgeBandStub({ ageBandNote }: GeometryInspectorElementFieldsContext) {
  return <div><label>Age band<select /></label>{ageBandNote}</div>;
}
const contributions = defineGeometryInspectorContributions({
  elementFields: { elementTypes: ['BuildingElementOpaque', 'BuildingElementGround', 'BuildingElementTransparent'], render: AgeBandStub },
});

function renderFor(name: string, buildingParts: TargetValidation['buildingParts'] | null = parts, drawing = drawings.separate) {
  elements = drawing.elements as Element[];
  const parsed = drawing;
  const port = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.setState({ zones: parsed.zones, elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id), defaultsLoading: false,
    targetValidation: buildingParts ? { hemVersion: 'epc', items: [], buildingParts } : null } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: id(name) } as never} setSelection={() => {}} useCard={false}
          inspectorContributions={contributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return store;
}

// The part links render once the lazy advanced fields have resolved and rendered. That second
// render alone takes over a second on a loaded machine, past findBy's 1 s default.
const findPartLink = (name: string) => screen.findByRole('button', { name }, { timeout: 5_000 });

const names = (ids: readonly string[]) => ids.map((selected) => elements.find((e) => e.id === selected)!.name).sort();

it.each(['Ext E', 'Ext floor', 'Ext roof', 'Ext window'])('selects every element of the extension from %s', async (name) => {
  const store = renderFor(name);
  await userEvent.setup().click(await findPartLink('Select this part'));
  expect(names(store.getState().selectedElementIds)).toEqual([...extension].sort());
});

it('puts the link under the age band, and highlights the part on hover', async () => {
  const store = renderFor('Ext E');
  const link = await findPartLink('Select this part');
  expect(link.closest('div')!.previousElementSibling?.textContent).toBe('Age band');
  const user = userEvent.setup();
  await user.hover(link);
  expect(names(store.getState().hoveredElementIds)).toEqual([...extension].sort());
  await user.unhover(link);
  expect(store.getState().hoveredElementIds).toEqual([]);
});

it.each([
  ['before any check', null],
  ['with one part', [{ name: 'Main', elements: paths(elements.map((e) => e.name)) }]],
  ['for an element no part lists', [parts[0]!, { name: 'Extension 1', elements: paths(['Ext N']) }]],
])('offers no part selection %s', (_, buildingParts) => {
  renderFor('Ext E', buildingParts);
  expect(screen.queryByRole('button', { name: 'Select this part' })).toBeNull();
});

// The L-shaped floor and the west wall run under and along both parts: the converter lists them
// in each and gives each part the element's one age band, so each part's selection takes them, and
// the link says which are shared.
const shared = asParts(converted.shared);
const sharedNames = (part: number) => [...converted.shared[part]!.elements].sort();

it('selects an element two parts list with each part, and says so', async () => {
  const store = renderFor('Ext N', shared, drawings.shared);
  await userEvent.setup().click(await findPartLink('Select this part'));
  expect(names(store.getState().selectedElementIds)).toEqual(sharedNames(1));
  expect(document.querySelector('[data-shared-part-note]')!.textContent)
    .toBe(' · 2 elements shared with Main');
});

it.each(['West', 'Ground'])('offers both parts on %s, which two parts list', async (name) => {
  const store = renderFor(name, shared, drawings.shared);
  await userEvent.setup().click(await findPartLink('Select part Main'));
  expect(names(store.getState().selectedElementIds)).toEqual(sharedNames(0));
  expect(screen.getByRole('button', { name: 'Select part Extension 1' })).toBeTruthy();
  expect(document.querySelector('[data-shared-part-note]')!.textContent)
    .toBe(' · in both parts');
});

it('says nothing of sharing when no element is shared', async () => {
  renderFor('Ext N');
  await findPartLink('Select this part');
  expect(document.querySelector('[data-shared-part-note]')).toBeNull();
});
