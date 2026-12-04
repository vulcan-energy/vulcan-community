// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';

// Vulcan no longer has combustion appliances: no target took them (HEM:FHS and Core left them out,
// HEM:EPC refused them). A model saved before keeps its rows; open removes them and lists each one.
const fixture = readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/example_semi_detached.csv'), 'utf8');
const savedBefore = `${fixture.trimEnd()}

Combustion Appliances,,,,,,,,,
Name,Type,appliance_type,exhaust_situation,fuel_type,supply_situation,base_height,coords,extra_json
Fire,CombustionAppliances,open_fireplace,into_separate_duct,wood,room_air,,,
Stove,CombustionAppliances,closed_fire,into_separate_duct,gas,outside,,,
,CombustionAppliances,open_gas_fire,into_room,gas,room_air,,,
`;

it('removes the combustion appliances of a saved model on open, and lists each one', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices, warnings, upgraded } = store.getState().loadFromCSV(savedBefore);
  expect(Object.values(store.getState().elementsById).map((element) => element.type)).not.toContain('CombustionAppliances');
  const notice = notices.find((n) => n.startsWith('Opening the model')) ?? '';
  // The sample is an older file: open also writes in the template values it ran with.
  expect(notice).toMatch(/^Opening the model updated \d+ values/);
  expect(notice).toContain("Combustion appliance 'Fire' is removed, because no calculation uses combustion appliances");
  expect(notice).toContain("Combustion appliance 'Stove' is removed, because no calculation uses combustion appliances");
  // A row with no name is named by its position in the section.
  expect(notice).toContain('Combustion appliance row 3 is removed, because no calculation uses combustion appliances');
  // Nothing the save deletes is data the model used: no data-loss warning names the rows.
  expect(warnings.join('\n')).not.toMatch(/Combustion/);
  expect(upgraded).toBe(true);
  // The save has no Combustion Appliances section, so the next open lists nothing.
  expect(store.getState().generateCSV()).not.toContain('Combustion Appliances');
});

it('opens a model with no combustion appliances with no such line', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const { notices } = store.getState().loadFromCSV(fixture);
  expect(notices.join('\n')).not.toMatch(/Combustion appliance/);
});
