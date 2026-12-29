// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { getSchemaParamIdForField } from '../fieldTooltipMap';
import { getFieldMetadata, getHardcodedFieldInfo } from '../schemaDescriptionOverrides';

/** The help a form shows for a label. */
const help = (label: string, elementType: string) => getHardcodedFieldInfo(getSchemaParamIdForField(label, elementType) ?? label, elementType);

describe('fieldTooltipMap', () => {
  it('gives a window\'s shading distance and a distant object\'s distance their own text', () => {
    const windowText = help('Distance (m):', 'WindowShading')?.description;
    const distantText = help('Distance (m):', 'ContextShading')?.description;
    expect(windowText).toContain('from the edge of the glass, not the frame');
    expect(windowText).not.toContain('nearest wall');
    expect(distantText).toContain('nearest wall');
    for (const mode of ['fhs', 'core'] as const) {
      const window = getFieldMetadata({ mode, propertyKey: 'distance', elementType: 'WindowShading', label: 'Distance (m):' });
      const distant = getFieldMetadata({ mode, propertyKey: 'distance', elementType: 'ContextShading', label: 'Distance (m):' });
      expect(window?.info.description).toBe(windowText);
      expect(distant?.info.description).not.toBe(window?.info.description);
    }
  });

  it('resolves system advanced-field path labels to the leaf schema field', () => {
    expect(getSchemaParamIdForField('ecodesign_controller · ecodesign_control_class', 'System')).toBe(
      'ecodesign_control_class',
    );
    expect(getSchemaParamIdForField('ecodesign_controller · min_flow_temp', 'System')).toBe('min_flow_temp');
    expect(getSchemaParamIdForField('ecodesign_controller · min_outdoor_temp', 'System')).toBe('min_outdoor_temp');
    expect(getSchemaParamIdForField('ecodesign_controller · max_outdoor_temp', 'System')).toBe('max_outdoor_temp');
  });

  it('finds the existing Ecodesign tooltip overrides for system advanced-field labels', () => {
    expect(help('ecodesign_controller · min_flow_temp', 'System')?.description).toContain('Weather-compensation minimum flow temperature');
  });

  it('uses MVHR relationship tooltip copy for primary terminal labels', () => {
    expect(help('MVHR unit:', 'MechanicalVentilationTerminal')?.description).toBe(
      'Assigns this duct or terminal to the MVHR unit used in the exported model.',
    );
    expect(help('Mounted on:', 'MechanicalVentilationTerminal')?.description).toBe(
      'External wall or window that sets this terminal’s position, pitch, and orientation.',
    );
  });

  it('uses MVHR system tooltip copy for schema fields with sparse descriptions', () => {
    expect(getSchemaParamIdForField('Energy Supply', 'MechanicalVentilation')).toBe('EnergySupply');
    expect(getSchemaParamIdForField('Sfp In Use Factor', 'MechanicalVentilation')).toBe(
      'SFP_in_use_factor',
    );
    expect(help('Sfp In Use Factor', 'MechanicalVentilation')?.description).toContain(
      'Adjustment applied to the entered SFP',
    );
    expect(help('Sfp In Use Factor', 'MechanicalVentilation')?.description).toContain(
      'Typical values are 1–2.5',
    );
    expect(help('Measured Air Flow Rate', 'MechanicalVentilation')?.units).toBe('l/s');
  });
});
