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
import { SourceNote } from '../FieldSource';
import { rowDerivedDefaults } from '../../lib/systemSchemaFlatten';
import { encodePointerToken } from '../../lib/schemaRefResolver';

type HotWaterDemandElement = Extract<Element, { type: 'HotWaterDemand' }>;

/** HEM's instantaneous WWHRS configurations: where the recovered heat goes. */
const WWHRS_OPTIONS = [
  { value: '', label: 'None' },
  { value: 'A', label: 'To the shower and the water heater (System A)' },
  { value: 'B', label: 'To the shower only (System B)' },
  { value: 'C', label: 'To the water heater only (System C)' },
];
type HotWaterSubcategory = '' | 'MixerShower' | 'Bath' | 'InstantElecShower' | 'OtherWaterUseDetails';

/** The shower's waste water heat recovery keys in its extra_json: where the heat goes, and (HEM:FHS) its WWHRS system. */
const WWHRS_KEYS = ['WWHRS_configuration', 'WWHRS'] as const;

/** The extra_json without the shower's waste water heat recovery. */
function withoutWwhrs(extra: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...extra };
  for (const key of WWHRS_KEYS) delete rest[key];
  return rest;
}

/** The model's WWHRS systems, as a shower names them: each Systems row's WWHRS key, labelled with the row's name. */
function wwhrsSystemOptions(elementIds: readonly string[], elementsById: Record<string, Element>) {
  return elementIds.flatMap((id) => {
    const element = elementsById[id];
    if (element?.type !== 'System' || element.subcategory !== 'WWHRS') return [];
    const systems = element.extra_json?.WWHRS;
    const keys = systems && typeof systems === 'object' && !Array.isArray(systems) ? Object.keys(systems) : [];
    return keys.map((key) => ({ value: key, label: keys.length === 1 ? element.name || key : `${element.name}: ${key}` }));
  });
}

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
    const { elementType, fieldUnit, fieldId, renderFieldLabel, registerBaseFieldRefs, getFieldValidationIssue, commitExistingElementDraft, selection, getElementById, hidden, elementIds, elementsById } = ctx;
    // A shower's waste water heat recovery: where the heat goes (A, B or C), and on HEM:FHS the WWHRS Systems row
    // it uses (`builder.rs` `link_shower_wwhrs`). HEM:EPC adds the WWHRS and its HEM Database product for the
    // configuration (`epc_mappings::map_shower_wwhrs`), so it hides the system.
    const shower = selection ? getElementById(selection.id) : undefined;
    const extra = shower?.extra_json ?? {};
    const wwhrs = typeof extra.WWHRS_configuration === 'string' ? extra.WWHRS_configuration : '';
    const wwhrsSystem = typeof extra.WWHRS === 'string' ? extra.WWHRS : '';
    const systemOptions = wwhrs && !hidden('WWHRS') ? wwhrsSystemOptions(elementIds, elementsById) : [];
    // A stored system that no Systems row holds stays visible, so the assessor can see and change it.
    const staleSystem = wwhrsSystem && !systemOptions.some((option) => option.value === wwhrsSystem)
      ? [{ value: wwhrsSystem, label: `${wwhrsSystem} (not in the model)` }] : [];
    // With one system the converter uses it for a blank choice (`link_shower_wwhrs`), so the choice shows only with two or more.
    const chooseSystem = systemOptions.length > 1 || staleSystem.length > 0;
    const onlySystem = wwhrs && !wwhrsSystem && shower
      ? rowDerivedDefaults(ctx.derivedDefaults, `/HotWaterDemand/Shower/${encodePointerToken(shower.name)}`)?.WWHRS
      : undefined;
    const onlySystemLabel = systemOptions.find((option) => option.value === onlySystem)?.label;
    return (
      <>
        {renderFieldLabel(fieldId('subcategory'), 'Type:', elementType, 'subcategory')}
        <div className="element-input" ref={registerBaseFieldRefs('subcategory')}>
          <StandardDropdown
            id={fieldId('subcategory')}
            value={hotWaterSubcategory}
            onChange={(value) => {
              const nextValue = value as HotWaterDemandElement['subcategory'];
              setHotWaterSubcategory(nextValue);
              commitExistingElementDraft({
                subcategory: nextValue,
                allow_low_flowrate: nextValue === 'MixerShower' ? allowLowFlowrate : undefined,
                // Only a mixer shower takes waste water heat recovery.
                ...(nextValue !== 'MixerShower' && WWHRS_KEYS.some((key) => key in extra) ? { extra_json: withoutWwhrs(extra) } : {}),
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
            {renderFieldLabel({ group: fieldId('allow_low_flowrate') }, 'Air pressure shower?', elementType, 'allow_low_flowrate')}
            <div className="element-input" ref={registerBaseFieldRefs('allow_low_flowrate')}>
              <YesNoControl
                labelledBy={fieldId('allow_low_flowrate')}
                value={allowLowFlowrate}
                onChange={(airPressure) => {
                  setAllowLowFlowrate(airPressure);
                  commitExistingElementDraft({ allow_low_flowrate: airPressure });
                }}
              />
            </div>
            {renderFieldLabel(fieldId('WWHRS_configuration'), 'Waste water heat recovery', elementType, 'WWHRS_configuration')}
            <div className="element-input" ref={registerBaseFieldRefs('WWHRS_configuration')}>
              <StandardDropdown
                id={fieldId('WWHRS_configuration')}
                value={wwhrs}
                onChange={(value) => {
                  // None clears the system with it: a system with nowhere to send the heat does nothing.
                  const rest = value ? { ...extra } : withoutWwhrs(extra);
                  delete rest.WWHRS_configuration;
                  commitExistingElementDraft({ extra_json: value ? { ...rest, WWHRS_configuration: value } : rest });
                }}
                options={WWHRS_OPTIONS}
                variant="ghost"
                size="md"
              />
              {onlySystemLabel && <SourceNote>{`Uses ${onlySystemLabel}, the only one`}</SourceNote>}
            </div>
            {wwhrs && !hidden('WWHRS') && chooseSystem && (
              <>
                {renderFieldLabel(fieldId('WWHRS'), 'Waste water heat recovery system', elementType, 'WWHRS')}
                <div className="element-input" ref={registerBaseFieldRefs('WWHRS')}>
                  <StandardDropdown
                    id={fieldId('WWHRS')}
                    value={wwhrsSystem}
                    onChange={(value) => {
                      const rest = { ...extra };
                      delete rest.WWHRS;
                      commitExistingElementDraft({ extra_json: value ? { ...rest, WWHRS: value } : rest });
                    }}
                    options={[{ value: '', label: 'Choose' }, ...systemOptions, ...staleSystem]}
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
            {renderFieldLabel(fieldId('size'), 'Size (L):', elementType)}
            <div className="element-input" ref={registerBaseFieldRefs('size')}>
              <StandardInput
                id={fieldId('size')}
                {...numericInputProps(sizeInput)}
                unit={fieldUnit('size')}
                required
                variant="ghost"
                size="md"
              />
            </div>
          </>
        )}
        {(hotWaterSubcategory === 'MixerShower' || hotWaterSubcategory === 'OtherWaterUseDetails') && (
          <>
            {renderFieldLabel(fieldId('flowrate'), 'Flowrate (L/min):', elementType)}
            <div className="element-input" ref={registerBaseFieldRefs('flowrate')}>
              <StandardInput
                id={fieldId('flowrate')}
                {...numericInputProps(flowrateInput)}
                unit={fieldUnit('flowrate')}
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
            {renderFieldLabel(fieldId('rated_power'), 'Rated power:', elementType, 'rated_power')}
            <div className="element-input" ref={registerBaseFieldRefs(['ratedPower', 'rated_power'])}>
              <StandardInput
                id={fieldId('rated_power')}
                {...numericInputProps(ratedPowerInput)}
                unit={fieldUnit('rated_power')}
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
