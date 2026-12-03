// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import type { FabricPreset } from '../fabricPreset';
import {
  choiceMessage,
  choosePresetPatch,
  clearOwnPatch,
  drawnBuildUpId,
  drawnPresetKind,
  drawnPresetPatch,
  heldSummary,
  newPresetName,
  ownFollowedValues,
  ownOverrides,
  presetFieldLabel,
  presetFieldsOf,
  presetFromElement,
  rowPresets,
  updateChangeWords,
  withPresetAdded,
  withPresetChange,
  withPresetRemoved,
  withPresetValues,
} from '../modelPresets';

const base = { name: 'Standard template', family: 'fhs' as const };
const model: FabricPreset = {
  name: 'Plot 7 spec', family: 'fhs', version: 3,
  values: { wall: { u_value: 0.18 } },
  presets: [{ id: 'w1', row: 'wall', name: 'Timber-clad wall', values: { u_value: 0.22, colour: 'Light' }, file: 'timber_clad_wall.json' }],
};
const wall = (fields: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  id: 'e1', name: 'Wall (S)', type: 'BuildingElementOpaque', pitch: 90, ...fields, extra_json: extra,
}) as unknown as Element;

describe('the dwelling presets of a type', () => {
  it('lists the first, named as the model preset or the defaults file, then the more', () => {
    expect(rowPresets(model, 'wall', base).map((entry) => [entry.id, entry.name])).toEqual([[null, 'Plot 7 spec'], ['w1', 'Timber-clad wall']]);
    expect(rowPresets(null, 'roof', base)).toEqual([{ id: null, row: 'roof', name: 'Standard template', values: {} }]);
  });

  it('changes one preset and writes version 3', () => {
    const first = withPresetValues(null, base, 'wall', null, { u_value: 0.2 });
    expect(first).toEqual({ name: 'Standard template', family: 'fhs', version: 3, values: { wall: { u_value: 0.2 } } });
    expect(withPresetValues(first, base, 'wall', null, {}).values).toEqual({});
    const more = withPresetValues(model, base, 'wall', 'w1', { u_value: 0.2 });
    expect(more.presets![0]).toEqual({ ...model.presets![0], values: { u_value: 0.2 } });
    expect(withPresetChange(model, 'w1', { name: 'Clad', file: undefined }).presets![0]).toEqual({ id: 'w1', row: 'wall', name: 'Clad', values: { u_value: 0.22, colour: 'Light' } });
    const added = withPresetAdded(null, base, { id: 'r1', row: 'roof', name: 'Roof 2', values: {} });
    expect(added).toEqual({ name: 'Standard template', family: 'fhs', version: 3, values: {}, presets: [{ id: 'r1', row: 'roof', name: 'Roof 2', values: {} }] });
    expect(withPresetRemoved(added, 'r1')).toEqual({ name: 'Standard template', family: 'fhs', version: 3, values: {} });
  });

  it('names a new preset after its type, with a number no preset of the type has', () => {
    expect(newPresetName('adjacent_wall', [])).toBe('Wall to unheated space 2');
    expect(newPresetName('window', ['Window 2', 'window 3'])).toBe('Window 4');
  });
});

describe('the fields a preset holds', () => {
  it('lists every field of its kind with the editor labels, followed then copied once', () => {
    const window = presetFieldsOf('window');
    expect(window.followed.map((field) => presetFieldLabel(field.key))).toEqual([
      'U-value', 'G-value', 'Free area height', 'Frame area fraction', 'Blinds / curtains', 'Part that opens',
    ]);
    expect(window.copied.map((field) => presetFieldLabel(field.key))).toEqual(['Width', 'Height', 'Sill', 'Attached shading']);
    expect(presetFieldsOf('wall').followed.map((field) => field.key)).toEqual(['u_value', 'colour', 'areal_heat_capacity', 'mass_distribution_class']);
    expect(presetFieldsOf('wall').copied.map((field) => presetFieldLabel(field.key))).toEqual(['Build-up']);
    // The drawing decides whether a roof is an unheated pitched roof: a roof preset never holds it.
    expect(presetFieldsOf('roof', { is_unheated_pitched_roof: true }).followed.map((field) => field.key)).toEqual(presetFieldsOf('wall').followed.map((field) => field.key));
    // A preset that states a resistance shows it in the U-value's place.
    expect(presetFieldsOf('wall', { thermal_resistance_construction: 2 }).followed[0]!.key).toBe('thermal_resistance_construction');
  });

  it('says what a preset holds beyond its key values, with the editor labels', () => {
    expect(heldSummary('wall', { values: { u_value: 0.22 } }, ['u_value'])).toBeNull();
    expect(heldSummary('wall', { values: { u_value: 0.22, colour: 'Light', areal_heat_capacity: 'Light' } }, ['u_value']))
      .toBe('Holds U-value, colour, heat capacity per area');
    expect(heldSummary('window', { values: { u_value: 1.4, g_value: 0.63, frame_area_fraction: 0.2 }, copied: { width: 1.2, height: 1.5, base_height: 0.9, shading: [{}] } }, ['u_value', 'g_value']))
      .toBe('Holds U-value, G-value, frame area fraction, width, height, sill, attached shading');
  });
});

describe('an element and its preset', () => {
  it('keeps its own values when it chooses another preset, and names them', () => {
    const element = wall({}, { u_value: 0.2, preset_id: 'w1' });
    const { patch, copied } = choosePresetPatch(element, rowPresets(model, 'wall', base)[0]!);
    expect(patch).toEqual({ extra_json: { u_value: 0.2 } });
    expect(copied).toEqual({});
    const kept = ownOverrides(element, 'wall', { u_value: 0.24 });
    expect(choiceMessage('Wall (S)', 'Render wall', kept)).toBe('Wall (S) now uses Render wall. It keeps its own U-value, 0.2.');
    expect(choiceMessage('Wall (S)', 'Render wall', { u_value: 0.2, colour: 'Dark' })).toBe('Wall (S) now uses Render wall. It keeps its own values: U-value 0.2 and colour Dark.');
    expect(clearOwnPatch(element, 'wall', Object.keys(kept))).toEqual({ extra_json: { preset_id: 'w1' } });
  });

  it('counts a value as its own only where the preset holds it', () => {
    const element = wall({}, { solar_absorption_coeff: 0.5, areal_heat_capacity: 'Heavy' });
    expect(ownOverrides(element, 'wall', { colour: 'Light' })).toEqual({ solar_absorption_coeff: 0.5 });
    expect(ownOverrides(element, 'wall', { u_value: 0.2 })).toEqual({});
  });

  it('gives a window the preset size, sill and shading once, and says so', () => {
    const window = { id: 'w', name: 'Window', type: 'BuildingElementTransparent', width: 1, height: 1, frame_area_fraction: 0.25, extra_json: {},
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }] } as unknown as Element;
    const entry = { id: 'p7', row: 'window' as const, name: 'Plot 7 window', values: { u_value: 1.4, frame_area_fraction: 0.2 },
      copied: { width: 1.2, height: 1.5, base_height: 0.9, shading: [{ type: 'overhang' }] } };
    const { patch, copied } = choosePresetPatch(window, entry);
    expect(patch).toEqual({ width: 1.2, height: 1.5, base_height: 0.9, area: 1.8, extra_json: { preset_id: 'p7', shading: [{ type: 'overhang' }] } });
    // A rooflight's size and place come from its shape on the roof: it takes the shading only.
    const rooflight = { ...window, coordinates: [{ x: 0, y: 0, z: 3 }, { x: 1, y: 0, z: 3 }, { x: 1, y: 1, z: 3 }] } as unknown as Element;
    expect(choosePresetPatch(rooflight, entry).patch).toEqual({ extra_json: { preset_id: 'p7', shading: [{ type: 'overhang' }] } });
    expect(choiceMessage('Window', 'Plot 7 window', ownOverrides(window, 'window', entry.values), copied))
      .toBe('Window now uses Plot 7 window. Its size is now 1.2 × 1.5 m, its sill is now 0.9 m and it has the preset\'s shading. It keeps its own frame area fraction, 0.25.');
  });

  it('makes a preset of the values an element follows and its own, and a window its size once', () => {
    const element = wall({}, { u_value: 0.2, mass_distribution_class: 'IE' });
    expect(presetFromElement(element, 'wall', 'Clad', 'n1', { colour: 'Light', solar_absorption_coeff: 0.3 })).toEqual({
      id: 'n1', row: 'wall', name: 'Clad',
      values: { colour: 'Light', u_value: 0.2, mass_distribution_class: 'IE: Mass divided over internal and external side' },
    });
    const window = { id: 'w', name: 'Window', type: 'BuildingElementTransparent', width: 1.2, height: 1.5, base_height: 3.7, frame_area_fraction: 0.2, extra_json: { g_value: 0.63 },
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1.2, y: 0, z: 0 }] } as unknown as Element;
    expect(presetFromElement(window, 'window', 'Plot 7', 'n2', { u_value: 1.4 }, 0.9)).toEqual({
      id: 'n2', row: 'window', name: 'Plot 7',
      values: { u_value: 1.4, frame_area_fraction: 0.2, g_value: 0.63 },
      copied: { width: 1.2, height: 1.5, base_height: 0.9 },
    });
  });

  it('words the change Update makes to the preset', () => {
    expect(updateChangeWords([{ key: 'u_value', from: 0.22, to: 0.2 }])).toBe('The preset\'s U-value changes from 0.22 to 0.2.');
    expect(updateChangeWords([{ key: 'u_value', from: 0.22, to: 0.2 }, { key: 'colour', from: undefined, to: 'Dark' }]))
      .toBe('The preset\'s values change: U-value from 0.22 to 0.2 and colour from not stated to Dark.');
  });
});

describe('values the drawing decides and derived open areas', () => {
  it('never takes a roof\'s unheated flag as its own value, and clears an open area worked out from a cleared free height', () => {
    const roof = { id: 'r', name: 'Roof', type: 'BuildingElementOpaque', pitch: 40, is_unheated_pitched_roof: true, extra_json: { u_value: 0.15 } } as unknown as Element;
    expect(ownFollowedValues(roof, 'roof')).toEqual({ u_value: 0.15 });
    expect(presetFieldsOf('roof').followed.map((field) => field.key)).not.toContain('is_unheated_pitched_roof');
    const window = { id: 'w', type: 'BuildingElementTransparent', width: 1.2, height: 1.5, free_area_height: 1, max_window_open_area: 1.2, extra_json: {} } as unknown as Element;
    expect(clearOwnPatch(window, 'window', ['free_area_height'])).toEqual({ free_area_height: undefined, max_window_open_area: undefined });
    expect(clearOwnPatch({ ...window, max_window_open_area: 0.5 } as Element, 'window', ['free_area_height'])).toEqual({ free_area_height: undefined });
  });
});

describe('drawing with a preset (the Draw toolbar)', () => {
  it('gives each drawing tool the kind of element it makes, and none where the tool takes no preset', () => {
    expect(drawnPresetKind('BuildingElementOpaque', 'line')).toBe('wall');
    expect(drawnPresetKind('BuildingElementOpaque', 'room')).toBe('wall');
    expect(drawnPresetKind('BuildingElementOpaque', 'polygon')).toBe('roof');
    expect(drawnPresetKind('BuildingElementOpaque', 'sloped-polygon')).toBe('roof');
    expect(drawnPresetKind('BuildingElementOpaque', 'door')).toBe('door');
    expect(drawnPresetKind('BuildingElementTransparent', 'line')).toBe('window');
    expect(drawnPresetKind('BuildingElementTransparent', 'sloped-polygon')).toBe('window');
    expect(drawnPresetKind('BuildingElementPartyWall', 'line')).toBe('party_wall');
    expect(drawnPresetKind('BuildingElementAdjacentUnconditionedSpace_Simple', 'line')).toBe('adjacent_wall');
    expect(drawnPresetKind('BuildingElementGround', 'polygon')).toBe('ground_floor');
    // Tools whose elements take no preset, and internal walls, which follow one.
    for (const mode of ['roof', 'bay', 'conservatory', 'dormer', 'orthogonal-room', 'split-wall', 'none']) expect(drawnPresetKind('BuildingElementOpaque', mode)).toBeNull();
    expect(drawnPresetKind('BuildingElementAdjacentConditionedSpace', 'line')).toBeNull();
    expect(drawnPresetKind('OnSiteGeneration', 'polygon')).toBeNull();
  });

  it('gives the first preset\'s elements their kind\'s build-up, and another preset\'s its id, build-up and copied values', () => {
    const first = rowPresets(model, 'wall', base)[0]!;
    // A new opaque element is made before its kind is known: drawn, it takes its own kind's build-up, or none (a door).
    expect(drawnPresetPatch(first, null, { vulcan_assembly_v1: { id: 'a' } })).toEqual({ extra_json: { vulcan_assembly_v1: { id: 'a' } } });
    expect(drawnPresetPatch(rowPresets(model, 'door', base)[0]!, null, {})).toEqual({ extra_json: {} });
    // A window, ground floor or party wall is made as its kind: its first preset changes nothing.
    expect(drawnPresetPatch(rowPresets(model, 'window', base)[0]!, 'window', {})).toEqual({});
    expect(drawnPresetPatch(rowPresets(model, 'ground_floor', base)[0]!, null, {})).toEqual({});
    expect(drawnBuildUpId(first, { wall: 'w', roof: 'r' })).toBe('w');
    expect(drawnBuildUpId(rowPresets(model, 'roof', base)[0]!, { wall: 'w', roof: 'r' })).toBe('r');
    expect(drawnBuildUpId(rowPresets(model, 'door', base)[0]!, { wall: 'w' })).toBeUndefined();
    expect(drawnBuildUpId({ id: 'x', row: 'wall', buildUp: 'own' }, { wall: 'w' })).toBe('own');
    expect(drawnBuildUpId({ id: 'x', row: 'wall' }, { wall: 'w' })).toBeUndefined();
    const wall = rowPresets(model, 'wall', base)[1]!;
    // The preset's build-up, or none: an element on U-value takes the preset's U-value.
    expect(drawnPresetPatch(wall, null, { vulcan_assembly_v1: { id: 'a' } })).toEqual({ extra_json: { vulcan_assembly_v1: { id: 'a' }, preset_id: 'w1' } });
    expect(drawnPresetPatch(wall, null, {})).toEqual({ extra_json: { preset_id: 'w1' } });
  });

  it('copies a window\'s height, sill and shading but not its width (the line drawn is the width); a rooflight takes only its shading; a door its height', () => {
    const shading = [{ type: 'overhang', depth: 0.5, distance: 0.1 }];
    const window = { id: 'p7', row: 'window' as const, name: 'Plot 7 window', values: { u_value: 1.4 }, copied: { width: 1.2, height: 1.5, base_height: 0.9, shading } };
    expect(drawnPresetPatch(window, 'window', {})).toEqual({ height: 1.5, base_height: 0.9, extra_json: { preset_id: 'p7', shading } });
    expect(drawnPresetPatch(window, 'rooflight', {})).toEqual({ extra_json: { preset_id: 'p7', shading } });
    const door = { id: 'd2', row: 'door' as const, name: 'Back door', values: { u_value: 1.2 }, copied: { height: 2.1 } };
    expect(drawnPresetPatch(door, null, {})).toEqual({ height: 2.1, extra_json: { preset_id: 'd2' } });
  });
});
