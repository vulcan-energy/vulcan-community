// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { storedExtraJsonForm } from './assemblyMassHeuristic';
import { materialLinksOut } from './materialSwap';
import { classifyOpaqueFabricVariant, truthyIsExternalDoor } from './opaqueFabricVariant';
import { OPENING_ANGLE_KEY, OPENING_STYLE_KEY, WIDTH_FRACTION_KEY } from './windowOpenArea';
import { isPhysicalPart } from './windowOpenings';

/**
 * The fields a preset holds, one list per kind of element. Each field is where the element stores
 * it (a CSV column, `column`, or `extra_json`, `extra`) and how an element takes it:
 *
 * - **followed** (`follow`): what the product is. An element with no value of its own takes the
 *   preset's when the model runs (the converter's `fabric_preset.rs` holds the same list:
 *   `fabricPresetParity.test.ts` checks it).
 * - **copied once**: where the element is and how big it is, and the build-up. They are written
 *   into the element when it is placed with the preset or takes it, and are its own after that.
 *
 * An allow-list, so a key that belongs to one element (a name, a product, an HEM:EPC bundle, a
 * user override, a placement) never spreads to every element that takes the preset. A wall, roof
 * or window preset holds no placement or pitch: the drawing gives them. A wall or roof preset holds
 * no height: the storey gives it. A door keeps its height, copied once.
 */
export type PresetKind = 'wall' | 'roof' | 'door' | 'window' | 'party_wall' | 'adjacent_wall' | 'internal_wall' | 'ground_floor' | 'pv';
export type PresetField = Readonly<{ key: string; at: 'column' | 'extra'; follow?: true }>;

const followed = (key: string, at: PresetField['at'] = 'extra'): PresetField => ({ key, at, follow: true });
const copied = (key: string, at: PresetField['at'] = 'extra'): PresetField => ({ key, at });

/** The heat capacity and mass distribution every opaque type holds. */
const THERMAL_MASS: readonly PresetField[] = [followed('areal_heat_capacity'), followed('mass_distribution_class')];
const OPAQUE_FABRIC: readonly PresetField[] = [
  followed('u_value'), followed('thermal_resistance_construction'), followed('colour'), followed('solar_absorption_coeff'),
  ...THERMAL_MASS,
];
const BUILD_UP = copied('vulcan_assembly_v1');

export const PRESET_FIELDS: Readonly<Record<PresetKind, readonly PresetField[]>> = {
  wall: [...OPAQUE_FABRIC, BUILD_UP],
  // Whether a roof is an unheated pitched roof is the drawing's (the Roof tool, dormers), never a preset's.
  roof: [...OPAQUE_FABRIC, BUILD_UP],
  door: [...OPAQUE_FABRIC, BUILD_UP, copied('height', 'column')],
  window: [
    followed('u_value'), followed('thermal_resistance_construction'), followed('g_value'),
    followed('free_area_height', 'column'), followed('frame_area_fraction', 'column'), followed('treatment'), followed('window_sections'),
    // How the window opens (`windowOpenArea.ts`), and its parts that open, with no mid height: the drawing places them.
    followed('_vulcan_ui_opening_part'), followed(OPENING_STYLE_KEY), followed(OPENING_ANGLE_KEY), followed(WIDTH_FRACTION_KEY),
    followed('window_part_list'),
    // The sill: the caller places it above the window's own wall (`baseForHeightOnWall`).
    copied('width', 'column'), copied('height', 'column'), copied('base_height', 'column'), copied('shading'),
  ],
  // The resistance is to the cavity, as the party wall states it; the cavity type is one every target takes, with
  // the lining a lined cavity takes.
  party_wall: [followed('u_value_whole_wall'), followed('thermal_resistance_construction'), followed('party_wall_cavity_type'),
    followed('party_wall_lining_type'), ...THERMAL_MASS],
  // A wall, floor or ceiling next to unheated space.
  adjacent_wall: [followed('u_value'), ...THERMAL_MASS],
  // A wall between heated spaces: one preset, the first (the Fabric tab offers no more).
  internal_wall: [followed('u_value'), ...THERMAL_MASS],
  ground_floor: [followed('thermal_resistance_floor_construction'), ...THERMAL_MASS, BUILD_UP],
  // PV presets copy, as before: the panel, its inverter and its pitch and facing.
  pv: [
    copied('generation_type', 'column'), copied('peak_power', 'column'), copied('pitch', 'column'), copied('orientation360', 'column'),
    copied('width', 'column'), copied('height', 'column'),
    copied('type'), copied('EnergySupply'), copied('inverter_is_inside'), copied('inverter_peak_power_ac'), copied('inverter_peak_power_dc'),
    copied('inverter_type'), copied('ventilation_strategy'), copied('shading'),
  ],
};

type Fields = Readonly<Record<string, unknown>>;

const KIND_OF_TYPE: Readonly<Record<string, PresetKind>> = {
  BuildingElementTransparent: 'window',
  BuildingElementGround: 'ground_floor',
  BuildingElementPartyWall: 'party_wall',
  BuildingElementAdjacentConditionedSpace: 'internal_wall',
  BuildingElementAdjacentUnconditionedSpace_Simple: 'adjacent_wall',
  OnSiteGeneration: 'pv',
};

/** The kind of an element, as the converter counts it (`FabricRow::of_element`): an opaque one is a door, a roof by its pitch, else a wall. */
export function presetKindOf(element: Fields): PresetKind | null {
  if (element.type !== 'BuildingElementOpaque') return typeof element.type === 'string' ? KIND_OF_TYPE[element.type] ?? null : null;
  const variant = classifyOpaqueFabricVariant({ pitch: element.pitch, is_external_door: element.is_external_door });
  return variant === 'external_door' ? 'door' : variant;
}

/**
 * The kind a preset file is for, before an element takes it (the Draw toolbar): a door file says
 * so (`is_external_door`), a roof file states whether the roof is unheated, any other opaque file
 * is a wall's. Older files state both flags; they read as roofs, which hold the wall's fields too.
 */
export function presetFileKind(file: Fields): PresetKind | null {
  if (file.type !== 'BuildingElementOpaque') return presetKindOf(file);
  if (truthyIsExternalDoor(file.is_external_door)) return 'door';
  return 'is_unheated_pitched_roof' in file ? 'roof' : 'wall';
}

const stated = (value: unknown) => value !== undefined && value !== null && value !== '';
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * What a preset gives an element of `kind`: its fields (`fields`, the element's own keys) and its
 * `extra_json` part (`extra`, in the form the model stores, `storedExtraJsonForm`: an older file
 * may state a mass distribution class by its code). Every other key in the file is left out. A
 * free area height above the window's height is the window's height (the old Standard Window
 * preset stated 1.6 m, a template value, on a 1.2 m window): `windowHeight` is the window's when
 * the preset states none.
 */
export function presetValues(kind: PresetKind | null, file: Fields, windowHeight?: number): { fields: Record<string, unknown>; extra: Record<string, unknown> } {
  const fields: Record<string, unknown> = {};
  const extra: Record<string, unknown> = {};
  const fileExtra = isRecord(file.extra_json) ? file.extra_json : {};
  for (const { key, at } of kind ? PRESET_FIELDS[kind] : []) {
    const value = at === 'column' ? file[key] : fileExtra[key];
    if (stated(value)) (at === 'column' ? fields : extra)[key] = structuredClone(value);
  }
  if (kind === 'window' && 'window_part_list' in extra) {
    const parts = presetParts(extra.window_part_list);
    if (parts) extra.window_part_list = parts;
    else delete extra.window_part_list;
  }
  const height = typeof fields.height === 'number' ? fields.height : windowHeight;
  if (kind === 'window' && typeof fields.free_area_height === 'number' && typeof height === 'number' && fields.free_area_height > height) {
    fields.free_area_height = height;
  }
  // A preset file can be from before an own material stated what it is.
  return { fields, extra: storedExtraJsonForm(materialLinksOut(extra)(extra)) };
}

/**
 * A window's parts that open as a preset holds them: only a list of parts (`isPhysicalPart`; a single opening's
 * airflow list is not one), each with no mid height, which the drawing gives each window. A typed open area stays (a
 * product's tested value). Undefined when the list holds no parts.
 */
export function presetParts(list: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(list) || !list.some(isPhysicalPart)) return undefined;
  return list.map((part) => {
    const rest = { ...(isRecord(part) ? part : {}) } as Record<string, unknown>;
    delete rest.mid_height;
    return rest;
  });
}

/**
 * What a preset file gives an element (`element`; none while it is drawn): the fields of the kind
 * the element takes it as. An opaque element takes the file's door flag, as a door file makes a
 * wall a door and a wall or roof file makes a door a wall; the kind then follows from it.
 */
export function presetValuesFor(file: Fields, element: Fields | null, windowHeight?: number): ReturnType<typeof presetValues> {
  const fileKind = presetFileKind(file);
  if (file.type !== 'BuildingElementOpaque') return presetValues(element ? presetKindOf(element) : fileKind, file, windowHeight);
  const door = fileKind === 'door';
  const kind = door ? 'door' : element ? presetKindOf({ ...element, is_external_door: false }) : fileKind;
  const values = presetValues(kind, file, windowHeight);
  return { fields: { ...values.fields, is_external_door: door }, extra: values.extra };
}

/**
 * A preset file from an element: its kind's fields as the element holds them, with the file's
 * type, name and source. A door file says it is a door's; a roof file whether the roof is unheated.
 * `sill`: a window's height above its own wall, where a window preset keeps its base. Null for an
 * element no preset is for.
 */
export function presetFileOf(element: Fields, label: string, sill?: number): Record<string, unknown> | null {
  const kind = presetKindOf(element);
  if (!kind) return null;
  const source = kind === 'window' ? { ...element, base_height: sill } : element;
  const { fields, extra } = presetValues(kind, source);
  return {
    type: element.type, label, source: 'user',
    ...(kind === 'door' ? { is_external_door: true } : {}),
    ...(kind === 'roof' ? { is_unheated_pitched_roof: element.is_unheated_pitched_roof ?? false } : {}),
    ...(kind === 'pv' ? { generation_type: element.generation_type ?? 'PhotovoltaicSystem' } : {}),
    ...fields,
    ...(Object.keys(extra).length ? { extra_json: extra } : {}),
  };
}
