// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ValidationIssue, ValidationResult } from '../geometry/validation/types';
import { canonicalErrorCode, EVIDENCE_CODE, REQUIRED_INPUT_CODE, type BuildErrorItem, type IssueFix, type TargetValidation } from '../types/buildErrors';
import { isContextShadingJoinPartsError } from './contextShadingGeometry';
import { rangeMessage } from './rangeMessage';
import { issuePathSegments, resolveIssueTarget, type IssueTarget } from './issueTarget';
import { missingFieldAsk, resolveFieldLabelContent, TOOLTIP_OVERRIDES } from './schemaDescriptionOverrides';
import { missingFieldKindFor } from './schemaCache';
import { HEMIE_AIR_TEST_ROWS, HEMIE_NATION, hemieConstructionTypeLabel, hemieFieldLabel } from './hemieFabric';
import { SYSTEM_SUBCATEGORY_LABELS } from '../components/systemEditorUtils';
import { EPC_FORM_LABELS, EPC_GLOBAL_VALUES_TITLES, globalSettingsFieldSection, globalSettingsLocation, METADATA_INPUT_LABELS, metadataSchemaPath, REQUIRED_SETTINGS_LABELS, TARGET_INPUT_ROW_SET } from './globalSettingsValidation';

const VENTILATION_SETTINGS = new Set(['cross_vent_possible', 'terrain_class', 'altitude', 'shield_class', 'noise_nuisance', 'ventilation_zone_base_height']);

type ItemText = Pick<BuildErrorItem, 'keyword' | 'message' | 'code'>;

/**
 * The field an item is about when its path names the object that holds it: the property a schema
 * `required` failure names (its first quoted name, as the converter reads it).
 */
export const itemField = (item: ItemText & Pick<BuildErrorItem, 'path'>): string | undefined =>
  item.keyword === 'required' ? item.message.split('"')[1] || undefined : undefined;

/**
 * A building element's U-value-or-resistance error, on its U-value (`finalization.rs` puts it there, so
 * another `oneOf` on the element is not read as it): the schema's alternatives of the two (FHS writes
 * `oneOf`; `anyOf` says the same), or HEM:EPC's required-input error, which names them in `alternatives`.
 */
const uOrRAlternatives = (item: ItemText & Pick<BuildErrorItem, 'path' | 'alternatives'>): boolean => {
  const segments = issuePathSegments(item.path);
  const onUValue = segments.length === 5 && segments[0] === 'Zone' && segments[2] === 'BuildingElement' && segments[4] === 'u_value';
  const alternatives = item.alternatives ?? [];
  return onUValue && (item.keyword === 'oneOf' || item.keyword === 'anyOf'
    || (alternatives.length === 2 && alternatives.includes('u_value') && alternatives.includes('thermal_resistance_construction')));
};

/** A field's model path under its object's. */
export const childPointer = (path: string | undefined, field: string) => `${path ?? ''}/${field.replace(/~/g, '~0').replace(/\//g, '~1')}`;

/** A top-level input the model lacks that Global Settings asks for: '"NumberOfBathrooms" is a required property'. */
const missingSettingsInput = (segments: string[], item?: ItemText): string | undefined => {
  const key = segments.length === 0 && item ? itemField(item) : undefined;
  return key && METADATA_INPUT_LABELS[key] && globalSettingsFieldSection(key) ? key : undefined;
};

/**
 * The Global Settings field a model-settings path comes from: a Metadata row, an air test or
 * ventilation setting, or a missing top-level input Global Settings asks for.
 */
export const globalSettingsFieldOf = (path?: string, item?: ItemText): string | undefined => {
  const segments = issuePathSegments(path);
  return settingsRow(segments) ?? missingSettingsInput(segments, item) ?? blankMetadataRow(segments, item?.message);
};

/** A Metadata row the file has blank (the converter's E066 names it only in its message). */
const blankMetadataRow = (segments: string[], message?: string): string | undefined =>
  segments.length === 1 && segments[0] === 'Metadata' ? /^Metadata row '([^']+)' has no value\./.exec(message ?? '')?.[1] : undefined;

const settingsRow = (segments: string[]): string | undefined => {
  if (segments[0] === 'Metadata') return segments[1];
  // The dwelling's storeys (`/General/storeys_in_dwelling`) are the Global Settings rows `General_storeys_in_dwelling`.
  if (segments.length === 2 && segments[0] === 'General' && METADATA_INPUT_LABELS[`General_${segments[1]}`]) return `General_${segments[1]}`;
  // A top-level input Global Settings asks for (`/ElectricitySmartMeterGUID`).
  if (segments.length === 1 && METADATA_INPUT_LABELS[segments[0]!] && globalSettingsFieldSection(segments[0]!)) return segments[0];
  // HEM:EPC's appliance presence answers (`has_dryer`) are the Global Settings rows `Appliances_has_dryer`.
  if (segments[0] === 'Appliances' && segments[1]?.startsWith('has_')) return `Appliances_${segments[1]}`;
  if (segments[0] !== 'InfiltrationVentilation') return undefined;
  if (segments[1] === 'Leaks') {
    return segments[2] === 'ventilation_zone_height' || segments[2] === 'test_pressure' ? `AirPermeability_${segments[2]}` : 'AirPermeability_test_result';
  }
  return segments[1] && VENTILATION_SETTINGS.has(segments[1]) ? `Ventilation_${segments[1]}` : undefined;
};

/**
 * A missing value the row asks for: its label in running text, and the words in front of it. A place's asks with
 * the same words read as one line ("Enter the building length and building width.").
 */
export type BuildErrorAsk = Readonly<{ label: string; lead: AskLead }>;
type AskLead = 'Enter the' | 'Choose the' | 'Choose yes or no for' | 'Label the spaces to give the';

/** Global Settings room counts: the save writes them from the space labels, so the fix is to label the spaces. */
const ROOM_COUNT_FIELDS: ReadonlySet<string> = new Set(['NumberOfBedrooms', 'NumberOfWetRooms', 'NumberOfHabitableRooms',
  'NumberOfHotTappedRooms', 'NumberOfUtilityRooms', 'NumberOfBathrooms', 'NumberOfSanitaryAccommodations']);
/**
 * A zone's living room area: the assessor enters it on the zone, or a living room label gives it. The rest of the
 * dwelling follows from it and the treated floor area (`restOfDwellingArea`), so it is never asked for itself.
 */
const ZONE_LIVING_ASK: BuildErrorAsk = { label: 'living room area', lead: 'Enter the' };
/** With the living room area given, a zone lacks its rest of dwelling area only while it has no floor drawn. */
const ZONE_REST_MESSAGE = 'Draw the floors to give the rest of dwelling area.';

/** Global Settings rows asked as Yes or No (its `YesNoField`s). */
const YES_NO_SETTINGS = new Set([...TARGET_INPUT_ROW_SET, 'PartGcompliance']);

/**
 * Whether the fix for a row is to label the spaces (the Space Labeller): a room count. The one owner of the rule:
 * the wording and where the row goes both read it. A zone's living room area is entered on the zone, where the
 * Space Labeller opens too, so it goes to the zone.
 */
export const fixedBySpaceLabels = (item: Pick<BuildErrorItem, 'code' | 'path' | 'message' | 'keyword'>): boolean => {
  if (item.code === 'E_FHS_MISSING_ROOM_COUNT') return true;
  const field = globalSettingsFieldOf(item.path, item);
  return !!field && ROOM_COUNT_FIELDS.has(field);
};

/** The zone area a row asks for: its living room area or its rest of dwelling area. */
const zoneAreaAsked = (item: Pick<BuildErrorItem, 'path' | 'message' | 'keyword'>): 'livingroom_area' | 'restofdwelling_area' | undefined => {
  const segments = issuePathSegments(item.path);
  const field = segments[0] === 'Zone' && segments.length === 2 ? itemField(item) : undefined;
  return field === 'livingroom_area' || field === 'restofdwelling_area' ? field : undefined;
};

export type DisplayBuildError = {
  item: BuildErrorItem;
  location: string;
  field?: string;
  userMessage: string;
  pathSegments: string[];
  /** Set when the row only asks for a missing value: the list then asks a place's values in one line. */
  ask?: BuildErrorAsk;
  /** What the row's Details add to its message; none when the message says it all. */
  detail?: string;
};

/** The editor's words for the model's other sections, where the model key reads wrong ("Infiltration Ventilation"). */
const MODEL_SECTION_LABELS: Readonly<Record<string, string>> = {
  InfiltrationVentilation: 'Ventilation',
  HotWaterDemand: 'Hot water outlets',
  EnergySupply: 'Energy supply',
  OnSiteGeneration: 'Solar panels',
  ApplianceGains: 'Appliances',
  WWHRS: 'WWHRS',
};

const titleCaseToken = (token: string) =>
  token
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());

/** A model key in words ("HeatSource" is "Heat Source"); a name the user typed ("hp", "MVHR", "my_pump 2") stays as typed. */
const modelWords = (token: string) => (/^(?:[A-Z][a-z]+){2,}$/.test(token) ? token.replace(/([a-z])([A-Z])/g, '$1 $2') : token);

/** Schema keywords that fail on the object at the path, not on one of its fields. */
const OBJECT_KEYWORDS = new Set(['anyOf', 'oneOf', 'allOf', 'not', 'required', 'minProperties', 'maxProperties', 'additionalProperties', 'unevaluatedProperties', 'propertyNames', 'dependentRequired', 'dependencies', 'if', 'then', 'else']);

const pointerSegments = issuePathSegments;

/** A zone row's place as the Elements panel names it: the zone, then the element (a key the drawing has under another zone keeps its own name). */
const zonePlace = (zoneName: string, segments: readonly string[], target: Pick<IssueTarget, 'elementName'>) => {
  const element = segments[2] === 'BuildingElement' && segments[3] ? target.elementName ?? segments[3] : undefined;
  return element ? `${zoneName} > ${element}` : zoneName;
};

/** What a model with no zone drawn says (the converter's E_EPC_NO_ZONE). */
const NO_ROOMS_MESSAGE = "The model has no rooms yet. Draw the dwelling's walls on the plan.";

/**
 * Whether a row is about a model with no zone drawn: the run then keeps the defaults template's placeholder
 * zone ("zone 1", with "wall 0" and "window 0"), whose rows the assessor cannot fix one by one. Its fix is to
 * draw the walls, as E_EPC_NO_ZONE's. Keyed on the drawing (the resolver's `noZoneDrawn`), never on a key
 * the resolver missed (a renamed zone, an existing building's converted zone).
 */
export const onZoneNotDrawn = (item: Pick<BuildErrorItem, 'path' | 'code'>, target: Pick<IssueTarget, 'noZoneDrawn'>): boolean => {
  const segments = issuePathSegments(item.path);
  return item.code === 'E_EPC_NO_ZONE' || (Boolean(target.noZoneDrawn) && segments[0] === 'Zone' && Boolean(segments[1]));
};

/** Which Global Settings form names the locations: HEM:EPC's Global values groups, or the accordions. */
export type BuildErrorDisplayOptions = { epcForm?: boolean };

const buildErrorLocation = (path: string | undefined, epcForm: boolean, keyword?: string) => {
  const segments = pointerSegments(path);
  const zoneIdx = segments.indexOf('Zone');
  const elementIdx = segments.indexOf('BuildingElement');

  if (zoneIdx >= 0 && segments[zoneIdx + 1]) {
    const zone = segments[zoneIdx + 1];
    if (elementIdx >= 0 && segments[elementIdx + 1]) {
      return {
        location: `${zone} > ${segments[elementIdx + 1]}`,
        field: segments[elementIdx + 2],
      };
    }
    return {
      location: zone,
      field: segments[zoneIdx + 2],
    };
  }

  // The existing-building fabric rows, where the editor shows them, and the row's field a schema error names.
  if (segments[0] === 'Metadata' && segments[1]?.startsWith('HEMIE_') && segments[1] !== 'HEMIE_distant_shading') {
    const constructionType = segments[1].match(/^HEMIE_construction_(.+)$/)?.[1];
    return {
      field: segments[2],
      location: segments[1] === HEMIE_NATION
        // The nation follows the postcode.
        ? globalSettingsLocation('Postcode', epcForm)!
        : epcForm && HEMIE_AIR_TEST_ROWS.has(segments[1])
          ? `Global Settings > ${EPC_GLOBAL_VALUES_TITLES.airTightness}`
          : `Global Settings > Fabric${constructionType ? ` > ${hemieConstructionTypeLabel(constructionType)}` : ''}`,
    };
  }

  // Other model settings, where Global Settings shows them.
  const row = settingsRow(segments);
  const location = row ? globalSettingsLocation(row, epcForm) : null;
  if (location) return { location };

  // A system section as the editor names it ("Heat source"), and its entry by the name the user gave it. A section
  // whose entry key is HEM's own (the cylinder) is named by the section alone.
  const systemSection = SYSTEM_SUBCATEGORY_LABELS[segments[0] ?? ''];
  const section = systemSection ?? MODEL_SECTION_LABELS[segments[0] ?? ''] ?? titleCaseToken(segments[0] ?? '');
  // HEM keys the cylinder and the pre-heated tank itself ("hw cylinder"), not the user: the section names it.
  const entry = segments[0] === 'HotWaterSource' || segments[0] === 'PreHeatedWaterSource' ? [] : [systemSection ? segments[1] : titleCaseToken(segments[1] ?? '')];
  if (segments.length >= 2) {
    // The field is the path's last name; the names between are the objects that hold it, as the
    // model names them (`/InfiltrationVentilation/MechanicalVentilation/MVHR/SFP`).
    // An error on the object itself (`anyOf`, `required`) has no field: every name is a holder.
    const fieldAt = segments.length > 2 && !OBJECT_KEYWORDS.has(keyword ?? '') && !/^\d+$/.test(segments[segments.length - 1]!) ? segments.length - 1 : -1;
    const holders = segments.slice(2, fieldAt < 0 ? undefined : fieldAt).map((segment) => (/^\d+$/.test(segment) ? `${Number(segment) + 1}` : modelWords(segment)));
    return {
      // The section as the editor names it and the entry by its own name; the objects between keep their names.
      location: [section, ...entry, ...holders].join(' > '),
      field: fieldAt < 0 ? undefined : segments[fieldAt],
    };
  }

  if (segments.length === 1) {
    return { location: section };
  }

  return { location: 'Model' };
};

/** The limit a schema's minimum or maximum message states, and whether the limit itself is refused ("or equal to"). */
const limitFromMessage = (message: string, side: 'less' | 'greater') => {
  const match = message.match(new RegExp(`^(.+?) is ${side} than( or equal to)? the ${side === 'less' ? 'minimum' : 'maximum'} of (.+)$`));
  return match?.[3]?.trim() ? { limit: Number(match[3].trim()), exclusive: Boolean(match[2]) } : null;
};
const minimumFromMessage = (message: string) => limitFromMessage(message, 'less');
const maximumFromMessage = (message: string) => limitFromMessage(message, 'greater');

const unexpectedFieldsFromMessage = (message: string) => {
  const match = message.match(/were unexpected\)$/);
  if (!match) return null;
  const fields = [...message.matchAll(/'([^']+)'/g)].flatMap((m) => (m[1] ? [m[1]] : []));
  if (fields.length === 0) return null;
  const shown = fields.slice(0, 5).map(titleCaseToken).join(', ');
  return fields.length > 5 ? `${shown}, and ${fields.length - 5} more` : shown;
};

/** What a top-level schema error on a system section asks for: that section is empty. */
const MISSING_SYSTEM_MESSAGES: Readonly<Record<string, string>> = {
  HotWaterSource: 'Add a hot water system.',
  SpaceHeatSystem: 'Add space heating.',
};

/** JSON-schema errors carry the failing keyword; converter/source errors do not. */
const isSchemaKeywordError = (item: BuildErrorItem) => Boolean(item.keyword || item.schemaPath);

/**
 * A section-level failure of the section's alternatives: the `anyOf`/`oneOf` row itself, or the
 * error the conversion reports from the one form the section is written as (its schema path
 * passes through the section's alternatives).
 */
const isSectionAlternativesError = (item: BuildErrorItem, pathSegments: readonly string[]) =>
  isSchemaKeywordError(item) && pathSegments.length <= 1
  && (item.keyword === 'anyOf' || item.keyword === 'oneOf'
    || new RegExp(`^/properties/${pathSegments[0] ?? ''}/(anyOf|oneOf)/`).test(item.schemaPath ?? ''));

/** A system section's own `type` error: the section is missing (not an object). Any other error there keeps its message. */
const missingSystemOf = (item: BuildErrorItem, pathSegments: readonly string[]): string | undefined => {
  // The section's own `type` error, or the model's "required" error naming it.
  const section = item.keyword === 'type' && pathSegments.length === 1 ? pathSegments[0]
    : pathSegments.length === 0 ? itemField(item) : undefined;
  return section && MISSING_SYSTEM_MESSAGES[section] ? section : undefined;
};

/**
 * The CSV row the converter names in front of a schema error on what it built from that row
 * (`name_csv_rows`: "Emitter 'Radiator 1' on 'Zone 1 radiator system': …").
 */
const CSV_ROW_PREFIX = /^([A-Z][\w -]* '[^']+'(?: on '[^']+')?): /;
const csvRowOf = (item: BuildErrorItem) => (isSchemaKeywordError(item) ? CSV_ROW_PREFIX.exec(item.message)?.[1] : undefined);

const formatBuildErrorForDisplay = (item: BuildErrorItem, epcForm: boolean): DisplayBuildError => {
  const pathSegments = pointerSegments(item.path);
  const missingInput = missingSettingsInput(pathSegments, item);
  const located = buildErrorLocation(item.path, epcForm, item.keyword);
  const field = located.field;
  // A missing top-level input is where Global Settings asks for it; an input built from a CSV row is that row.
  const location = missingInput ? globalSettingsLocation(missingInput, epcForm)! : csvRowOf(item) ?? located.location;
  // A Global Settings row is named by its label there.
  const settingsField = field ? undefined : settingsRow(pathSegments);
  // Named as the editor labels the field.
  // A fabric row's field as the Fabric form labels it.
  const fabricRow = pathSegments[0] === 'Metadata' && pathSegments[1]?.startsWith('HEMIE_construction_');
  const fieldLabel = field ? (fabricRow ? hemieFieldLabel(field) : resolveFieldLabelContent(field)) : settingsField && REQUIRED_SETTINGS_LABELS[settingsField];
  const keyword = item.keyword || '';
  // A schema `required` failure, or a building element field the converter requires (on the field's own path).
  const rawRequiredField = item.keyword === 'required' ? itemField(item)
    : canonicalErrorCode(item.code) === REQUIRED_INPUT_CODE && pathSegments[0] === 'Zone' && pathSegments[2] === 'BuildingElement' ? pathSegments[4] : undefined;
  // Named as the editor labels the field, not from its key.
  const requiredField = rawRequiredField && resolveFieldLabelContent(rawRequiredField);
  const minimum = minimumFromMessage(item.message);
  const maximum = maximumFromMessage(item.message);
  const unexpectedFields = unexpectedFieldsFromMessage(item.message);
  const explicitUserMessage = item.userMessage?.trim();

  // A Global Settings row's unit, from the same table that labels its field.
  const limitUnit = settingsRow(pathSegments) ? TOOLTIP_OVERRIDES[`Global:${settingsRow(pathSegments)}`]?.units : undefined;
  const requiredRow = canonicalErrorCode(item.code) === REQUIRED_INPUT_CODE && pathSegments[0] === 'Metadata' ? pathSegments[1] : undefined;
  const inputKey = requiredRow ?? missingInput;
  // The HEM:EPC form's own label where it words a field differently.
  const unstatedInput = inputKey && ((epcForm && EPC_FORM_LABELS[inputKey])
    || (requiredRow ? REQUIRED_SETTINGS_LABELS[requiredRow] : METADATA_INPUT_LABELS[inputKey]));

  let userMessage: string;
  let ask: BuildErrorAsk | undefined;
  // A message that names the field and the limit: Details would only repeat it.
  let complete = false;
  if (explicitUserMessage) {
    userMessage = explicitUserMessage;
  } else if (unstatedInput) {
    // Lower-case the label mid-sentence, keeping proper names (Part G, SAP); the unit is the field's, not the sentence's.
    const unitless = unstatedInput.replace(/\s*\([^)]*\)$/, '');
    const label = /^[A-Z][a-z]/.test(unitless) && !/^Part\b/.test(unitless)
      ? unitless[0].toLowerCase() + unitless.slice(1)
      : unitless;
    // A yes/no row reads as a choice, not an entry; a room count comes from the space labels.
    const row = pathSegments[1] ?? missingInput ?? '';
    ask = { label, lead: fixedBySpaceLabels(item) ? 'Label the spaces to give the' : YES_NO_SETTINGS.has(row) ? 'Choose yes or no for' : 'Enter the' };
    userMessage = `${ask.lead} ${label}.`;
  } else if (missingSystemOf(item, pathSegments)) {
    // The model has no such system: the message says all the schema's does.
    userMessage = MISSING_SYSTEM_MESSAGES[missingSystemOf(item, pathSegments)!]!;
    complete = true;
  } else if (
    location === 'Appliances' &&
    (item.message.includes('is not allowed for {}') || item.message.includes('has less than'))
  ) {
    userMessage = 'Add at least one appliance entry.';
  } else if (pathSegments[0] === 'HotWaterDemand' && (
    (pathSegments.length === 1 && rawRequiredField === 'Other')
    || (pathSegments.length === 2 && pathSegments[1] === 'Other' && (item.message.includes('has less than') || keyword === 'minProperties'))
  )) {
    // The demand has no tap (HEM's `Other`): the section lacks it, or holds it empty.
    userMessage = 'Add a hot water tap.';
  } else if (
    pathSegments[0] === 'HotWaterDemand' && pathSegments.length === 1 &&
    (item.message.includes('has less than') || keyword === 'minProperties' || keyword === 'anyOf' || keyword === 'oneOf')
  ) {
    // The demand fails as a whole until it has an outlet.
    userMessage = 'Add a shower, bath or tap.';
  } else if (
    pathSegments[0] === 'HotWaterDemand' &&
    (item.message.includes('has less than') || keyword === 'minProperties')
  ) {
    userMessage = 'Add at least one hot water outlet.';
  } else if (pathSegments[0] === 'Zone' && pathSegments[2] === 'Lighting' && pathSegments.length === 3 && item.message.startsWith('null ')) {
    // The converter writes no Lighting for a zone without light rows.
    userMessage = 'Add at least one light to this zone.';
  } else if (
    pathSegments[0] === 'InfiltrationVentilation' &&
    pathSegments[1] === 'MechanicalVentilation' &&
    (item.message.includes("schemas listed in the 'oneOf' keyword") || keyword === 'oneOf' || keyword === 'anyOf'
      // The same failure reported on the unit's one form: a position field it lacks.
      || /position|orientation|pitch|height/i.test(rawRequiredField ?? ''))
  ) {
    userMessage = 'Add ventilation position details: height, orientation, and pitch.';
  } else if (uOrRAlternatives(item)) {
    // The schema's oneOf of the two: neither stated, or both.
    userMessage = item.message.includes('more than one')
      ? 'Enter the U-value or the thermal resistance, not both.'
      : 'Enter the U-value or the thermal resistance.';
  } else if (requiredField || keyword === 'required') {
    if (requiredField) {
      // Worded as the editor's own check words it (one owner, by the field's schema); a room count comes from the space labels.
      const asked = missingFieldAsk(requiredField, missingFieldKindFor(rawRequiredField, epcForm ? 'core' : 'fhs'));
      const zoneArea = zoneAreaAsked(item);
      if (zoneArea === 'restofdwelling_area') {
        userMessage = ZONE_REST_MESSAGE;
      } else {
        const fieldAsk: BuildErrorAsk = zoneArea ? ZONE_LIVING_ASK
          : fixedBySpaceLabels(item) ? { label: asked.label, lead: 'Label the spaces to give the' } : asked;
        ask = fieldAsk;
        userMessage = `${fieldAsk.lead} ${fieldAsk.label}.`;
      }
    } else {
      userMessage = 'Add the missing required field.';
    }
  } else if (minimum || keyword === 'minimum' || keyword === 'exclusiveMinimum') {
    complete = Boolean(fieldLabel && minimum && Number.isFinite(minimum.limit));
    userMessage = minimum && Number.isFinite(minimum.limit)
      ? rangeMessage(fieldLabel || 'Value', { min: minimum.limit, minExclusive: minimum.exclusive, unit: limitUnit })
      : `${fieldLabel || 'Value'} is below the allowed minimum.`;
  } else if (maximum || keyword === 'maximum' || keyword === 'exclusiveMaximum') {
    complete = Boolean(fieldLabel && maximum && Number.isFinite(maximum.limit));
    userMessage = maximum && Number.isFinite(maximum.limit)
      ? rangeMessage(fieldLabel || 'Value', { max: maximum.limit, maxExclusive: maximum.exclusive, unit: limitUnit })
      : `${fieldLabel || 'Value'} is above the allowed maximum.`;
  } else if (item.message.includes('has less than') || keyword === 'minProperties') {
    userMessage = 'Add at least one entry here.';
  } else if (keyword === 'enum') {
    // Lower-case the label mid-sentence ("insulation location"), keeping a name in capitals (SAP).
    const label = fieldLabel && /^[A-Z][a-z]/.test(fieldLabel) ? fieldLabel[0]!.toLowerCase() + fieldLabel.slice(1) : fieldLabel;
    userMessage = label ? `Choose one of the options for ${label}.` : 'Choose one of the options for this value.';
  } else if (item.message.includes("schemas listed in the 'oneOf' keyword") || keyword === 'oneOf' || keyword === 'anyOf') {
    // The row's location (and, on a form, the element) names the place: the sentence does not repeat its model keys.
    userMessage = fieldLabel
      ? `${fieldLabel} does not match an allowed option.`
      : 'These inputs match none of the forms this HEM version takes. Check the type and each input.';
  } else if (unexpectedFields || keyword === 'unevaluatedProperties' || keyword === 'additionalProperties') {
    userMessage = unexpectedFields
      ? `Remove fields not allowed here: ${unexpectedFields}.`
      : 'Remove fields that are not allowed here.';
  } else if (keyword === 'const' || keyword === 'allOf' || item.message.includes('is not allowed for')) {
    userMessage = location === 'Appliances'
      ? 'Check the appliance entries against the selected schema.'
      : 'These settings conflict with the selected schema.';
  } else if (!isSchemaKeywordError(item)) {
    // Converter/source diagnostics are written for users; a generic "Check X" would hide them.
    // A first line is the summary; the lines after it show under Details.
    userMessage = item.message.split('\n')[0]!;
  } else {
    userMessage = fieldLabel
      ? `Check ${fieldLabel}.`
      : 'Check this section.';
  }

  const technical = buildErrorTechnicalText(item).trim();
  const detail = ask || complete || technical === userMessage ? undefined : technical;
  return { item, location, field, userMessage, pathSegments, ask, detail };
};


const isNoisyUnexpectedPropertiesError = (error: DisplayBuildError) =>
  error.item.keyword === 'unevaluatedProperties' ||
  error.item.keyword === 'additionalProperties' ||
  error.item.message.includes('Unevaluated properties are not allowed') ||
  error.item.message.includes('Additional properties are not allowed');

const filterDisplayBuildErrors = (errors: DisplayBuildError[]) => {
  const concreteErrorParents = new Set<string>();

  for (const error of errors) {
    if (isNoisyUnexpectedPropertiesError(error)) continue;
    if (error.pathSegments.length > 1) {
      concreteErrorParents.add(error.pathSegments.slice(0, -1).join('/'));
    }
  }

  // A converter error says why the converted input is wrong: the schema's own "none of the
  // alternatives match" row at the top of the same section adds only noise. An existing building's
  // Zone and Geometry are its conversion's output, so any of its errors explains them. Another
  // section's row is an independent fault and shows now, not after the converter errors are fixed.
  const converterErrors = errors.filter((error) => !isSchemaKeywordError(error.item) && !error.item.severity);
  // A Metadata row's error is about the section the row is written to (an air test row: InfiltrationVentilation).
  const sectionOf = (segments: readonly string[]) => (segments[0] === 'Metadata' && segments[1] ? metadataSchemaPath(segments[1])[0] : segments[0]);
  const explainedByConverter = (section: string | undefined) => converterErrors.some((error) => sectionOf(error.pathSegments) === section
    || ((section === 'Zone' || section === 'Geometry') && error.item.code?.startsWith('E_EPC_HEMIE_')));
  // With no hot water system, the hot water demand fails too: one row asks for the system.
  const noHotWaterSystem = errors.some((error) => missingSystemOf(error.item, error.pathSegments) === 'HotWaterSource');
  return errors.filter((error) => {
    const topLevelAlternatives = isSectionAlternativesError(error.item, error.pathSegments);
    if (topLevelAlternatives && (explainedByConverter(error.pathSegments[0]) || (noHotWaterSystem && error.pathSegments[0] === 'HotWaterDemand'))) return false;
    if (!isNoisyUnexpectedPropertiesError(error)) return true;
    return !concreteErrorParents.has(error.pathSegments.join('/'));
  });
};

export type DisplayBuildErrorRow = DisplayBuildError & { target: IssueTarget; derived: DisplayBuildError[] };

/**
 * Schema errors on an object that also has a converter/source error are usually its
 * consequence (the converter could not produce valid input), so they move under that
 * row's Details. Ownership comes from the path alone: no per-attribute rules.
 */
const collapseDerivedBuildErrors = (
  errors: DisplayBuildError[],
  resolve: (path?: string, message?: string) => IssueTarget,
): DisplayBuildErrorRow[] => {
  // Converter and source messages name elements in quotes; schema messages name fields.
  // A schema message names its CSV row only in the converter's prefix.
  const rows = errors.map((error) => {
    const target = resolve(error.item.path, isSchemaKeywordError(error.item) ? csvRowOf(error.item) : error.item.message);
    // A missing required field is that field's row, though the path names the object that holds it: the resolver
    // decides whether the field's own path is a control on the row (an element's field, a heater's, an emitter's).
    const field = itemField(error.item);
    const child = field && !target.fieldKey ? resolve(childPointer(error.item.path, field), isSchemaKeywordError(error.item) ? csvRowOf(error.item) : error.item.message) : undefined;
    // An element its message names (a converter CSV row: a pipe, a PV row) is the row the field is on.
    const byMessage = Boolean(target.elementId) && resolve(error.item.path).elementId !== target.elementId;
    const missing = child && child.elementId === target.elementId && child.zoneId === target.zoneId ? child.fieldKey ?? (byMessage ? field : undefined) : undefined;
    // A zone row's chip names its zone and element as the editor does, never by model key.
    const segments = error.pathSegments;
    // Only where the resolver read a model (it names the section): a caller with no drawing keeps the keys.
    const zoneChip = target.section === 'Zone' && segments[0] === 'Zone' && segments[1] && error.location === (segments[2] === 'BuildingElement' && segments[3] ? `${segments[1]} > ${segments[3]}` : segments[1]);
    const notDrawn = onZoneNotDrawn(error.item, target);
    // Every row about an undrawn zone reads as the one thing to do: draw the walls.
    const shown = notDrawn ? { location: 'Zone', userMessage: NO_ROOMS_MESSAGE, ask: undefined, detail: undefined }
      : { location: zoneChip && target.zoneName ? zonePlace(target.zoneName, segments, target) : error.location };
    return { ...error, ...shown, target: missing ? { ...target, fieldKey: missing } : target, derived: [] as DisplayBuildError[] };
  });
  const sourceRowByOwner = new Map<string, DisplayBuildErrorRow>();
  for (const row of rows) {
    // Only zone elements and zone-level keys: a top-level section error (e.g. an unlinked
    // system or a defaulted cell) does not explain other errors in that section.
    if (!isSchemaKeywordError(row.item) && !row.item.severity && row.target.section === 'Zone' && !sourceRowByOwner.has(row.target.ownerKey)) {
      sourceRowByOwner.set(row.target.ownerKey, row);
    }
  }
  // One "draw the walls" row: the first about an undrawn zone holds the others.
  const noRooms = rows.find((row) => onZoneNotDrawn(row.item, row.target) && row.item.severity !== 'warning') ?? rows.find((row) => onZoneNotDrawn(row.item, row.target));
  return rows.filter((row) => {
    if (noRooms && row !== noRooms && onZoneNotDrawn(row.item, row.target)) {
      noRooms.derived.push(row);
      return false;
    }
    const sourceRow = isSchemaKeywordError(row.item) ? sourceRowByOwner.get(row.target.ownerKey) : undefined;
    if (!sourceRow) return true;
    sourceRow.derived.push(row);
    return false;
  });
};

/**
 * The items the build-error list shows: the live check's errors and notices once it has run (it
 * runs from the moment a model opens and after every edit, and a Save refreshes it), then the
 * save's own messages, such as a load's data loss or a notice; until it has run, the save's items.
 */
export const buildErrorListItems = (
  reported: readonly BuildErrorItem[],
  live: readonly BuildErrorItem[] | undefined,
): readonly BuildErrorItem[] => {
  if (!live) return reported;
  // The live check reruns the save's check (its schema items); the host's own messages stay.
  const key = (item: BuildErrorItem) => `${item.code}|${item.path}|${item.message}`;
  const seen = new Set(live.map(key));
  return [...live, ...reported.filter((item) => item.source !== 'schema' && !seen.has(key(item)))];
};

/**
 * A row's text under Details: its technical message, with the converted value a schema error
 * repeats in front of "is not valid" left out (a whole zone or system as JSON says nothing the path does not).
 */
export const buildErrorTechnicalText = (item: BuildErrorItem): string =>
  item.technicalMessage || item.message.replace(/^[{[][\s\S]*[}\]] (is not valid under any of the schemas listed in the '(?:anyOf|oneOf)' keyword)$/, 'The value $1');

/**
 * What stops the energy run: the Run blockers list's errors. The live check's items and the last save's own
 * messages beside them (`buildErrorListItems`), shown as the list shows them, errors only (an item with
 * `severity: 'warning'` is a notice). The host's run control and the Elements panel count these same rows.
 */
export const runBlockerRows = (
  reported: readonly BuildErrorItem[],
  live: readonly BuildErrorItem[] | undefined,
  resolve: (path?: string, message?: string) => IssueTarget,
  options: BuildErrorDisplayOptions = {},
): DisplayBuildErrorRow[] => displayBuildErrorRows(buildErrorListItems(reported, live), resolve, options)
  .filter((row) => row.item.severity !== 'warning');

/**
 * One row for each message at a place: two schema rules can ask for one field (a basement's wall thickness is
 * required by the ground floor's rule and by the basement's).
 */
const withoutRepeats = (errors: DisplayBuildError[]) => {
  const seen = new Set<string>();
  return errors.filter((error) => {
    const key = `${error.item.path ?? ''}|${error.item.severity ?? ''}|${error.userMessage}|${error.item.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/** A zone that lacks its living room area lacks its rest of dwelling area for that reason: one row asks for the first. */
const withoutDerivedRest = (errors: DisplayBuildError[]) => {
  const livingAsked = new Set<string | undefined>();
  for (const error of errors) if (zoneAreaAsked(error.item) === 'livingroom_area') livingAsked.add(error.item.path);
  return errors.filter((error) => !(zoneAreaAsked(error.item) === 'restofdwelling_area' && livingAsked.has(error.item.path)));
};

/** The rows the build-error list shows: user wording, noise and repeats dropped, consequences folded. */
export const displayBuildErrorRows = (
  items: readonly BuildErrorItem[],
  resolve: (path?: string, message?: string) => IssueTarget,
  { epcForm = false }: BuildErrorDisplayOptions = {},
): DisplayBuildErrorRow[] => collapseDerivedBuildErrors(
  withoutRepeats(withoutDerivedRest(filterDisplayBuildErrors(items.map((item) => formatBuildErrorForDisplay(item, epcForm))))), resolve);

/**
 * The converter's hot water or space heating link to a heat source while the model has none
 * (`report_unresolved_hot_water_links`, `report_unresolved_space_heat_links`): the "Heat source"
 * To add row shows it, with its add action.
 */
export const isNoHeatSourceLinkError = (item: { code?: string }): boolean =>
  item.code === 'E_HOT_WATER_NO_HEAT_SOURCE' || item.code === 'E_SPACE_HEAT_NO_HEAT_SOURCE';

/**
 * The live check's rows as the editor shows them on elements, zones and fields. Lodgement evidence
 * is a to-do, not a fault on the element: the lodge journey lists it. A link with no heat source in
 * the model shows once, on the "Heat source" To add row.
 */
const targetRows = (validation: TargetValidation, model: Parameters<typeof resolveIssueTarget>[1], options: BuildErrorDisplayOptions = {}) => displayBuildErrorRows(
  validation.items.filter((item) => item.code !== EVIDENCE_CODE && !isNoHeatSourceLinkError(item)),
  (path, message) => resolveIssueTarget(path, model, message), options);

/**
 * Target-validation rows that land on an editor element or zone, keyed by its id, worded
 * for that HEM version. Rows on other sections stay in the build-error list only.
 */
export const targetValidationIssues = (
  validation: TargetValidation | null,
  model: Parameters<typeof resolveIssueTarget>[1],
  options: BuildErrorDisplayOptions = {},
) => {
  const elements = new Map<string, TargetIssue[]>();
  const zones = new Map<string, TargetIssue[]>();
  if (!validation?.items) return { elements, zones };
  for (const row of targetRows(validation, model, options)) {
    const { elementId, zoneId, zoneIds } = row.target;
    const { fieldKey } = row.target;
    const owners = elementId
      ? [{ map: elements, id: elementId }]
      : zoneId && row.pathSegments[2] !== 'BuildingElement' ? (zoneIds ?? [zoneId]).map((id) => ({ map: zones, id })) : [];
    // The message says what to fix; no engine-version prefix.
    const message = row.userMessage.replace(/^HEM [^\s:]+: /, '');
    for (const owner of owners) {
      owner.map.set(owner.id, [...(owner.map.get(owner.id) ?? []), { message, fieldKey, source: 'schema', ...(row.item.severity === 'warning' && { warning: true }), ...(row.item.fix && { fix: row.item.fix }) }]);
    }
  }
  return { elements, zones };
};

/** The fields the live check blocks the run on, or `pending` until it has checked the model (or the element as it now is). */
export type TargetBlocked = ReadonlySet<string> | 'pending';

/**
 * The model paths of the fields the live target check blocks the run on: the error rows its
 * element and field issues come from (`targetValidationIssues`), each at its field's own pointer.
 * With no check yet, `pending`: nothing is known to be optional.
 */
export const targetBlockedFields = (validation: TargetValidation | null | undefined, model: Parameters<typeof resolveIssueTarget>[1]): TargetBlocked => {
  if (!validation) return 'pending';
  return new Set(targetRows(validation, model).filter((row) => row.item.severity !== 'warning').map((row) => {
    const field = itemField(row.item);
    return field ? childPointer(row.item.path, field) : row.item.path ?? '';
  }));
};

/** Whether the check blocks the run on the field at `pointer`, or on a field inside it (a part with a blocked input). */
export const blocksField = (blocked: ReadonlySet<string>, pointer: string): boolean =>
  blocked.has(pointer) || [...blocked].some((path) => path.startsWith(`${pointer}/`));

/** A target issue; `warning` ones are shown as warnings and never block. `fix`: the converter's one action that resolves it. */
export type TargetIssue = ValidationIssue & { warning?: boolean; fix?: IssueFix };

/** Adds target issues to a live validation result without copying when there are none. */
export const withTargetIssues = (validation: ValidationResult, issues: readonly TargetIssue[] | undefined): ValidationResult => {
  if (!issues?.length) return validation;
  // A field the editor already flags shows its own message once.
  const flagged = new Set(validation.issues.flatMap((issue) => (issue.fieldKey ? [issue.fieldKey] : [])));
  const errors = issues.filter((issue) => !issue.warning && !(issue.fieldKey && flagged.has(issue.fieldKey)));
  const warnings = issues.filter((issue) => issue.warning);
  return {
    ...validation,
    hasIssues: validation.hasIssues || errors.length > 0,
    issues: [...validation.issues, ...errors],
    hasWarnings: validation.hasWarnings || warnings.length > 0,
    warnings: [...validation.warnings, ...warnings],
  };
};

/** A button beside an issue row that fixes it. */
export type IssueAction = Readonly<{ label: string; run: () => void }>;

/** The fix a build error offers, if any: the converter's over-limit Context Shading error offers joining parts. */
export const buildErrorFixAction = (
  message: string | undefined,
  setComplianceSettings: (settings: { ContextShadingJoinParts: true }) => void,
): IssueAction | undefined => (isContextShadingJoinPartsError(message)
  ? { label: 'Join parts', run: () => setComplianceSettings({ ContextShadingJoinParts: true }) }
  : undefined);

/** A line of the Run blockers list: one row, or the values one place asks for, each with its own row (and link). */
export type RunBlockerLine<Row extends DisplayBuildErrorRow> =
  | Readonly<{ row: Row }>
  | Readonly<{ lead: string; asks: readonly Readonly<{ label: string; row: Row }>[] }>;

/**
 * The list's lines under each location: a location's plain asks with one lead ("Enter the", "Choose the",
 * "Choose yes or no for") make one line, where its first ask was; every other row is its own line. A row with folded
 * rows keeps its own line.
 */
export function runBlockerLines<Row extends DisplayBuildErrorRow>(rows: readonly Row[]): [string, RunBlockerLine<Row>[]][] {
  return groupRowsByLocation(rows).map(([location, group]) => {
    const lines: RunBlockerLine<Row>[] = [];
    const byLead = new Map<string, { lead: string; asks: { label: string; row: Row }[] }>();
    for (const row of group) {
      if (!row.ask || row.derived.length > 0) {
        lines.push({ row });
        continue;
      }
      const { lead } = row.ask;
      const line = byLead.get(lead);
      if (line) {
        // One link per field: a second row for the same value adds nothing to the sentence.
        if (!line.asks.some((ask) => ask.label === row.ask!.label)) line.asks.push({ label: row.ask.label, row });
      } else {
        const created = { lead, asks: [{ label: row.ask.label, row }] };
        byLead.set(lead, created);
        lines.push(created);
      }
    }
    return [location, lines];
  });
}

/** Rows under their location, in the order each location first appears; a location's rows keep their own order. */
export function groupRowsByLocation<Row extends { location: string }>(rows: readonly Row[]): [string, Row[]][] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const group = groups.get(row.location);
    if (group) group.push(row);
    else groups.set(row.location, [row]);
  }
  return [...groups];
}
