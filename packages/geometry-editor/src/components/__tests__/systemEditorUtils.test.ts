// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element, System } from '../../geometry/types';
import { describe, expect, it } from 'vitest';
import { unavailableGeometryWorkspaceResourcePort, type GeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import {
  buildSpaceHeatSystemSampleBaselineExtraJson,
  buildSpaceHeatSystemPresetExtraJson,
  firstSpaceHeatSystemType,
  getSystemElementSourceFromState,
  systemExtraJsonIsMeaningfulSampleSide,
  hotWaterPresetExtraJson,
  onlyHeatSourceLinkPaths,
  onlyHeatSourceName,
  hotWaterSampleBaselineExtraJson,
  isWetDistributionSpaceHeatSystem,
  listPlacedPresetOptions,
  placedSystemPreset,
  spaceHeatSystemUsesHeatSourceWet,
  systemPresetPatch,
  updateSpaceHeatSystemHeatSourceNameInExtraJson,
  ventilationPresetPatch,
  withoutPresetPrimaryPipework,
} from '../systemEditorUtils';
import { defaultCoordsMarker } from '../../lib/overrideProvenance';

// A plant system placed on the plan holds only the editor's own keys: choosing its category clears nothing, so no confirm.
describe('a new plant system holds no inputs', () => {
  it('reads the placed point marker and source tag as editor keys, not inputs', () => {
    const placed = { ...defaultCoordsMarker([{ x: 1, y: 2 }]), _system_source: 'presets' };
    expect(systemExtraJsonIsMeaningfulSampleSide(placed)).toBe(false);
    expect(getSystemElementSourceFromState(undefined, defaultCoordsMarker([{ x: 1, y: 2 }]))).toBe('presets');
    expect(systemExtraJsonIsMeaningfulSampleSide({ ...placed, HeatSourceWet: { hp: { type: 'HeatPump' } } })).toBe(true);
  });
});

describe('systemEditorUtils SpaceHeatSystem preset shaping', () => {
  const wetDistributionPreset = {
    SpaceHeatSystem: {
      'Space heating': {
        type: 'WetDistribution',
        thermal_mass: 0.14,
        emitters: [{ wet_emitter_type: 'Radiator' }],
        temp_diff_emit_dsgn: 10,
        variable_flow: true,
        min_flow_rate: 3,
        max_flow_rate: 18,
        HeatSource: {
          name: 'hp',
          temp_flow_limit_upper: 65,
        },
        ecodesign_controller: {
          ecodesign_control_class: 2,
          min_outdoor_temp: -4,
          max_outdoor_temp: 20,
          min_flow_temp: 30,
        },
        design_flow_temp: 55,
      },
    },
  };

  it('normalizes a library preset to the authored SpaceHeatSystem key used by the editor', () => {
    expect(
      buildSpaceHeatSystemPresetExtraJson(
        wetDistributionPreset,
        'Zone 1 UFH system',
        'Zone 1',
        'Heat pump 1',
      ),
    ).toEqual({
      SpaceHeatSystem: {
        'Zone 1 UFH system': {
          type: 'WetDistribution',
          thermal_mass: 0.14,
          temp_diff_emit_dsgn: 10,
          variable_flow: true,
          min_flow_rate: 3,
          max_flow_rate: 18,
          HeatSource: {
            name: 'Heat pump 1',
            temp_flow_limit_upper: 65,
          },
          ecodesign_controller: {
            ecodesign_control_class: 2,
            min_outdoor_temp: -4,
            max_outdoor_temp: 20,
            min_flow_temp: 30,
          },
          design_flow_temp: 55,
          Zone: 'Zone 1',
        },
      },
    });
  });

  it('updates the HeatSourceWet reference without replacing the authored system key', () => {
    const extraJson = buildSpaceHeatSystemPresetExtraJson(
      wetDistributionPreset,
      'Zone 1 UFH system',
      'Zone 1',
      'Heat pump 1',
    );

    expect(
      updateSpaceHeatSystemHeatSourceNameInExtraJson(
        extraJson,
        'Zone 1 UFH system',
        'Heat pump 2',
      ),
    ).toMatchObject({
      SpaceHeatSystem: {
        'Zone 1 UFH system': {
          HeatSource: {
            name: 'Heat pump 2',
            temp_flow_limit_upper: 65,
          },
        },
      },
    });
  });

  it('preserves direct-electric preset shape when building sample baselines', () => {
    const directElectricPreset = {
      SpaceHeatSystem: {
        instant_elec_heater: {
          type: 'InstantElecHeater',
          EnergySupply: 'mains elec',
          rated_power: 2.5,
        },
      },
    };

    expect(
      buildSpaceHeatSystemSampleBaselineExtraJson(
        directElectricPreset,
        {},
        'Instant electric heater',
        'Zone 1',
        'Heat pump 1',
      ),
    ).toEqual(directElectricPreset);
  });

  it('sets direct-electric Zone from the selected canvas zone when the preset has a Zone field', () => {
    const storageHeaterPreset = {
      SpaceHeatSystem: {
        elec_storage_heater: {
          type: 'ElecStorageHeater',
          EnergySupply: 'mains elec',
          Zone: 'Living',
          pwr_in: 2.5,
        },
      },
    };

    expect(
      buildSpaceHeatSystemSampleBaselineExtraJson(
        storageHeaterPreset,
        {},
        'Storage heater',
        'Zone 1',
        null,
      ),
    ).toEqual({
      SpaceHeatSystem: {
        elec_storage_heater: {
          type: 'ElecStorageHeater',
          EnergySupply: 'mains elec',
          Zone: 'Zone 1',
          pwr_in: 2.5,
        },
      },
    });
  });

  it('uses the current authored system key for direct-electric sample baselines when present', () => {
    const directElectricPreset = {
      SpaceHeatSystem: {
        instant_elec_heater: {
          type: 'InstantElecHeater',
          EnergySupply: 'mains elec',
          rated_power: 2.5,
        },
      },
    };

    expect(
      buildSpaceHeatSystemSampleBaselineExtraJson(
        directElectricPreset,
        {
          SpaceHeatSystem: {
            'Edited dry system': {
              type: 'InstantElecHeater',
            },
          },
        },
        'Instant electric heater',
        'Zone 1',
        'Heat pump 1',
      ),
    ).toEqual({
      SpaceHeatSystem: {
        'Edited dry system': {
          type: 'InstantElecHeater',
          EnergySupply: 'mains elec',
          rated_power: 2.5,
        },
      },
    });
  });

  it('normalizes WarmAir presets to the authored system key and linked heat source', () => {
    const warmAirPreset = {
      SpaceHeatSystem: {
        'Warm air heat pump': {
          type: 'WarmAir',
          temp_diff_emit_dsgn: 10,
          frac_convective: 0.9,
          Zone: 'Preset zone',
          HeatSource: {
            name: 'a2a_hp',
            temp_flow_limit_upper: 65,
          },
        },
      },
    };

    expect(
      buildSpaceHeatSystemSampleBaselineExtraJson(
        warmAirPreset,
        {},
        'Living warm air',
        'Zone 1',
        'custom_a2a',
      ),
    ).toEqual({
      SpaceHeatSystem: {
        'Living warm air': {
          type: 'WarmAir',
          temp_diff_emit_dsgn: 10,
          frac_convective: 0.9,
          HeatSource: {
            name: 'custom_a2a',
            temp_flow_limit_upper: 65,
          },
        },
      },
    });
  });

  it('drops the WarmAir preset\'s sample heat source name when the model has no heat source, or several', () => {
    const warmAirPreset = {
      SpaceHeatSystem: {
        'Warm air heat pump': {
          type: 'WarmAir',
          temp_diff_emit_dsgn: 10,
          frac_convective: 0.9,
          HeatSource: {
            name: 'a2a_hp',
            temp_flow_limit_upper: 65,
          },
        },
      },
    };

    expect(
      buildSpaceHeatSystemSampleBaselineExtraJson(
        warmAirPreset,
        {},
        'Living warm air',
        'Zone 1',
        null,
      ),
    ).toEqual({
      SpaceHeatSystem: {
        'Living warm air': {
          type: 'WarmAir',
          temp_diff_emit_dsgn: 10,
          frac_convective: 0.9,
          HeatSource: {
            temp_flow_limit_upper: 65,
          },
        },
      },
    });
  });

  it('identifies wet distribution SpaceHeatSystem payloads by their stored type', () => {
    expect(firstSpaceHeatSystemType(wetDistributionPreset)).toBe('WetDistribution');
    expect(isWetDistributionSpaceHeatSystem(wetDistributionPreset)).toBe(true);
    expect(isWetDistributionSpaceHeatSystem({
      SpaceHeatSystem: {
        instant_elec_heater: { type: 'InstantElecHeater' },
      },
    })).toBe(false);
    expect(spaceHeatSystemUsesHeatSourceWet(wetDistributionPreset)).toBe(true);
    expect(spaceHeatSystemUsesHeatSourceWet({
      SpaceHeatSystem: {
        'Warm air heat pump': { type: 'WarmAir' },
      },
    })).toBe(true);
    expect(spaceHeatSystemUsesHeatSourceWet({
      SpaceHeatSystem: {
        instant_elec_heater: { type: 'InstantElecHeater' },
      },
    })).toBe(false);
  });
});


it('names a circuit\'s heat source without mutating source data or controls', () => {
  const first = Object.freeze({ type: 'WetDistribution', HeatSource: Object.freeze({ name: 'old', temp_flow_limit_upper: 65 }) });
  const extra = { SpaceHeatSystem: { first }, _system_source: 'custom' };
  expect(updateSpaceHeatSystemHeatSourceNameInExtraJson(extra, 'first', 'new').SpaceHeatSystem).toMatchObject({ first: { HeatSource: { name: 'new', temp_flow_limit_upper: 65 } } });
  expect(first.HeatSource.name).toBe('old');
});

it('a cylinder preset applied in the editor leaves primary pipework to the drawn rows', () => {
  const pipe = { location: 'internal', length: 3 };
  const preset = {
    HotWaterSource: { 'hw cylinder': { type: 'StorageTank', volume: 80, primary_pipework: [pipe] } },
  };
  expect(withoutPresetPrimaryPipework(preset)).toEqual({
    HotWaterSource: { 'hw cylinder': { type: 'StorageTank', volume: 80 } },
  });
  expect(preset.HotWaterSource['hw cylinder'].primary_pipework).toEqual([pipe]);
  const heatSource = { HeatSourceWet: { hp: { type: 'HeatPump' } } };
  expect(withoutPresetPrimaryPipework(heatSource)).toEqual(heatSource);
});

describe('plant and ventilation presets placed from the Draw toolbar', () => {
  it('copies a system preset as Source: Sample > Preset does, without the cylinder\'s primary pipework', () => {
    const cylinder = { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', volume: 200, primary_pipework: [{ length: 5 }] } } };
    expect(systemPresetPatch('HotWaterSource', 'heat_pump_cylinder', cylinder, { systemName: 'Hot water', zoneName: 'Zone 1', heatSource: null })).toEqual({
      subcategory: 'HotWaterSource', system_preset: 'heat_pump_cylinder',
      extra_json: { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', volume: 200 } }, _system_source: 'presets' },
    });
  });

  it('links a placed hot water preset to the model\'s only heat source, and to none with none or several', () => {
    const combi = { HotWaterSource: { 'hw cylinder': { type: 'CombiBoiler', HeatSourceWet: 'boiler' } } };
    const cylinder = { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', HeatSource: { hp: { type: 'HeatSourceWet', name: 'hp', heater_position: 0.1 } } } } };
    // The caller passes the only heat source, or null with none or two or more (GeometryCanvas, system.tsx).
    const link = (file: Record<string, unknown>, name: string | null, type = 'Boiler') =>
      (systemPresetPatch('HotWaterSource', 'p', file, { systemName: 'Hot water', zoneName: null, heatSource: name === null ? null : { name, type } }).extra_json as { HotWaterSource: Record<string, Record<string, unknown>> }).HotWaterSource['hw cylinder'];
    expect(link(combi, 'Gas boiler 1')).toEqual({ type: 'CombiBoiler', HeatSourceWet: 'Gas boiler 1' });
    expect(link(combi, null)).toEqual({ type: 'CombiBoiler' });
    expect(link(cylinder, 'PCDB heat pump')).toEqual({ type: 'StorageTank', HeatSource: { hp: { type: 'HeatSourceWet', name: 'PCDB heat pump', heater_position: 0.1 } } });
    expect(link(cylinder, null)).toEqual({ type: 'StorageTank', HeatSource: { hp: { type: 'HeatSourceWet', heater_position: 0.1 } } });
    // A heat source the combi cannot take is no candidate; one whose type is not chosen yet is.
    expect(link(combi, 'Heat pump', 'HeatPump')).toEqual({ type: 'CombiBoiler' });
    expect(link(combi, 'Heat source', '')).toEqual({ type: 'CombiBoiler', HeatSourceWet: 'Heat source' });
    // An immersion cylinder has no wet link: the file stays as it is.
    const immersion = { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', HeatSource: { imm: { type: 'ImmersionHeater' } } } } };
    expect(hotWaterPresetExtraJson(immersion, { name: 'Boiler' })).toBe(immersion);
  });

  it('finds the model\'s only heat source the way the converter merges heat sources, for every site', () => {
    const element = (id: string, extra: Record<string, unknown>, more: Record<string, unknown> = {}) =>
      ({ id, type: 'System', name: id, subcategory: 'HeatSourceWet', extra_json: extra, ...more }) as unknown as Element;
    expect(onlyHeatSourceName({ a: element('Boiler', { HeatSourceWet: { boiler_1: { type: 'Boiler' } } }) })).toBe('boiler_1');
    // Every heat source row has its entry (`systemRowKeys`), also with nothing chosen yet.
    expect(onlyHeatSourceName({ a: element('Boiler', { HeatSourceWet: { 'Heat source': {} } }) })).toBe('Heat source');
    // A legacy element with two keys is two candidates.
    expect(onlyHeatSourceName({ a: element('Legacy', { HeatSourceWet: { boiler: {}, gas_boiler: {} } }) })).toBeNull();
    // A placeholder is not in the model.
    expect(onlyHeatSourceName({
      a: element('Boiler', { HeatSourceWet: { boiler_1: {} } }),
      b: element('Ghost', { HeatSourceWet: { hp: {} } }, { isPlaceholder: true }),
    })).toBe('boiler_1');
  });

  it('gives a hot water preset\'s Sample baseline the system\'s own links, never the preset\'s sample name', () => {
    const preset = { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', volume: 80, HeatSource: { hp: { type: 'HeatSourceWet', name: 'hp' } } } } };
    const own = { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', HeatSource: { hp: { type: 'HeatSourceWet', name: 'Boiler 2' } } } } };
    expect(hotWaterSampleBaselineExtraJson(preset, own)).toEqual({
      HotWaterSource: { 'hw cylinder': { type: 'StorageTank', volume: 80, HeatSource: { hp: { type: 'HeatSourceWet', name: 'Boiler 2' } } } },
    });
    expect(hotWaterSampleBaselineExtraJson(preset, {})).toEqual({
      HotWaterSource: { 'hw cylinder': { type: 'StorageTank', volume: 80, HeatSource: { hp: { type: 'HeatSourceWet' } } } },
    });
  });

  it('names the form paths of hot water links to the only heat source, for their source note', () => {
    const combi = { HotWaterSource: { 'hw cylinder': { type: 'CombiBoiler', HeatSourceWet: 'Boiler 1' } } };
    expect(onlyHeatSourceLinkPaths(combi, 'Boiler 1')).toEqual(['HotWaterSource.hw cylinder.HeatSourceWet']);
    const cylinder = { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', HeatSource: { hp: { type: 'HeatSourceWet', name: 'Boiler 1' }, imm: { type: 'ImmersionHeater' } } } } };
    expect(onlyHeatSourceLinkPaths(cylinder, 'Boiler 1')).toEqual(['HotWaterSource.hw cylinder.HeatSource.hp.name']);
    // With no one heat source, or a blank or other link, no note.
    expect(onlyHeatSourceLinkPaths(combi, null)).toEqual([]);
    expect(onlyHeatSourceLinkPaths({ HotWaterSource: { 'hw cylinder': { type: 'CombiBoiler' } } }, 'Boiler 1')).toEqual([]);
  });

  it('gives placed warm air the only heat source, and no link (not the preset\'s sample name) with several', () => {
    const warm = { SpaceHeatSystem: { 'Warm air': { type: 'WarmAir', HeatSource: { name: 'a2a_hp' }, temp_diff_emit_dsgn: 10 } } };
    const system = (name: string | null) => Object.values((systemPresetPatch('SpaceHeatSystem', 'warm_air', warm, { systemName: 'Warm air', zoneName: 'Zone A', heatSource: name === null ? null : { name } }).extra_json as { SpaceHeatSystem: Record<string, Record<string, unknown>> }).SpaceHeatSystem)[0];
    expect(system('ASHP 1')!.HeatSource).toEqual({ name: 'ASHP 1' });
    expect(system(null)!.HeatSource).toBeUndefined();
    expect(warm.SpaceHeatSystem['Warm air'].HeatSource.name).toBe('a2a_hp');
  });

  it('links placed space heating to its zone and the model\'s only heat source', () => {
    const wet = { SpaceHeatSystem: { 'Space heating': { type: 'WetDistribution', emitters: [], Zone: 'zone 1', HeatSource: { name: 'hp' } } } };
    const patch = systemPresetPatch('SpaceHeatSystem', 'wet_distribution', wet, { systemName: 'Space heating 2', zoneName: 'Zone A', heatSource: { name: 'Boiler' } });
    const extra = patch.extra_json as { SpaceHeatSystem: Record<string, { Zone?: string; HeatSource?: { name?: string } }> };
    const [system] = Object.values(extra.SpaceHeatSystem);
    expect(system!.HeatSource?.name).toBe('Boiler');
    expect((patch as Partial<System>).system_preset).toBe('wet_distribution');
  });

  it('copies a ventilation unit: its type in its column, the rest in extra_json, without its placement or ductwork', () => {
    const file = { InfiltrationVentilation: { MechanicalVentilation: { mev_intermittent: {
      vent_type: 'Intermittent MEV', SFP: 1.5, EnergySupply: 'mains elec', design_outdoor_air_flow_rate: 216,
      mid_height_air_flow_path: 1.5, orientation360: 180, pitch: 90, ductwork: [{ length: 2 }],
    } } } };
    expect(ventilationPresetPatch(file)).toEqual({
      vent_type: 'Intermittent MEV',
      extra_json: { SFP: 1.5, EnergySupply: 'mains elec', design_outdoor_air_flow_rate: 216 },
    });
    // An MVHR unit's intake and exhaust positions are the drawing's too.
    const mvhr = { InfiltrationVentilation: { MechanicalVentilation: { mvhr_standard: {
      vent_type: 'MVHR', mvhr_eff: 0.8, mvhr_location: 'outside',
      position_intake: { mid_height_air_flow_path: 1.5, orientation360: 0, pitch: 90 },
      position_exhaust: { mid_height_air_flow_path: 1.5, orientation360: 180, pitch: 90 },
    } } } };
    expect(ventilationPresetPatch(mvhr)).toEqual({ vent_type: 'MVHR', extra_json: { mvhr_eff: 0.8, mvhr_location: 'outside' } });
    expect(ventilationPresetPatch({ InfiltrationVentilation: {} })).toBeNull();
  });
});

describe('the plant and ventilation preset files the Draw toolbar lists', () => {
  const port = (folders: Record<string, string[]>, library: Record<string, string[]>): GeometryWorkspaceResourcePort => ({
    ...unavailableGeometryWorkspaceResourcePort,
    availability: 'available',
    list: async (path: string) => folders[path.replace('input/batch_parameters/', '')] ?? [],
    readText: async (path: string) => {
      if (path.endsWith('/manifest.json')) return JSON.stringify(library);
      throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
    },
  }) as GeometryWorkspaceResourcePort;

  it('lists each system file with its kind, library files first, valued by its folder', async () => {
    const options = await listPlacedPresetOptions(port(
      { heat_source_wet: ['hp.json', 'site_b_ashp.json'], hot_water_source: ['combi_boiler.json'] },
      { heat_source_wet: ['hp.json'], hot_water_source: ['combi_boiler.json'] },
    ), 'System');
    expect(options.map((option) => [option.value, option.source])).toEqual([
      ['heat_source_wet/hp', 'system'], ['hot_water_source/combi_boiler', 'system'], ['heat_source_wet/site_b_ashp', 'user'],
    ]);
    expect(options[2]!.label).toBe('Heat source: Site b ashp');
    expect(placedSystemPreset('hot_water_source/combi_boiler')).toEqual({ subcategory: 'HotWaterSource', id: 'combi_boiler' });
    expect(placedSystemPreset('mechanical_ventilation_unit/mev_standard')).toBeNull();
  });

  it('lists ventilation unit files without a kind', async () => {
    const options = await listPlacedPresetOptions(port({ mechanical_ventilation_unit: ['mev_standard.json'] }, {}), 'MechanicalVentilation');
    expect(options).toEqual([{ value: 'mechanical_ventilation_unit/mev_standard', label: 'Mev standard', source: 'user' }]);
  });
});
