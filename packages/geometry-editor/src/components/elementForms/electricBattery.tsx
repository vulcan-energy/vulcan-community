// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// ElectricBattery form family, moved verbatim from ElementCreator's five
// inline structures. The legacy element and global hydrate branches were
// byte-identical, so one hydrate covers both.

import { useState } from 'react';
import type { Element } from '../../geometry/types';
import { roundToTwoDecimals } from '../../geometry/constants';
import { FieldValidationIndicator } from '../ValidationIndicator';
import { StandardInput } from '../StandardInput';
import { CompactSegmentedControl, YesNoControl } from '../WindowDetailControls';
import { SourceNote } from '../FieldSource';
import { useTargetRules } from '../../hooks/useTargetRules';
import { elementSchemaTakesField } from '../../lib/schemaCache';
import { hemieFieldLabel } from '../../lib/hemieFabric';
import { issuePathSegments } from '../../lib/issueTarget';
import { rowDerivedDefaults } from '../../lib/systemSchemaFlatten';
import { encodePointerToken } from '../../lib/schemaRefResolver';
import { numericInputProps, readExtraJsonRecord, useDecimalInput } from './formPrimitives';
import type { ElementFormModule, ElementFormStateCtx } from './types';

/**
 * The supply a battery charges from, as the converter links it (`builder.rs`
 * `battery_energy_supply`): the one it names, else mains electricity. `batteryEnergySupply.test.ts`
 * holds the default to the converter's.
 */
export const batteryEnergySupply = (extra: Readonly<Record<string, unknown>>): string =>
  typeof extra.EnergySupply === 'string' && extra.EnergySupply ? extra.EnergySupply : 'mains elec';

type BatteryLocation = '' | 'inside' | 'outside';

export interface ElectricBatteryFormState {
  batteryCapacityInput: ReturnType<typeof useDecimalInput>;
  batteryEfficiencyInput: ReturnType<typeof useDecimalInput>;
  batteryLocation: BatteryLocation;
  setBatteryLocation: (value: BatteryLocation) => void;
  /** The target takes age, grid charging and grid export (TargetRules.batteryGridInputs). */
  gridInputs: boolean;
  /** The target's battery schema takes capacity and efficiency; a HEM Database product states its own. */
  ratingInputs: boolean;
  /** The selected battery's `extra_json`, where age, grid charging, grid export and the supply's grid import limit are stored. */
  extra: Record<string, unknown>;
  commitExtra: (key: string, value: unknown) => void;
}

function useFormState(ctx: ElementFormStateCtx): ElectricBatteryFormState {
  const batteryCapacityInput = useDecimalInput('', ctx.commitElementNumericField('capacity'), { commitOnChange: true });
  const batteryEfficiencyInput = useDecimalInput('', ctx.commitElementNumericField('charge_discharge_efficiency_round_trip'), { commitOnChange: true });
  const [batteryLocation, setBatteryLocation] = useState<BatteryLocation>('');
  const { batteryGridInputs: gridInputs } = useTargetRules();
  const ratingInputs = elementSchemaTakesField(ctx.schemaPort, 'ElectricBattery', 'charge_discharge_efficiency_round_trip');
  const extra = readExtraJsonRecord(ctx.selection ? ctx.getElementById(ctx.selection.id)?.extra_json : undefined);
  const commitExtra = (key: string, value: unknown) => {
    const next = { ...extra };
    if (value === undefined) delete next[key];
    else next[key] = value;
    ctx.commitExistingElementDraft({ extra_json: Object.keys(next).length ? next : undefined } as Partial<Element>);
  };
  return { batteryCapacityInput, batteryEfficiencyInput, batteryLocation, setBatteryLocation, gridInputs, ratingInputs, extra, commitExtra };
}

const LOCATIONS: Array<{ value: 'inside' | 'outside'; label: string }> = [{ value: 'inside', label: 'Inside' }, { value: 'outside', label: 'Outside' }];

const booleanOrUndefined = (value: unknown) => (typeof value === 'boolean' ? value : undefined);

export const electricBatteryFormModule: ElementFormModule<ElectricBatteryFormState> = {
  type: 'ElectricBattery',
  useFormState,

  hydrate(state, element) {
    if (element.type !== 'ElectricBattery') return;
    const capacity =
      'capacity' in element && typeof element.capacity === 'number'
        ? roundToTwoDecimals(element.capacity)
        : (element.capacity ?? '');
    const efficiency =
      'charge_discharge_efficiency_round_trip' in element &&
      typeof element.charge_discharge_efficiency_round_trip === 'number'
        ? roundToTwoDecimals(element.charge_discharge_efficiency_round_trip)
        : (element.charge_discharge_efficiency_round_trip ?? '');

    state.batteryCapacityInput.setValue(capacity);
    state.batteryEfficiencyInput.setValue(efficiency);
    state.setBatteryLocation(
      'battery_location' in element && element.battery_location
        ? element.battery_location
        : ''
    );
  },

  reset() {
    // Legacy resetFormFields never reset battery state; preserved as-is.
  },

  renderPanel(state, ctx) {
    const { batteryCapacityInput, batteryEfficiencyInput, batteryLocation, setBatteryLocation, gridInputs, ratingInputs, extra, commitExtra } = state;
    const {
      elementType,
      fieldUnit,
      fieldId,
      renderFieldLabel,
      renderFieldLabelWithComparisonIndicator,
      registerBaseFieldRefs,
      getFieldValidationIssue,
      globalComparisonFieldIndicators,
      commitExistingElementDraft,
    } = ctx;
    // A choice the battery leaves blank shows the conversion's default, chosen, with its source. A Yes/No or
    // segmented answer is a `group` the label names.
    const label = (key: string, defaulted = false, group = false) => renderFieldLabel(group ? { group: fieldId(key) } : fieldId(key),
      hemieFieldLabel(key), elementType, key, defaulted ? <SourceNote>default</SourceNote> : undefined);
    // The conversion's defaults for a field the battery leaves blank (`epc_mappings.rs`), on the battery's supply.
    const supply = batteryEnergySupply(extra);
    // HEM:EPC holds two or more batteries on one supply by place and name, and one battery on the supply itself (`builder.rs` `battery_path`).
    const selected = ctx.selection ? ctx.getElementById(ctx.selection.id) : undefined;
    const at = `/EnergySupply/${encodePointerToken(supply)}/ElectricBattery`;
    const own = ctx.derivedDefaults?.find(({ path }) => path.startsWith(`${at}/`) && issuePathSegments(path)[3] === selected?.name);
    const derived = rowDerivedDefaults(ctx.derivedDefaults, own?.path ?? at) ?? {};
    const shownLocation = batteryLocation || (LOCATIONS.find((option) => option.value === derived.battery_location)?.value ?? '');
    // The supply's import limit applies only while a battery on the supply can charge from the grid.
    // A battery's charging is its own pick, else the conversion's default (shared by the supply's
    // batteries); where neither is known, the limit stays.
    const onSupply = Object.values(ctx.elementsById).filter((other) => other.type === 'ElectricBattery'
      && batteryEnergySupply(readExtraJsonRecord(other.extra_json)) === supply);
    const charges = (other: Element) => {
      const own = readExtraJsonRecord(other.extra_json).grid_charging_possible;
      return typeof own === 'boolean' ? own : typeof derived.grid_charging_possible === 'boolean' ? derived.grid_charging_possible : true;
    };
    const supplyCharges = onSupply.some(charges);
    // The supply has one limit: a battery that states none takes the one another battery on the supply states.
    const limitFrom = onSupply.find((other) => typeof readExtraJsonRecord(other.extra_json).power_limit_battery_import === 'number');
    const gridLabels = gridInputs ? {
      age: label('battery_age', typeof extra.battery_age !== 'number' && derived.battery_age !== undefined),
      charging: label('grid_charging_possible', typeof extra.grid_charging_possible !== 'boolean' && typeof derived.grid_charging_possible === 'boolean', true),
      exporting: label('grid_exporting_possible', typeof extra.grid_exporting_possible !== 'boolean' && typeof derived.grid_exporting_possible === 'boolean', true),
      importLimit: renderFieldLabel(fieldId('power_limit_battery_import'), hemieFieldLabel('power_limit_battery_import'), elementType, 'power_limit_battery_import',
        typeof extra.power_limit_battery_import === 'number' ? undefined : <SourceNote>{limitFrom ? `from ${limitFrom.name}` : 'default'}</SourceNote>),
    } : null;
    return (
      <>
        {ratingInputs && <>
        {renderFieldLabelWithComparisonIndicator(fieldId('capacity'), 'Capacity (kWh):', elementType, globalComparisonFieldIndicators.capacity)}
        <div className="element-input" ref={registerBaseFieldRefs('capacity')}>
          <StandardInput
            id={fieldId('capacity')}
            {...numericInputProps(batteryCapacityInput)}
            unit={fieldUnit('capacity')}
            variant="ghost"
            size="md"
            className="flex-1"
          />
          <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('capacity', batteryCapacityInput.value)} issue={getFieldValidationIssue('capacity', batteryCapacityInput.value) || undefined} />
        </div>
        {renderFieldLabel(fieldId('charge_discharge_efficiency_round_trip'), 'Round-trip efficiency:', elementType, 'charge_discharge_efficiency_round_trip')}
        <div className="element-input" ref={registerBaseFieldRefs('charge_discharge_efficiency_round_trip')}>
          <StandardInput
            id={fieldId('charge_discharge_efficiency_round_trip')}
            {...numericInputProps(batteryEfficiencyInput)}
            unit={fieldUnit('charge_discharge_efficiency_round_trip')}
            variant="ghost"
            size="md"
            className="flex-1"
          />
          <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('charge_discharge_efficiency_round_trip', batteryEfficiencyInput.value)} issue={getFieldValidationIssue('charge_discharge_efficiency_round_trip', batteryEfficiencyInput.value) || undefined} />
        </div>
        </>}
        {label('battery_location', !batteryLocation && shownLocation !== '', true)}
        <div className="element-input" ref={registerBaseFieldRefs(['batteryLocation', 'battery_location'])}>
          <CompactSegmentedControl<'inside' | 'outside' | ''>
            labelledBy={fieldId('battery_location')}
            value={shownLocation}
            onChange={(nextValue) => {
              // Picking the answer shown keeps a blank location following the default, as a Yes/No answer does.
              if (nextValue === shownLocation || !nextValue) return;
              setBatteryLocation(nextValue);
              commitExistingElementDraft({ battery_location: nextValue });
            }}
            options={LOCATIONS}
          />
        </div>
        {gridLabels && (
          <>
            {gridLabels.age}
            <div className="element-input" ref={registerBaseFieldRefs('battery_age')}>
              <StandardInput
                id={fieldId('battery_age')}
                type="number"
                value={typeof extra.battery_age === 'number' ? String(extra.battery_age) : ''}
                unit={fieldUnit('battery_age')}
                onChange={(event) => {
                  const value = event.target.value.trim();
                  commitExtra('battery_age', value === '' || !Number.isFinite(Number(value)) ? undefined : Number(value));
                }}
                placeholder={derived.battery_age === undefined ? undefined : String(derived.battery_age)}
                variant="ghost"
                size="md"
                className="flex-1"
              />
            </div>
            {gridLabels.charging}
            <div className="element-input" ref={registerBaseFieldRefs('grid_charging_possible')}>
              <YesNoControl
                labelledBy={fieldId('grid_charging_possible')}
                value={booleanOrUndefined(extra.grid_charging_possible) ?? booleanOrUndefined(derived.grid_charging_possible)}
                onChange={(value) => commitExtra('grid_charging_possible', value)}
              />
            </div>
            {gridLabels.exporting}
            <div className="element-input" ref={registerBaseFieldRefs('grid_exporting_possible')}>
              <YesNoControl
                labelledBy={fieldId('grid_exporting_possible')}
                value={booleanOrUndefined(extra.grid_exporting_possible) ?? booleanOrUndefined(derived.grid_exporting_possible)}
                onChange={(value) => commitExtra('grid_exporting_possible', value)}
              />
            </div>
            {supplyCharges && <>
            {gridLabels.importLimit}
            <div className="element-input" ref={registerBaseFieldRefs('power_limit_battery_import')}>
              <StandardInput
                id={fieldId('power_limit_battery_import')}
                type="number"
                value={typeof extra.power_limit_battery_import === 'number' ? String(extra.power_limit_battery_import) : ''}
                onChange={(event) => {
                  const value = event.target.value.trim();
                  commitExtra('power_limit_battery_import', value === '' || !Number.isFinite(Number(value)) ? undefined : Number(value));
                }}
                placeholder={limitFrom ? String(readExtraJsonRecord(limitFrom.extra_json).power_limit_battery_import) : 'No limit'}
                variant="ghost"
                size="md"
                className="flex-1"
              />
            </div>
            </>}
          </>
        )}
      </>
    );
  },
};
