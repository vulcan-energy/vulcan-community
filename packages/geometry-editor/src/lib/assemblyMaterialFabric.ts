// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { GeometrySchemaMode, GeometrySchemaPort } from '../../../geometry-editor-host/src/schemaPort';
import { dereferenceSchemaNodeInRoot } from './subschemaCache';
import type { AssemblyElementMode } from './assemblyTypes';
import { resolveFieldLabelContent } from './schemaDescriptionOverrides';

/** UI-only: adjacent heated horizontal polygon fabric modelled as a party floor. Stored in extra_json; stripped before HEM merge. */
export const VULCAN_UI_PARTY_ELEMENT_KEY = '_vulcan_ui_party_element' as const;

type PartyFloorFlagCandidate = {
  type?: string;
  coordinates?: Array<{ x: number; y: number; z: number }>;
  pitch?: number | null;
  extra_json?: unknown;
};

/**
 * True when fabric U/R/areal should use the heated-side **half** of the layered construction.
 * HEM guidance applies this to party walls and internal elements adjacent to heated space.
 */
export function shouldUseHeatedAdjacentHalfConstructionFabric(
  elementMode: AssemblyElementMode,
): boolean {
  if (elementMode === 'BuildingElementPartyWall') return true;
  if (elementMode === 'BuildingElementAdjacentConditionedSpace') return true;
  return false;
}

/**
 * Heated-adjacent elements use the half construction for `thermal_resistance_construction`.
 * For party walls, cavity-specific effects are entered separately.
 */
export function adjustConstructionResistanceForHeatedAdjacentElement(
  elementMode: AssemblyElementMode,
  rMean: number,
  rSeries: number,
): { rMean: number; rSeries: number } {
  if (shouldUseHeatedAdjacentHalfConstructionFabric(elementMode)) {
    return {
      rMean: rMean / 2,
      rSeries: rSeries / 2,
    };
  }
  return { rMean, rSeries };
}

/**
 * Apply the same half-construction rule to raw areal heat capacity (J/(m²·K)) from the full layer sum.
 */
export function applyHeatedAdjacentHalfToArealJPerM2K(
  arealJPerM2K: number | null | undefined,
  elementMode: AssemblyElementMode,
): number | null {
  if (arealJPerM2K == null || !Number.isFinite(arealJPerM2K)) return null;
  if (shouldUseHeatedAdjacentHalfConstructionFabric(elementMode)) {
    return arealJPerM2K / 2;
  }
  return arealJPerM2K;
}

function readVulcanUiPartyElementFromExtraJson(extra_json: unknown): boolean {
  if (!extra_json || typeof extra_json !== 'object' || Array.isArray(extra_json)) return false;
  return (extra_json as Record<string, unknown>)[VULCAN_UI_PARTY_ELEMENT_KEY] === true;
}

export function isVulcanUiPartyFloorElement(element: PartyFloorFlagCandidate | null | undefined): boolean {
  if (!element || element.type !== 'BuildingElementAdjacentConditionedSpace') return false;
  if (!readVulcanUiPartyElementFromExtraJson(element.extra_json)) return false;
  if (!Array.isArray(element.coordinates) || element.coordinates.length < 3) return false;
  const pitch = element.pitch ?? 0;
  return pitch === 0 || pitch === 180;
}

/** Authored party-wall facts stay in the document when another target hides a field. Labels are the editor's field labels (one owner); the target's schema states each range. */
const PARTY_WALL_FABRIC_FIELDS = ([
  { key: 'u_value', unit: 'W/m²·K' },
  { key: 'u_value_whole_wall', unit: 'W/m²·K' },
  { key: 'thermal_resistance_construction', unit: 'm²·K/W' },
] as const).map((field) => ({ ...field, label: resolveFieldLabelContent(field.key, undefined, 'BuildingElementPartyWall') }));
export type PartyWallFabricField = typeof PARTY_WALL_FABRIC_FIELDS[number];

export function getPartyWallFabricFields(port: GeometrySchemaPort, mode: GeometrySchemaMode): readonly PartyWallFabricField[] {
  if (port.availability !== 'available') return [];
  const properties = port.getElementSubschema(mode, 'BuildingElementPartyWall')?.properties as Record<string, unknown> | undefined;
  return PARTY_WALL_FABRIC_FIELDS.filter(({ key }) => properties?.[key] != null && properties[key] !== false);
}

export function readPartyWallFabricValue(extra: Record<string, unknown>, key: PartyWallFabricField['key']): number | null {
  // An unresolved or whole-wall legacy U must never appear as a half-construction U.
  if (key === 'u_value' && extra.u_value_interpretation !== 'half_construction') return null;
  const value = extra[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function partyWallFabricPatch(key: PartyWallFabricField['key'], value: number): Record<string, unknown> {
  return {
    [key]: value,
    ...(key === 'u_value' ? { u_value_interpretation: 'half_construction', u_value_interpreted_value: value } : {}),
    ...(key === 'thermal_resistance_construction' ? { construction_basis: 'half' } : {}),
  };
}


/** The party wall cavity types, as the form lists them. */
export const PARTY_WALL_CAVITY_OPTIONS = [
  { value: 'solid', label: 'Solid' },
  { value: 'unfilled_unsealed', label: 'Unfilled, unsealed' },
  { value: 'unfilled_sealed', label: 'Unfilled, sealed' },
  { value: 'filled_sealed', label: 'Filled, sealed' },
  { value: 'filled_unsealed', label: 'Filled, unsealed' },
  { value: 'defined_resistance', label: 'Defined resistance' },
];

/** The cavity types a party wall preset offers: every target takes them. Not a defined resistance, which needs the cavity's own resistance. */
export const PARTY_WALL_PRESET_CAVITY_OPTIONS = PARTY_WALL_CAVITY_OPTIONS.filter((option) => option.value !== 'defined_resistance');

/** The cavity types whose party wall takes a lining (the schema's conditional requirement). */
export const PARTY_WALL_LINING_CAVITY_TYPES: ReadonlySet<string> = new Set(['unfilled_unsealed', 'unfilled_sealed', 'filled_unsealed']);
/**
 * Whether a party wall with this cavity type takes a lining. On an existing building a blank cavity
 * comes from the age band, so it may take one; any other cavity takes none, and HEM:EPC refuses a
 * lining on it (`epc_mappings.rs` E_EPC_PARTY_WALL_LINING).
 */
export function partyWallTakesLining(cavity: unknown, constructionBands: boolean): boolean {
  return typeof cavity === 'string' && cavity !== '' ? PARTY_WALL_LINING_CAVITY_TYPES.has(cavity) : constructionBands;
}
/** Why the lining cannot be set on every selected party wall. */
export const PARTY_WALL_LINING_NOT_TAKEN = 'Select only party walls whose cavity takes a lining: unfilled, or filled and unsealed.';
export const PARTY_WALL_LINING_OPTIONS = [
  { value: 'wet_plaster', label: 'Wet plaster' },
  { value: 'dry_lined', label: 'Dry lined' },
] as const;

export function getPartyWallCavityFields(port: GeometrySchemaPort, mode: GeometrySchemaMode) {
  const properties = port.availability === 'available'
    ? port.getElementSubschema(mode, 'BuildingElementPartyWall')?.properties as Record<string, unknown> | undefined : undefined;
  const root = port.availability === 'available' ? port.getRootSchema(mode) : null;
  const cavity = properties?.party_wall_cavity_type && root
    ? dereferenceSchemaNodeInRoot(properties.party_wall_cavity_type, root) as Record<string, unknown> : undefined;
  const values = Array.isArray(cavity?.enum) ? cavity.enum : [];
  return {
    options: PARTY_WALL_CAVITY_OPTIONS.filter(option => values.includes(option.value)),
    supportsResistance: properties?.thermal_resistance_cavity != null && properties.thermal_resistance_cavity !== false,
  };
}
