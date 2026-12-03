// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { PRESET_FIELDS, presetFileKind, presetFileOf, presetKindOf, presetValues, presetValuesFor } from '../elementPresetFields';

describe('a preset', () => {
  it('never gives a window an open area, and a free height above the window is the window\'s', () => {
    // The old Standard Window preset: the defaults template's 1.6 m and 3 m² on a 1.2 m window.
    expect(presetValues('window', { height: 1.2, width: 0.9, free_area_height: 1.6, max_window_open_area: 3 }).fields)
      .toEqual({ height: 1.2, width: 0.9, free_area_height: 1.2 });
    expect(presetValues('window', { free_area_height: 0.5 }, 1.2).fields).toEqual({ free_area_height: 0.5 });
    expect(presetValues('window', { free_area_height: 1.5 }, 1.2).fields).toEqual({ free_area_height: 1.2 });
  });

  it('never places an element or sizes a wall or roof: the drawing and the storey give them', () => {
    // The old Standard External Wall preset's 2.4 m height, pitch 90 and base 0; the PV presets' 8 m base.
    expect(presetValues('wall', { height: 2.4, pitch: 90, base_height: 0, is_external_door: false, is_unheated_pitched_roof: false }).fields).toEqual({});
    // Whether a roof is an unheated pitched roof is the drawing's: a roof preset never gives it.
    expect(presetValues('roof', { height: 3, pitch: 40, is_unheated_pitched_roof: true }).fields).toEqual({});
    expect(presetValues('door', { height: 2.1, pitch: 90, is_external_door: true }).fields).toEqual({ height: 2.1 });
    expect(presetValues('pv', { peak_power: 4, base_height: 8, pitch: 35 }).fields).toEqual({ peak_power: 4, pitch: 35 });
    expect(presetValues('window', { height: 1.2, base_height: 0.8, mid_height: 7, pitch: 90 }).fields).toEqual({ height: 1.2, base_height: 0.8 });
  });

  // A preset carries what makes a construction, a frame or a panel; never what belongs to one element.
  it('keeps the fabric, frame, shading and panel keys of each kind, and nothing that belongs to one element', () => {
    const door = { u_value: 1.4, areal_heat_capacity: 50000, mass_distribution_class: 'IE', solar_absorption_coeff: 0.6, colour: 'light',
      vulcan_assembly_v1: { id: 'a' }, is_front_door: true, _name_auto_sync: false, hemie_bundle: 'b', product_id: 'p', _element_preset: 'x',
      _wall_preset_heat_capacity_checked: true, geometry_face: 'f' };
    expect(presetValues('door', { extra_json: door }).extra).toEqual({ u_value: 1.4, areal_heat_capacity: 50000,
      mass_distribution_class: 'IE: Mass divided over internal and external side', solar_absorption_coeff: 0.6, colour: 'light', vulcan_assembly_v1: { id: 'a' } });
    const sections = [{ window_type: 'casement', width_fraction: 1 }];
    expect(presetValues('window', { extra_json: { u_value: 1.2, g_value: 0.6, shading: [], treatment: [], window_sections: sections, security_risk: true,
      _window_security_risk_user_override: true, window_part_list: [], hemie_bundle: 'b' } }).extra)
      .toEqual({ u_value: 1.2, g_value: 0.6, shading: [], treatment: [], window_sections: sections });
    expect(presetValues('pv', { extra_json: { type: 'PhotovoltaicSystem', EnergySupply: 'mains elec', inverter_type: 'string_inverter', shading: [],
      ventilation_strategy: 'moderately_ventilated', inverter_is_inside: false, inverter_peak_power_ac: 3, inverter_peak_power_dc: 3.6,
      _pv_base_height_user_override: true, product_id: 'p' } }).extra).toEqual({ type: 'PhotovoltaicSystem', EnergySupply: 'mains elec',
      inverter_type: 'string_inverter', shading: [], ventilation_strategy: 'moderately_ventilated', inverter_is_inside: false,
      inverter_peak_power_ac: 3, inverter_peak_power_dc: 3.6 });
    expect(presetValues(null, { extra_json: { a: 1 } })).toEqual({ fields: {}, extra: {} });
    // An older copy of a preset file holds a class as its code and a number as text: the element
    // takes the form the model stores (storedExtraJsonForm), so the field never turns red.
    expect(presetValues('wall', { extra_json: { mass_distribution_class: 'ie', areal_heat_capacity: '90000' } }).extra)
      .toEqual({ mass_distribution_class: 'IE: Mass divided over internal and external side', areal_heat_capacity: 90000 });
  });

  it('is for the kind the converter counts the element under', () => {
    expect(presetKindOf({ type: 'BuildingElementOpaque', pitch: 90 })).toBe('wall');
    expect(presetKindOf({ type: 'BuildingElementOpaque', pitch: 40 })).toBe('roof');
    // A wall to the nearest whole degree, as the converter counts it (`is_vertical_pitch`).
    for (const pitch of [89.5, 89.6, 90.4]) expect(presetKindOf({ type: 'BuildingElementOpaque', pitch }), String(pitch)).toBe('wall');
    for (const pitch of [89.4, 90.5]) expect(presetKindOf({ type: 'BuildingElementOpaque', pitch }), String(pitch)).toBe('roof');
    expect(presetKindOf({ type: 'BuildingElementOpaque', pitch: 90, is_external_door: 'TRUE' })).toBe('door');
    expect(presetKindOf({ type: 'BuildingElementTransparent' })).toBe('window');
    expect(presetKindOf({ type: 'BuildingElementGround' })).toBe('ground_floor');
    expect(presetKindOf({ type: 'BuildingElementPartyWall' })).toBe('party_wall');
    expect(presetKindOf({ type: 'BuildingElementAdjacentUnconditionedSpace_Simple' })).toBe('adjacent_wall');
    expect(presetKindOf({ type: 'OnSiteGeneration' })).toBe('pv');
    expect(presetKindOf({ type: 'Vents' })).toBeNull();
    // A file before an element takes it: an older opaque file states both flags and reads as a roof's.
    expect(presetFileKind({ type: 'BuildingElementOpaque', is_external_door: false, is_unheated_pitched_roof: false })).toBe('roof');
    expect(presetFileKind({ type: 'BuildingElementOpaque', is_external_door: true })).toBe('door');
    expect(presetFileKind({ type: 'BuildingElementOpaque' })).toBe('wall');
    expect(presetFileKind({ type: 'BuildingElementTransparent' })).toBe('window');
  });

  it('saves the fields of the element\'s kind, and says what kind the file is for', () => {
    const wall = { type: 'BuildingElementOpaque', pitch: 90, height: 2.8, base_height: 0, is_external_door: false, is_unheated_pitched_roof: false,
      extra_json: { u_value: 0.2, colour: 'Light', _element_preset: 'x' } };
    expect(presetFileOf(wall, 'Brick')).toEqual({ type: 'BuildingElementOpaque', label: 'Brick', source: 'user', extra_json: { u_value: 0.2, colour: 'Light' } });
    expect(presetFileOf({ ...wall, pitch: 40 }, 'Roof')).toEqual({ type: 'BuildingElementOpaque', label: 'Roof', source: 'user',
      is_unheated_pitched_roof: false, extra_json: { u_value: 0.2, colour: 'Light' } });
    expect(presetFileOf({ ...wall, height: 2.1, is_external_door: true }, 'Door')).toEqual({ type: 'BuildingElementOpaque', label: 'Door',
      source: 'user', is_external_door: true, height: 2.1, extra_json: { u_value: 0.2, colour: 'Light' } });
    expect(presetFileOf({ type: 'BuildingElementTransparent', height: 1.2, width: 0.9, base_height: 5.8, pitch: 90, mid_height: 6.4,
      frame_area_fraction: 0.25, extra_json: { window_sections: [{ window_type: 'casement' }] } }, 'Plot 7 window', 0.9))
      .toEqual({ type: 'BuildingElementTransparent', label: 'Plot 7 window', source: 'user', height: 1.2, width: 0.9, base_height: 0.9,
        frame_area_fraction: 0.25, extra_json: { window_sections: [{ window_type: 'casement' }] } });
    expect(presetFileOf({ type: 'OnSiteGeneration', peak_power: 4 }, 'Panel')).toEqual({ type: 'OnSiteGeneration', label: 'Panel', source: 'user',
      generation_type: 'PhotovoltaicSystem', peak_power: 4 });
    expect(presetFileOf({ type: 'Vents' }, 'Vent')).toBeNull();
    // A file read back gives the element what was saved.
    const file = presetFileOf({ ...wall, pitch: 40, is_unheated_pitched_roof: true }, 'Loft')!;
    expect(presetValues(presetFileKind(file), file)).toEqual({ fields: {}, extra: { u_value: 0.2, colour: 'Light' } });
  });

  it('marks each field as followed or copied once, and every kind has one list', () => {
    const roles = (kind: keyof typeof PRESET_FIELDS) => Object.fromEntries(PRESET_FIELDS[kind].map(({ key, follow }) => [key, follow ? 'followed' : 'copied']));
    expect(roles('window')).toMatchObject({ u_value: 'followed', window_sections: 'followed', free_area_height: 'followed', width: 'copied', base_height: 'copied', shading: 'copied' });
    expect(roles('wall')).toMatchObject({ u_value: 'followed', colour: 'followed', vulcan_assembly_v1: 'copied' });
    expect(roles('wall')).not.toHaveProperty('height');
    expect(roles('roof')).not.toHaveProperty('pitch');
    expect(Object.values(roles('pv')).every((role) => role === 'copied')).toBe(true);
    for (const fields of Object.values(PRESET_FIELDS)) expect(new Set(fields.map(({ key }) => key)).size).toBe(fields.length);
  });

  it('makes an opaque element a door or a wall as the file says, and gives it that kind\'s fields', () => {
    const doorFile = { type: 'BuildingElementOpaque', is_external_door: true, height: 2.1, extra_json: { u_value: 1.4 } };
    const wall = { type: 'BuildingElementOpaque', pitch: 90, is_external_door: false };
    expect(presetValuesFor(doorFile, wall)).toEqual({ fields: { height: 2.1, is_external_door: true }, extra: { u_value: 1.4 } });
    const wallFile = { type: 'BuildingElementOpaque', height: 2.4, extra_json: { u_value: 0.2 } };
    expect(presetValuesFor(wallFile, { ...wall, is_external_door: true })).toEqual({ fields: { is_external_door: false }, extra: { u_value: 0.2 } });
    expect(presetValuesFor({ type: 'BuildingElementOpaque', is_unheated_pitched_roof: true }, { ...wall, pitch: 40 }).fields)
      .toEqual({ is_external_door: false });
    // Drawn with a file: the file's kind.
    expect(presetValuesFor(doorFile, null).fields).toEqual({ height: 2.1, is_external_door: true });
    expect(presetValuesFor({ type: 'BuildingElementTransparent', height: 1.2, pitch: 90 }, null).fields).toEqual({ height: 1.2 });
  });
});
