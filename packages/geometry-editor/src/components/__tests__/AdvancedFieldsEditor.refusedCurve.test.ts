// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { pruneSpaceHeatSystemWeatherCompensationSchema } from '../AdvancedFieldsEditor';
import type { UnsupportedChoice } from '../../lib/unsupportedChoices';

// An existing building's curve on a class I control (`unsupported.rs`).
const REFUSED: UnsupportedChoice[] = ['weather_comp_a', 'weather_compensation_curve_id'].map((field) => ({
  on: 'SpaceHeatSystem', field: `ecodesign_controller/${field}`,
  when: { field: 'ecodesign_controller/ecodesign_control_class', values: [1, 4, 5, 8] },
  code: 'E_EPC_UNSUPPORTED_SYSTEM', reason: 'No curve for this class.', method_note: 'epc-weather-compensation-class',
}));

const schema = {
  properties: { SpaceHeatSystem: { properties: { circuit: { properties: { ecodesign_controller: { properties: {
    ecodesign_control_class: {}, weather_compensation_curve_id: {}, weather_comp_a: {}, min_outdoor_temp: {},
  } } } } } } },
};
const controllerFields = (extraJson: unknown) => Object.keys((pruneSpaceHeatSystemWeatherCompensationSchema(schema, extraJson, REFUSED) as typeof schema)
  .properties.SpaceHeatSystem.properties.circuit.properties.ecodesign_controller.properties).sort();

describe('a refused weather curve field', () => {
  it('is left out while it holds no value', () => {
    expect(controllerFields({ SpaceHeatSystem: { circuit: { ecodesign_controller: { ecodesign_control_class: 1 } } } }))
      .toEqual(['ecodesign_control_class']);
  });

  it('stays shown while a saved model holds a value in it, so its error can be fixed there', () => {
    expect(controllerFields({ SpaceHeatSystem: { circuit: { ecodesign_controller: { ecodesign_control_class: 1, weather_compensation_curve_id: 3 } } } }))
      .toEqual(['ecodesign_control_class', 'weather_compensation_curve_id']);
  });
});
