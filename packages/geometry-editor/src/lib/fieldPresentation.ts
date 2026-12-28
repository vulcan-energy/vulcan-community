// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  GeometrySchemaMode,
  GeometrySchemaNode,
  GeometrySchemaParameterInfo,
  GeometrySchemaPort,
} from '../../../geometry-editor-host/src/schemaPort';
import { unavailableGeometrySchemaPort } from '../../../geometry-editor-host/src/schemaPort';
import { getContextPathForElementType } from './fieldTooltipMap';
import { MASS_CLASS_LABELS } from './assemblyAppliedUi';
import {
  getFieldMetadata,
  resolveFieldLabelContent,
  plainLabel,
  type FieldMetadataMatch,
} from './schemaDescriptionOverrides';

type FieldUnitCandidateSource =
  | 'schema_structured'
  | 'schema_description'
  | 'override'
  | 'semantic_fraction'
  | 'semantic_unitless';

export interface FieldUnitCandidate {
  source: FieldUnitCandidateSource;
  raw: string;
  normalized: string;
  metadataSource?: string;
}

type FieldUnitResolution =
  | {
      status: 'resolved';
      display: string;
      source: Exclude<FieldUnitCandidateSource, 'semantic_unitless'>;
    }
  | { status: 'unitless'; source: 'semantic_unitless' }
  | { status: 'unresolved'; reason: 'no_unit_metadata' }
  | {
      status: 'conflict';
      normalizedCandidates: string[];
      candidates: FieldUnitCandidate[];
    };

export interface FieldPresentationContext {
  mode: GeometrySchemaMode;
  propertyKey: string;
  elementType?: string;
  subtype?: string;
  opaqueFabricVariant?: string;
  label?: string;
  contextPath?: readonly string[];
  /** Exact conditional/expanded schema node when the caller already has it. */
  schemaNode?: GeometrySchemaNode | null;
}

export interface ResolvedFieldPresentation {
  context: FieldPresentationContext;
  paramId: string;
  contextPath: readonly string[] | undefined;
  label: string;
  description?: string;
  descriptionSource?: 'schema' | 'hem_guidance';
  unit: FieldUnitResolution;
  rawUnitCandidates: FieldUnitCandidate[];
  schemaInfo: GeometrySchemaParameterInfo | null;
  overrideMetadata: FieldMetadataMatch | null;
  /** Single tooltip object consumed by the tooltip formatter and adornment callers. */
  tooltipInfo: GeometrySchemaParameterInfo | null;
}

/** Unit text suitable for a display-only control adornment. */
export function fieldUnitForAdornment(
  presentation: ResolvedFieldPresentation,
): string | undefined {
  return presentation.unit.status === 'resolved' ? presentation.unit.display : undefined;
}

const UNIT_ALIASES = new Map<string, string>([
  ['˚', '°'],
  ['degree', '°'],
  ['degrees', '°'],
  ['deg', '°'],
  ['deg c', '°C'],
  ['celsius', '°C'],
  ['˚c', '°C'],
  ['degree c', '°C'],
  ['degrees c', '°C'],
  ['degrees celsius', '°C'],
  ['° c', '°C'],
  ['°c', '°C'],
  ['l/s', 'L/s'],
  ['w/l/s', 'W/(L/s)'],
  ['litre/second', 'L/s'],
  ['litres/second', 'L/s'],
  ['litre per second', 'L/s'],
  ['litres per second', 'L/s'],
  ['litre', 'L'],
  ['litres', 'L'],
  ['litre/minute', 'L/min'],
  ['litres/min', 'L/min'],
  ['litres/minute', 'L/min'],
  ['litre per minute', 'L/min'],
  ['litres per minute', 'L/min'],
  ['cm2', 'cm²'],
  ['cm²', 'cm²'],
  ['m3/h', 'm³/h'],
  ['m3/hour', 'm³/h'],
  ['m³/hour', 'm³/h'],
  ['m³/h', 'm³/h'],
  ['cubic metre/hour', 'm³/h'],
  ['cubic metres/hour', 'm³/h'],
  ['cubic metre per hour', 'm³/h'],
  ['cubic metres per hour', 'm³/h'],
  ['w/m2k', 'W/m²·K'],
  ['w/m2.k', 'W/m²·K'],
  ['w/m²k', 'W/m²·K'],
  ['w/m².k', 'W/m²·K'],
  ['w/m2·k', 'W/m²·K'],
  ['w/m²·k', 'W/m²·K'],
  ['w/mk', 'W/m·K'],
  ['w/m.k', 'W/m·K'],
  ['w / m k', 'W/m·K'],
  ['w/m·k', 'W/m·K'],
  ['m².k/w', 'm²·K/W'],
  ['m²k/w', 'm²·K/W'],
  ['m2k/w', 'm²·K/W'],
  ['j/m².k', 'J/m²·K'],
  ['j/m²k', 'J/m²·K'],
  ['kj/m².k', 'kJ/m²·K'],
  ['kj/m²k', 'kJ/m²·K'],
  ['kelvin', 'K'],
  ['kwh/m^2/yr', 'kWh/m²/yr'],
  ['kwh/m2/yr', 'kWh/m²/yr'],
  ['kgco2/m2/yr', 'kgCO₂/m²/yr'],
  ['kgco2/yr', 'kgCO₂/yr'],
  ['kwh/yr', 'kWh/yr'],
]);

/** Format a unit spelling for display. This never converts the associated value. */
export function normalizeFieldUnit(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  const lookup = trimmed.toLocaleLowerCase('en-GB');
  if (/^degrees?\s*,\s*range\s*:/i.test(trimmed)) return '°';
  return UNIT_ALIASES.get(lookup) ?? trimmed;
}

function extractDescriptionUnit(description: string | undefined): string | null {
  if (!description) return null;
  const explicit = description.match(/\(\s*units?\s*:\s*([^)]+)\)/i);
  return explicit?.[1]?.trim() || null;
}

const STRUCTURED_UNIT_KEYS = [
  'units',
  'unit',
  'x-units',
  'x-unit',
  'x_units',
  'x_unit',
] as const;

function structuredUnitFromNode(node: GeometrySchemaNode | null | undefined): string | null {
  if (!node) return null;
  for (const key of STRUCTURED_UNIT_KEYS) {
    const value = node[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  const metadata = node.metadata;
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    for (const key of STRUCTURED_UNIT_KEYS) {
      const value = (metadata as Readonly<Record<string, unknown>>)[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return null;
}

function schemaDescriptionFor(
  context: FieldPresentationContext,
  info: GeometrySchemaParameterInfo | null,
): string | undefined {
  const local = context.schemaNode?.description;
  if (typeof local === 'string' && local.trim()) return local.trim();
  if (info?.source === 'hem_guidance') return undefined;
  return info?.description?.trim() || undefined;
}

function pushCandidate(
  candidates: FieldUnitCandidate[],
  source: FieldUnitCandidateSource,
  raw: string | null | undefined,
  metadataSource?: string,
): void {
  if (!raw?.trim()) return;
  const normalized = normalizeFieldUnit(raw);
  if (!normalized) return;
  if (candidates.some((candidate) => candidate.source === source && candidate.normalized === normalized)) return;
  candidates.push({ source, raw: raw.trim(), normalized, metadataSource });
}

function stripResolvedUnitFromLabel(label: string, resolvedUnit: string | undefined): string {
  const trimmed = label.trim().replace(/:\s*$/, '');
  if (!resolvedUnit) return trimmed;
  const match = trimmed.match(/^(.*?)\s*\(([^()]*)\)\s*$/);
  if (!match) return trimmed;
  const candidate = match[2]?.replace(/^units?\s*:\s*/i, '') ?? '';
  return normalizeFieldUnit(candidate) === resolvedUnit
    ? (match[1]?.trim() || trimmed)
    : trimmed;
}

function resolveUnit(candidates: FieldUnitCandidate[]): FieldUnitResolution {
  const physical = candidates.filter((candidate) =>
    candidate.source !== 'semantic_fraction' && candidate.source !== 'semantic_unitless');
  const fraction = candidates.find((candidate) => candidate.source === 'semantic_fraction');
  const unitless = candidates.find((candidate) => candidate.source === 'semantic_unitless');
  const normalizedCandidates = Array.from(new Set([
    ...physical.map((candidate) => candidate.normalized),
    ...(fraction ? ['fraction'] : []),
  ])).sort();

  if (unitless && (physical.length > 0 || fraction)) {
    return {
      status: 'conflict',
      normalizedCandidates: Array.from(new Set([...normalizedCandidates, 'unitless'])).sort(),
      candidates,
    };
  }
  if (normalizedCandidates.length > 1) {
    return { status: 'conflict', normalizedCandidates, candidates };
  }
  if (physical.length > 0) {
    const precedence: FieldUnitCandidateSource[] = [
      'schema_structured',
      'schema_description',
      'override',
    ];
    const selected = precedence
      .map((source) => physical.find((candidate) => candidate.source === source))
      .find(Boolean);
    if (selected) {
      return { status: 'resolved', display: selected.normalized, source: selected.source as Exclude<FieldUnitCandidateSource, 'semantic_unitless'> };
    }
  }
  if (fraction) return { status: 'resolved', display: 'fraction', source: 'semantic_fraction' };
  if (unitless) return { status: 'unitless', source: 'semantic_unitless' };
  return { status: 'unresolved', reason: 'no_unit_metadata' };
}

/**
 * Does this tooltip say anything a reader did not already have?
 *
 * Mirrors `formatSchemaInfoForTooltip` (`../utils/schemaTooltipHelpers`) exactly, arm by
 * arm. That formatter can emit five things: the DESCRIPTION, and a metadata block of
 * `Source:`, `Type:`, `Units:`, `Constraints:` (min / max) and `variants`.
 *
 * `Source:` and `Type:` are not content. `Source:` is emitted unconditionally, and always
 * reads "Schema" or "HEM Guidance" — provenance for text that, in the case this predicate
 * screens out, is not there. `Type:` restates what the control already shows the user:
 * a checkbox is a boolean, a dropdown of three options is an enum, a JSON blob row is an
 * object. A hover target whose entire payload is `Source: Schema · Type: object` costs a
 * pointer trip and a popup to say nothing, so it is not rendered at all — the house rule
 * is to render nothing when there is nothing to say.
 *
 * The other four ARE content: a description explains the parameter, a unit disambiguates
 * the number, min/max bound it, and `variants` says where the property applies.
 * Any one of them present makes the tooltip worth offering.
 *
 * The constraints arm restates the formatter's own emptiness test rather than `!!
 * constraints`: a constraints object carrying neither min nor max (a list's values, which the list itself shows)
 * renders no `Constraints:` line, so it is not content here either.
 */
function tooltipHasSubstantiveContent(info: GeometrySchemaParameterInfo): boolean {
  if (info.description?.trim()) return true;
  if (info.units) return true;
  if (info.variants && info.variants.length > 0) return true;
  const constraints = info.constraints;
  if (constraints) {
    if (constraints.min !== undefined) return true;
    if (constraints.max !== undefined) return true;
  }
  return false;
}

/**
 * A hand-written field label as shown: sentence case, no trailing colon. A capitalised word
 * after the first goes lower case ("Floor Type" -> "Floor type", "U-Value" -> "U-value");
 * acronyms (MVHR, CoP), single letters and anything in brackets stay as written. In a path
 * ("Heat Pump · Type") only the last part is the label: the parts before it are user names.
 * Display only: the label a caller passes is still what field lookups read.
 */
export function sentenceCaseLabel(label: string): string {
  const parts = label.trim().replace(/:\s*$/, '').split(' · ');
  const last = parts.pop() ?? '';
  return [...parts, last.replace(/\([^)]*\)|(?<=[ -])[A-Z][a-z]+\b/g, (word) => (word.startsWith('(') ? word : word.toLowerCase()))].join(' · ');
}

/** "Number of units" for `n_units`: a field's label (FIELD_LABELS, else its key in words), in sentence case. */
export const fieldLabel = (key: string): string => sentenceCaseLabel(resolveFieldLabelContent(key));

/** A plant's optional part in running text, as its Add and Remove buttons name it: `BufferTank` reads "buffer tank". */
export const plantPartWords = (part: string): string => plainLabel(fieldLabel(part));

/**
 * Stored values that are engine codes or run words together, as an assessor reads them. The one map of
 * value labels: schema lists (`EnumControl`) and the editor's own lists read it through `valueLabel`.
 */
const VALUE_LABELS: Readonly<Record<string, string>> = {
  'mains elec': 'Mains electricity',
  OutsideAir: 'Outside air',
  ExhaustAirMEV: 'Exhaust air (extract ventilation)',
  ExhaustAirMVHR: 'Exhaust air (MVHR)',
  ExhaustAirMixed: 'Exhaust air (mixed)',
  WaterGround: 'Ground water',
  WaterSurface: 'Surface water',
  HeatNetwork: 'Heat network',
  glycol25: 'Glycol, 25%',
  Glycol25: 'Glycol, 25%',
  unknown: 'Not known',
  Unknown: 'Not known',
  TopUp: 'Top-up',
  Otherdevices: 'Other devices',
  'Fridge-Freezer': 'Fridge-freezer',
  ufh: 'Underfloor heating',
  fancoil: 'Fan coil',
  OtherWaterUseDetails: 'Taps',
  MixerShower: 'Mixer shower',
  InstantElecShower: 'Instant electric shower',
  // A system's plant type (the Type list, a System row's own label).
  AirConditioning: 'Air conditioning',
  BackBoiler: 'Back boiler',
  Boiler: 'Boiler',
  CombiBoiler: 'Combi boiler',
  CombustionRoomHeater: 'Combustion room heater',
  DirectElectricBoiler: 'Direct electric boiler',
  DirectFeed: 'Direct feed',
  DryElectricUnderfloorHeating: 'Dry electric underfloor heating',
  ElecStorageHeater: 'Electric storage heater',
  HIU: 'Heat interface unit',
  HeatBattery: 'Heat battery',
  HeatPump: 'Heat pump',
  HeatPumpAirCooling: 'Heat pump, air cooling',
  HeatPumpFanCoilCooling: 'Heat pump, fan coil cooling',
  HeatPump_HWOnly: 'Hot-water-only heat pump',
  ImmersionHeater: 'Immersion heater',
  InstantElecHeater: 'Instant electric heater',
  PointOfUse: 'Point of use',
  PrimaryThermalStore: 'Primary thermal store',
  SmartHotWaterTank: 'Smart hot water tank',
  SolarThermalSystem: 'Solar thermal',
  SolidFuelBoiler: 'Solid fuel boiler',
  StorageTank: 'Hot water cylinder',
  WarmAir: 'Warm air',
  WarmAirCombustion: 'Combustion warm-air heater',
  WarmAirElectric: 'Electric warm-air heater',
  WarmAirDistribution: 'Warm air distribution',
  WetDistribution: 'Wet distribution',
  ...MASS_CLASS_LABELS,
};

/** A value as words: a lower-case one with a capital (`other_wet_rooms`: "Other wet rooms"), any other with spaces for `_`. */
const valueWords = (value: string): string =>
  /^[a-z][a-z0-9]*([_ -][a-z0-9]+)*$/.test(value) ? `${value[0]!.toUpperCase()}${value.slice(1).replace(/_/g, ' ')}` : value.replace(/_/g, ' ');

/** "Top-up" for `TopUp`, "Supply" for `supply`: a stored value as the editor shows it in a list. */
export const valueLabel = (value: string, fallback: string = valueWords(value)): string => VALUE_LABELS[value] ?? fallback;

const ENVELOPE_LOCATION_KEYS: ReadonlySet<string> = new Set(['mvhr_location', 'location_mvhr']);
/** A field's choice as its dropdown shows it: an MVHR unit is inside or outside the thermal envelope. */
export const enumOptionLabel = (propKey: string, value: string, fallback: string = valueWords(value)): string =>
  ENVELOPE_LOCATION_KEYS.has(propKey) && (value === 'inside' || value === 'outside')
    ? `${value === 'inside' ? 'Inside' : 'Outside'} the thermal envelope`
    : valueLabel(value, fallback);

/** A name from the code in help text: `product_id`, `$.EnergySupply`, `HeatSourceWet` or a word in backticks. */
export const HELP_CODE_NAME = /\b[a-z][a-z0-9]*_[A-Za-z0-9_]+\b|`|\$\.|\b[A-Z][a-z]+[A-Z][a-z]+\w*\b/;

/**
 * Canonical field metadata resolver for labels, tooltips, unit adornments and
 * completeness diagnostics. Every lookup is scoped by the concrete context.
 */
export function resolveFieldPresentation(
  context: FieldPresentationContext,
  schemaPort: GeometrySchemaPort = unavailableGeometrySchemaPort,
): ResolvedFieldPresentation {
  // `propertyKey` is an identifier, not display copy. Mapping it as though it
  // were a label corrupts case-sensitive root keys such as BuildingLength.
  const paramId = context.propertyKey;
  // A System field belongs to the top-level input its subtype names (`HeatSourceWet`, `HotWaterSource`, …).
  const contextPath = context.contextPath
    ?? (context.elementType ? getContextPathForElementType(context.elementType) : undefined)
    ?? (context.elementType === 'System' && context.subtype ? ['properties', context.subtype] : undefined);
  let schemaInfo: GeometrySchemaParameterInfo | null = null;
  if (schemaPort.availability === 'available') {
    schemaInfo = schemaPort.findParameter(
      paramId,
      contextPath,
      context.elementType,
      context.mode,
    );
  }

  const overrideMetadata = getFieldMetadata({
    mode: context.mode,
    propertyKey: paramId,
    elementType: context.elementType,
    subtype: context.subtype,
    opaqueFabricVariant: context.opaqueFabricVariant,
    label: context.label,
  });
  const correctsSchema = overrideMetadata?.info.correctsSchema === true;
  const schemaText = correctsSchema ? undefined : schemaDescriptionFor(context, schemaInfo);
  const overrideDescription = overrideMetadata?.info.description?.trim() || undefined;
  // A schema text that names code fields is written for a developer, so it is never shown: Vulcan's own text takes its place.
  const schemaDescription = schemaText && HELP_CODE_NAME.test(schemaText) ? undefined : schemaText;
  const description = schemaDescription ?? overrideDescription;
  const descriptionSource = schemaDescription
    ? 'schema' as const
    : overrideDescription
      ? 'hem_guidance' as const
      : undefined;

  const candidates: FieldUnitCandidate[] = [];
  const exactNode = context.schemaNode ?? schemaInfo?.param;
  const schemaMetadataSource = schemaInfo?.jsonPath
    ?? (context.schemaNode ? 'schemaNode' : undefined);
  const parsedDescriptionUnit = extractDescriptionUnit(schemaText);
  let structuredUnit = correctsSchema ? undefined : structuredUnitFromNode(exactNode);
  if (!correctsSchema && !structuredUnit && schemaInfo?.source !== 'hem_guidance' && schemaInfo?.units && !parsedDescriptionUnit) {
    structuredUnit = schemaInfo.units;
  }
  pushCandidate(candidates, 'schema_structured', structuredUnit, schemaMetadataSource);
  pushCandidate(candidates, 'schema_description', parsedDescriptionUnit, schemaMetadataSource);
  pushCandidate(candidates, 'override', overrideMetadata?.info.units, overrideMetadata?.key);
  if (overrideMetadata?.info.unitSemantic === 'fraction') {
    pushCandidate(candidates, 'semantic_fraction', 'fraction', overrideMetadata.key);
  } else if (overrideMetadata?.info.unitSemantic === 'unitless') {
    pushCandidate(candidates, 'semantic_unitless', 'unitless', overrideMetadata.key);
  }

  const unit = resolveUnit(candidates);
  const displayUnit = unit.status === 'resolved' ? unit.display : undefined;
  const label = stripResolvedUnitFromLabel(context.label ?? schemaInfo?.title ?? paramId, displayUnit);

  const tooltipCandidate = schemaInfo || description || overrideMetadata
    ? {
        name: paramId,
        title: schemaInfo?.title ?? label,
        description,
        type: schemaInfo?.type ?? overrideMetadata?.info.type ?? 'unknown',
        units: displayUnit,
        constraints: schemaInfo?.constraints,
        jsonPath: schemaInfo?.jsonPath ?? `#/hardcoded/${overrideMetadata?.key ?? paramId}`,
        parentKeys: schemaInfo?.parentKeys ?? [],
        param: schemaInfo?.param ?? {
          description,
          type: overrideMetadata?.info.type ?? 'unknown',
        },
        variants: schemaInfo?.variants,
        source: descriptionSource,
      } satisfies GeometrySchemaParameterInfo
    : null;
  // Finding the parameter is not the same as having something to say about it. A node
  // that resolves but carries no description, unit, bound or variant produces a
  // Source/Type-only shell, so the tooltip is dropped and `ResolvedFieldLabel` (and every
  // other `tooltipInfo` consumer) renders a plain label. Screened on the BUILT object,
  // not on the inputs, so this cannot drift from what the formatter would have shown.
  const tooltipInfo = tooltipCandidate && tooltipHasSubstantiveContent(tooltipCandidate)
    ? tooltipCandidate
    : null;

  return {
    context,
    paramId,
    contextPath,
    label,
    description,
    descriptionSource,
    unit,
    rawUnitCandidates: candidates,
    schemaInfo,
    overrideMetadata,
    tooltipInfo,
  };
}
