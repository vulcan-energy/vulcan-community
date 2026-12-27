// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { useGeometryStoreApi } from '../stores/geometryStore';
import { goToTarget } from './canvas/elementsZonesPanelModel';
import { StandardDropdown } from './StandardDropdown';
import { readRecord } from '../lib/jsonTypes';
import { collectHeatSourceWetNameLabelsFromProject, collectHeatSourceWetNamesFromProject } from '../lib/heatSourceWetNamesFromProject';
import type { Element, System } from '../geometry/types';
import { Tooltip } from './Tooltip';
import { CYLINDER_HEATER_LABELS } from '../lib/systemAdvancedUischema';
import { LitButton } from './FieldSource';

const IMMERSION_VALUE = '__dhw_immersion__';
const HEATER_KINDS = CYLINDER_HEATER_LABELS;
const HWOHP_VALUE = '__dhw_hwonly_heat_pump__';
// HEM:EPC only: the collector is a HEM Database product (picked on the heater), and its other
// inputs are typed on the heater's fields. An existing building leaves the rest to the defaults.
const SOLAR_VALUE = '__dhw_solar_thermal__';
const SOLAR_KEY = 'solar_thermal';

// A new heater holds only its type (UI_Conventions §2). Its supply takes the only electricity
// supply (`fill_single_candidates`), HEM:EPC fills its positions and a heat pump coil's flow
// limit with their defaults (`apply_desnz_defaults`), and each other input the target needs asks
// on its field.

// Generic example data, not a product: upstream FHS example DESN-H-End-02-HP-cMEV-HWOHP.json,
// `HotWaterSource."hw cylinder".HeatSource.hwo_hps` (renamed `hwo_hp`), epb-hem-wrapper-fhs rev
// c5ba2673fbd886cfe4fb528f61b376bdf406ebbd (pinned at hem_fhs_upstream/). Copyright (c) 2026 Crown
// Copyright (Ministry of Housing, Communities and Local Government), MIT licence. Same values as
// the shipped `hot_water_source/hwo_heat_pump_cylinder` preset. Written only when the assessor
// presses "Use the HEM:FHS example values"; its supply stays the converter's to fill.
const HWOHP_KEY = 'hwo_hp';
export const HWOHP_FHS_EXAMPLE: Readonly<Record<string, unknown>> = {
  power_max: 5.0,
  tank_volume_declared: 100.0,
  daily_losses_declared: 1.05,
  heat_exchanger_surface_area_declared: 1.5,
  in_use_factor_mismatch: 0.6,
  heater_position: 0.1,
  thermostat_position: 0.33,
  test_data: {
    M: {
      cop_dhw: 2.5,
      energy_input_measured: 2.338,
      hw_tapping_prof_daily_total: 5.845,
      hw_vessel_loss_daily: 2.0,
      power_standby: 0.02,
    },
  },
};

export const DhwStorageHeatSourcePicker: React.FC<{
  elementsById: Record<string, Element>;
  systemElement: System;
  onPatchExtraJson: (fn: (prev: Record<string, unknown>) => Record<string, unknown>) => void;
  flat?: boolean;
  /** HEM:EPC: offers solar thermal, and no HEM:FHS example values (its products hold them). */
  epcDefaulted?: boolean;
  /** The tanks' section: the cylinder, or a pre-heated water source (a solar pre-heat tank). */
  section?: 'HotWaterSource' | 'PreHeatedWaterSource';
}> = ({ elementsById, systemElement, onPatchExtraJson, flat, epcDefaulted = false, section = 'HotWaterSource' }) => {
  const preHeated = section === 'PreHeatedWaterSource';
  const geometryStore = useGeometryStoreApi();
  // The heater picked to add: a keyboard moving through a closed select changes it, so adding waits for "Add".
  const [choices, setChoices] = React.useState<Record<string, string>>({});
  const wetNames = collectHeatSourceWetNamesFromProject(elementsById);
  const wetLabels = collectHeatSourceWetNameLabelsFromProject(elementsById);
  // A tank not yet typed (a new one) is still a storage tank.
  const tanks = Object.entries(readRecord(readRecord(systemElement.extra_json)[section]))
    .filter(([, tank]) => readRecord(tank).type === 'StorageTank' || (preHeated && readRecord(tank).type === undefined));
  const patchHeaters = (tankName: string, update: (heaters: Record<string, unknown>) => Record<string, unknown>) => {
    onPatchExtraJson((prev) => {
      const sources = readRecord(prev[section]);
      const tank = readRecord(sources[tankName]);
      return { ...prev, [section]: { ...sources, [tankName]: { ...tank, HeatSource: update(readRecord(tank.HeatSource)) } } };
    });
  };
  const addHeater = (tankName: string, choice: string) => {
    if (!choice) return;
    onPatchExtraJson((prev) => {
      const sources = readRecord(prev[section]);
      const tank = readRecord(sources[tankName]);
      const heaters = readRecord(tank.HeatSource);
      const usedNames = new Set(Object.values(elementsById).flatMap((element) => ['HotWaterSource', 'PreHeatedWaterSource'].flatMap((key) =>
        Object.values(readRecord(readRecord(element.extra_json)[key])).flatMap((source) => Object.keys(readRecord(readRecord(source).HeatSource))),
      )));
      Object.values(sources).forEach((source) => Object.keys(readRecord(readRecord(source).HeatSource)).forEach((key) => usedNames.add(key)));
      const base = choice === IMMERSION_VALUE ? 'immersion' : choice === HWOHP_VALUE ? HWOHP_KEY : choice === SOLAR_VALUE ? SOLAR_KEY : 'linked_heat_source';
      let name = base;
      for (let i = 2; usedNames.has(name); i++) name = `${base}_${i}`;
      const heater = choice === IMMERSION_VALUE ? { type: 'ImmersionHeater' }
        : choice === HWOHP_VALUE ? { type: 'HeatPump_HWOnly' }
        : choice === SOLAR_VALUE ? { type: 'SolarThermalSystem' }
        : { type: 'HeatSourceWet', name: choice.slice(4) };
      return { ...prev, [section]: { ...sources, [tankName]: { ...tank, HeatSource: { ...heaters, [name]: heater } } } };
    });
    setChoices((current) => ({ ...current, [tankName]: '' }));
  };
  if (!tanks.length) return null;
  return <div style={{ marginBottom: flat ? 10 : 'var(--spacing-md)' }}>
    {tanks.map(([tankName, value]) => {
      const heaters = readRecord(readRecord(value).HeatSource);
      // With none, the run's own check asks for one here, under the row (`FieldIssueMessages`).
      const none = !Object.keys(heaters).length;
      return <div key={tankName} data-cylinder-heaters data-field-key="HeatSource" style={{ display: 'grid', gap: 6 }}>
        <div className="element-label">{tanks.length > 1 ? `${tankName} · Heated by` : 'Heated by'}</div>
        {/* One row per heater: a coil reads "Coil from <its heat source>", the source a link to it. */}
        {Object.entries(heaters).map(([name, value], _, all) => {
          const heater = readRecord(value);
          const linked = heater.type === 'HeatSourceWet'
            ? Object.values(elementsById).find((element) => !element.isPlaceholder && Object.prototype.hasOwnProperty.call(readRecord(readRecord(element.extra_json).HeatSourceWet), String(heater.name)))
            : undefined;
          // The heater as its row reads, never its key: a second heater of the same kind takes its number.
          const shown = (entry: unknown) => `${HEATER_KINDS[String(readRecord(entry).type)] ?? 'Heater'}${readRecord(entry).type === 'HeatSourceWet' ? ` from ${wetLabels[String(readRecord(entry).name)] ?? 'its heat source'}` : ''}`;
          const twins = all.filter(([, other]) => shown(other) === shown(value));
          const removeLabel = `Remove ${shown(value).replace(/^\w/, (c) => c.toLowerCase())}${twins.length > 1 ? ` ${twins.findIndex(([key]) => key === name) + 1}` : ''}`;
          return <div key={name} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ flex: 1, overflowWrap: 'anywhere' }}>
              {HEATER_KINDS[String(heater.type)] ?? String(heater.type ?? 'Unknown heater')}
              {linked ? <> from <LitButton className="field-source-note__link" lightIds={[linked.id]} onClick={() => goToTarget({ ...geometryStore.getState(), elementsById }, { elementId: linked.id })}>{linked.name}</LitButton></> : null}
            </span>
            {heater.type === 'HeatPump_HWOnly' && !epcDefaulted && <button type="button" className="btn btn-nav btn-small" onClick={() => patchHeaters(tankName, (current) => ({ ...current, [name]: { ...readRecord(current[name]), ...HWOHP_FHS_EXAMPLE } }))}>Use the HEM:FHS example values</button>}
            {heater.type === 'HeatPump_HWOnly' && !epcDefaulted && <button type="button" className="btn btn-nav btn-small" onClick={() => patchHeaters(tankName, (current) => {
              const data = readRecord(readRecord(current[name]).test_data);
              const testData = Object.prototype.hasOwnProperty.call(data, 'L') ? Object.fromEntries(Object.entries(data).filter(([key]) => key !== 'L')) : { ...data, L: {} };
              return { ...current, [name]: { ...readRecord(current[name]), test_data: testData } };
            })}>{Object.prototype.hasOwnProperty.call(readRecord(heater.test_data), 'L') ? 'Remove profile L' : 'Add profile L'}</button>}
            <Tooltip tier="hint">
              <button type="button" className="btn btn-nav btn-small" aria-label={removeLabel} onClick={() => patchHeaters(tankName, (current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== name)))}>×</button>
            </Tooltip>
            {/* A coil whose heat source is gone reads "Coil": its Heat source field below shows the name as missing. */}
          </div>;
        })}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <StandardDropdown value={choices[tankName] ?? ''} onChange={(value) => setChoices((current) => ({ ...current, [tankName]: value || '' }))} aria-label={`Heater to add to ${tankName}`} options={[
          { value: IMMERSION_VALUE, label: 'Immersion heater' },
          { value: HWOHP_VALUE, label: 'Hot-water-only heat pump' },
          ...(epcDefaulted || preHeated ? [{ value: SOLAR_VALUE, label: 'Solar thermal' }] : []),
          ...wetNames.map((name) => ({ value: `wet:${name}`, label: `Coil from ${wetLabels[name] ?? name}` })),
        ]} placeholder={none ? 'Choose' : 'Add a heater'} size="md" variant="ghost" />
        {choices[tankName] ? <button type="button" className="btn btn-nav btn-small" onClick={() => addHeater(tankName, choices[tankName]!)}>Add</button> : null}
        </div>
      </div>;
    })}
  </div>;
};
