// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { createGeometryStore } from '../geometryStore';
import { validateElementCore } from '../../geometry/validation/validateElement';
import { unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';

it('a new fan or PV array states no supply: the converter fills the only electricity supply with its source', () => {
  const store = createGeometryStore({
    defaultDefaultsPath: null,
    schemaPort: { ...canonicalGeometrySchemaPort, targetRules: () => ({ hemDatabaseProducts: true }) },
  });
  store.setState({ defaultsJson: { EnergySupply: { 'mains elec': { fuel: 'electricity' }, gas: { fuel: 'mains_gas' } } } });
  for (const type of ['OnSiteGeneration', 'MechanicalVentilation'] as const) {
    const id = store.getState().createPlaceholderElement('', type);
    expect((store.getState().elementsById[id]?.extra_json as Record<string, unknown> | undefined)?.EnergySupply).toBeUndefined();
  }
});

it('a new emitter takes the only heating circuit; with two it takes none', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  const circuit = (name: string) => store.getState().addElement({ name, type: 'System', subcategory: 'SpaceHeatSystem', coordinates: [{ x: 0, y: 0, z: 0 }] } as never);
  circuit('Heating');
  const first = store.getState().createPlaceholderElement('', 'WetEmitter');
  expect(store.getState().elementsById[first]).toMatchObject({ space_heat_system: 'Heating' });

  circuit('Heating 2');
  const second = store.getState().createPlaceholderElement('', 'WetEmitter');
  expect((store.getState().elementsById[second] as { space_heat_system?: string }).space_heat_system).toBeUndefined();
  // The link already made stays.
  expect(store.getState().elementsById[first]).toMatchObject({ space_heat_system: 'Heating' });
});

it('a new pipe takes the only pipework type HEM:FHS and HEM:EPC use; Core uses both, so the user chooses', () => {
  const productRules = createGeometryStore({
    defaultDefaultsPath: null,
    schemaPort: { ...canonicalGeometrySchemaPort, targetRules: () => ({ modelProfile: 'fhs' as const }) },
  });
  const pipe = productRules.getState().createPlaceholderElement('', 'WaterPipework');
  expect(productRules.getState().elementsById[pipe]).toMatchObject({ pipework_type: 'primary' });
  // On HEM:FHS and HEM:EPC its blank location takes the default, inside, shown on the field: no error asks for it.
  // Core has no default, so its field asks.
  const asks = (modelProfile: 'core' | 'fhs' | 'epc') => validateElementCore(productRules.getState().elementsById[pipe]!, {
    schemaPort: { ...unavailableGeometrySchemaPort, targetRules: () => ({ modelProfile }) },
    elementsById: productRules.getState().elementsById,
  }).issues.some((issue) => issue.fieldKey === 'location');
  expect([asks('epc'), asks('fhs'), asks('core')]).toEqual([false, false, true]);

  const other = createGeometryStore({ defaultDefaultsPath: null, schemaPort: { ...canonicalGeometrySchemaPort, targetRules: () => ({ modelProfile: 'core' as const }) } });
  const loose = other.getState().createPlaceholderElement('', 'WaterPipework');
  expect((other.getState().elementsById[loose] as { pipework_type?: string }).pipework_type).toBeUndefined();
});

it('a distribution pipe warns once where the wrapper works out its own, and not on Core', () => {
  const pipe = { id: 'p', name: 'Pipe', type: 'WaterPipework', pipework_type: 'distribution', location: 'internal', length: 4, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] } as never;
  const warnings = (modelProfile: 'core' | 'fhs' | 'epc') => validateElementCore(pipe, {
    schemaPort: { ...unavailableGeometrySchemaPort, targetRules: () => ({ modelProfile }) }, elementsById: { p: pipe },
  }).warnings.filter((warning) => warning.fieldKey === 'pipework_type').map((warning) => warning.message);
  const unused = ['Pipe (WaterPipework): The run works out the distribution pipes itself and does not use this one. Delete this pipe, or choose Primary if this pipe runs between the heat source and the cylinder.'];
  expect([warnings('fhs'), warnings('epc'), warnings('core')]).toEqual([unused, unused, []]);
});
