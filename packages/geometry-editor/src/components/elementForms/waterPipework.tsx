// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// WaterPipework (WP) form family, moved verbatim from ElementCreator's five
// inline structures. WP's element-selection and global-selection hydrate
// branches were byte-identical, so one hydrate covers both.
//
// WP's length/Z0/Z1 fields belong to the service-line group shared with
// ThermalBridgeLinear and MechanicalVentilationDuctwork
// (elementForms/serviceLine.tsx) — a single instance created by the
// orchestrator via useServiceLineFormState and captured here from
// ctx.serviceLine at useFormState time (same precedent as
// ThermalBridgeLinear's and MechanicalVentilationDuctwork's own capture), so
// hydrate/reset/renderPanel (which the module contract
// doesn't hand ctx.serviceLine directly) can still reach it.
//
// WP does not use ctx.shared (unlike MVD's parentElement) — it has no
// parent-element field.

import { useState } from 'react';
import { SourceNote } from '../FieldSource';
import type { Element } from '../../geometry/types';
import { useTargetRules } from '../../hooks/useTargetRules';
import { StandardDropdown } from '../StandardDropdown';
import { CompactSegmentedControl } from '../WindowDetailControls';
import {
  hydrateServiceLineFromElement,
  renderServiceLineCoreFields,
  resetServiceLine,
  type ServiceLineFormGroup,
} from './serviceLine';
import type { ElementFormModule, ElementFormStateCtx } from './types';

/** Mirrors ElementCreator's own local ElementOfType<T> alias (not exported
 * there), used the same way here for the location dropdown's value cast. */
type ElementOfType<T extends Element['type']> = Extract<Element, { type: T }>;

export interface WaterPipeworkFormState {
  location: '' | 'internal' | 'external';
  setLocation: (value: '' | 'internal' | 'external') => void;
  pipeworkType: '' | 'primary' | 'distribution';
  setPipeworkType: (value: '' | 'primary' | 'distribution') => void;
  /** Shared with ThermalBridgeLinear/MechanicalVentilationDuctwork — see
   * module header comment. */
  serviceLine: ServiceLineFormGroup;
  /** HEM:FHS and HEM:EPC work out the distribution pipes themselves: only Core uses drawn ones. */
  primaryOnly: boolean;
}

function useFormState(ctx: ElementFormStateCtx): WaterPipeworkFormState {
  const [location, setLocation] = useState<'' | 'internal' | 'external'>('');
  const [pipeworkType, setPipeworkType] = useState<'' | 'primary' | 'distribution'>('');

  return {
    location,
    setLocation,
    pipeworkType,
    setPipeworkType,
    serviceLine: ctx.serviceLine,
    primaryOnly: useTargetRules().modelProfile !== 'core',
  };
}

export const waterPipeworkFormModule: ElementFormModule<WaterPipeworkFormState> = {
  type: 'WaterPipework',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'WaterPipework') return;
    state.setLocation('location' in element ? element.location ?? '' : '');
    state.setPipeworkType('pipework_type' in element ? element.pipework_type ?? '' : '');
    hydrateServiceLineFromElement(state.serviceLine, element);
  },

  reset(state) {
    state.setLocation('');
    state.setPipeworkType('');
    resetServiceLine(state.serviceLine);
  },

  renderPanel(state, ctx) {
    const { location, setLocation, pipeworkType, setPipeworkType, serviceLine, primaryOnly } = state;
    const { elementType, fieldId, renderFieldLabel, registerBaseFieldRefs, commitExistingElementDraft } = ctx;

    const onlyPrimary = primaryOnly && pipeworkType !== 'distribution';
    return (
      <>
        {renderFieldLabel({ group: fieldId('location') }, 'Location:', elementType)}
        <div className="element-input" ref={registerBaseFieldRefs('location')}>
          <CompactSegmentedControl<'' | 'internal' | 'external'>
            labelledBy={fieldId('location')}
            value={location}
            onChange={(value) => {
              if (value === location) return;
              const nextValue = value as ElementOfType<'WaterPipework'>['location'];
              setLocation(nextValue);
              commitExistingElementDraft({ location: nextValue });
            }}
            options={[
              { value: 'internal', label: 'Internal' },
              { value: 'external', label: 'External' },
            ]}
          />
        </div>
        {renderFieldLabel(fieldId('pipework_type'), 'Pipework type:', elementType, undefined, onlyPrimary && pipeworkType === 'primary' ? <SourceNote>the only type</SourceNote> : undefined)}
        <div className="element-input" ref={registerBaseFieldRefs('pipework_type')}>
          <StandardDropdown
            id={fieldId('pipework_type')}
            value={pipeworkType}
            onChange={(value) => {
              const nextValue = value as ElementOfType<'WaterPipework'>['pipework_type'];
              setPipeworkType(nextValue);
              commitExistingElementDraft({ pipework_type: nextValue });
            }}
            options={[
              { value: '', label: 'Choose' },
              { value: 'primary', label: 'Primary' },
              ...(onlyPrimary ? [] : [{ value: 'distribution', label: 'Distribution' }]),
            ]}
            variant="ghost"
            size="md"
          />
        </div>
        {renderServiceLineCoreFields(serviceLine, ctx, {
          lengthLabel: (mode) => (mode === 'vertical' ? 'Vertical length:' : 'Plan length:'),
          lengthReadOnlyWhenVertical: true,
          zRefKeys: ['service_line_z0', 'service_line_z1'],
          showActualLengthWhenSlope: true,
        })}
      </>
    );
  },
};
