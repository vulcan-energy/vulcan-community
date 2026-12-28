// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import modelFileWords from '../../../../../crates/vulcan-model-transform/src/model_file_words.json';
import type { Element, ElementType, Floor, SpaceLabel, Zone } from '../types';
import { planAutoDucts, planPrimaryPipeworkByPair } from '../../lib/mvhrDuctwork';
import { withEffectiveStoreyHeights } from '../../lib/zoneDerivation';
import type { MissingElement } from './types';
import { encodePointerToken } from '../../lib/schemaRefResolver';
import {
  evaluatePartF,
  partFInputFromContext,
  planBackgroundVents,
  type PartFFinding,
  type PartFInput,
} from './partF';

const BUILDING_ELEMENT_TYPES: ElementType[] = [
  'BuildingElementOpaque',
  'BuildingElementTransparent',
  'BuildingElementGround',
  'BuildingElementAdjacentConditionedSpace',
  'BuildingElementAdjacentUnconditionedSpace_Simple',
  'BuildingElementPartyWall',
];

const THERMAL_BRIDGE_TYPES: ElementType[] = [
  'ThermalBridgeLinear',
  'ThermalBridgePoint',
];

export const zoneHasDetailedThermalBridging = (
  zoneId: string,
  elementsById: Record<string, Element>
): boolean => Object.values(elementsById).some((el) =>
  el.zoneId === zoneId
  && !el.isPlaceholder
  && (THERMAL_BRIDGE_TYPES as string[]).includes(el.type)
);

/** The To add row for a model with no hot water source: the converter's E_HOT_WATER_SOURCE words (`model_file_words.json`). */
export const HOT_WATER_SOURCE_MESSAGE = modelFileWords.hot_water_source_message;
const NO_SPACE_HEATING = 'Add a space heating system. HEM cannot work out the heating without one.';

const zoneHasThermalBridging = (
  zone: Zone,
  elementsById: Record<string, Element>
): boolean => zone.simplifiedThermalBridging || zoneHasDetailedThermalBridging(zone.id, elementsById);

/** HotWaterDemand rows that count as shower or bath for FHS (avoids synthetic HW drawoff naming issues). */
const SHOWER_OR_BATH_SUBCATEGORIES = new Set(['MixerShower', 'InstantElecShower', 'Bath']);
const FHS_HOT_WATER_SOURCE_TYPES = new Set([
  'StorageTank',
  'SmartHotWaterTank',
  'CombiBoiler',
  'PointOfUse',
  'HIU',
  'HeatBattery',
]);

function extraJsonRecord(extra: unknown): Record<string, unknown> | null {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return null;
  return extra as Record<string, unknown>;
}

function systemElementProvidesHotWaterSource(element: Element): boolean {
  if (element.isPlaceholder || element.type !== 'System') return false;
  const subcategory = (element as { subcategory?: string }).subcategory;
  if (subcategory !== 'HotWaterSource' && subcategory !== 'HeatSourceWet') return false;
  const extra = extraJsonRecord((element as { extra_json?: unknown }).extra_json);
  if (!extra) return false;

  const wrappedHotWaterSource = extraJsonRecord(extra.HotWaterSource);
  if (wrappedHotWaterSource) {
    return Object.entries(wrappedHotWaterSource).some(([name, value]) => {
      const source = extraJsonRecord(value);
      return name.trim() !== ''
        && typeof source?.type === 'string'
        && FHS_HOT_WATER_SOURCE_TYPES.has(source.type);
    });
  }

  // The model transform also accepts a legacy flat payload for an explicit
  // HotWaterSource System row and wraps it under the element name.
  return subcategory === 'HotWaterSource'
    && typeof extra.type === 'string'
    && FHS_HOT_WATER_SOURCE_TYPES.has(extra.type);
}

function systemElementProvidesHeatSourceWet(element: Element): boolean {
  if (element.isPlaceholder || element.type !== 'System') return false;
  if ((element as { subcategory?: string }).subcategory === 'HeatSourceWet') return true;
  const extra = extraJsonRecord((element as { extra_json?: unknown }).extra_json);
  const heatSourceWet = extra?.HeatSourceWet;
  return !!(heatSourceWet && typeof heatSourceWet === 'object' && !Array.isArray(heatSourceWet));
}

export function systemElementProvidesSpaceHeatSystem(element: Element): boolean {
  if (element.isPlaceholder || element.type !== 'System') return false;
  if ((element as { subcategory?: string }).subcategory !== 'SpaceHeatSystem') return false;
  const extra = extraJsonRecord((element as { extra_json?: unknown }).extra_json);
  const spaceHeatSystem = extra?.SpaceHeatSystem;
  if (!spaceHeatSystem || typeof spaceHeatSystem !== 'object' || Array.isArray(spaceHeatSystem)) {
    return false;
  }
  return Object.entries(spaceHeatSystem as Record<string, unknown>).some(([name, value]) =>
    name.trim() !== '' && !!value && typeof value === 'object' && !Array.isArray(value)
  );
}

/**
 * Optional Part F context. When all fields are provided AND `buildingRegulationsChecks` is
 * true, Part F sufficiency findings (insufficient background vent area / count, MV flow gaps,
 * MVHR-without-vents conflicts, etc.) are appended as MissingElement rows with batched
 * placement plans. When omitted, the existing presence-only checks behave as before.
 */
export interface PartFDetectionContext {
  spaceLabels: SpaceLabel[];
  totalFloorAreaM2: number;
  bedrooms?: number;
  habitableRooms?: number;
  wetRooms?: number;
  /** Wet rooms the space labels give; 0 adds how to make rooms to the per-wet-room findings. */
  labelledWetRooms?: number;
  bathrooms?: number;
  utilityRooms?: number;
  sanitaryAccommodations?: number;
  storeys?: number;
  isKitchenVentExternal?: boolean;
}

/** Which rows to emit; see `targetValidationFlags`. The two optional switches default to the FHS one. */
export interface MissingElementChecks {
  /** The FHS wrapper's input rules: the "FHS:" rows. */
  complianceValidationEnabled: boolean;
  /** Part F rows, and the Part O cooling row when `partOActiveCoolingRequired`. */
  buildingRegulationsChecks?: boolean;
  /** Rows any target needs, such as a heat source for wet emitters. */
  modelValidityChecks?: boolean;
  partOActiveCoolingRequired?: boolean;
  /** Appliances the target's schema requires by name, each with its energy supply (HEM:EPC's oven and hob). */
  requiredApplianceKeys?: readonly string[];
  /**
   * Root systems the target's schema requires that the converter takes only when authored (it drops
   * the template's: `requires_authored_heating_systems`): `HotWaterSource`, `SpaceHeatSystem`. Each
   * missing one is a To add row. With no hot water source the converter writes null and the run stops;
   * with no space heating it writes an empty section, which the run takes and heats nothing, so that row blocks too.
   * The FHS rules ask for the hot water source themselves.
   */
  requiredRootSystems?: readonly string[];
  /** The target's schema requires a hot water tap (`HotWaterDemand.Other`: FHS and HEM:EPC); it then needs a shower or a bath too. */
  requiresHotWaterTap?: boolean;
  /** The target's calculation, as messages name it (`TargetRules.targetLabel`). */
  targetLabel?: string;
  /** The target's schema requires each zone's lighting and the target takes it (HEM:EPC new build; the FHS rules ask themselves). */
  requiresZoneLighting?: boolean;
  /**
   * The converter names a hot water or space heating link to a heat source while the model has
   * none (`isNoHeatSourceLinkError`): the "Heat source" To add row carries that error.
   */
  linkNeedsHeatSource?: boolean;
  /**
   * The conversion's notice that a house has no roof drawn over it (`W_NO_ROOF`, builder.rs `note_house_without_roof`):
   * each is a To add row that starts the Roof tool, and does not stop the run.
   */
  roofAsks?: readonly { message: string }[];
}

/** A tap (HEM's `HotWaterDemand.Other`): a Hot Water Outlets row of kind OtherWaterUseDetails. */
const hasOtherHotWaterTap = (elements: Element[]): boolean => elements.some(
  (el) => !el.isPlaceholder && el.type === 'HotWaterDemand' && (el as { subcategory?: string }).subcategory === 'OtherWaterUseDetails',
);

// Detect missing required elements for zones based on the FHS schema
export const detectMissingElements = (
  zones: Zone[],
  elementsById: Record<string, Element>,
  checks: MissingElementChecks,
  partFContext?: PartFDetectionContext,
  floors: Floor[] = [],
  simplifiedThermalBridgingOffered = true,
): MissingElement[] => {
  const {
    complianceValidationEnabled,
    buildingRegulationsChecks = complianceValidationEnabled,
    modelValidityChecks = complianceValidationEnabled,
  } = checks;
  const partOActiveCoolingRequired = buildingRegulationsChecks && !!checks.partOActiveCoolingRequired;
  if (!complianceValidationEnabled && !buildingRegulationsChecks && !modelValidityChecks) return [];

  const elements = Object.values(elementsById);
  const hasAnyRealElements = elements.some((el) => !el.isPlaceholder);
  const checksModel = modelValidityChecks && hasAnyRealElements;
  const wetEmittersNeedHeatSource = checksModel
    && elements.some((el) => !el.isPlaceholder && el.type === 'WetEmitter')
    && !elements.some(systemElementProvidesHeatSourceWet);
  const hasHotWaterSource = elements.some(systemElementProvidesHotWaterSource);
  // A boiler or heat pump with no heating circuit anywhere: the model runs with no space heating from it.
  const heatSourceHeatsNoSpace = checksModel
    && elements.some(systemElementProvidesHeatSourceWet)
    && !elements.some(systemElementProvidesSpaceHeatSystem);
  // The converter decides which hot water and heating links need a heat source; the row is the
  // presence check that adds one, gone as soon as a heat source is drawn.
  const linkNeedsHeatSource = checksModel && !!checks.linkNeedsHeatSource
    && !elements.some(systemElementProvidesHeatSourceWet);
  // One row for one fault, whichever part asks for the heat source.
  const heatSourceMessage = wetEmittersNeedHeatSource ? 'Add a heat source for the wet emitters.'
    : linkNeedsHeatSource ? 'Add the heat source that a heating or hot water system uses.' : undefined;
  const heatSourceRow = (message: string): MissingElement => ({
    type: 'System',
    requiredBy: complianceValidationEnabled ? 'fhs' : 'schema',
    path: '/HeatSourceWet',
    message,
    pillQualifier: 'Heat source',
    // The converter cannot build wet emitters or a hot water source with no heat source (E044).
    blocksRun: true,
  });

  const dwellingWide: MissingElement[] = [];
  if (complianceValidationEnabled && hasAnyRealElements) {
    if (heatSourceMessage) dwellingWide.push(heatSourceRow(heatSourceMessage));

    const hasMechanicalVentilation = elements.some((el) =>
      !el.isPlaceholder && el.type === 'MechanicalVentilation'
    );
    if (!hasMechanicalVentilation) {
      dwellingWide.push({
        type: 'MechanicalVentilation',
        requiredBy: 'fhs',
        path: '/InfiltrationVentilation/MechanicalVentilation',
        message: 'Add a mechanical ventilation system. HEM:FHS cannot run without one.',
        pillQualifier: 'Mechanical ventilation',
        // The FHS run's Part F check: "Dwelling lacks any mechanical vents" (fhs_part_f_validation.rs).
        blocksRun: true,
      });
    }

    // No appliance row: FHS gives each appliance the input does not name its default (the a9 wrapper; a7 through
    // `map_named_cold_appliances`), so an appliance row changes nothing.

    if (!hasHotWaterSource) {
      dwellingWide.push({
        type: 'System',
        requiredBy: 'fhs',
        path: '/HotWaterSource',
        message: HOT_WATER_SOURCE_MESSAGE,
        pillQualifier: 'Hot water source',
        // The converter drops the template's; the schema requires one (E026, E_FHS_HOT_WATER_SOURCE).
        blocksRun: true,
      });
    }

    // An MVHR with no ductwork at all: the CTA routes it (planAutoDucts) where it can. HEM takes ductwork only
    // for MVHR, so other unit types get no row. The HEM:FHS run's schema check requires an MVHR's ductwork
    // (hem_fhs_upstream fhs_schema_validation.rs:323,356) and gives none of its own, so the row stops the run.
    const effectiveFloors = withEffectiveStoreyHeights(floors, elements);
    for (const unit of elements) {
      if (unit.isPlaceholder || unit.type !== 'MechanicalVentilation' || unit.vent_type !== 'MVHR') continue;
      const hasDuctwork = elements.some((el) =>
        !el.isPlaceholder && el.type === 'MechanicalVentilationDuctwork' && el.parent_element?.trim() === unit.name);
      if (hasDuctwork) continue;
      const drafts = planAutoDucts(unit, elements, partFContext?.spaceLabels ?? [], effectiveFloors);
      dwellingWide.push({
        type: 'MechanicalVentilationDuctwork',
        requiredBy: 'fhs',
        path: `/MechanicalVentilation/${unit.name}/ductwork`,
        message: 'Add the MVHR ductwork.',
        pillQualifier: unit.name,
        elementName: unit.name,
        blocksRun: true,
        ...(drafts.length ? { batchPlan: { drafts, summary: `${drafts.length} ductwork elements` } } : {}),
      });
    }

    // A heat source and cylinder with no primary pipework at all: the CTA routes it
    // (planPrimaryPipework, which is empty once any primary pipe exists). A combi has no cylinder, so no row.
    // HEM:FHS has no default pipework for the assessed dwelling (future_homes_standard_notional.rs
    // edit_primary_pipework fills the notional's only), so the run would count no primary loss: it stops the run.
    // HEM:EPC gives a default pipe (the epc-primary-pipe method note), and these FHS rules do not apply there.
    const pipeRuns = planPrimaryPipeworkByPair(elements, effectiveFloors).filter((run) => run.drafts.length > 0);
    const pipeDrafts = pipeRuns.flatMap((run) => run.drafts);
    if (pipeRuns.length > 0) {
      const cylinder = pipeRuns[0]!.pair.cylinder;
      dwellingWide.push({
        type: 'WaterPipework',
        requiredBy: 'fhs',
        path: '/HotWaterSource/primary_pipework',
        message: 'Add the primary pipework.',
        pillQualifier: 'Primary',
        elementName: cylinder.name,
        blocksRun: true,
        batchPlan: { drafts: pipeDrafts, summary: `${pipeDrafts.length} pipework elements` },
      });
    }
  } else {
    // A target without the FHS rules still needs a consistent model.
    if (heatSourceMessage) dwellingWide.push(heatSourceRow(heatSourceMessage));
    if (checksModel && checks.requiredRootSystems?.includes('HotWaterSource') && !hasHotWaterSource) {
      dwellingWide.push({
        type: 'System',
        requiredBy: 'schema',
        path: '/HotWaterSource',
        message: HOT_WATER_SOURCE_MESSAGE,
        pillQualifier: 'Hot water source',
        blocksRun: true,
      });
    }
  }
  // Every target's schema requires HotWaterDemand.Other with at least one entry: a Hot Water Outlets
  // row of kind OtherWaterUseDetails (CSV "Other"). The FHS rules ask for it before the model has elements.
  if ((complianceValidationEnabled || checksModel) && checks.requiresHotWaterTap && !hasOtherHotWaterTap(elements)) {
    dwellingWide.push({
      type: 'HotWaterDemand',
      requiredBy: 'schema',
      path: '/HotWaterDemand/Other',
      message: 'Add a hot water tap.',
      pillQualifier: 'Other outlet',
      blocksRun: true,
    });
  }
  // With no shower and no bath, the FHS and HEM:EPC wrappers send bath-sized draw-offs to an outlet named
  // "other" that they add only when the model has no tap, which the schema requires (DESNZ question E141):
  // the run stops. E_FHS_NO_SHOWER_OR_BATH (targetPreparation.ts `withShowerOrBathErrors`) refuses it.
  // A bath-only dwelling runs on every storey count: the notional's WWHRS goes on each shower, and on none.
  if (hasAnyRealElements && (complianceValidationEnabled || (checksModel && checks.requiresHotWaterTap))
    && !elements.some((el) => !el.isPlaceholder && el.type === 'HotWaterDemand'
      && SHOWER_OR_BATH_SUBCATEGORIES.has((el as { subcategory?: string }).subcategory ?? ''))) {
    dwellingWide.push({
      type: 'HotWaterDemand',
      requiredBy: 'schema',
      path: '/HotWaterDemand/ShowerOrBath',
      message: `Add a shower or a bath, because ${checks.targetLabel ?? 'HEM:FHS'} cannot run without one.`,
      pillQualifier: 'Shower or bath',
      blocksRun: true,
    });
  }
  for (const ask of checksModel ? checks.roofAsks ?? [] : []) {
    dwellingWide.push({
      type: 'BuildingElementOpaque',
      requiredBy: 'schema',
      // The row's own key: the notice's path (/Zone) would take in every zone's run blocker (`blockerIsToAddRow`).
      path: '/Roof',
      message: ask.message,
      pillQualifier: 'Roof',
      drawTool: 'roof',
    });
  }
  if (checksModel) {
    for (const key of checks.requiredApplianceKeys ?? []) {
      if (elements.some((el) => !el.isPlaceholder && el.type === 'Appliance' && el.appliancekey === key)) continue;
      dwellingWide.push({
        type: 'Appliance',
        requiredBy: 'schema',
        path: `/Appliances/${key}`,
        // The key is HEM's ('Hobs'); the appliance is one hob.
        message: `Add the ${key === 'Hobs' ? 'hob' : key.toLowerCase()} and choose its energy supply.`,
        pillQualifier: key,
      });
    }
  }

  const perZone: MissingElement[] = [];
  zones.forEach(zone => {
    const zoneElements = elements.filter(el => el.zoneId === zone.id && !el.isPlaceholder);
    // The zone's place in the model, escaped as the converter's and the engine's paths are (RFC 6901): "Ground/First" is one zone.
    const zonePath = `/Zone/${encodePointerToken(zone.name)}`;

    // Skip zones with no elements yet to avoid noisy validation on empty zones
    if (zoneElements.length === 0) return;

    const hasLighting = zoneElements.some(el => el.type === 'Lighting');
    if ((complianceValidationEnabled || checks.requiresZoneLighting) && !hasLighting) {
      perZone.push({
        type: 'Lighting',
        zoneId: zone.id,
        requiredBy: complianceValidationEnabled ? 'fhs' : 'schema',
        path: `${zonePath}/Lighting`,
        message: 'Add at least one light to this zone.',
        pillQualifier: 'Lighting',
        // FHS: "At least one zone does not have lighting bulbs defined" (future_homes_standard.rs);
        // HEM:EPC: the schema's required Zone.Lighting.
        blocksRun: true,
      });
    }

    const hasBuildingElement = zoneElements.some(el =>
      (BUILDING_ELEMENT_TYPES as string[]).includes(el.type)
    );
    if (complianceValidationEnabled && !hasBuildingElement) {
      perZone.push({
        type: 'BuildingElementOpaque',
        zoneId: zone.id,
        requiredBy: 'fhs',
        path: `${zonePath}/BuildingElement`,
        message: 'Draw a wall, floor or roof in this zone.',
        pillQualifier: 'Fabric',
        // With no building element the zone's mean radiant temperature divides by a zero element
        // area (hem_engine zone.rs temp_operative_by_temp_vector).
        blocksRun: true,
      });
    }

    const hasThermalBridging = zoneHasThermalBridging(zone, elementsById);
    if (complianceValidationEnabled && !hasThermalBridging) {
      perZone.push({
        type: 'ThermalBridgeLinear',
        zoneId: zone.id,
        requiredBy: 'fhs',
        path: `${zonePath}/ThermalBridging`,
        message: simplifiedThermalBridgingOffered ? 'Add the thermal bridges, or choose simplified ψ.' : 'Add the thermal bridges.',
        pillQualifier: 'Thermal bridging',
        fieldKey: 'simplifiedThermalBridging',
      });
    }

    const hasSpaceHeatingSystem = zoneElements.some(systemElementProvidesSpaceHeatSystem);
    // The schema's required root SpaceHeatSystem: the converter writes an empty one, which the run takes and heats nothing.
    const spaceHeatingRequired = checksModel && !!checks.requiredRootSystems?.includes('SpaceHeatSystem')
      && !elements.some(systemElementProvidesSpaceHeatSystem);
    if ((complianceValidationEnabled || heatSourceHeatsNoSpace || spaceHeatingRequired) && !hasSpaceHeatingSystem) {
      perZone.push({
        type: 'System',
        zoneId: zone.id,
        requiredBy: complianceValidationEnabled ? 'fhs' : 'schema',
        path: `${zonePath}/SpaceHeatSystem`,
        message: heatSourceHeatsNoSpace ? `The heat source heats no room. ${NO_SPACE_HEATING}` : NO_SPACE_HEATING,
        pillQualifier: 'Space heating',
        // No target's method has a default for a home with no heating (HEM:FHS skips the zone's heating,
        // future_homes_standard.rs; the HEM:EPC wrapper and Orchestrator add none): the run would heat nothing.
        // Per zone: the converter links a zone only to the systems in it (builder.rs
        // reconcile_space_heat_refs_for_zone), so a second zone with no system of its own runs unheated.
        blocksRun: true,
      });
    }

    if (partOActiveCoolingRequired) {
      const hasSpaceCoolingSystem = zoneElements.some((el) =>
        el.type === 'System' && el.subcategory === 'SpaceCoolSystem'
      );
      if (!hasSpaceCoolingSystem) {
        perZone.push({
          type: 'System',
          zoneId: zone.id,
          requiredBy: 'fhs',
          path: `${zonePath}/SpaceCoolSystem`,
          message: 'Add a space cooling system.',
          pillQualifier: 'Space cooling',
          // Part O active cooling: the FHS schema then requires the zone's SpaceCoolSystem (E026).
          blocksRun: true,
        });
      }
    }
  });

  // Part F sufficiency findings (insufficient background vent area, MV flow gaps, etc.).
  // Only emitted when the caller passes a complete partFContext; otherwise we stay in
  // presence-only mode for backwards compatibility.
  const partFRows: MissingElement[] = [];
  if (buildingRegulationsChecks && hasAnyRealElements && partFContext) {
    const partFInput = partFInputFromContext(partFContext, elements);
    if (partFInput) {
      const findings = mergeBackgroundFindings(evaluatePartF(partFInput));
      for (const finding of findings) {
        const row = missingElementForPartFFinding(finding, partFInput, elements, partFContext.spaceLabels);
        if (row) partFRows.push(row);
      }
    }
  }

  // Dwelling-wide first so UI lists (and scroll regions) show dwelling checks before per-zone rows.
  return [...dwellingWide, ...perZone, ...partFRows];
};

/**
 * Background vent area + count for the same pathway both fix-by the same batched CTA
 * (planBackgroundVents always closes count AND area together). Two pills with identical
 * onClick is noise — collapse to one whose label combines both gaps.
 *
 * Findings remain individually emitted by evaluatePartF (parity with upstream's separate
 * area/count assertions); this merge happens at the UI-presentation boundary.
 */
function mergeBackgroundFindings(findings: PartFFinding[]): PartFFinding[] {
  const out: PartFFinding[] = [];
  const seenPathways = new Set<PartFFinding['pathway']>();
  for (const f of findings) {
    const isAreaRule =
      f.rule === 'background_area_continuous' || f.rule === 'background_area_intermittent';
    const isCountRule =
      f.rule === 'background_count_continuous' || f.rule === 'background_count_intermittent';
    if (!isAreaRule && !isCountRule) {
      out.push(f);
      continue;
    }
    if (seenPathways.has(f.pathway)) continue; // already merged for this pathway
    seenPathways.add(f.pathway);

    const partner = findings.find(
      (g) =>
        g !== f &&
        g.pathway === f.pathway &&
        ((isAreaRule && (g.rule === 'background_count_continuous' || g.rule === 'background_count_intermittent')) ||
          (isCountRule && (g.rule === 'background_area_continuous' || g.rule === 'background_area_intermittent'))),
    );
    if (!partner) {
      out.push(f);
      continue;
    }
    const area = isAreaRule ? f : partner;
    const count = isCountRule ? f : partner;
    out.push({
      // The merged finding uses the area rule as the primary key (so the placement plan
      // sizes for area), but the label and message reflect both gaps.
      ...area,
      shortLabel: `${count.supplied} / ${count.required} air vents · ${area.supplied} / ${area.required} cm²`,
      fullMessage:
        `Part F (${area.pathway} pathway): need ${count.required} air vents totalling ` +
        `${area.required} cm² of free area. Current: ${count.supplied} air vent${count.supplied === 1 ? '' : 's'}, ` +
        `${area.supplied} cm² total. Add air vents to reach ${area.required} cm² of free area.`,
    });
  }
  return out;
}

/**
 * Maps a Part F finding to a MissingElement pill, or returns null when "add a new element" is
 * the wrong action. Per-element ValidationIssues already cover the remaining rules:
 *
 *   - background_*           → Vents pill with a batched placement plan (add N vents)
 *   - imev_count             → MechanicalVentilation pill (add one more iMEV)
 *   - decentralised_cmev_count → MechanicalVentilation pill (add one more decentralised cMEV)
 *   - whole_dwelling_*       → null. Rule only fires when MVs exist; user resizes via the
 *                              per-element issue. Adding a second MV doesn't fix an undersized one.
 *   - large_imev             → null. Sizing fix on existing iMEV, not a new element.
 *   - mvhr_no_background_vents → null. Deletion fix on existing vents.
 */
function missingElementForPartFFinding(
  finding: PartFFinding,
  partFInput: PartFInput,
  elements: Element[],
  spaceLabels: SpaceLabel[],
): MissingElement | null {
  if (finding.rule.startsWith('background_')) {
    const batchPlan = planBackgroundVents(finding, partFInput, { elements, spaceLabels });
    return {
      type: 'Vents',
      requiredBy: 'fhs',
      path: `/InfiltrationVentilation/${finding.rule}`,
      message: finding.fullMessage,
      pillQualifier: finding.shortLabel,
      batchPlan: batchPlan || undefined,
      // The FHS run's Part F check fails a shortfall (fhs_part_f_validation.rs).
      blocksRun: true,
    };
  }

  if (finding.rule === 'imev_count' || finding.rule === 'decentralised_cmev_count') {
    return {
      type: 'MechanicalVentilation',
      requiredBy: 'fhs',
      path: `/InfiltrationVentilation/${finding.rule}`,
      message: finding.fullMessage,
      pillQualifier: finding.shortLabel,
      blocksRun: true,
    };
  }

  // whole_dwelling_*, large_imev, mvhr_no_background_vents → per-element only.
  return null;
}
