// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// HotWaterDemand form family, moved verbatim from ElementCreator's five
// inline structures. The legacy element and global hydrate branches were
// byte-identical, so one hydrate covers both.
//
// Cross-references: elementFieldPresentation's constructor and
// getFieldValidationIssue (both orchestrator-owned, not part of this module)
// read hotWaterSubcategory outside the five structures. Those call sites now
// read hotWaterDemandFormState.hotWaterSubcategory instead.

import { useState } from 'react';
import type { Element } from '../../geometry/types';
import { FieldValidationIndicator } from '../ValidationIndicator';
import { StandardInput } from '../StandardInput';
import { StandardDropdown } from '../StandardDropdown';
import { YesNoControl } from '../WindowDetailControls';
import { numericInputProps, useDecimalInput } from './formPrimitives';
import type { ElementFormModule, ElementFormStateCtx } from './types';
import { valueLabel } from '../../lib/fieldPresentation';

type HotWaterDemandElement = Extract<Element, { type: 'HotWaterDemand' }>;

/** HEM's instantaneous WWHRS configurations: where the recovered heat goes. */
const WWHRS_OPTIONS = [
  { value: '', label: 'None' },
  { value: 'A', label: 'To the shower and the water heater (A)' },
  { value: 'B', label: 'To the shower only (B)' },
  { value: 'C', label: 'To the water heater only (C)' },
];
type HotWaterSubcategory = '' | 'MixerShower' | 'Bath' | 'InstantElecShower' | 'OtherWaterUseDetails';

export interface HotWaterDemandFormState {
  hotWaterSubcategory: HotWaterSubcategory;
  setHotWaterSubcategory: (value: HotWaterSubcategory) => void;
  /** Blank until the user answers; the converter takes no default. */
  allowLowFlowrate: boolean | undefined;
  setAllowLowFlowrate: (value: boolean | undefined) => void;
  sizeInput: ReturnType<typeof useDecimalInput>;
  flowrateInput: ReturnType<typeof useDecimalInput>;
  ratedPowerInput: ReturnType<typeof useDecimalInput>;
}

function useFormState(ctx: ElementFormStateCtx): HotWaterDemandFormState {
  const [hotWaterSubcategory, setHotWaterSubcategory] = useState<HotWaterSubcategory>('');
  const [allowLowFlowrate, setAllowLowFlowrate] = useState<boolean | undefined>(undefined);
  const sizeInput = useDecimalInput('', ctx.commitElementNumericField('size'), { commitOnChange: true });
  const flowrateInput = useDecimalInput('', ctx.commitElementNumericField('flowrate'), { commitOnChange: true });
  const ratedPowerInput = useDecimalInput('', ctx.commitElementNumericField('rated_power'), { commitOnChange: true });
  return {
    hotWaterSubcategory,
    setHotWaterSubcategory,
    allowLowFlowrate,
    setAllowLowFlowrate,
    sizeInput,
    flowrateInput,
    ratedPowerInput,
  };
}

export const hotWaterDemandFormModule: ElementFormModule<HotWaterDemandFormState> = {
  type: 'HotWaterDemand',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'HotWaterDemand') return;
    state.setHotWaterSubcategory('subcategory' in element ? element.subcategory ?? '' : '');
    state.setAllowLowFlowrate('allow_low_flowrate' in element ? element.allow_low_flowrate : undefined);
    state.sizeInput.setValue('size' in element ? element.size ?? '' : '');
    state.flowrateInput.setValue('flowrate' in element ? element.flowrate ?? '' : '');
    state.ratedPowerInput.setValue('rated_power' in element ? element.rated_power ?? '' : '');
  },

  reset(state) {
    state.setHotWaterSubcategory('');
    state.setAllowLowFlowrate(undefined);
    state.sizeInput.setValue('');
    state.flowrateInput.setValue('');
    state.ratedPowerInput.setValue('');
  },

  renderPanel(state, ctx) {
    const { hotWaterSubcategory, setHotWaterSubcategory, allowLowFlowrate, setAllowLowFlowrate, sizeInput, flowrateInput, ratedPowerInput } = state;
    const { elementType, fieldUnit, renderFieldLabel, registerBaseFieldRefs, getFieldValidationIssue, commitExistingElementDraft, hemDatabaseProducts, selection, getElementById } = ctx;
    // HEM:EPC: a shower's waste water heat recovery is its configuration; the converter adds the
    // WWHRS system and its HEM Database product for it.
    const extra = (selection ? getElementById(selection.id)?.extra_json : undefined) ?? {};
    const wwhrs = typeof extra.WWHRS_configuration === 'string' ? extra.WWHRS_configuration : '';
    return (
      <>
        {renderFieldLabel('Type:', elementType, 'subcategory')}
        <div className="element-input" ref={registerBaseFieldRefs('subcategory')}>
          <StandardDropdown
            value={hotWaterSubcategory}
            onChange={(value) => {
              const nextValue = value as HotWaterDemandElement['subcategory'];
              setHotWaterSubcategory(nextValue);
              commitExistingElementDraft({
                subcategory: nextValue,
                allow_low_flowrate: nextValue === 'MixerShower' ? allowLowFlowrate : undefined,
              });
            }}
            options={(['OtherWaterUseDetails', 'MixerShower', 'InstantElecShower', 'Bath'] as const)
              .map((value) => ({ value, label: valueLabel(value) }))}
            variant="ghost"
            size="md"
          />
        </div>
        {ctx.productSlots}
        {hotWaterSubcategory === 'MixerShower' && (
          <>
            {renderFieldLabel('Air Pressure Shower?', elementType, 'allow_low_flowrate')}
            <div className="element-input" ref={registerBaseFieldRefs('allow_low_flowrate')}>
              <YesNoControl
                ariaLabel="Air pressure shower"
                value={allowLowFlowrate}
                onChange={(airPressure) => {
                  setAllowLowFlowrate(airPressure);
                  commitExistingElementDraft({ allow_low_flowrate: airPressure });
                }}
              />
            </div>
            {hemDatabaseProducts && (
              <>
                {renderFieldLabel('Waste water heat recovery', elementType, 'WWHRS_configuration')}
                <div className="element-input" ref={registerBaseFieldRefs('WWHRS_configuration')}>
                  <StandardDropdown
                    aria-label="Waste water heat recovery"
                    value={wwhrs}
                    onChange={(value) => {
                      const rest = { ...extra };
                      delete rest.WWHRS_configuration;
                      commitExistingElementDraft({ extra_json: value ? { ...rest, WWHRS_configuration: value } : rest });
                    }}
                    options={WWHRS_OPTIONS}
                    variant="ghost"
                    size="md"
                  />
                </div>
              </>
            )}
          </>
        )}
        {hotWaterSubcategory === 'Bath' && (
          <>
            {renderFieldLabel('Size (L):', elementType)}
            <div className="element-input" ref={registerBaseFieldRefs('size')}>
              <StandardInput
                {...numericInputProps(sizeInput)}
                unit={fieldUnit('size')}
                step="1"
                min="0"
                required
                variant="ghost"
                size="md"
              />
            </div>
          </>
        )}
        {(hotWaterSubcategory === 'MixerShower' || hotWaterSubcategory === 'OtherWaterUseDetails') && (
          <>
            {renderFieldLabel('Flowrate (L/min):', elementType)}
            <div className="element-input" ref={registerBaseFieldRefs('flowrate')}>
              <StandardInput
                {...numericInputProps(flowrateInput)}
                unit={fieldUnit('flowrate')}
                step="0.1"
                min="0"
                required
                variant="ghost"
                size="md"
              />
              <FieldValidationIndicator
                hasIssue={!!getFieldValidationIssue('flowrate', flowrateInput.value)}
                issue={getFieldValidationIssue('flowrate', flowrateInput.value) || undefined}
              />
            </div>
          </>
        )}
        {hotWaterSubcategory === 'InstantElecShower' && (
          <>
            {renderFieldLabel('Rated Power:', elementType, 'rated_power')}
            <div className="element-input" ref={registerBaseFieldRefs(['ratedPower', 'rated_power'])}>
              <StandardInput
                {...numericInputProps(ratedPowerInput)}
                unit={fieldUnit('rated_power')}
                step="1"
                min="0"
                required
                variant="ghost"
                size="md"
              />
            </div>
          </>
        )}
      </>
    );
  },

  subtype(state) {
    return state.hotWaterSubcategory || undefined;
  },
};
