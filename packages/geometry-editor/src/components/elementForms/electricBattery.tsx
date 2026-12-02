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
import { rowDerivedDefaults } from '../../lib/systemSchemaFlatten';
import { encodePointerToken } from '../../lib/schemaRefResolver';
import { decimalInputProps, readExtraJsonRecord, useDecimalInput } from './formPrimitives';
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
  /** Existing building: HEMIE gives the supply's grid import limit a default; a new build has none. */
  constructionBands: boolean;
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
  const { batteryGridInputs: gridInputs, constructionBands } = useTargetRules();
  const ratingInputs = elementSchemaTakesField(ctx.schemaPort, 'ElectricBattery', 'charge_discharge_efficiency_round_trip');
  const extra = readExtraJsonRecord(ctx.selection ? ctx.getElementById(ctx.selection.id)?.extra_json : undefined);
  const commitExtra = (key: string, value: unknown) => {
    const next = { ...extra };
    if (value === undefined) delete next[key];
    else next[key] = value;
    ctx.commitExistingElementDraft({ extra_json: Object.keys(next).length ? next : undefined } as Partial<Element>);
  };
  return { batteryCapacityInput, batteryEfficiencyInput, batteryLocation, setBatteryLocation, gridInputs, constructionBands, ratingInputs, extra, commitExtra };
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
    const { batteryCapacityInput, batteryEfficiencyInput, batteryLocation, setBatteryLocation, gridInputs, constructionBands, ratingInputs, extra, commitExtra } = state;
    const {
      elementType,
      fieldUnit,
      renderFieldLabel,
      renderFieldLabelWithComparisonIndicator,
      registerBaseFieldRefs,
      getFieldValidationIssue,
      globalComparisonFieldIndicators,
      commitExistingElementDraft,
    } = ctx;
    // A choice the battery leaves blank shows the conversion's default, chosen, with its source.
    const label = (key: string, defaulted = false) => renderFieldLabel(hemieFieldLabel(key), elementType, key,
      defaulted ? <SourceNote>default</SourceNote> : undefined);
    // The conversion's defaults for a field the battery leaves blank (`epc_mappings.rs`), on the battery's supply.
    const supply = batteryEnergySupply(extra);
    const derived = rowDerivedDefaults(ctx.derivedDefaults, `/EnergySupply/${encodePointerToken(supply)}/ElectricBattery`) ?? {};
    const shownLocation = batteryLocation || (LOCATIONS.find((option) => option.value === derived.battery_location)?.value ?? '');
    // The supply's import limit applies only while a battery on the supply can charge from the grid.
    // A battery's charging is its own pick, else the conversion's default (shared by the supply's
    // batteries); where neither is known, the limit stays.
    const charges = (other: Element) => {
      const otherExtra = readExtraJsonRecord(other.extra_json);
      if (batteryEnergySupply(otherExtra) !== supply) return false;
      const own = otherExtra.grid_charging_possible;
      return typeof own === 'boolean' ? own : typeof derived.grid_charging_possible === 'boolean' ? derived.grid_charging_possible : true;
    };
    const supplyCharges = Object.values(ctx.elementsById).some((other) => other.type === 'ElectricBattery' && charges(other));
    const gridLabels = gridInputs ? {
      age: label('battery_age', typeof extra.battery_age !== 'number' && derived.battery_age !== undefined),
      charging: label('grid_charging_possible', typeof extra.grid_charging_possible !== 'boolean' && typeof derived.grid_charging_possible === 'boolean'),
      exporting: label('grid_exporting_possible', typeof extra.grid_exporting_possible !== 'boolean' && typeof derived.grid_exporting_possible === 'boolean'),
      importLimit: label('power_limit_battery_import', typeof extra.power_limit_battery_import !== 'number'),
    } : null;
    return (
      <>
        {ratingInputs && <>
        {renderFieldLabelWithComparisonIndicator('Capacity (kWh):', elementType, globalComparisonFieldIndicators.capacity)}
        <div className="element-input" ref={registerBaseFieldRefs('capacity')}>
          <StandardInput
            {...decimalInputProps(batteryCapacityInput)}
            unit={fieldUnit('capacity')}
            step="0.1"
            min="0"
            max="50"
            variant="ghost"
            size="md"
            className="flex-1"
          />
          <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('capacity', batteryCapacityInput.value)} issue={getFieldValidationIssue('capacity', batteryCapacityInput.value) || undefined} />
        </div>
        {renderFieldLabel('Round-trip efficiency:', elementType, 'charge_discharge_efficiency_round_trip')}
        <div className="element-input" ref={registerBaseFieldRefs('charge_discharge_efficiency_round_trip')}>
          <StandardInput
            {...decimalInputProps(batteryEfficiencyInput)}
            unit={fieldUnit('charge_discharge_efficiency_round_trip')}
            step="0.01"
            min="0"
            max="1"
            variant="ghost"
            size="md"
            className="flex-1"
          />
          <FieldValidationIndicator hasIssue={!!getFieldValidationIssue('charge_discharge_efficiency_round_trip', batteryEfficiencyInput.value)} issue={getFieldValidationIssue('charge_discharge_efficiency_round_trip', batteryEfficiencyInput.value) || undefined} />
        </div>
        </>}
        {label('battery_location', !batteryLocation && shownLocation !== '')}
        <div className="element-input" ref={registerBaseFieldRefs(['batteryLocation', 'battery_location'])}>
          <CompactSegmentedControl<'inside' | 'outside' | ''>
            ariaLabel={hemieFieldLabel('battery_location')}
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
                type="number"
                value={typeof extra.battery_age === 'number' ? String(extra.battery_age) : ''}
                unit={fieldUnit('battery_age')}
                onChange={(event) => {
                  const value = event.target.value.trim();
                  commitExtra('battery_age', value === '' || !Number.isFinite(Number(value)) ? undefined : Number(value));
                }}
                placeholder={derived.battery_age === undefined ? undefined : String(derived.battery_age)}
                min="0"
                variant="ghost"
                size="md"
                className="flex-1"
              />
            </div>
            {gridLabels.charging}
            <div className="element-input" ref={registerBaseFieldRefs('grid_charging_possible')}>
              <YesNoControl
                ariaLabel={hemieFieldLabel('grid_charging_possible')}
                value={booleanOrUndefined(extra.grid_charging_possible) ?? booleanOrUndefined(derived.grid_charging_possible)}
                onChange={(value) => commitExtra('grid_charging_possible', value)}
              />
            </div>
            {gridLabels.exporting}
            <div className="element-input" ref={registerBaseFieldRefs('grid_exporting_possible')}>
              <YesNoControl
                ariaLabel={hemieFieldLabel('grid_exporting_possible')}
                value={booleanOrUndefined(extra.grid_exporting_possible) ?? booleanOrUndefined(derived.grid_exporting_possible)}
                onChange={(value) => commitExtra('grid_exporting_possible', value)}
              />
            </div>
            {supplyCharges && <>
            {gridLabels.importLimit}
            <div className="element-input" ref={registerBaseFieldRefs('power_limit_battery_import')}>
              <StandardInput
                type="number"
                value={typeof extra.power_limit_battery_import === 'number' ? String(extra.power_limit_battery_import) : ''}
                onChange={(event) => {
                  const value = event.target.value.trim();
                  commitExtra('power_limit_battery_import', value === '' || !Number.isFinite(Number(value)) ? undefined : Number(value));
                }}
                // Blank: an existing building takes DESNZ's 18.4 kW; a new build has no limit.
                placeholder={constructionBands ? '18.4' : 'No limit'}
                min="0"
                step="any"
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
