// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { DEFAULT_COORDS_KEY, defaultCoordsMarker } from '../../lib/overrideProvenance';
import { excludedElementTypes, type UnsupportedChoice } from '../../lib/unsupportedChoices';
import type { StackFloor } from '../../lib/elementCanvasFloor';
import { csvMigrationIssues, csvUValueMeaningMessage } from '../io/csvSemanticMigration';
import { nonNumericCellIssues } from './validateZone';
import { fieldUnitForAdornment, resolveFieldPresentation } from '../../lib/fieldPresentation';
import { coordsCellMessage, isElementCsvColumn, readCoordsCell, ROW_ONLY_ELEMENT_TYPES } from '../io/geometryCsvLayouts';
import { resolveBuildingElementPitch } from '../derivePitchFromGeometry';
import { ecaasOnlyProductLabels, ecaasOnlyProductMessage } from './ecaasOnlyProducts';
import { getElementShape } from '../../lib/shapeUtils';
import { calculatePolygonArea } from '../../lib/polygonSync';
import {
  CONTEXT_SHADING_DEFAULT_CENTRE,
  CONTEXT_SHADING_RESERVED_NAME,
  deriveContextShading,
  generatedNeighbourDerivation,
  resolveContextShadingCentre,
} from '../../lib/contextShadingGeometry';
import { isContextGeneratedElement } from '../../lib/developmentContextShading';
import { elementSchemaTakesField, missingFieldKindFor, simplifiedThermalBridgingOffered } from '../../lib/schemaCache';
import { bayFloorConstruction, bayFloorGround, isConservatoryGlazing, windowSections } from '../../lib/hemieBundles';
import { HEM_UNHEATED_PITCHED_ROOF_MAX_PITCH_DEG } from '../../lib/elementArea';
import {
  targetRules,
  targetSchemaMode,
  type ArealHeatCapacityScale,
  type GeometrySchemaPort,
} from '../../../../geometry-editor-host/src/schemaPort';
import { hasDefaultValue, type DefaultsLookup } from '../../lib/defaultsCache';
import { fabricPresetForTarget, followedElement, hasFabricPresetRules, type FabricPreset } from '../../lib/fabricPreset';
import {
  classifyWindowOpenings,
  windowOpeningRepairMessages,
  allowedWindowShadingTypes,
  windowPartsArePhysical,
  type WindowOpeningField,
  type WindowOpeningRow,
  type WindowOpeningSource,
} from '../../lib/windowOpenings';
import { classifyOpaqueFabricVariantFromElement } from '../../lib/opaqueFabricVariant';
import type {
  Element,
  Zone,
  BuildingElementOpaque,
  BuildingElementTransparent,
  BuildingElementGround,
  BuildingElementAdjacentConditionedSpace,
  BuildingElementAdjacentUnconditionedSpace_Simple,
  BuildingElementPartyWall,
  ThermalBridgeLinear,
  ThermalBridgePoint,
  WindowShading,
  Lighting,
  MechanicalVentilationDuctwork,
  MechanicalVentilationTerminal,
  WetEmitter,
  WaterPipework,
  Appliance,
  HotWaterDemand,
  ContextShading,
  Vents,
  MechanicalVentilation,
  CombustionAppliances,
  OnSiteGeneration,
  ElectricBattery,
  System,
} from '../types';
import { withHostFindings, type HostValidationFindings, type MissingElement, type ValidationResult, type ValidationIssue, type ValidationSource } from './types';
import { validateZone } from './validateZone';
import {
  detectMissingElements,
  systemElementProvidesSpaceHeatSystem,
  type PartFDetectionContext,
} from './detectMissingElements';
import { partFInputFromContext, type PartFFinding } from './partF/rules';
import type { Floor, SpaceLabel } from '../types';
import { validateSpaceLabels } from './validateSpaceLabels';
import {
  calculateDerivedBaseHeight,
  getCumulativeBaseHeightsByFloorId,
  getEffectiveStoreyHeight,
  isVerticalLineWall,
  windowRise,
} from '../../lib/zoneDerivation';
import { fhsFloorCodeForCanvasFloor } from '../../lib/storeySemantics';
import { deriveFromHostRoof, findOverlappedRoofId, isOpeningWithinWallLine, isPanelFullyOnRoof } from '../../lib/pvHostDerivation';
import {
  getAreaBasedElementExportGeometry,
  getElementEffectiveArea,
  getOpeningAboveStoreyCeiling,
  getWallAboveStoreyCeiling,
  type WallAboveStoreyCeiling,
  getElementGrossArea,
} from '../../lib/elementArea';
import { lineFaceEdgesAtPoint, readProfiledLineFace, wallFaceBreakpoints, wallFaceProblem } from '../../lib/profileLineFace';
import { deriveWallEdgeFromRoofs, isRoofSnapshotStale } from '../../lib/wallEdgeFromRoofs';
import {
  deriveRoofCutout,
  effectiveFloorsOf,
  elementsOf,
  isFootprintWall,
  modelMayHaveRoofCutouts,
  roofsWallsStandOn as roofsForCutouts,
  roofFootprintIssueMessage,
} from '../../lib/roofCutouts';
import { inferPsiSourceFromValue } from '../../lib/simplifiedFabricMap';
import { type CylinderSizing, type HeatingSizing, type HeatSourceSizing, type SystemSizing } from '../../lib/heatingSizing';
import { fmtFlow, subjectOf } from '../../lib/heatingSizingView';
import { getEffectiveLinearPsiFromWorkspaceSparseMap } from '../../lib/junctionPsiDefaultsCsv';
import { getPApportionedLinearPsiForEditor } from '../thermalBridge/linearTbPsi';
import { AREAL_HEAT_CAPACITY_CLASSES, arealHeatCapacityWrite, computeOpaqueUAndTotals, matchesArealHeatCapacityClass, uValueAboveSurfaceResistancesMessage } from '../../lib/assemblyCalculator';
import { effectiveFabricDisplayValues } from '../../lib/multiSelectAssemblyApply';
import { withStatedIsHeatNetwork } from '../../lib/systemSchemaFlatten';
import { layerWrittenFields, parseVulcanAssemblyV1FromExtraJson, TYPED_AREAL_HEAT_CAPACITY_KEY } from '../../lib/assemblyAppliedUi';
import { roundToTwoDecimals, isVerticalPitch } from '../constants';
import { thermalBridgeLinearHasPositiveRun } from '../../lib/thermalBridgeLinearGeometry';
import { elementBaseElevationMForTb } from '../../lib/geometry3dMapper';
import { findSuspendedGroundSurfaceForLineElement } from '../../lib/suspendedFloorGeometry';
import { findLinkedBasementGroundForLineElement, isBasementGroundElement } from '../../lib/basementGeometry';
import { GROUND_FLOOR_TYPE_LABELS } from '../../lib/groundFloor';
import { isExternalLineWall } from '../thermalBridge/proposeExternalCorners';
import type { LinearThermalBridgeIssue } from '../thermalBridge/findLinearThermalBridgeIssues';
import { findLinearThermalBridgeIssues } from '../thermalBridge/findLinearThermalBridgeIssues';
import { getWallSupportedSnappedVertices } from '../../lib/snapUtils';
import {
  collectGlobalSettingsWarnings,
  resolveEffectiveVentilationZoneBaseHeight,
  type GlobalSettingsShape,
} from '../../lib/globalSettingsValidation';
import { ventilationZoneBaseFrame, type VentilationZoneBaseFrame } from '../../lib/effectiveDwellingDetails';
import { canMechanicalVentilationInheritHostPlacement } from '../../lib/mechanicalVentilationBranches';
import {
  readAuthoredUnheatedPitchedRoofCeilingElevationM,
  UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY,
} from '../../lib/unheatedPitchedRoofCeiling';
import {
  deriveSlopedElementDimensions,
  hasSelfIntersectingPolygonEdges,
  slopedDimensionDiffers,
} from '../../lib/slopedElementDimensions';
import {
  getFloorControlParentElement,
  getParentControlledFloorZ,
  preservesCoordinateZForParentControlledFloor,
} from '../../lib/parentControlledFloor';
import { getElementCanvasFloorZValue, networkPoint3 } from '../../lib/elementCanvasFloor';
import {
  collectMvhrDuctTopologyWarnings,
  deriveMechanicalVentilationTerminalPosition,
  isMvhrTerminalHost,
  primaryPipeRunGap,
  terminalConnectsToDuctEndpoint,
} from '../../lib/mvhrDuctwork';
import { hostFacing, isFanHost, takesHostFacing } from '../../lib/parentOrientation';
import { isPointInPolygon2D } from '../../lib/pointInPolygon';
import { MVHR_DUCT_ROLES, isMvhrDuctRole, isMvhrTerminalRole } from '../../lib/mvhrRoles';
import { getHemieBundle, hemieBundleHostProblem, hemieBundleMissing } from '../../lib/hemieBundles';
import { hemieConstructionType, hemieHeatCapacityBands, statedBuildType } from '../../lib/hemieFabric';
import { enterFieldMessage, resolveFieldLabelContent } from '../../lib/schemaDescriptionOverrides';
import { numberProblem, type Range } from '../../lib/rangeMessage';
import { adjacentUnconditionedZone, takesUnconditionedZones, unconditionedZoneIssues, unconditionedZoneNames, ZONE_UNCONDITIONED } from '../../lib/unconditionedZones';

const BATTERY_CAPACITY_KWH: Range = { min: 0, minExclusive: true, max: 50, unit: 'kWh' };
const FRACTION: Range = { min: 0, max: 1 };
const ORIENTATION_DEGREES: Range = { min: 0, max: 360, unit: '°' };
const PITCH_DEGREES: Range = { min: 0, max: 180, unit: '°' };

// ---------------- Module-level pure helpers ----------------
// Hoisted from inside `validateElementCore` because they have no closure state. Available to
// per-type validators that move into separate files in subsequent refactors.


export const geoIssue = (message: string, fieldKey?: string): ValidationIssue =>
  ({ message, source: 'geometry', fieldKey });
export const schemaIssue = (message: string, fieldKey?: string): ValidationIssue =>
  ({ message, source: 'schema', fieldKey });
export const fhsIssue = (message: string, fieldKey?: string): ValidationIssue =>
  ({ message, source: 'fhs', fieldKey });

/** Stable validation metadata shared by canonical validation and the floor-picker projection. */
export const FLOOR_STACK_WARNING_FIELD_KEY = 'floor_stack';
export const FLOOR_STACK_WARNING_MESSAGE = 'Floor geometry may overlap or separate.';

/**
 * The most peak power (kWp) a m² of panels can give. Peak power is rated at 1000 W/m² (IEC 61215
 * standard test conditions), so it is the module's efficiency in kW/m². The best modules on sale give
 * 25% (TaiyangNews TOP SOLAR MODULES, October 2026: Aiko and LONGi back-contact modules). 0.26 leaves
 * room for a width and height measured to the cm.
 */
const PV_MOST_KWP_PER_M2 = 0.26;

const FLOOR_STACK_TOLERANCE_M = 0.05;

type FloorStackInterval = {
  elementId: string;
  bottomM: number;
  topM: number;
};

/** A bay, conservatory or dormer part: its heights follow its bundle, not the storey it is drawn on. */
const isBundlePart = (element: Element): boolean =>
  getHemieBundle(element) !== null || (element.extra_json as Record<string, unknown> | undefined)?.dormer_bundle !== undefined;

export function getFloorStackWarningElementIds(elements: Element[], floors: Floor[]): Set<string> {
  if (floors.length === 0) return new Set();

  const baseHeightsByFloorId = getCumulativeBaseHeightsByFloorId(floors, elements);
  const floorByZ = new Map(floors.map((floor) => [floor.zIndex, floor]));
  const byFloorZ = new Map<number, FloorStackInterval[]>();
  const affectedElementIds = new Set<string>();
  const elementsById = Object.fromEntries(elements.map((element) => [element.id, element]));

  for (const element of elements) {
    if (!isVerticalLineWall(element) || isBundlePart(element)) continue;
    const firstPoint = element.coordinates[0];
    const height = (element as { height?: unknown }).height;
    if (
      !firstPoint ||
      typeof firstPoint.z !== 'number' ||
      !Number.isFinite(firstPoint.z) ||
      typeof height !== 'number' ||
      !Number.isFinite(height) ||
      height <= 0
    ) {
      continue;
    }

    const floorZ = Math.floor(firstPoint.z);
    const floor = floorByZ.get(floorZ);
    if (!floor) continue;
    const slabM = baseHeightsByFloorId.get(floor.id) ?? null;
    const authoredBase = (element as { base_height?: unknown; _base_height?: unknown });
    const authoredBaseM = typeof authoredBase.base_height === 'number' && Number.isFinite(authoredBase.base_height)
      ? authoredBase.base_height
      : typeof authoredBase._base_height === 'number' && Number.isFinite(authoredBase._base_height)
        ? authoredBase._base_height
        : null;

    // A floor-height override is valid by itself. The warning belongs to the element only when
    // its authored bottom is actually separated from or below the slab that the floor stack
    // resolves to. An unresolved slab is deliberately not replaced with a guessed elevation.
    if (
      authoredBaseM !== null &&
      slabM !== null &&
      Math.abs(authoredBaseM - slabM) > FLOOR_STACK_TOLERANCE_M
    ) {
      affectedElementIds.add(element.id);
    }

    const bottomM = authoredBaseM ?? slabM;
    if (bottomM === null) continue;

    // A wall that runs past the slab above has its own warning (wallIntoStoreyAboveMessage) and
    // counts only up to that slab, so it does not put every wall of both storeys in doubt.
    const intoStoreyAbove = getWallAboveStoreyCeiling(element, elementsById, floors);
    const intervals = byFloorZ.get(floorZ) ?? [];
    intervals.push({
      elementId: element.id,
      bottomM,
      topM: bottomM + (intoStoreyAbove ? intoStoreyAbove.ceilingAboveFootM : height),
    });
    byFloorZ.set(floorZ, intervals);
  }

  for (const floor of floors) {
    const lower = byFloorZ.get(floor.zIndex);
    const upper = byFloorZ.get(floor.zIndex + 1);
    if (!lower || !upper || lower.length === 0 || upper.length === 0) continue;

    // Storey height is defined by the tallest qualifying vertical wall. Compare that lower
    // envelope with the first upper wall envelope so a real gap or overlap is surfaced, while
    // a height override with no adjacent geometry remains valid.
    const lowerTopM = Math.max(...lower.map((interval) => interval.topM));
    const upperBottomM = Math.min(...upper.map((interval) => interval.bottomM));
    if (Math.abs(lowerTopM - upperBottomM) <= FLOOR_STACK_TOLERANCE_M) continue;

    lower.forEach((interval) => affectedElementIds.add(interval.elementId));
    upper.forEach((interval) => affectedElementIds.add(interval.elementId));
  }

  return affectedElementIds;
}

/**
 * The warning on a wall that runs past its storey into a storey with walls of its own
 * (`getWallAboveStoreyCeiling`). The part above the slab is not exported as this wall.
 */
export function wallIntoStoreyAboveMessage(above: WallAboveStoreyCeiling): string {
  return `This wall runs into ${fhsFloorCodeForCanvasFloor(above.storeyAboveZ)}: lower it to the floor of ${fhsFloorCodeForCanvasFloor(above.storeyAboveZ)} or split it. Its ${formatNumberForIssue(above.areaAboveM2)} m² above that floor is not counted.`;
}

function formatNumberForIssue(value: number): string {
  const rounded = roundToTwoDecimals(value);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

/** A zero and a blank field need different wording. */
const windowOpeningFieldIssue = (el: BuildingElementTransparent, field: WindowOpeningField): ValidationIssue =>
  geoIssue(
    `${resolveFieldLabelContent(field)} ${typeof el[field] === 'number' ? 'should not be 0' : 'is required'}`,
    field,
  );

/** Python's math.isclose with the arguments a9 uses (default rel_tol, abs_tol=1e-10). */
const closeEnough = (a: number, b: number): boolean =>
  Math.abs(a - b) <= Math.max(1e-9 * Math.max(Math.abs(a), Math.abs(b)), 1e-10);
const strictlyAbove = (a: number, limit: number): boolean => a > limit && !closeEnough(a, limit);

/**
 * a9 core (`input.py`) and wrapper (`window_validation.py`) checks, made before the run.
 * Heights are ground-relative here, so the sill needs no shift to match the wrapper's zone frame.
 */
function physicalOpeningLimitIssues(
  rows: readonly WindowOpeningRow[],
  geometry: { width: number; height: number; baseHeight: number },
  pitch: number | undefined,
): ValidationIssue[] {
  const { width, height, baseHeight } = geometry;
  if (!(width > 0) || !(height > 0)) return [];
  const issues: ValidationIssue[] = [];
  const several = rows.length > 1;
  const totalOpenArea = rows.reduce((sum, row) => sum + (row.max_window_open_area ?? 0), 0);
  if (strictlyAbove(totalOpenArea, height * width)) {
    issues.push(geoIssue(
      'The open area is greater than the window area (height x width).',
      several ? 'window_part_list' : 'max_window_open_area',
    ));
  }
  // A roof window's height runs up the slope: its head is height x sin(pitch) above its sill (`windowRise`),
  // as the converter's `sill_and_head` reads it.
  const head = baseHeight + height * windowRise(pitch);
  rows.forEach((row, index) => {
    const name = (field: string, single: string) => several ? `Part ${index + 1} ${field}` : single;
    if (row.free_area_height !== undefined && strictlyAbove(row.free_area_height, height)) {
      issues.push(geoIssue(
        `${name('free height', resolveFieldLabelContent('free_area_height'))} (${formatNumberForIssue(row.free_area_height)} m) is greater than the window height (${formatNumberForIssue(height)} m).`,
        several ? 'window_part_list' : 'free_area_height',
      ));
    }
    const mid = row.mid_height;
    if (mid !== undefined && (strictlyAbove(baseHeight, mid) || strictlyAbove(mid, head))) {
      issues.push(geoIssue(
        `${name('mid height', resolveFieldLabelContent('mid_height'))} (${formatNumberForIssue(mid)} m) is outside the window (${formatNumberForIssue(baseHeight)} m to ${formatNumberForIssue(head)} m above ground).`,
        several ? 'window_part_list' : 'mid_height',
      ));
    }
  });
  return issues;
}

/**
 * Follows the converter on a8/a9. On a7, or when no schema can say (`physical` null), the
 * blank and zero column checks stay in force, and divisions with different heights can run.
 */
function validateWindowOpenings(
  el: BuildingElementTransparent,
  physical: boolean | null,
  getGeometry: () => { width: number; height: number; baseHeight: number },
): ValidationIssue[] {
  const openings = classifyWindowOpenings(el as unknown as WindowOpeningSource);
  if (physical !== true) {
    const issues: ValidationIssue[] = [];
    for (const field of ['free_area_height', 'mid_height', 'max_window_open_area'] as const) {
      if (!isPositiveFiniteNumber(el[field])) issues.push(windowOpeningFieldIssue(el, field));
    }
    if (openings.kind === 'rows' && openings.source === 'parts' && physical === false) {
      issues.unshift(geoIssue(
        'This HEM version cannot use window parts with their own free height and open area. Use "Convert to a single opening" in Advanced Fields.',
        'window_part_list',
      ));
    }
    if (openings.kind === 'repair' && openings.reason !== 'conflicting_heights') {
      issues.push(...windowOpeningRepairMessages(openings).map((message) => geoIssue(message, 'window_part_list')));
    }
    return issues;
  }
  switch (openings.kind) {
    case 'closed':
      // The converter writes one zero-area opening for a closed window on these targets.
      return [];
    case 'needs_input':
      return openings.missing.map((field) => windowOpeningFieldIssue(el, field));
    case 'rows':
      return physicalOpeningLimitIssues(openings.rows, getGeometry(), typeof el.pitch === 'number' ? el.pitch : undefined);
    case 'repair':
      return windowOpeningRepairMessages(openings).map((message) => geoIssue(message, 'window_part_list'));
  }
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** An emitter unit count the converter accepts: a whole number of 1 or more. */
const isWholeUnitCount = (value: unknown): boolean => typeof value === 'number' && Number.isInteger(value) && value >= 1;

const FHS_STANDARD_FILL_L = 73;
const FHS_STANDARD_BATH_SIZE_L = 180;
const FHS_TWO_BED_OCCUPANCY = 2.2472;
const FHS_THREE_BED_OCCUPANCY = 2.9796;
const FHS_FOUR_BED_OCCUPANCY = 3.3715;
const FHS_FIVE_PLUS_BED_OCCUPANCY = 3.8997;

function fhsOccupantsForBedrooms(numberOfBedrooms?: number): number | undefined {
  if (typeof numberOfBedrooms !== 'number' || !Number.isFinite(numberOfBedrooms)) return undefined;
  const bedrooms = Math.floor(numberOfBedrooms);
  if (bedrooms === 2) return FHS_TWO_BED_OCCUPANCY;
  if (bedrooms === 3) return FHS_THREE_BED_OCCUPANCY;
  if (bedrooms === 4) return FHS_FOUR_BED_OCCUPANCY;
  if (bedrooms >= 5) return FHS_FIVE_PLUS_BED_OCCUPANCY;
  return undefined;
}

function minimumFhsBathSizeLitres(numberOfBedrooms?: number): number | undefined {
  const occupants = fhsOccupantsForBedrooms(numberOfBedrooms);
  if (!occupants || occupants <= 0) return undefined;
  const nAdults =
    (2.0001 * occupants ** 0.8492 - 1.07451 * occupants) / (1.888074 - 1.07451);
  const nChildren = occupants - nAdults;
  const occupantDisplacementL = (78.6 * nAdults + 33.01 * nChildren) / occupants;
  const threshold = FHS_STANDARD_BATH_SIZE_L * occupantDisplacementL / (occupantDisplacementL + FHS_STANDARD_FILL_L);
  return Math.floor(threshold) + 1;
}

function pushSlopedDimensionOverrideWarnings(
  element: Element,
  warnings: ValidationIssue[],
  globalOrientationOffset?: number,
): void {
  const derived = deriveSlopedElementDimensions(element, globalOrientationOffset);
  if (!derived) return;
  const widthOverride = (element as { _widthUserOverride?: boolean })._widthUserOverride === true;
  const heightOverride = (element as { _heightUserOverride?: boolean })._heightUserOverride === true;
  if (widthOverride && slopedDimensionDiffers((element as { width?: unknown }).width, derived.width)) {
    warnings.push(
      geoIssue(
        `Width differs from canvas-derived sloped width (${formatNumberForIssue(derived.width)} m)`,
        'width',
      ),
    );
  }
  if (heightOverride && slopedDimensionDiffers((element as { height?: unknown }).height, derived.height)) {
    warnings.push(
      geoIssue(
        `Height differs from canvas-derived sloped height (${formatNumberForIssue(derived.height)} m)`,
        'height',
      ),
    );
  }
}

function pushSelfIntersectingSlopedPolygonWarning(
  coordinates: ReadonlyArray<{ x: number; y: number }> | undefined,
  warnings: ValidationIssue[],
  message = 'Sloped polygon self-intersects; width, height and area may be misleading',
): void {
  if (hasSelfIntersectingPolygonEdges(coordinates)) {
    warnings.push(geoIssue(message, 'coordinates'));
  }
}

/**
 * Maps each Part F rule to the element field a user would change to fix it. Without this,
 * clicking the validation row in the element editor doesn't navigate anywhere — it just
 * shows the text.
 *
 *  - whole-dwelling extract rate / large iMEV → resize MV via `design_outdoor_air_flow_rate`
 *    (lives in `extra_json`; the editor opens that path).
 *  - background area shortfall on a single Vents element → resize `area_cm2`.
 *  - MVHR-no-vents conflict → no obvious field (the fix is "delete this vent"); leave
 *    fieldKey unset so the row is informational rather than a broken navigation hint.
 */
export function partFFieldKeyForRule(rule: PartFFinding['rule']): string | undefined {
  switch (rule) {
    case 'whole_dwelling_continuous':
    case 'whole_dwelling_intermittent':
    case 'large_imev':
      return 'design_outdoor_air_flow_rate';
    case 'background_area_continuous':
    case 'background_area_intermittent':
      return 'area_cm2';
    default:
      return undefined;
  }
}

/**
 * The validators' switches from the target's rules. `complianceValidationEnabled` gates the FHS
 * wrapper's input rules (`fhsInputRules`); `modelValidityChecks` gates checks any target needs;
 * `buildingRegulationsChecks` gates Part F and Part O.
 */
export const targetValidationFlags = (
  schemaPort: GeometrySchemaPort,
  modelSettings: Readonly<Record<string, unknown>>,
): { complianceValidationEnabled: boolean; modelValidityChecks: boolean; buildingRegulationsChecks: boolean } => {
  const rules = targetRules(schemaPort, modelSettings);
  return {
    complianceValidationEnabled: rules.fhsInputRules,
    modelValidityChecks: rules.modelValidityChecks,
    buildingRegulationsChecks: rules.buildingRegulationsChecks,
  };
};

export interface ValidationContext {
  sourceCsvVersion?: number;
  csvUpgradeRequested?: boolean;
  /** Host-owned schema capability. Validation never reaches a concrete schema implementation. */
  schemaPort: GeometrySchemaPort;
  elementsById?: Record<string, Element>;
  zones?: Zone[];
  floors?: Floor[];
  globalOrientationOffset?: number;
  /** The FHS wrapper's input rules (see {@link targetValidationFlags}). */
  complianceValidationEnabled?: boolean;
  /** Part F checks; defaults to `complianceValidationEnabled`. */
  buildingRegulationsChecks?: boolean;
  /** Global inputs used to resolve the same ventilation-zone base height written on save. */
  complianceSettings?: GlobalSettingsShape;
  /** The choices the target cannot run, from its last check (`unsupportedChoices.ts`). */
  unsupportedChoices?: readonly UnsupportedChoice[];
  /**
   * Load order of `elementsById`: the save and the converter take the last Systems row's base in
   * this order. Without it the base reads `elementsById` order.
   */
  elementIds?: readonly string[];
  numberOfBedrooms?: number;
  /** Context Shading names the target's conversion does not use (wholly in stated quadrants). */
  unusedContextShading?: readonly string[];
  defaultsLoading?: boolean;
  /** Defaults resolver owned by the current editor document. */
  defaultsLookup?: DefaultsLookup;
  /** The model's presets: an element is checked with the values its preset gives it, as it runs (`followedElement`). */
  fabricPreset?: FabricPreset | null;
  /** When set, ψ matching workspace default (sparse CSV + Table 3.7 fallback) does not trigger table mismatch warning. */
  junctionPsiWorkspaceByType?: Record<string, number> | null;
  /**
   * Precomputed {@link findLinearThermalBridgeIssues} for the current model. Pass from callers that already
   * batch-validates every element (e.g. geometry summary) to avoid O(n²) TB work per element.
   * When omitted, {@link validateElementCore} runs the finder once when evaluating a ThermalBridgeLinear row.
   */
  linearThermalBridgeIssues?: readonly LinearThermalBridgeIssue[];
  /**
   * Precomputed Part F findings for the current dwelling. Per-element issues (Vents, MV) are
   * attached when the element id appears in a finding's `affectedElementIds`.
   */
  partFFindings?: readonly PartFFinding[];
  /** Precomputed floor-stack warnings for model-wide validation callers. */
  floorStackWarningElementIds?: ReadonlySet<string>;
  /** Issues the host adds for a task the user chose to run. */
  hostFindings?: HostValidationFindings | null;
  /** {@link heatingSizingWarnings}. Added after the host findings, so they always stay warnings. */
  heatingSizingWarnings?: ReadonlyMap<string, readonly ValidationIssue[]>;
}

/** A System element's wrapped `{ "<section>": { key: {...} } }` fragment, if it has one. */
function systemFragment(element: Element, section: string): Record<string, unknown> | null {
  const fragment = (element.extra_json as Record<string, unknown> | undefined)?.[section];
  return fragment && typeof fragment === 'object' && !Array.isArray(fragment) ? (fragment as Record<string, unknown>) : null;
}

/**
 * The model keys a System element writes for `section`, as the transform writes them (builder.rs
 * csv_row_entries, merge_wrapped_system_fragment): every key of its extra_json fragment as it is,
 * else its name, trimmed as the CSV parser trims a cell. Names are never case-folded or deduplicated.
 */
function systemModelKeys(element: Element, section: 'HeatSourceWet' | 'SpaceHeatSystem' | 'HotWaterSource'): Set<string> {
  if (element.type !== 'System' || element.subcategory !== section) return new Set();
  const fragment = systemFragment(element, section);
  if (fragment) return new Set(Object.keys(fragment));
  const name = element.name?.trim();
  return new Set(name ? [name] : []);
}

/**
 * The SpaceHeatSystem model keys an element belongs to: its own for a SpaceHeatSystem System, the linked
 * system's for a WetEmitter. The link resolves as builder.rs authored_space_heat_system_aliases_from_systems_csv
 * does: a fragment key to itself; the element's name to its one key, or to itself when one of several keys
 * is the name; a flat element's name to itself; anything else stays the literal link.
 */
function spaceHeatSystemKeyResolver(elements: readonly Element[]): (element: Element) => Set<string> {
  const alias = new Map<string, string>();
  for (const e of elements) {
    if (e.type !== 'System' || e.subcategory !== 'SpaceHeatSystem') continue;
    const name = e.name?.trim() || null;
    const fragment = systemFragment(e, 'SpaceHeatSystem');
    if (!fragment) {
      if (name) alias.set(name, name);
      continue;
    }
    const keys = Object.keys(fragment);
    for (const key of keys) alias.set(key, key);
    if (name && keys.length === 1) alias.set(name, keys[0]);
    else if (name && Object.prototype.hasOwnProperty.call(fragment, name)) alias.set(name, name);
  }
  return (element) => {
    if (element.type !== 'WetEmitter') return systemModelKeys(element, 'SpaceHeatSystem');
    const link = element.space_heat_system?.trim();
    return new Set(link ? [alias.get(link) ?? link] : []);
  };
}

/** The sizing entries of a heat source's System element: one per plant its fragment holds. */
export function heatSourceSizingsFor(sizing: HeatingSizing, element: Element): HeatSourceSizing[] {
  const keys = systemModelKeys(element, 'HeatSourceWet');
  return sizing.heatSources.filter((s) => keys.has(s.name));
}

/**
 * The cylinder sizing of the HotWaterSource System element that writes "hw cylinder": by that key, or as the
 * model's only hot water source, which HEM:EPC renames to it (vulcan-model-transform names_main_hot_water_source).
 */
export function cylinderSizingFor(sizing: HeatingSizing, element: Element, elements: readonly Element[]): CylinderSizing | null {
  const keys = systemModelKeys(element, 'HotWaterSource');
  const only = keys.size === 1 && elements.reduce((n, e) => n + systemModelKeys(e, 'HotWaterSource').size, 0) === 1;
  return keys.has('hw cylinder') || only ? sizing.cylinder : null;
}

/** The sizing entry of a SpaceHeatSystem's System element, or of the system a WetEmitter links. */
export function systemSizingFor(sizing: HeatingSizing, element: Element, elements: readonly Element[]): SystemSizing | null {
  const keys = spaceHeatSystemKeyResolver(elements)(element);
  return sizing.systems.find((s) => keys.has(s.name)) ?? null;
}

/**
 * Heating sizing problems as warnings, keyed by element id: on the heat source's System element,
 * on the SpaceHeatSystem's System element and on each WetEmitter linked to it. Only a result
 * with a verdict of too small or too big speaks; anything unsized or unknown says nothing.
 * A result is kept while the next model computes (stale while revalidating), as it already is
 * while the live target check waits, so the flags do not flicker on each edit.
 */
export function heatingSizingWarnings(
  sizing: { status: string; result?: HeatingSizing },
  elements: readonly Element[],
): Map<string, ValidationIssue[]> {
  const out = new Map<string, ValidationIssue[]>();
  if (!sizing.result || (sizing.status !== 'ready' && sizing.status !== 'computing')) return out;
  const add = (id: string, message: string) => out.set(id, [...(out.get(id) ?? []), { message, source: 'sizing' }]);

  const subject = subjectOf(sizing.result.zoneCount);
  // The flag says the verdict only, for the elements list. The element panel shows its Sizing
  // block (the verdict, numbers, range and basis) instead of this flag.
  for (const s of sizing.result.heatSources) {
    if (s.status !== 'ok' || s.designLossKw === null) continue;
    const kind = s.kind === 'HeatPump' ? 'heat pump' : 'boiler';
    let verdict: string;
    if (s.verdict === 'too-small' && s.maxKw !== null) verdict = `too small for the ${subject} on the design day.`;
    else if (s.verdict === 'too-big' && s.minKw !== null) verdict = `too big for the ${subject}. It switches on and off all year.`;
    else continue;
    for (const e of elements) {
      const keys = systemModelKeys(e, 'HeatSourceWet');
      // An element holding several plants names the one the flag is about, as its panel does.
      if (keys.has(s.name)) add(e.id, `The ${kind}${keys.size > 1 ? ` "${s.name}"` : ''} is ${verdict}`);
    }
  }

  const systemKey = spaceHeatSystemKeyResolver(elements);
  for (const s of sizing.result.systems) {
    if (s.status !== 'ok' || s.verdict !== 'too-small') continue;
    if (s.outputAtDesignKw === null || s.flowTempAtDesignC === null || s.designLossKw === null) continue;
    const message = `The radiators are too small at ${fmtFlow(s.flowTempAtDesignC, false)} flow.`;
    for (const e of elements) if (systemKey(e).has(s.name)) add(e.id, message);
  }
  return out;
}

const NO_SIZING_WARNINGS: ReadonlyMap<string, readonly ValidationIssue[]> = new Map();
const sizingWarningCache = new WeakMap<HeatingSizing, WeakMap<object, Map<string, ValidationIssue[]>>>();

/**
 * {@link heatingSizingWarnings}, built once per (sizing result, element set): the same map comes back
 * for the same result and `elementsById`, whatever the store status, so a computing to ready change
 * that carries the same result, or any number of per-element validations, reuses it.
 */
export function heatingSizingWarningsFor(
  sizing: { status: string; result?: HeatingSizing },
  elementsById: Record<string, Element>,
): ReadonlyMap<string, readonly ValidationIssue[]> {
  if (!sizing.result || (sizing.status !== 'ready' && sizing.status !== 'computing')) return NO_SIZING_WARNINGS;
  let byElements = sizingWarningCache.get(sizing.result);
  if (!byElements) sizingWarningCache.set(sizing.result, (byElements = new WeakMap()));
  let warnings = byElements.get(elementsById);
  if (!warnings) byElements.set(elementsById, (warnings = heatingSizingWarnings(sizing, Object.values(elementsById))));
  return warnings;
}

function jsonSchemaPropertyIsBoolean(
  properties: Record<string, unknown> | undefined,
  field: string,
): boolean {
  const p = properties?.[field] as { type?: string } | undefined;
  return p?.type === 'boolean';
}

/**
 * Required JSON Schema booleans: unchecked controls often omit the key, which is equivalent to false.
 * Without this, `hasField` is false and we spuriously report "required" until the user toggles the checkbox.
 */
function requiredSchemaFieldHasValue(
  field: string,
  hasField: boolean,
  fieldValue: unknown,
  subschema: { properties?: Record<string, unknown> },
): boolean {
  if (jsonSchemaPropertyIsBoolean(subschema.properties, field)) {
    return fieldValue === true || fieldValue === false || !hasField;
  }
  return hasField && fieldValue !== null && fieldValue !== undefined;
}

/**
 * Values the saved row still yields when the element field is unset: what the save derives from the
 * geometry (area, width, height, base height, pitch), and the converter's area (width x height),
 * window mid height (base height + height / 2), vertical pitch for a two-point base line, PV
 * panel size from its polygon and a hosted element's facing from its host.
 */
function derivedFromOwnColumns(
  element: Element,
  field: string,
  globalOrientationOffset: number | undefined,
  elementsById: Record<string, Element> | undefined,
): boolean {
  const row = element as unknown as Record<string, unknown>;
  // A hosted window, door, vent or fan saves its host's orientation and pitch.
  if ((field === 'orientation360' || field === 'pitch') && elementsById && takesHostFacing(element)) {
    return hostFacing(element, elementsById, globalOrientationOffset ?? 0)[field] !== undefined;
  }
  if (field === 'pitch') {
    return resolveBuildingElementPitch(element as Parameters<typeof resolveBuildingElementPitch>[0]) !== undefined
      || (Array.isArray(element.coordinates) && element.coordinates.length === 2);
  }
  if (field === 'area') {
    return getElementGrossArea(element, globalOrientationOffset) > 0
      || (isPositiveFiniteNumber(row.width) && isPositiveFiniteNumber(row.height));
  }
  if (field === 'mid_height' && element.type === 'BuildingElementTransparent') return isPositiveFiniteNumber(row.height);
  // The converter writes these emitter inputs from the row's subcategory, area and unit_number columns.
  if (element.type === 'WetEmitter') {
    if (field === 'wet_emitter_type') return !!row.subcategory;
    if (field === 'emitter_floor_area') return isPositiveFiniteNumber(row.area);
    if (field === 'n_units') return isWholeUnitCount(row.unit_number);
    // A radiator's type gives its n and convective fraction, and its c per metre over the line drawn;
    // its rated output at ΔT50 gives c too (vulcan-model-transform `radiator_types`, `heat_output_dt50`).
    // A radiator with no type is asked once, on its Type, by the converter (E_RADIATOR_TYPE).
    if (row.subcategory === 'radiator' && (field === 'n' || field === 'frac_convective')) return true;
    if (row.subcategory === 'radiator' && (field === 'c_per_m' || field === 'length')) return drawnLine(element);
    if (field === 'c') {
      return isPositiveFiniteNumber(readRecord(row.extra_json).heat_output_dt50) || isPositiveFiniteNumber(row.heat_output_dt50)
        || (row.subcategory === 'radiator' && drawnLine(element));
    }
  }
  // The converter derives PV panel width and height from a polygon (derive_pv_dimensions_from_coords).
  if (element.type === 'OnSiteGeneration' && (field === 'width' || field === 'height')) {
    return Array.isArray(element.coordinates) && element.coordinates.length >= 3;
  }
  if ((element.type === 'BuildingElementOpaque' || element.type === 'BuildingElementTransparent')
    && (field === 'width' || field === 'height' || field === 'base_height')) {
    const { width, height } = getAreaBasedElementExportGeometry(element, globalOrientationOffset);
    if (field !== 'base_height') return (field === 'width' ? width : height) > 0;
    // A window's plan line lies on the floor and does not give its height above it.
    const placed = element.type === 'BuildingElementOpaque' || (element.coordinates?.length ?? 0) >= 3;
    return placed && (width > 0 || height > 0);
  }
  return false;
}

/**
 * A line the user drew, as the converter reads one (`plan_length`, `at_default_coords`): two or more
 * points, a length above 0, and not still the coords the editor gave it when it added the element.
 */
function drawnLine(element: Element): boolean {
  const points = element.coordinates ?? [];
  if (points.length < 2) return false;
  const length = points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point.x - points[i]!.x, point.y - points[i]!.y), 0);
  const marker = readRecord(element.extra_json)[DEFAULT_COORDS_KEY];
  return length > 0 && JSON.stringify(marker) !== JSON.stringify(defaultCoordsMarker(points)[DEFAULT_COORDS_KEY]);
}

const readRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

const MECHANICAL_VENTILATION_TYPICAL_MAX_SFP_IN_USE_FACTOR = 2.5;
// Advisory rather than a compliance limit: the published schemas deliberately leave SFP
// uncapped. Current project presets and FHS reference inputs are <= 2 W/(l/s), so 5 leaves
// substantial headroom while still catching lost-decimal inputs before simulation.
const MECHANICAL_VENTILATION_UNUSUALLY_HIGH_EFFECTIVE_SFP_W_PER_L_S = 5;
// Advisory as for SFP: the schemas leave the flow uncapped. A dwelling's whole-house flow is a few
// hundred m³/h at most, so 1000 catches a lost decimal point (5000 for 500) before the run.
const MECHANICAL_VENTILATION_UNUSUALLY_HIGH_FLOW_M3_H = 1000;

function pushMechanicalVentilationPerformanceValidation(
  element: MechanicalVentilation,
  issues: ValidationIssue[],
  warnings: ValidationIssue[],
): void {
  const elementData = element as unknown as Record<string, unknown>;
  const extraJson = readRecord(element.extra_json);
  const valueFor = (field: string): unknown => elementData[field] ?? extraJson[field];
  const hasField = (field: string): boolean =>
    Object.prototype.hasOwnProperty.call(elementData, field) ||
    Object.prototype.hasOwnProperty.call(extraJson, field);

  const flow = valueFor('design_outdoor_air_flow_rate');
  if (typeof flow === 'number' && Number.isFinite(flow) && flow > MECHANICAL_VENTILATION_UNUSUALLY_HIGH_FLOW_M3_H) {
    warnings.push(
      geoIssue(
        `Design outdoor air flow rate ${formatNumberForIssue(flow)} m³/h is unusually high for a dwelling; check the value and the decimal point`,
        'design_outdoor_air_flow_rate',
      ),
    );
  }

  const sfpInUseFactor = valueFor('SFP_in_use_factor');
  if (
    typeof sfpInUseFactor === 'number' &&
    Number.isFinite(sfpInUseFactor) &&
    sfpInUseFactor > MECHANICAL_VENTILATION_TYPICAL_MAX_SFP_IN_USE_FACTOR
  ) {
    warnings.push(
      geoIssue(
        `SFP in-use factor ${formatNumberForIssue(sfpInUseFactor)} is above the typical range of 1–2.5; check the decimal point`,
        'SFP_in_use_factor',
      ),
    );
  }

  const measuredFanPower = valueFor('measured_fan_power');
  const measuredAirFlowRate = valueFor('measured_air_flow_rate');
  if (hasField('measured_fan_power') && !isPositiveFiniteNumber(measuredFanPower)) {
    issues.push(geoIssue('Measured fan power must be greater than 0 W', 'measured_fan_power'));
  }
  if (hasField('measured_air_flow_rate') && !isPositiveFiniteNumber(measuredAirFlowRate)) {
    issues.push(geoIssue('Measured air flow rate must be greater than 0 l/s', 'measured_air_flow_rate'));
  }

  const factor = sfpInUseFactor === undefined
    ? 1
    : isPositiveFiniteNumber(sfpInUseFactor)
      ? sfpInUseFactor
      : undefined;
  if (factor === undefined) return;

  const enteredSfp = valueFor('SFP');
  let effectiveSfp: number | undefined;
  let effectiveSfpFieldKey: string | undefined;
  if (isPositiveFiniteNumber(enteredSfp)) {
    effectiveSfp = enteredSfp * factor;
    effectiveSfpFieldKey = 'SFP';
  } else if (
    isPositiveFiniteNumber(measuredFanPower) &&
    isPositiveFiniteNumber(measuredAirFlowRate)
  ) {
    effectiveSfp = measuredFanPower / measuredAirFlowRate * factor;
    effectiveSfpFieldKey = 'measured_fan_power';
  }

  if (
    effectiveSfp !== undefined &&
    effectiveSfp > MECHANICAL_VENTILATION_UNUSUALLY_HIGH_EFFECTIVE_SFP_W_PER_L_S
  ) {
    warnings.push(
      geoIssue(
        `Effective SFP is ${formatNumberForIssue(effectiveSfp)} W/(l/s) after the in-use factor, which is unusually high; check the fan inputs and decimal points`,
        effectiveSfpFieldKey,
      ),
    );
  }
}

type ValidateDebugState = {
  enabled?: boolean;
  logEvery?: number;
  calls?: number;
  ms?: number;
};

type ValidateDebugGlobal = typeof globalThis & {
  __VULCAN_VALIDATE_DEBUG__?: ValidateDebugState;
};

const heatSourceWetReferenceMap = (elements: Element[]): Map<string, Record<string, unknown>> => {
  const map = new Map<string, Record<string, unknown>>();
  for (const candidate of elements) {
    if (candidate.type !== 'System' || (candidate as System).subcategory !== 'HeatSourceWet') continue;
    const extra = readRecord(candidate.extra_json);
    const wrapped = readRecord(extra.HeatSourceWet);
    const wrappedNames = Object.keys(wrapped).filter((name) => name.trim() !== '');
    if (wrappedNames.length > 0) {
      wrappedNames.forEach((name) => map.set(name, readRecord(wrapped[name])));
      continue;
    }
    if (candidate.name.trim()) map.set(candidate.name.trim(), extra);
  }
  return map;
};

// "a", "a and b", "a, b and c" (Intl.ListFormat is outside the Community TS lib).
const LIST_FORMAT = {
  format: (items: readonly string[]) =>
    items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`,
};

// Mirrors the merge's `NAMED_UI_ONLY_EXTRA_JSON_KEYS` / `NAME_KEYED_LEVELS` in
// `crates/vulcan-model-transform/src/builder.rs`: UI-only keys are stripped from an entry before
// rows are compared, except at levels whose keys are user-chosen names. Paths are relative to one
// named entry. Keep in step with the merge, or the E060 warning below lies.
const MERGE_UI_ONLY_KEYS = new Set(['psi_source', 'vulcan_assembly_v1', 'ru_calculator_state_v1', 'thermal_bridge_solver']);
const MERGE_SECTION_LABELS: Record<string, string> = {
  HeatSourceWet: 'heat source',
  HotWaterSource: 'hot water source',
  SpaceCoolSystem: 'cooling system',
};
const MERGE_NAME_KEYED_ENTRY_LEVELS: Record<string, string[]> = {
  HeatSourceWet: ['boiler/cost_schedule_hybrid', 'boiler/cost_schedule_hp'],
  HotWaterSource: ['HeatSource'],
  SpaceCoolSystem: [],
};

/** Canonical (key-sorted, UI-stripped) JSON of one entry, as the merge compares it. */
const mergeComparableEntry = (section: string, value: unknown, path = ''): string => {
  if (Array.isArray(value)) return `[${value.map((item) => mergeComparableEntry(section, item, '\0')).join(',')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  const nameKeyed = MERGE_NAME_KEYED_ENTRY_LEVELS[section].includes(path);
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined && (nameKeyed || !(key.startsWith('_') || MERGE_UI_ONLY_KEYS.has(key))))
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${mergeComparableEntry(
    section, record[key], path === '\0' ? path : path ? `${path}/${key}` : key,
  )}`).join(',')}}`;
};

/** A Systems row's entries for `section`, as `csv_row_entries` reads them: wrapped names, or the flat row under its own name. */
const mergeRowEntries = (section: string, element: Element, extra: Record<string, unknown>): Array<[string, unknown]> => {
  const wrapped = extra[section];
  if (wrapped && typeof wrapped === 'object' && !Array.isArray(wrapped)) return Object.entries(wrapped);
  return [[element.name, extra]];
};

/**
 * Editor twin of the merge's E060 (`merge_csv_owned_entries`): two Systems rows defining one
 * HeatSourceWet / HotWaterSource / SpaceCoolSystem name with different content fail the merge.
 * Identical repeats are fine. Returns the messages that involve `element`.
 */
const duplicateSystemDefinitionMessagesForElement = (
  element: Element,
  elements: Element[],
  complianceValidationEnabled: boolean,
): string[] => {
  const owners = new Map<string, { row: Element; payload: string }>();
  const messages: string[] = [];
  const own = (section: string, row: Element, entries: Array<[string, unknown]>) => {
    for (const [name, value] of entries) {
      let entry = value;
      // `ensure_fhs_heat_source_wet_defaults` runs before the comparison.
      if (section === 'HeatSourceWet' && complianceValidationEnabled) entry = withStatedIsHeatNetwork(entry, true);
      const payload = mergeComparableEntry(section, entry);
      const key = `${section}\0${name}`;
      const previous = owners.get(key);
      if (!previous) {
        owners.set(key, { row, payload });
      } else if (previous.payload !== payload) {
        if (previous.row.id === element.id || row.id === element.id) {
          messages.push(`Systems rows '${previous.row.name}' and '${row.name}' both define ${MERGE_SECTION_LABELS[section]} '${name}' differently — remove one of them, or make them identical.`);
        }
        previous.payload = payload;
      }
    }
  };
  for (const row of elements) {
    if (row.type !== 'System') continue;
    const subcategory = (row as System).subcategory;
    const extra = row.extra_json;
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) continue;
    if (subcategory === 'HeatSourceWet') {
      own('HeatSourceWet', row, mergeRowEntries('HeatSourceWet', row, extra));
      if ('HeatSourceWet' in extra && extra.HotWaterSource && typeof extra.HotWaterSource === 'object' && !Array.isArray(extra.HotWaterSource)) {
        own('HotWaterSource', row, Object.entries(extra.HotWaterSource));
      }
    } else if (subcategory === 'HotWaterSource' || subcategory === 'SpaceCoolSystem') {
      own(subcategory, row, mergeRowEntries(subcategory, row, extra));
    }
  }
  return messages;
};

function elementAssemblyLayers(element: Element): Array<{ kind: string; ventilation?: string }> {
  const envelope = parseVulcanAssemblyV1FromExtraJson((element as { extra_json?: unknown }).extra_json);
  const layers = envelope?.assemblySnapshot?.layers;
  if (!Array.isArray(layers)) return [];
  return layers.filter((layer) => layer && typeof layer === 'object') as Array<{
    kind: string;
    ventilation?: string;
  }>;
}

/** Max |Δz| across vertices (m) to treat a polygon as horizontal for pitch validation. */
const HORIZONTAL_POLYGON_Z_TOLERANCE_M = 0.03;

/**
 * XY shoelace area below this means the footprint is a segment/degenerate plan loop (e.g. vertical wall).
 * Adjacent fabric then validates like an opaque line wall (width × height), not like a horizontal polygon.
 */
const MIN_ADJACENT_PLAN_AREA_FOR_POLYGON_METRICS_M2 = 1e-6;
const SUSPENDED_FLOOR_BASE_HEIGHT_TOLERANCE_M = 0.08;

function isPolygonApproximatelyHorizontal(
  coordinates: Array<{ x: number; y: number; z: number }> | undefined,
): boolean {
  if (!coordinates || coordinates.length < 3) return false;
  const zs = coordinates.map((c) => c.z);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  return maxZ - minZ <= HORIZONTAL_POLYGON_Z_TOLERANCE_M;
}

/** Default when omitted: treat as vertical (90°) for validation; CSV no longer injects 90. */
function effectiveElementPitchDeg(el: { pitch?: number }): number {
  const p = el.pitch;
  if (typeof p === 'number' && Number.isFinite(p)) return p;
  return 90;
}

function projectedVerticalHeightForStoreyCheck(
  element: { pitch?: unknown },
  height: number,
): number {
  const pitch = element.pitch;
  if (typeof pitch !== 'number' || !Number.isFinite(pitch)) return height;
  const projected = height * Math.abs(Math.sin((pitch * Math.PI) / 180));
  return Number.isFinite(projected) ? projected : height;
}

/**
 * The warning for an element whose own heat capacity is below the lightest class on `scale` but
 * which takes that class: from its layers, or a number set aside when the target changed.
 */
function belowLightestClassWarning(extra: Record<string, unknown>, scale: ArealHeatCapacityScale): string | null {
  const lightest = AREAL_HEAT_CAPACITY_CLASSES[scale]['Very light'];
  const kJ = (j: number) => `${Math.round(j / 1000)} kJ/m²·K`;
  const sentence = (source: string, j: number) =>
    `${source} ${kJ(j)}, but the lightest class is ${kJ(lightest)}, so the run gives this element more thermal mass than it has. HEM has no lighter class.`;
  const layerSum = parseVulcanAssemblyV1FromExtraJson(extra)?.arealHeatCapacity_J_m2K;
  if (typeof layerSum === 'number' && layerSum < lightest && layerWrittenFields(extra).includes('areal_heat_capacity')) {
    return sentence('The layers give', layerSum);
  }
  const typed = readRecord(extra[TYPED_AREAL_HEAT_CAPACITY_KEY]);
  if (typeof typed.value === 'number' && typed.value < lightest && typed.as === 'Very light' && extra.areal_heat_capacity === 'Very light') {
    return sentence('The stated value is', typed.value);
  }
  return null;
}

/** Above these a value is far outside what a home has, most likely a slip: a warning, and the run goes. */
const WALL_HEIGHT_CHECK_M = 10;
/**
 * The highest tabulated U-value a home's element has is single glazing in a metal frame with no thermal break:
 * 5.7 W/(m²·K) plus 0.3 (SAP 10.2 Table 6e and its Note 3), 6.0. A single-glazed roof window has no inclination
 * value in that table and is a little higher in use, so the check is above both.
 */
const U_VALUE_CHECK = 7;
const OPAQUE_U_TO_R_TYPES = ['BuildingElementOpaque', 'BuildingElementAdjacentConditionedSpace', 'BuildingElementAdjacentUnconditionedSpace_Simple'];

/** Warnings on a fabric element's height (a wall's) and U-value far outside what a home has. */
function pushFarOutWarnings(
  element: { type: string; height?: unknown; u_value?: unknown; pitch?: unknown; extra_json?: Record<string, unknown> | null },
  warnings: ValidationIssue[],
  geo: (message: string, fieldKey?: string) => ValidationIssue,
  wall: boolean,
): void {
  if (wall && typeof element.height === 'number' && element.height > WALL_HEIGHT_CHECK_M) {
    warnings.push(geo(`The height is more than ${WALL_HEIGHT_CHECK_M} m. Check it.`, 'height'));
  }
  // The typed U-value, on the row or in extra_json.
  const u = element.u_value ?? element.extra_json?.u_value;
  // HEM turns every element's U-value into a construction resistance (1/U less the surface resistances). A window's
  // is not checked here: single glazing in a metal frame, 5.7 W/(m²·K), is under the 5.79 limit, and a window up to 7 is
  // a stated value (U_VALUE_CHECK); HEM still runs it, with a negative resistance.
  const tooHigh = typeof u === 'number' && OPAQUE_U_TO_R_TYPES.includes(element.type)
    ? uValueAboveSurfaceResistancesMessage(u, resolveBuildingElementPitch(element as Parameters<typeof resolveBuildingElementPitch>[0]) ?? 90) : null;
  if (tooHigh) warnings.push(geo(tooHigh, 'u_value'));
  else if (typeof u === 'number' && u > U_VALUE_CHECK) {
    warnings.push(geo(`The U-value is more than ${U_VALUE_CHECK} W/(m²·K). Check it.`, 'u_value'));
  }
}

/**
 * A flat (horizontal) fabric polygon must declare pitch 0° (ceiling / upward) or 180° (floor / downward).
 * Vertical wall default 90° is invalid for coplanar horizontal geometry — common when a floor is drawn as a polygon but pitch was left as for a wall.
 */
function pushHorizontalPolygonPitchIssueIfNeeded(
  element: Element,
  issues: ValidationIssue[],
  geo: (message: string, fieldKey?: string) => ValidationIssue,
): void {
  if (getElementShape(element) === 'sloped-polygon') return;
  const coords = (element as { coordinates?: Array<{ x: number; y: number; z: number }> }).coordinates;
  if (!isPolygonApproximatelyHorizontal(coords)) return;
  const pitch = effectiveElementPitchDeg(element as { pitch?: number });
  if (pitch === 0 || pitch === 180) return;
  issues.push(
    geo(
      'Horizontal polygon: pitch must be 0° (ceiling) or 180° (floor) — vertical or sloped pitch is inconsistent with a flat polygon',
      'pitch',
    ),
  );
}

function pushOpaqueSemanticFlagShapeIssuesIfNeeded(
  element: BuildingElementOpaque,
  issues: ValidationIssue[],
  warnings: ValidationIssue[],
  geo: (message: string, fieldKey?: string) => ValidationIssue,
): void {
  const shape = getElementShape(element);

  if (element.is_unheated_pitched_roof === true && shape !== 'sloped-polygon') {
    issues.push(
      geo(
        'Unheated pitched roof must be an opaque sloped polygon',
        'is_unheated_pitched_roof',
      ),
    );
  }

  if (element.is_unheated_pitched_roof === true && shape === 'sloped-polygon') {
    const pitch = effectiveElementPitchDeg(element);
    if (pitch >= HEM_UNHEATED_PITCHED_ROOF_MAX_PITCH_DEG) {
      warnings.push(
        geo(
          'HEM only applies unheated pitched roof below 60° pitch; at 60° or above the engine treats it as a normal pitched roof',
          'pitch',
        ),
      );
    }

    const extra = element.extra_json && typeof element.extra_json === 'object' && !Array.isArray(element.extra_json)
      ? element.extra_json as Record<string, unknown>
      : {};
    if (Object.prototype.hasOwnProperty.call(extra, UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY)) {
      const ceilingElevation = readAuthoredUnheatedPitchedRoofCeilingElevationM(element);
      if (ceilingElevation === null) {
        warnings.push(
          geo(
            'Unheated pitched roof ceiling elevation must be a non-negative number; automatic wall/storey inference will be used instead',
            UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY,
          ),
        );
      } else {
        const baseHeight = element.base_height;
        if (
          typeof baseHeight === 'number' &&
          Number.isFinite(baseHeight) &&
          baseHeight >= 0 &&
          ceilingElevation > baseHeight + 0.05
        ) {
          warnings.push(
            geo(
              'Unheated pitched roof ceiling elevation is above the roof base height; check that the heat-loss ceiling boundary is not higher than the roof plane base',
              UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY,
            ),
          );
        }
      }
    }
  }

  if (element.is_external_door === true) {
    const pitch = effectiveElementPitchDeg(element);
    if (shape !== 'line' || !isVerticalPitch(pitch)) {
      issues.push(
        geo(
          'External door must be an opaque vertical line opening',
          'is_external_door',
        ),
      );
    }
  }
}

// Validation utility function to check for missing or invalid data
/** A profiled wall or window face that folds over or has points out of order: named, never repaired. */
function profiledWallFaceIssue(element: Element): string | null {
  const face = readProfiledLineFace((element as { extra_json?: unknown }).extra_json);
  const coords = (element as { coordinates?: Array<{ x: number; y: number }> }).coordinates;
  if (!face || coords?.length !== 2) return null;
  const width = Math.hypot(coords[1].x - coords[0].x, coords[1].y - coords[0].y);
  const problem = wallFaceProblem(face.top_profile, face.bottom_profile, width);
  return problem ? `${element.type === 'BuildingElementTransparent' ? 'Window' : 'Wall'} shape: ${problem}` : null;
}

/** How far an opening may stand outside its shaped wall's face before it is named. */
const OPENING_IN_FACE_TOL_M = 0.01;

/**
 * Names a wall opening that is not inside the shape of its host wall's profiled face. Both faces
 * are straight between bends, so checking at the opening's ends and at every bend of either face
 * between them covers the whole opening. Null when it fits or the wall has no profiled face.
 */
function openingOutsideWallFaceIssue(opening: Element, wall: Element, floors: StackFloor[]): string | null {
  const wallFace = readProfiledLineFace(wall.extra_json);
  if (!wallFace || opening.coordinates?.length !== 2 || wall.coordinates?.length !== 2) return null;
  type Plan = { x: number; y: number };
  const a = opening.coordinates[0]!;
  const b = opening.coordinates[1]!;
  const wa = wall.coordinates[0]!;
  const wb = wall.coordinates[1]!;
  const openingLen2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  if (openingLen2 < 1e-12) return null;
  const sOf = (p: { x: number; y: number }) => ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / openingLen2;
  const openingFace = readProfiledLineFace(opening.extra_json);
  const samples = [
    0,
    1,
    ...wallFaceBreakpoints(wallFace.top_profile, wallFace.bottom_profile)
      .map((t) => sOf({ x: wa.x + (wb.x - wa.x) * t, y: wa.y + (wb.y - wa.y) * t })),
    ...(openingFace ? wallFaceBreakpoints(openingFace.top_profile, openingFace.bottom_profile) : []),
  ].filter((sample) => sample >= 0 && sample <= 1);
  const wallFoot = elementBaseElevationMForTb(wall, floors);
  const openingFoot = elementBaseElevationMForTb(opening, floors);
  const outside = samples.some((sample) => {
    const p = { x: a.x + (b.x - a.x) * sample, y: a.y + (b.y - a.y) * sample };
    const w = lineFaceEdgesAtPoint(wall as Element & { coordinates: Plan[] }, p);
    const o = lineFaceEdgesAtPoint(opening as Element & { coordinates: Plan[] }, p);
    return openingFoot + o.bottom < wallFoot + w.bottom - OPENING_IN_FACE_TOL_M
      || openingFoot + o.top > wallFoot + w.top + OPENING_IN_FACE_TOL_M;
  });
  return outside ? `Opening is not inside the shape of wall "${wall.name}". Move it or change its size so it fits the wall.` : null;
}

/**
 * "Roof changed" (as the wall shape rows show it) for a wall edge fitted to the roofs whose stored
 * snapshot no longer matches a fresh fit. Messages are prefixed with the element's name.
 */
function staleRoofFitWarning(
  element: Element,
  elements: Element[],
  floors: StackFloor[],
  globalOrientationOffset: number | undefined,
): string | null {
  const face = readProfiledLineFace((element as { extra_json?: unknown }).extra_json);
  if (!face) return null;
  const stale = (['top', 'bottom'] as const).some((edge) => face[`${edge}_mode`] === 'roof' && isRoofSnapshotStale(
    face[`${edge}_profile`],
    deriveWallEdgeFromRoofs(element, elements, floors, globalOrientationOffset, edge,
      edge === 'top' ? face.bottom_profile : face.top_profile)?.profile ?? null,
  ));
  return stale ? 'Roof changed; re-fit the wall shape' : null;
}

/**
 * Footprints of walls standing on a roof that do not close or are not clear (roofCutouts.ts), named
 * on the roof and on each wall involved, so the warning list takes the user to either.
 */
function roofFootprintIssueWarnings(
  element: Element,
  elements: Element[],
  floors: StackFloor[],
  globalOrientationOffset: number | undefined,
): string[] {
  if (element.type !== 'BuildingElementOpaque' && !isFootprintWall(element)) return [];
  if (!modelMayHaveRoofCutouts(elements)) return [];
  // Each roof's derivation is shared across the pass; a wall reads the issues that name it.
  const roofs = isFootprintWall(element) ? roofsForCutouts(elements, globalOrientationOffset) : [element];
  return roofs.flatMap((roof) => (deriveRoofCutout(roof, elements, floors, globalOrientationOffset)?.issues ?? [])
    .flatMap((issue) => (roof.id === element.id || issue.wallNames.includes(element.name) ? [roofFootprintIssueMessage(roof.name, issue)] : [])));
}

const HOST_WALL_TOLERANCE_M = 0.05;

/**
 * Whether a roof vertex lies outside the walls' plan outline, taken as the convex hull of the wall ends.
 * ponytail: an L-shaped house hides an overhang in its re-entrant corner; use the wall loop if that shows up.
 */
function roofOverhangsWalls(roof: Element['coordinates'], wallEnds: Element['coordinates']): boolean {
  if (wallEnds.length < 6) return false;
  const pts = wallEnds.map((p) => ({ x: p.x, y: p.y })).sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: typeof pts) => {
    const out: typeof pts = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  const hull = [...half(pts), ...half([...pts].reverse())];
  return roof.some((p) => hull.some((a, i) => {
    const b = hull[(i + 1) % hull.length];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    // Outside this edge, by more than the tolerance (hull is counter-clockwise).
    return length > 0 && cross(a, b, p) / length < -HOST_WALL_TOLERANCE_M;
  }));
}

const HOT_WATER_OUTLET_SECTION: Record<string, string> = {
  OtherWaterUseDetails: 'Other', MixerShower: 'Shower', InstantElecShower: 'Shower', Bath: 'Bath',
};

/**
 * What the target's schema says of an outlet's fields: every node named for the field anywhere in
 * the outlet's section (its `$ref`s, branches and conditions followed). Undefined when it cannot say.
 */
function hotWaterOutletFields(
  port: GeometrySchemaPort,
  subcategory: string | undefined,
): { takes(field: string): boolean; defaults(field: string): boolean } | undefined {
  const section = subcategory ? HOT_WATER_OUTLET_SECTION[subcategory] : undefined;
  if (!section || port.availability !== 'available') return undefined;
  const root = port.getRootSchema(targetSchemaMode(port)) as Record<string, any> | null; // eslint-disable-line @typescript-eslint/no-explicit-any
  const start = root?.properties?.HotWaterDemand;
  if (!root || !start) return undefined;
  const nodes = new Map<string, any[]>(); // eslint-disable-line @typescript-eslint/no-explicit-any
  const seen = new Set<unknown>();
  const walk = (node: any): void => { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (typeof node.$ref === 'string') walk(root.$defs?.[node.$ref.split('/').pop()!]);
    for (const [key, value] of Object.entries(node.properties ?? {})) nodes.set(key, [...(nodes.get(key) ?? []), value]);
    for (const key of ['anyOf', 'oneOf', 'allOf'] as const) if (Array.isArray(node[key])) node[key].forEach(walk);
    for (const key of ['additionalProperties', 'then', 'else'] as const) walk(node[key]);
    Object.values(node.properties ?? {}).forEach((child) => { if (child !== node.properties) walk(child); });
  };
  // The node that holds the section's properties, through `$ref` and `anyOf` wrappers (EPC allows null).
  const withProperties = (node: any, depth = 0): any => { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (!node || depth > 8) return undefined;
    if (typeof node.$ref === 'string') return withProperties(root.$defs?.[node.$ref.split('/').pop()!], depth + 1);
    if (node.properties) return node;
    for (const key of ['anyOf', 'oneOf'] as const) {
      for (const branch of node[key] ?? []) { const found = withProperties(branch, depth + 1); if (found) return found; }
    }
    return undefined;
  };
  walk(withProperties(start)?.properties?.[section]);
  return {
    takes: (field) => nodes.has(field),
    defaults: (field) => (nodes.get(field) ?? []).some((node) => node?.default !== undefined),
  };
}

/** Whether both ends of a straight opening lie on the straight host wall; other shapes are not judged. */
function isOnHostWall(opening: Element['coordinates'] | undefined, wall: Element['coordinates'] | undefined): boolean {
  if (opening?.length !== 2 || wall?.length !== 2) return true;
  const [a, b] = wall;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length === 0) return true;
  const tx = (b.x - a.x) / length;
  const ty = (b.y - a.y) / length;
  return opening.every((p) => {
    const along = (p.x - a.x) * tx + (p.y - a.y) * ty;
    const across = Math.abs(-(p.x - a.x) * ty + (p.y - a.y) * tx);
    return across <= HOST_WALL_TOLERANCE_M && along >= -HOST_WALL_TOLERANCE_M && along <= length + HOST_WALL_TOLERANCE_M;
  });
}
/**
 * Schema fields the converter always builds from other inputs, on every target and pathway, so no
 * panel asks for them: window and PV `shading` (drawn shading, or an existing building's close-shading
 * categories; none is an empty list), a window's `window_part_list` (its opening inputs or sections),
 * a light's `bulbs` (its count, power and efficacy), the hot water outlet sections (one row per outlet)
 * and the adjacent-space flag.
 */
/**
 * The PV array whose inverter this one shares (`inverter_shared_with`): the named element when it
 * is a PV array with its own inverter, else undefined.
 */
export function sharedInverterHost(element: Element, elements: readonly Element[]): Element | undefined {
  const name = (element.extra_json ?? {}).inverter_shared_with;
  if (typeof name !== 'string') return undefined;
  return elements.find((other) => other.type === 'OnSiteGeneration' && other.id !== element.id && other.name === name
    && (other as { generation_type?: string }).generation_type === 'PhotovoltaicSystem'
    && typeof (other.extra_json ?? {}).inverter_shared_with !== 'string');
}

const CONVERTER_BUILT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  BuildingElementTransparent: ['shading', 'window_part_list'],
  OnSiteGeneration: ['shading'],
  Lighting: ['bulbs'],
  HotWaterDemand: ['Shower', 'Bath', 'Other', 'Distribution'],
};
/**
 * Inputs an existing building's conversion never reads, so the form does not show them and no check
 * asks for them: an obstacle's height, distance and transparency (it reads the kind alone). Their stored
 * values stay. A field it never reads for any element of a type is the target's `hiddenFields`.
 */
const existingBuildingIgnores = (element: Element, field: string): boolean =>
  (element.type === 'WindowShading' && (element as WindowShading).shading_type === 'object'
    && (field === 'height' || field === 'distance' || field === 'transparency'));

const converterBuilds = (type: string, field: string): boolean =>
  field === 'is_adjacent_space_within_dwelling' || !!CONVERTER_BUILT_FIELDS[type]?.includes(field);

/** The target's root schema, or none when the host gives no schema. */
const rootSchemaFor = (context: ValidationContext): unknown =>
  context.schemaPort.availability === 'available' ? context.schemaPort.getRootSchema(targetSchemaMode(context.schemaPort)) : undefined;

/** The model takes HEMIE form (`constructionBands`): the conversion reads categories and defaults where a new build reads drawn detail. */
const takesHemieForm = (context: ValidationContext): boolean =>
  targetRules(context.schemaPort, context.complianceSettings ?? {}).constructionBands;

const ventilationBaseFrames = new WeakMap<Element[], WeakMap<object, WeakMap<object, VentilationZoneBaseFrame | undefined>>>();
const NO_FLOORS = {};
const elementsInLoadOrders = new WeakMap<Record<string, Element>, WeakMap<readonly string[], Element[]>>();
/** `elementsById` in `elementIds` order, the same array for the same inputs. */
function elementsInLoadOrder(elementsById: Record<string, Element>, elementIds: readonly string[]): Element[] {
  let byIds = elementsInLoadOrders.get(elementsById);
  if (!byIds) elementsInLoadOrders.set(elementsById, (byIds = new WeakMap()));
  let ordered = byIds.get(elementIds);
  if (!ordered) byIds.set(elementIds, (ordered = elementIds.flatMap((id) => elementsById[id] ?? [])));
  return ordered;
}
/**
 * Where {@link resolveEffectiveVentilationZoneBaseHeight} sits in the drawing ({@link ventilationZoneBaseFrame}), a
 * model-wide value, once per (elements, floors, settings) for every element; undefined when the base is unsettled.
 */
function ventilationZoneBaseFrameFor(elements: Element[], floors: Floor[] | undefined, complianceSettings: GlobalSettingsShape): VentilationZoneBaseFrame | undefined {
  let byFloors = ventilationBaseFrames.get(elements);
  if (!byFloors) ventilationBaseFrames.set(elements, (byFloors = new WeakMap()));
  let bySettings = byFloors.get(floors ?? NO_FLOORS);
  if (!bySettings) byFloors.set(floors ?? NO_FLOORS, (bySettings = new WeakMap()));
  if (!bySettings.has(complianceSettings)) {
    const base = resolveEffectiveVentilationZoneBaseHeight({ elements, floors, complianceSettings });
    bySettings.set(complianceSettings, base === undefined ? undefined : ventilationZoneBaseFrame(elements, base));
  }
  return bySettings.get(complianceSettings);
}

export const validateElementCore = (
  drawn: Element,
  context: ValidationContext,
): ValidationResult => {
  // Off an existing building, a bay floor joins the ground floor it extends (the converter's join_bay_floors): it is
  // checked with that floor's construction, as the converter builds it, and its own area is never sent alone.
  const bayFloor = getHemieBundle(drawn)?.kind === 'bay' && getHemieBundle(drawn)?.role === 'floor';
  const joinedGround = bayFloor && context.elementsById && !targetRules(context.schemaPort, context.complianceSettings ?? {}).constructionBands
    ? bayFloorGround(drawn, Object.values(context.elementsById)) : null;
  const joined = joinedGround ? bayFloorConstruction(drawn, Object.values(context.elementsById!)) : drawn;
  // Checked as it runs: with the values its preset gives it.
  const element = context.fabricPreset && hasFabricPresetRules()
    ? followedElement(joined, fabricPresetForTarget(context.fabricPreset, targetRules(context.schemaPort, context.complianceSettings ?? {})))
    : joined;
  // A type the target excludes (lighting on an existing building) shows no inputs and the run
  // leaves it out, so it has nothing to check.
  if (excludedElementTypes(context.unsupportedChoices ?? [])[element.type]) {
    return { hasIssues: false, issues: [], hasWarnings: false, warnings: [], hasMissingElements: false, missingElements: [] };
  }
  // Optional debug instrumentation (off by default).
  // Enable in DevTools:
  //   window.__VULCAN_VALIDATE_DEBUG__ = { enabled: true, logEvery: 200 }
  const dbg = (() => {
    try {
      const v = (globalThis as ValidateDebugGlobal).__VULCAN_VALIDATE_DEBUG__;
      if (v && typeof v === 'object' && v.enabled) return v;
    } catch { /* swallow: best-effort */ }
    return null;
  })();
  const t0 = dbg ? performance.now() : 0;

  const issues: ValidationIssue[] = ((context.sourceCsvVersion ?? 3) >= 3 || context.csvUpgradeRequested ? csvMigrationIssues([element], context.sourceCsvVersion) : []).map(issue => ({ source: 'geometry', fieldKey: 'u_value', message: csvUValueMeaningMessage([issue.elementName]) }));
  // First, so it is the issue kept for its field.
  issues.push(...nonNumericCellIssues(element.nonNumericCells).map((issue) => {
    if (issue.fieldKey === 'parts') return { ...issue, message: `Parts is '${element.nonNumericCells!.parts}'. Write start:end:distance for each part, separated by semicolons.` };
    // As the converter's E055 (`check_cells`).
    if (issue.fieldKey === 'coords') return { ...issue, message: coordsCellMessage(element.name, readCoordsCell(element.nonNumericCells!.coords).unreadable ?? '') };
    return issue;
  }));
  if (element.name === CONTEXT_SHADING_DEFAULT_CENTRE) issues.push(geoIssue(CONTEXT_SHADING_RESERVED_NAME, 'name'));
  const wallFaceIssue = profiledWallFaceIssue(element);
  if (wallFaceIssue) issues.push(geoIssue(wallFaceIssue, 'height'));
  // A bay or conservatory whose host wall moved or went: named on its anchor.
  const bundleHostIssue = context.elementsById && getHemieBundle(element)?.role === 'front-wall'
    ? hemieBundleHostProblem(element, Object.values(context.elementsById))
    : null;
  if (bundleHostIssue) issues.push(geoIssue(bundleHostIssue, 'coordinates'));
  // A required input the part still lacks: nothing is drawn or entered for it.
  const bundleMissing = context.elementsById && getHemieBundle(element)?.role === 'front-wall'
    ? hemieBundleMissing(element, Object.values(context.elementsById), targetRules(context.schemaPort, context.complianceSettings ?? {}).constructionBands)
    : null;
  if (bundleMissing) issues.push(geoIssue(bundleMissing, 'coordinates'));
  const warnings: ValidationIssue[] = [];
  // Local aliases for the module-level helpers (geoIssue/schemaIssue/fhsIssue) so the long
  // switch below stays readable. Per-type validators in subsequent refactors call the
  // exported names directly.
  const geo = geoIssue;
  const schema = schemaIssue;
  const fhs = fhsIssue;
  const elementsById = context.elementsById;
  const zones = context.zones || [];
  const floors = context.floors;
  const complianceValidationEnabled = context.complianceValidationEnabled || false;
  const buildingRegulationsChecks = context.buildingRegulationsChecks ?? complianceValidationEnabled;
  const numberOfBedrooms = context.numberOfBedrooms;
  const defaultsLoading = context.defaultsLoading || false;
  const schemaPort = context.schemaPort;
  const junctionPsiWorkspaceByType = context.junctionPsiWorkspaceByType;
  // A field the target hides or makes optional is no hard rule here: the converter supplies it.
  const leftToTarget = (type: string, field: string): boolean => {
    const rules = targetRules(schemaPort, context.complianceSettings ?? {});
    return !!rules.hiddenFields[type]?.includes(field) || !!rules.optionalFields[type]?.includes(field);
  };
  const partFFindings = context.partFFindings;
  const appendPartFIssuesForElement = (elementId: string): void => {
    if (!partFFindings) return;
    for (const f of partFFindings) {
      if (f.affectedElementIds.includes(elementId)) {
        issues.push(fhs(f.fullMessage, partFFieldKeyForRule(f.rule)));
      }
    }
  };
  let linearThermalBridgeIssuesMemo: LinearThermalBridgeIssue[] | undefined =
    context.linearThermalBridgeIssues ? [...context.linearThermalBridgeIssues] : undefined;

  const getLinearThermalBridgeIssuesForModel = (): LinearThermalBridgeIssue[] => {
    if (linearThermalBridgeIssuesMemo) return linearThermalBridgeIssuesMemo;
    if (!elementsById || Object.keys(elementsById).length === 0) return [];
    linearThermalBridgeIssuesMemo = findLinearThermalBridgeIssues(Object.values(elementsById), floors ?? []);
    return linearThermalBridgeIssuesMemo;
  };

  /** Issues from {@link findLinearThermalBridgeIssues} (TB geometry + colinear overlap for TB/duct/pipe). */
  const mergeLinearGeometryIssuesFromModel = (el: Element): void => {
    const modelIssues = getLinearThermalBridgeIssuesForModel();
    for (const li of modelIssues) {
      if (li.elementId !== el.id) continue;
      if (
        (el.type === 'MechanicalVentilationDuctwork' || el.type === 'WaterPipework') &&
        li.kind !== 'overlap_duplicate_colinear_segment'
      ) {
        continue;
      }
      const fieldKey =
        li.kind === 'overlap_duplicate_colinear_segment'
          ? 'coordinates'
          : li.kind === 'mismatch_basement_e22_elevation'
            ? 'coordinates'
          : li.kind === 'orphan_unresolved_parent'
            ? 'parent_element'
            : li.kind === 'mismatch_unknown_junction_type'
              ? 'junction_type'
              : undefined;
      const item = geo(li.message, fieldKey);
      // The finder owns each finding's severity.
      if (li.severity === 'error') issues.push(item);
      else warnings.push(item);
    }
  };

  // Shared across a validation pass, so derivations keyed on them (roof cut-outs) run once.
  const allElements = elementsById ? elementsOf(elementsById) : [];
  const elementsForBase = elementsById && context.elementIds ? elementsInLoadOrder(elementsById, context.elementIds) : allElements;
  const effectiveFloors = (): StackFloor[] => (floors ? effectiveFloorsOf(floors, allElements) : []);
  const floorStackWarnings = context.floorStackWarningElementIds
    ?? (floors ? getFloorStackWarningElementIds(allElements, floors) : new Set<string>());
  if (floorStackWarnings.has(element.id)) {
    warnings.push(geo(FLOOR_STACK_WARNING_MESSAGE, FLOOR_STACK_WARNING_FIELD_KEY));
  }
  const aboveCeiling = elementsById && floors ? getWallAboveStoreyCeiling(element, elementsById, floors) : null;
  if (aboveCeiling) warnings.push(geo(wallIntoStoreyAboveMessage(aboveCeiling), 'height'));
  const openingAboveCeiling = elementsById && floors ? getOpeningAboveStoreyCeiling(element, elementsById, floors) : null;
  if (openingAboveCeiling) {
    warnings.push(geo(
      `This opening is above the ceiling of the storey of '${openingAboveCeiling.wallName}', in ${fhsFloorCodeForCanvasFloor(openingAboveCeiling.storeyAboveZ)}: put it in the ${fhsFloorCodeForCanvasFloor(openingAboveCeiling.storeyAboveZ)} wall.`,
      'base_height',
    ));
  }
  const roofFitWarning = elementsById
    ? staleRoofFitWarning(element, allElements, effectiveFloors(), context.globalOrientationOffset)
    : null;
  if (roofFitWarning) warnings.push(geo(roofFitWarning, 'height'));
  if (elementsById) {
    const isWall = isFootprintWall(element);
    for (const message of roofFootprintIssueWarnings(element, allElements, effectiveFloors(), context.globalOrientationOffset)) {
      warnings.push(geo(message, isWall ? 'height' : 'area'));
    }
  }
  const findNamedElements = (
    name: string | null | undefined,
    candidates: Element[] = allElements,
  ): Element[] => {
    const trimmed = name?.trim();
    return trimmed ? candidates.filter((candidate) => candidate.name.trim() === trimmed) : [];
  };
  const ventParents = allElements.filter((candidate) =>
    candidate.type === 'BuildingElementOpaque' || candidate.type === 'BuildingElementTransparent');
  const mvhrUnits = allElements.filter((candidate) => candidate.type === 'MechanicalVentilation');
  const terminalHosts = allElements.filter(isMvhrTerminalHost);
  const linkedMvhrDucts = (mvhrName: string): MechanicalVentilationDuctwork[] =>
    allElements.filter(
      (candidate): candidate is MechanicalVentilationDuctwork =>
        candidate.type === 'MechanicalVentilationDuctwork' &&
        !candidate.isPlaceholder &&
        candidate.parent_element === mvhrName,
    );
  const linkedMvhrTerminals = (mvhrName: string): MechanicalVentilationTerminal[] =>
    allElements.filter(
      (candidate): candidate is MechanicalVentilationTerminal =>
        candidate.type === 'MechanicalVentilationTerminal' &&
        !candidate.isPlaceholder &&
        candidate.parent_element === mvhrName,
    );

  // Check required name
  if (!element.name || element.name.trim() === '') {
    issues.push(geo('Name is required', 'name'));
  }

  // Check floor assignment for BuildingElement types
  const buildingElementTypes = ['BuildingElementOpaque', 'BuildingElementTransparent', 'BuildingElementGround', 'BuildingElementAdjacentConditionedSpace', 'BuildingElementAdjacentUnconditionedSpace_Simple', 'BuildingElementPartyWall'];
  if (buildingElementTypes.includes(element.type) && (!element.floorId || element.floorId.trim() === '')) {
    const coords = element.coordinates;
    const inferredZ = Array.isArray(coords) && coords.length > 0 ? coords[0]?.z : undefined;
    const canInferFloor = typeof inferredZ === 'number' && Number.isFinite(inferredZ);
    if (!canInferFloor) {
      issues.push(geo('Floor required', 'floorId'));
    }
  }

  // An opening drawn off its host wall: the user moves it or changes its host (it is never moved for them).
  if (elementsById && element.parent_element && (element.type === 'BuildingElementTransparent'
    || (element.type === 'BuildingElementOpaque' && (element as BuildingElementOpaque).is_external_door))) {
    const hosts = Object.values(elementsById).filter((candidate) => candidate.name === element.parent_element
      && candidate.zoneId === element.zoneId && candidate.id !== element.id);
    const host = hosts[0];
    // A missing host is the converter's E_HOSTED_ELEMENT_HOST, shown on the opening. Two hosts of
    // one name stop the CSV parse (E007) before any element error, so the editor names them.
    if (hosts.length > 1) issues.push(geo('Parent reference is ambiguous', 'parent_element'));
    else if (host && !isOnHostWall(element.coordinates, host.coordinates)) {
      // Every conversion takes the opening's orientation and pitch from its host; an existing-building
      // conversion also takes its position from it.
      (targetRules(schemaPort, context.complianceSettings ?? {}).constructionBands ? issues : warnings)
        .push(geo('Not on its host wall: move it onto the wall or change its host.', 'parent_element'));
    }
  }

  // A roof drawn past the walls is a drawing error: eaves overhang is not roof area, and nothing clips it.
  if (elementsById && element.type === 'BuildingElementOpaque' && typeof element.pitch === 'number'
    && element.pitch <= HEM_UNHEATED_PITCHED_ROOF_MAX_PITCH_DEG && (element.coordinates?.length ?? 0) >= 3) {
    const wallEnds = Object.values(elementsById).flatMap((candidate) => (candidate.type === 'BuildingElementOpaque'
      && candidate.zoneId === element.zoneId && candidate.coordinates?.length === 2
      && !(candidate as BuildingElementOpaque).is_external_door ? candidate.coordinates : []));
    if (roofOverhangsWalls(element.coordinates, wallEnds)) {
      warnings.push(geo('The roof extends past the walls. Draw the roof to the walls: an eaves overhang is not roof area.', 'coordinates'));
    }
  }

  // Type-specific validation
  switch (element.type) {
    case 'BuildingElementOpaque': {
      const el = element as BuildingElementOpaque;
      const shape = getElementShape(el);
      // The converter blocks a drawing that does not place the ventilation zone base (E069).
      const frame = context.complianceSettings && ventilationZoneBaseFrameFor(elementsForBase, floors, context.complianceSettings);
      if (frame?.problem && frame.problemElementIds?.includes(el.id)) issues.push(geo(`${frame.problem} ${frame.problemAction}`, 'base_height'));

      if (shape === 'sloped-polygon' && el.coordinates && el.coordinates.length >= 3) {
        const derivedDimensions = deriveSlopedElementDimensions(el, context.globalOrientationOffset);
        pushSelfIntersectingSlopedPolygonWarning(el.coordinates, warnings);

        if (!derivedDimensions || derivedDimensions.width === 0) {
          issues.push(geo('Width cannot be 0', 'width'));
        }
        if (!derivedDimensions || derivedDimensions.height === 0) {
          issues.push(geo('Height cannot be 0', 'height'));
        }
        if (!derivedDimensions || derivedDimensions.area === 0) {
          warnings.push(geo('The area is 0. Check its drawn points.', 'area'));
        }
        pushSlopedDimensionOverrideWarnings(el, warnings, context.globalOrientationOffset);
      } else if (shape === 'polygon' && el.coordinates && el.coordinates.length >= 3) {
        // Use derived values for polygon validation
        const derivedArea = calculatePolygonArea(el.coordinates);
        const derivedWidth = Math.sqrt(derivedArea);
        const derivedHeight = derivedWidth;

        if (derivedWidth === 0) {
          issues.push(geo('Width cannot be 0', 'width'));
        }
        if (derivedHeight === 0) {
          issues.push(geo('Height cannot be 0', 'height'));
        }
        // Area is derived from polygon, so only warn if truly problematic
        if (derivedArea === 0) {
          warnings.push(geo('The area is 0. Check its drawn points.', 'area'));
        }
      } else {
        // Use stored values for line elements
        if (!el.width || el.width === 0) {
          issues.push(geo('Width cannot be 0', 'width'));
        }
        // An empty field asks for a value; only a typed 0 is "cannot be 0".
        if (!el.height) issues.push(geo(el.height === 0 ? 'Height cannot be 0' : 'Enter a height.', 'height'));
      }
      pushFarOutWarnings(el, warnings, geo, shape !== 'sloped-polygon' && shape !== 'polygon');
      // Do NOT check window-specific fields for opaque
      pushHorizontalPolygonPitchIssueIfNeeded(element, issues, geo);
      pushOpaqueSemanticFlagShapeIssuesIfNeeded(el, issues, warnings, geo);
      break;
    }
    case 'BuildingElementTransparent': {
      const el = element as BuildingElementTransparent;
      const shape = getElementShape(el);

      if (shape === 'sloped-polygon' && el.coordinates && el.coordinates.length >= 3) {
        const derivedDimensions = deriveSlopedElementDimensions(el, context.globalOrientationOffset);
        pushSelfIntersectingSlopedPolygonWarning(el.coordinates, warnings);

        if (!derivedDimensions || derivedDimensions.width === 0) {
          issues.push(geo('Width cannot be 0', 'width'));
        }
        if (!derivedDimensions || derivedDimensions.height === 0) {
          issues.push(geo('Height cannot be 0', 'height'));
        }
        if (!derivedDimensions || derivedDimensions.area === 0) {
          warnings.push(geo('The area is 0. Check its drawn points.', 'area'));
        }
        pushSlopedDimensionOverrideWarnings(el, warnings, context.globalOrientationOffset);
      } else if (shape === 'polygon' && el.coordinates && el.coordinates.length >= 3) {
        // Use derived values for polygon validation
        const derivedArea = calculatePolygonArea(el.coordinates);
        const derivedWidth = Math.sqrt(derivedArea);
        const derivedHeight = derivedWidth;

        if (derivedWidth === 0) {
          issues.push(geo('Width cannot be 0', 'width'));
        }
        if (derivedHeight === 0) {
          issues.push(geo('Height cannot be 0', 'height'));
        }
        // Area is derived from polygon, so only warn if truly problematic
        if (derivedArea === 0) {
          warnings.push(geo('The area is 0. Check its drawn points.', 'area'));
        }
      } else {
        // Use stored values for line elements
        if (!el.width || el.width === 0) {
          issues.push(geo('Width cannot be 0', 'width'));
        }
        // An empty field asks for a value; only a typed 0 is "cannot be 0".
        if (!el.height) issues.push(geo(el.height === 0 ? 'Height cannot be 0' : 'Enter a height.', 'height'));
      }
      pushFarOutWarnings(el, warnings, geo, false);
      // Window-specific checks (only for transparent elements)
      if (!isPositiveFiniteNumber(el.frame_area_fraction) && !leftToTarget(el.type, 'frame_area_fraction')) {
        issues.push(geo('Frame Area Fraction is required and must be greater than 0', 'frame_area_fraction'));
      }
      // HEMIE takes the opening type in place of the FHS opening inputs, and gives it no default
      // (DESNZ-defined); a conservatory window is closed unless stated.
      const constructionBands = targetRules(schemaPort, context.complianceSettings ?? {}).constructionBands;
      if (constructionBands
        && (!windowSections(el).length || windowSections(el).some((section) => !section.windowType))
        && !(elementsById && isConservatoryGlazing(el, elementsById))) {
        issues.push(geo('Opening type is not set. Choose how this window opens.', 'window_sections'));
      }
      // HEMIE: each stated width fraction is above 0 and at most 1; stated fractions total 1 (the rest share what is left).
      const fractions = windowSections(el).flatMap((section) => section.widthFraction ?? []);
      const unstated = windowSections(el).length - fractions.length;
      const total = fractions.reduce((sum, fraction) => sum + fraction, 0);
      if (fractions.some((fraction) => !(fraction > 0 && fraction <= 1))) {
        issues.push(geo('Each section width fraction must be more than 0 and at most 1.', 'window_sections'));
      } else if (fractions.length && (unstated ? total >= 1 : Math.abs(total - 1) > 0.02)) {
        issues.push(geo(unstated
          ? 'Section width fractions must total less than 1, so the other sections share the rest.'
          : 'Section width fractions must total 1.', 'window_sections'));
      }
      if (!constructionBands) issues.push(...validateWindowOpenings(
        el,
        windowPartsArePhysical(schemaPort, targetSchemaMode(schemaPort)),
        () => getAreaBasedElementExportGeometry(el, context.globalOrientationOffset),
      ));
      if (complianceValidationEnabled && context.complianceSettings) {
        const ventilationZoneBaseHeight = ventilationZoneBaseFrameFor(elementsForBase, floors, context.complianceSettings)?.drawingZ;
        if (ventilationZoneBaseHeight !== undefined) {
          const windowBaseHeight = getAreaBasedElementExportGeometry(el, context.globalOrientationOffset).baseHeight;
          if (windowBaseHeight < ventilationZoneBaseHeight) {
            issues.push(
              fhs(
                `Window base height (${formatNumberForIssue(windowBaseHeight)} m) is below the ventilation zone base, drawn at ${formatNumberForIssue(ventilationZoneBaseHeight)} m.`,
                'base_height',
              ),
            );
          }
        }
      }
      if (el.parent_element && elementsById && el.coordinates && el.coordinates.length >= 3) {
        const parent = Object.values(elementsById).find((candidate) => candidate.name === el.parent_element);
        if (
          parent &&
          parent.type === 'BuildingElementOpaque' &&
          Array.isArray(parent.coordinates) &&
          parent.coordinates.length >= 3 &&
          !isPanelFullyOnRoof(el, parent as BuildingElementOpaque)
        ) {
          issues.push(geo(`Opening extends beyond ${parent.name || 'parent element'}`, 'coordinates'));
        }
      }
      pushHorizontalPolygonPitchIssueIfNeeded(element, issues, geo);
      break;
    }

    case 'BuildingElementGround': {
      const groundElement = element as BuildingElementGround;
      if (!groundElement.area || groundElement.area === 0) {
        issues.push(geo('Area cannot be 0', 'area'));
      }
      if ((!groundElement.total_area || groundElement.total_area === 0) && !leftToTarget(element.type, 'total_area')) {
        issues.push(geo('Total Area cannot be 0', 'total_area'));
      }
      if ((!groundElement.perimeter || groundElement.perimeter === 0) && !leftToTarget(element.type, 'perimeter')) {
        issues.push(geo('Perimeter cannot be 0', 'perimeter'));
      }
      // A bay floor takes the construction of the ground floor under its host wall (the converter gives it); with none, it needs its own.
      const construction = elementsById ? bayFloorConstruction(groundElement, Object.values(elementsById)) : groundElement;
      if (!construction.floor_type) {
        issues.push(geo(`${enterFieldMessage(resolveFieldLabelContent('floor_type'), missingFieldKindFor('floor_type', targetSchemaMode(context.schemaPort)))}.`, 'floor_type'));
      }
      if (!groundElement.isPlaceholder) {
        const layers = elementAssemblyLayers(groundElement);
        if (layers.length > 0) {
          const hasWellVentilatedCavity = layers.some(
            (layer) => layer.kind === 'cavity' && layer.ventilation === 'well_ventilated',
          );
          if (groundElement.floor_type === 'Suspended_floor' && !hasWellVentilatedCavity) {
            issues.push(
              schema(
                'Suspended floor with applied assembly must include one well ventilated cavity for the underfloor void',
                'floor_type',
              ),
            );
          }
          if (groundElement.floor_type !== 'Suspended_floor' && hasWellVentilatedCavity) {
            issues.push(
              schema(
                'Only suspended floors can use an assembly with a well ventilated cavity (underfloor void)',
                'floor_type',
              ),
            );
          }
        }
      }
      break;
    }

    case 'BuildingElementAdjacentConditionedSpace':
    case 'BuildingElementAdjacentUnconditionedSpace_Simple':
    case 'BuildingElementPartyWall': {
      const adjacentElement = element as BuildingElementAdjacentConditionedSpace | BuildingElementAdjacentUnconditionedSpace_Simple | BuildingElementPartyWall;
      // A party wall's U-value goes through HEM's own party wall rules, not 1/U less the surface resistances.
      if (element.type !== 'BuildingElementPartyWall') pushFarOutWarnings(adjacentElement, warnings, geo, false);
      if (element.type === 'BuildingElementPartyWall' && getElementShape(adjacentElement) !== 'line') {
        issues.push(geo('Party wall must be a single wall segment (line), not a polygon', 'coordinates'));
      }
      const adjacentShape = getElementShape(adjacentElement);
      const adjCoords = adjacentElement.coordinates;
      const planArea =
        adjCoords && adjCoords.length >= 3 ? calculatePolygonArea(adjCoords) : 0;
      const usePolygonDerivedAdjacentValidation =
        adjacentShape === 'polygon' &&
        !!adjCoords &&
        adjCoords.length >= 3 &&
        planArea > MIN_ADJACENT_PLAN_AREA_FOR_POLYGON_METRICS_M2;

      if (adjacentShape === 'sloped-polygon' && adjCoords && adjCoords.length >= 3) {
        const derivedDimensions = deriveSlopedElementDimensions(adjacentElement, context.globalOrientationOffset);
        pushSelfIntersectingSlopedPolygonWarning(adjCoords, warnings);

        if (!derivedDimensions || derivedDimensions.width === 0) {
          issues.push(geo('Width cannot be 0', 'width'));
        }
        if (!derivedDimensions || derivedDimensions.height === 0) {
          issues.push(geo('Height cannot be 0', 'height'));
        }
        if (!derivedDimensions || derivedDimensions.area === 0) {
          issues.push(geo('Area cannot be 0', 'area'));
        }
        pushSlopedDimensionOverrideWarnings(adjacentElement, warnings, context.globalOrientationOffset);
      } else if (usePolygonDerivedAdjacentValidation) {
        // Horizontal-ish polygons (internal floors / ceilings): derive metrics from plan footprint
        const derivedArea = planArea;
        const derivedWidth = Math.sqrt(derivedArea);
        const derivedHeight = derivedWidth;

        if (derivedWidth === 0) {
          issues.push(geo('Width cannot be 0', 'width'));
        }
        if (derivedHeight === 0) {
          issues.push(geo('Height cannot be 0', 'height'));
        }
        if (derivedArea === 0) {
          issues.push(geo('Area cannot be 0', 'area'));
        }
      } else {
        // Line segments and vertical faces (zero XY footprint): same rules as opaque line walls — width & height only
        if (!adjacentElement.width || adjacentElement.width === 0) {
          issues.push(geo('Width cannot be 0', 'width'));
        }
        if (!adjacentElement.height || adjacentElement.height === 0) {
          issues.push(geo('Height cannot be 0', 'height'));
        }
      }

      const namedZone = element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' ? adjacentUnconditionedZone(element) : undefined;
      if (namedZone !== undefined && !element.isPlaceholder) {
        if (!takesUnconditionedZones(rootSchemaFor(context), takesHemieForm(context))) {
          issues.push(schema('This model cannot have unconditioned zones. Choose Resistance and enter the unheated space\'s resistance.', ZONE_UNCONDITIONED));
        } else if (elementsById && !unconditionedZoneNames(Object.values(elementsById)).includes(namedZone)) {
          issues.push(schema(`Next to unconditioned zone '${namedZone}', which the model does not have. Choose a zone or add one.`, ZONE_UNCONDITIONED));
        }
      } else if (element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' && !element.isPlaceholder
        && !leftToTarget(element.type, 'thermal_resistance_unconditioned_space')) {
        const unheated = element as BuildingElementAdjacentUnconditionedSpace_Simple;
        const ru = unheated.extra_json?.thermal_resistance_unconditioned_space;
        if (typeof ru !== 'number' || !Number.isFinite(ru) || ru <= 0) {
          issues.push(
            schema(
              'Enter R_u (the thermal resistance of the unheated space), or work it out with Calculate R_u',
              'thermal_resistance_unconditioned_space',
            ),
          );
        } else if (ru > 3) {
          warnings.push(
            fhs(
              'R_u is above the schema maximum (3 m²·K/W). Lower the value before export: the schema rejects higher values.',
              'thermal_resistance_unconditioned_space',
            ),
          );
        }
      }
      if (element.type === 'BuildingElementPartyWall' && !element.isPlaceholder) {
        const extra = adjacentElement.extra_json ?? {};
        const cavityType = extra.party_wall_cavity_type;
        if (typeof cavityType !== 'string' || cavityType.trim() === '') {
          // The defaults template's cavity type is what the converter sends: no message then.
          if (!leftToTarget(element.type, 'party_wall_cavity_type')
            && !(context.defaultsLookup?.hasDefaultValue ?? hasDefaultValue)('party_wall_cavity_type', element.type)) {
            issues.push(schema('Choose the party wall cavity type.', 'party_wall_cavity_type'));
          }
        } else {
          const layers = elementAssemblyLayers(adjacentElement);
          if (layers.length > 0) {
            const hasCavityLayer = layers.some((layer) => layer.kind === 'cavity');
            const expectsCavityLayer = cavityType.trim() !== 'solid';
            if (expectsCavityLayer && !hasCavityLayer) {
              issues.push(
                schema(
                  'Cavity type expects a cavity layer',
                  'party_wall_cavity_type',
                ),
              );
            }
            if (!expectsCavityLayer && hasCavityLayer) {
              issues.push(
                schema(
                  'Solid type has a cavity layer',
                  'party_wall_cavity_type',
                ),
              );
            }
          }
        }
      }
      pushHorizontalPolygonPitchIssueIfNeeded(element, issues, geo);
      break;
    }

    case 'ThermalBridgeLinear': {
      const linearElement = element as ThermalBridgeLinear;
      if (!thermalBridgeLinearHasPositiveRun(linearElement)) {
        issues.push(geo('Length cannot be 0', 'length'));
      }
      if (typeof linearElement.linear_thermal_transmittance !== 'number' || !Number.isFinite(linearElement.linear_thermal_transmittance)) {
        issues.push(geo('Linear Thermal Transmittance (psi) is required', 'linear_thermal_transmittance'));
      }
      {
        const junctionType = linearElement.extra_json?.junction_type;
        const psi = linearElement.linear_thermal_transmittance;
        let isWorkspacePsi = false;
        let isApportionedPsi = false;
        if (
          junctionPsiWorkspaceByType &&
          typeof junctionType === 'string' &&
          junctionType.trim() !== '' &&
          typeof psi === 'number' &&
          Number.isFinite(psi)
        ) {
          const eff = getEffectiveLinearPsiFromWorkspaceSparseMap(junctionType, junctionPsiWorkspaceByType);
          if (eff !== undefined && Math.abs(psi - eff) < 1e-9) {
            isWorkspacePsi = true;
          }
        }
        if (
          typeof junctionType === 'string' &&
          junctionType.trim() !== '' &&
          typeof psi === 'number' &&
          Number.isFinite(psi) &&
          elementsById
        ) {
          const eff = getPApportionedLinearPsiForEditor(
            junctionType,
            junctionPsiWorkspaceByType,
            elementsById,
            linearElement.extra_json,
          );
          if (eff !== undefined && Math.abs(psi - eff) < 1e-9) {
            isApportionedPsi = true;
          }
        }
        if (
          complianceValidationEnabled &&
          !isWorkspacePsi &&
          !isApportionedPsi &&
          typeof junctionType === 'string' &&
          junctionType.trim() !== '' &&
          typeof psi === 'number' &&
          Number.isFinite(psi) &&
          inferPsiSourceFromValue(junctionType, psi) === 'custom'
        ) {
          warnings.push(
            geo(`ψ differs from the Table 3.7 value for ${junctionType}. Check it, or use the table value.`, 'linear_thermal_transmittance'),
          );
        }
      }
      mergeLinearGeometryIssuesFromModel(linearElement);
      break;
    }

    case 'ThermalBridgePoint': {
      const pointElement = element as ThermalBridgePoint;
      // A blank column leaves the converter the row's extra_json value.
      const coeff = pointElement.heat_transfer_coeff ?? pointElement.extra_json?.heat_transfer_coeff;
      if (typeof coeff !== 'number' || !Number.isFinite(coeff)) {
        issues.push(geo('Heat Transfer Coefficient is required', 'heat_transfer_coeff'));
      }
      break;
    }

    case 'WindowShading': {
      const shadingElement = element as WindowShading;
      // The converter cannot place shading that names no window.
      if (!shadingElement.parent_element?.trim()) issues.push(geo('Linked Window is not set', 'parent_element'));
      if (!shadingElement.shading_type) {
        issues.push(geo('Shading Type is required', 'shading_type'));
        break;
      }
      const allowedShadingTypes = allowedWindowShadingTypes(schemaPort, targetSchemaMode(schemaPort));
      if (allowedShadingTypes && !allowedShadingTypes.includes(shadingElement.shading_type)) {
        const windowName = shadingElement.parent_element?.trim();
        issues.push(geo(shadingElement.shading_type === 'reveal'
          ? `Reveal shading${windowName ? ` on window ${windowName}` : ''} does not run on this HEM version. Enter an overhang and two side fins.`
          : `Shading Type ${shadingElement.shading_type} does not run on this HEM version. Choose another type.`, 'shading_type'));
        break;
      }
      if (shadingElement.shading_type === 'object') {
        // An existing building's conversion reads the obstacle's kind alone.
        if (takesHemieForm(context)) break;
        if (typeof shadingElement.distance !== 'number' || !Number.isFinite(shadingElement.distance) || shadingElement.distance < 0) {
          issues.push(geo('Enter the distance from the window to the shading, 0 m or more.', 'distance'));
        }
        if (!shadingElement.height || shadingElement.height === 0) {
          issues.push(geo('Height cannot be 0', 'height'));
        }
        if (shadingElement.transparency === undefined || shadingElement.transparency === null || shadingElement.transparency < 0) {
          issues.push(geo('Transparency is required and must be >= 0', 'transparency'));
        }
      } else {
        // For overhang/sidefin/reveal types, distance is user-input; the schema allows 0.
        if (typeof shadingElement.distance !== 'number' || !Number.isFinite(shadingElement.distance) || shadingElement.distance < 0) {
          issues.push(geo('Enter the distance from the window to the shading, 0 m or more.', 'distance'));
        }
        if (!shadingElement.depth || shadingElement.depth === 0) {
          issues.push(geo('Depth cannot be 0', 'depth'));
        }
      }
      break;
    }

    case 'Lighting': {
      const lightingElement = element as Lighting;
      if (!isPositiveFiniteNumber(lightingElement.efficacy)) {
        // Guided entry shows the grade, not the efficacy it sets: name the grade row.
        const extra = (lightingElement.extra_json ?? {}) as Record<string, unknown>;
        issues.push(geo(extra._lighting_entry_mode !== 'guided'
          ? 'Efficacy is required and must be greater than 0'
          : extra._lighting_grade === 'G' ? 'Choose an efficiency grade above G.' : 'Choose an efficiency grade.', 'efficacy'));
      }
      if (!lightingElement.simplified_lighting) {
        if (!isWholeUnitCount(lightingElement.count)) {
          issues.push(geo('Count must be a whole number of 1 or more', 'count'));
        }
        if (!isPositiveFiniteNumber(lightingElement.power)) {
          issues.push(geo('Power is required and must be greater than 0', 'power'));
        }
      }
      break;
    }

    case 'MechanicalVentilationDuctwork': {
      const ductElement = element as MechanicalVentilationDuctwork;
      if (!isMvhrDuctRole((ductElement as { duct_type?: unknown }).duct_type)) {
        issues.push(geo('Duct Type is required', 'duct_type'));
      }
      if (!ductElement.length || ductElement.length === 0) {
        issues.push(geo('Length cannot be 0', 'length'));
      }
      const parentName = ductElement.parent_element?.trim();
      if (!parentName) {
        warnings.push(geo('Duct is not assigned to an MVHR unit', 'parent_element'));
      } else if (elementsById) {
        const parentMatches = findNamedElements(parentName, mvhrUnits);
        const parent = parentMatches[0];
        if (parentMatches.length === 0) {
          issues.push(geo(findNamedElements(parentName).length > 0
            ? 'Parent must be a MechanicalVentilation MVHR unit' : 'MVHR unit not found', 'parent_element'));
        } else if (parentMatches.length > 1) {
          issues.push(geo('MVHR unit reference is ambiguous', 'parent_element'));

        } else if ((parent as MechanicalVentilation).vent_type !== 'MVHR') {
          issues.push(geo('Parent ventilation system must use MVHR', 'parent_element'));
        } else if (isMvhrDuctRole(ductElement.duct_type)) {
          collectMvhrDuctTopologyWarnings(linkedMvhrDucts(parent.name), {
            unitPoint: networkPoint3(parent, effectiveFloors()),
            unitLabel: parent.name,
            roles: [ductElement.duct_type],
          }).forEach((warning) => warnings.push(geo(warning.message, 'coordinates')));
        }
      }
      mergeLinearGeometryIssuesFromModel(ductElement);
      break;
    }

    case 'MechanicalVentilationTerminal': {
      const terminalElement = element as MechanicalVentilationTerminal;
      if (!isMvhrTerminalRole((terminalElement as { terminal_type?: unknown }).terminal_type)) {
        issues.push(geo('Terminal Type is required', 'terminal_type'));
      }
      const parentName = terminalElement.parent_element?.trim();
      const hostName = terminalElement.host_element?.trim();
      const parentMatches = parentName ? findNamedElements(parentName, mvhrUnits) : [];
      const hostMatches = hostName ? findNamedElements(hostName, terminalHosts) : [];
      const parent = parentMatches[0];
      const host = hostMatches[0];

      if (!parentName) {
        issues.push(geo('MVHR unit is required', 'parent_element'));
      } else if (elementsById) {
        if (parentMatches.length === 0) {
          issues.push(geo(findNamedElements(parentName).length > 0
            ? 'Parent must be a MechanicalVentilation MVHR unit' : 'MVHR unit not found', 'parent_element'));
        } else if (parentMatches.length > 1) {
          issues.push(geo('MVHR unit reference is ambiguous', 'parent_element'));

        } else if ((parent as MechanicalVentilation).vent_type !== 'MVHR') {
          issues.push(geo('Parent ventilation system must use MVHR', 'parent_element'));
        }
      }

      const manualOrientation = terminalElement.orientation360;
      const manualPitch = terminalElement.pitch;
      if (!hostName) {
        const orientationProblem = numberProblem('Manual external orientation', manualOrientation, ORIENTATION_DEGREES);
        if (orientationProblem) issues.push(geo(orientationProblem, 'orientation360'));
        const pitchProblem = numberProblem('Manual external pitch', manualPitch, PITCH_DEGREES);
        if (pitchProblem) issues.push(geo(pitchProblem, 'pitch'));
      } else if (elementsById) {
        if (hostMatches.length === 0) {
          issues.push(geo(findNamedElements(hostName).length > 0
            ? 'Mounted on must be an external wall or window' : 'Mounted host not found', 'host_element'));
        } else if (hostMatches.length > 1) {
          issues.push(geo('Mounted host reference is ambiguous', 'host_element'));

        }
      }

      const position = deriveMechanicalVentilationTerminalPosition(terminalElement, host, elementsById, context.globalOrientationOffset);
      if (!position) {
        const hasCompleteManualAngles =
          !hostName &&
          typeof manualOrientation === 'number' && Number.isFinite(manualOrientation) &&
          typeof manualPitch === 'number' && Number.isFinite(manualPitch);
        if (hostName || hasCompleteManualAngles) {
          issues.push(geo(
            hostName
              ? 'Terminal position, pitch, and orientation must resolve from the mounted host'
              : 'Manual external terminal position must have a valid height',
            'mid_height_air_flow_path',
          ));
        }
      } else {
        // HEM measures the height from the ventilation zone base, as the CSV writes it; a base the
        // dwelling details cannot settle is not checked, as for windows.
        const base = context.complianceSettings && ventilationZoneBaseFrameFor(elementsForBase, floors, context.complianceSettings)?.drawingZ;
        const height = base === undefined ? undefined : position.mid_height_air_flow_path - base;
        if (height !== undefined && (height < 1 || height > 60)) {
          issues.push(geo('Terminal height must be 1 to 60 m above the ventilation zone base', 'mid_height_air_flow_path'));
        }
      }

      if (elementsById && parent?.type === 'MechanicalVentilation' && (parent as MechanicalVentilation).vent_type === 'MVHR' && isMvhrTerminalRole(terminalElement.terminal_type)) {
        const sameRoleTerminals = linkedMvhrTerminals(parent.name).filter(
          (terminal) => terminal.terminal_type === terminalElement.terminal_type,
        );
        if (sameRoleTerminals.length > 1) {
          issues.push(geo(`MVHR accepts one ${terminalElement.terminal_type} terminal`, 'terminal_type'));
        }
        const matchingDucts = linkedMvhrDucts(parent.name).filter((duct) => duct.duct_type === terminalElement.terminal_type);
        if (matchingDucts.length > 0 && !terminalConnectsToDuctEndpoint(terminalElement, matchingDucts)) {
          warnings.push(geo(`Terminal is not near a ${terminalElement.terminal_type} duct endpoint`, 'coordinates'));
        }
      }
      break;
    }

    case 'WetEmitter': {
      const emitterElement = element as WetEmitter;
      if (!emitterElement.subcategory) {
        issues.push(geo('Emitter type is required', 'subcategory'));
      }
      // The converter stops on any other unit_number (E055); blank is one radiator, and a fan coil then needs n_units (E_FAN_COIL_UNITS).
      if (emitterElement.unit_number !== undefined && !isWholeUnitCount(emitterElement.unit_number)) {
        issues.push(geo(emitterElement.subcategory === 'radiator'
          ? 'Number of units must be a whole number of 1 or more, or blank for one unit'
          : 'Number of units must be a whole number of 1 or more', 'unit_number'));
      }
      // A blank area takes extra_json's emitter_floor_area in the converter (schema check below).
      if (emitterElement.subcategory === 'ufh' && emitterElement.area !== undefined && !(emitterElement.area > 0)) {
        issues.push(geo('Area must be greater than 0', 'area'));
      }
      const linkedSpaceHeatSystemName =
        typeof emitterElement.space_heat_system === 'string'
          ? emitterElement.space_heat_system.trim()
          : '';
      if (!linkedSpaceHeatSystemName) {
        issues.push(geo('Choose its space heating.', 'space_heat_system'));
      } else if (elementsById) {
        const linkedSystemExists = Object.values(elementsById).some((candidate) =>
          candidate.type === 'System'
          && (candidate as System).subcategory === 'SpaceHeatSystem'
          && candidate.name === linkedSpaceHeatSystemName
        );
        if (!linkedSystemExists) {
          issues.push(geo(`Its space heating '${linkedSpaceHeatSystemName}' was not found.`, 'space_heat_system'));
        }
      }
      break;
    }

    case 'WaterPipework': {
      const pipeworkElement = element as WaterPipework;
      if (!pipeworkElement.location) {
        issues.push(geo('Location is required', 'location'));
      }
      if (pipeworkElement.pipework_type !== 'primary' && pipeworkElement.pipework_type !== 'distribution') {
        issues.push(geo('Pipework Type is required: choose primary or distribution', 'pipework_type'));
      }
      if (!pipeworkElement.length || pipeworkElement.length === 0) {
        issues.push(geo('Length cannot be 0', 'length'));
      }
      const runGap = elementsById ? primaryPipeRunGap(pipeworkElement, allElements, effectiveFloors()) : null;
      if (runGap) warnings.push(geo(runGap.message, 'coordinates'));
      mergeLinearGeometryIssuesFromModel(pipeworkElement);
      break;
    }

    case 'Appliance': {
      const applianceElement = element as Appliance;
      const applianceKey =
        typeof applianceElement.appliancekey === 'string' ? applianceElement.appliancekey.trim() : '';
      if (!applianceKey) {
        issues.push(geo('Appliance is required', 'appliancekey'));
      }
      if (complianceValidationEnabled && applianceKey && elementsById) {
        const duplicateAppliances = Object.values(elementsById).filter((candidate) => {
          if (!candidate || candidate.isPlaceholder || candidate.type !== 'Appliance') return false;
          const candidateKey =
            typeof (candidate as Appliance).appliancekey === 'string'
              ? (candidate as Appliance).appliancekey.trim()
              : '';
          return candidateKey === applianceKey;
        });
        if (duplicateAppliances.length > 1) {
          const duplicateNames = duplicateAppliances
            .map((candidate) => candidate.name)
            .filter((name): name is string => typeof name === 'string' && name.trim().length > 0);
          warnings.push(
            fhs(
              `FHS: duplicate appliance key "${applianceKey}" (${duplicateNames.join(', ')}) will collapse to one Appliances.${applianceKey} JSON entry`,
              'appliancekey',
            ),
          );
        }
      }
      break;
    }

    case 'HotWaterDemand': {
      const hotWaterElement = element as HotWaterDemand;
      // The target's own outlet schema decides what is required: a field it defaults is optional,
      // and one it lacks is never asked for.
      const outletFields = hotWaterOutletFields(schemaPort, hotWaterElement.subcategory);
      const outletDefaults = (field: string) => outletFields?.defaults(field) ?? false;
      const outletTakes = (field: string) => outletFields?.takes(field) ?? true;
      if (!hotWaterElement.subcategory) {
        issues.push(geo('Outlet Type is required', 'subcategory'));
      }
      if (hotWaterElement.subcategory === 'Bath' && !outletDefaults('size') && (!hotWaterElement.size || hotWaterElement.size === 0)) {
        issues.push(geo('Size cannot be 0', 'size'));
      }
      if (
        complianceValidationEnabled &&
        hotWaterElement.subcategory === 'Bath' &&
        typeof hotWaterElement.size === 'number' &&
        Number.isFinite(hotWaterElement.size)
      ) {
        const minimumBathSize = minimumFhsBathSizeLitres(numberOfBedrooms);
        if (minimumBathSize !== undefined && hotWaterElement.size < minimumBathSize) {
          warnings.push(fhs(`FHS: increase bath size to at least ${minimumBathSize} L`, 'size'));
        }
      }
      if (
        hotWaterElement.subcategory !== 'InstantElecShower' &&
        hotWaterElement.subcategory !== 'Bath' &&
        !outletDefaults('flowrate') &&
        (!hotWaterElement.flowrate || hotWaterElement.flowrate === 0)
      ) {
        issues.push(geo('Flowrate cannot be 0', 'flowrate'));
      }
      if (hotWaterElement.subcategory === 'MixerShower' && outletTakes('allow_low_flowrate') && typeof hotWaterElement.allow_low_flowrate !== 'boolean') {
        issues.push(geo('Choose Yes or No for Air Pressure Shower', 'allow_low_flowrate'));
      }
      if (hotWaterElement.subcategory === 'InstantElecShower' && !outletDefaults('rated_power') && (!hotWaterElement.rated_power || hotWaterElement.rated_power === 0)) {
        issues.push(geo('Rated Power cannot be 0', 'rated_power'));
      }

      // Core schema range validations (red errors)
      if (hotWaterElement.subcategory === 'OtherWaterUseDetails' && hotWaterElement.flowrate !== undefined) {
        if (hotWaterElement.flowrate < 0.1) {
          issues.push(geo('Flowrate must be at least 0.1 L/min for Other water use', 'flowrate'));
        }
        if (hotWaterElement.flowrate > 15) {
          issues.push(geo('Flowrate cannot exceed 15 L/min', 'flowrate'));
        }
      }
      if (hotWaterElement.subcategory !== 'InstantElecShower' && hotWaterElement.flowrate !== undefined) {
        if (hotWaterElement.flowrate > 15) {
          issues.push(geo('Flowrate cannot exceed 15 L/min', 'flowrate'));
        }
      }
      if (hotWaterElement.subcategory === 'InstantElecShower' && hotWaterElement.rated_power !== undefined) {
        if (hotWaterElement.rated_power > 30) {
          issues.push(geo('Rated Power cannot exceed 30 kW', 'rated_power'));
        }
      }

      // FHS wrapper-specific validations (orange warnings - stricter than schema)
      if (complianceValidationEnabled && hotWaterElement.subcategory === 'MixerShower' && hotWaterElement.flowrate !== undefined) {
        if (hotWaterElement.flowrate < 8.0) {
          warnings.push(fhs('FHS: Shower ≥8 L/min', 'flowrate'));
        }
      }
      break;
    }

    case 'ContextShading': {
      const contextElement = element as ContextShading;
      if (contextElement.shading_type !== 'obstacle' && contextElement.shading_type !== 'overhang') {
        issues.push(geo('Shading Type is required', 'shading_type'));
      }
      // Wholly in stated distant shading quadrants it changes nothing, so its size is not checked.
      const unused = context.unusedContextShading?.includes(contextElement.name) ?? false;
      if (!unused && (typeof contextElement.height !== 'number' || !Number.isFinite(contextElement.height) || contextElement.height <= 0)) {
        issues.push(geo('Height must be greater than 0', 'height'));
      }
      // The converter leaves out a row with a blank angle or distance (E027).
      for (const [field, label] of [['start_angle', 'Start Angle'], ['end_angle', 'End Angle'], ['distance', 'Distance']] as const) {
        if (unused && field === 'distance') continue;
        if (!Number.isFinite(contextElement[field])) issues.push(geo(enterFieldMessage(label), field));
      }
      const others = Object.values(elementsById ?? {}).filter((other) =>
        other.type === 'ContextShading' && other.id !== contextElement.id && !other.isPlaceholder);
      if (others.some((other) => ((other as ContextShading).parent_element || null) !== (contextElement.parent_element || null))) {
        warnings.push(geo('External shading objects use different shading centres. Choose one centre for all of them.', 'parent_element'));
      }
      const touches = "The object touches or overlaps the dwelling's closest wall. HEM needs a distance above 0.";
      const partTouches = (part: { start_angle: number; end_angle: number; distance: number }, fix: string) =>
        `Direction ${part.start_angle}°–${part.end_angle}°: distance is ${part.distance} m. ${touches} ${fix}`;
      // A row with no drawing is its typed values, which the converter takes as written (hand-written
      // files): the field checks above cover it, with its parts.
      if (!contextElement.coordinates?.length) {
        contextElement.parts?.forEach((part, index) => {
          if (!(part.distance > 0) && !unused) issues.push(geo(partTouches(part, 'Enter a distance above 0.'), `parts.${index}.distance`));
        });
        break;
      }
      const elements = Object.values(elementsById ?? {});
      const centre = resolveContextShadingCentre(elements, context.floors ?? [], contextElement.parent_element);
      if (!centre) {
        issues.push(geo(contextElement.parent_element ? 'The default shading centre needs a floor of the dwelling. Draw a floor.' : 'Choose a shading centre.', 'parent_element'));
        break;
      }
      if ('issue' in centre) {
        issues.push(geo(centre.issue, 'parent_element'));
        break;
      }
      const drawnDerivation = deriveContextShading(contextElement, centre, elements, context.globalOrientationOffset ?? 0);
      if (!drawnDerivation) break;
      if ('issue' in drawnDerivation) {
        issues.push(geo(drawnDerivation.issue, 'coordinates'));
        break;
      }
      // A generated neighbour is checked on the parts it keeps, as the sync writes it; one with
      // none left is removed by the next sync.
      const derived = isContextGeneratedElement(contextElement) ? generatedNeighbourDerivation(drawnDerivation) : drawnDerivation;
      if (!derived) break;
      if (!unused) {
        if (derived.parts.length === 1 && !(derived.distance > 0)) {
          issues.push(geo(`Distance is ${derived.distance} m. ${touches} Move it away from the wall.`, 'distance'));
        }
        if (derived.parts.length > 1) {
          derived.parts.forEach((part, index) => {
            if (!(part.distance > 0)) issues.push(geo(partTouches(part, 'Move it away from the wall.'), `parts.${index}.distance`));
          });
        }
        // A warning, never blocking: before the thickness rule the distance ran from the internal line.
        // A thickness the model gives (wall layers, floor, ground floor) needs no message.
        if (derived.parts.some((part) => part.thickness.source === 'none')) {
          warnings.push(geo('The model gives no wall thickness, so the distance is measured from the inside of the wall. Add construction layers to the closest wall, or a wall thickness to the ground floor.', 'distance'));
        }
      }
      break;
    }

    // NEW: InfiltrationVentilation validation
    case 'Vents': {
      const ventsElement = element as Vents;
      if ((!ventsElement.mid_height_air_flow_path || ventsElement.mid_height_air_flow_path === 0) && !leftToTarget(element.type, 'mid_height_air_flow_path')) {
        issues.push(geo('Mid Height Air Flow Path cannot be 0', 'mid_height_air_flow_path'));
      }
      if (!ventsElement.area_cm2 || ventsElement.area_cm2 === 0) {
        issues.push(geo('Area (cm²) cannot be 0', 'area_cm2'));
      }
      // A host that is missing or not a wall or window is the converter's E_HOSTED_ELEMENT_HOST.
      // Two hosts of one name stop the CSV parse (E007) before any element error, so the editor names them.
      if (!ventsElement.parent_element || ventsElement.parent_element.trim() === '') {
        warnings.push(geo('Choose the wall or window it sits in.', 'parent_element'));
      } else if (findNamedElements(ventsElement.parent_element, ventParents).length > 1) {
        issues.push(geo('Parent reference is ambiguous', 'parent_element'));
      }
      if (buildingRegulationsChecks) appendPartFIssuesForElement(ventsElement.id);
      break;
    }

    case 'MechanicalVentilation': {
      const mechVentElement = element as MechanicalVentilation;
      if (!mechVentElement.vent_type || mechVentElement.vent_type.trim() === '') {
        issues.push(geo('Vent Type is required', 'vent_type'));
      }
      pushMechanicalVentilationPerformanceValidation(mechVentElement, issues, warnings);
      const parentName = mechVentElement.parent_element?.trim();
      if (parentName) {
        if (!canMechanicalVentilationInheritHostPlacement(mechVentElement.vent_type)) {
          warnings.push(geo('Parent only applies to hosted MEV fan types', 'parent_element'));
        } else if (elementsById) {
          const parentMatches = findNamedElements(parentName, allElements.filter(isFanHost));
          const point = mechVentElement.coordinates?.length === 1 ? mechVentElement.coordinates[0] : undefined;
          // A missing host is the converter's E_HOSTED_ELEMENT_HOST, shown on the fan.
          if (parentMatches.length === 0) {
            if (findNamedElements(parentName).length > 0) issues.push(geo('Parent must be a wall or roof', 'parent_element'));
          } else if (parentMatches.length > 1) {
            issues.push(geo('Parent reference is ambiguous', 'parent_element'));
          } else if (parentMatches[0]!.coordinates.length >= 3 && !(point && isPointInPolygon2D(point, parentMatches[0]!.coordinates))) {
            // Its height is the roof's at its point (roofFanMidHeight): off the roof it has none.
            issues.push(geo(`Outside ${parentName}: move it onto the roof`, 'coordinates'));
          }
        }
      }
      if (buildingRegulationsChecks) appendPartFIssuesForElement(mechVentElement.id);
      if (mechVentElement.vent_type === 'MVHR' && elementsById) {
        const ducts = linkedMvhrDucts(mechVentElement.name);
        const unitPoint = networkPoint3(mechVentElement, effectiveFloors());
        // An existing building takes MVHR ductwork as the target default, so drawn ducts are not needed.
        const takesDrawnDucts = !takesHemieForm(context);
        const missingRoles = takesDrawnDucts ? MVHR_DUCT_ROLES.filter(
          (role) => !ducts.some((duct) => duct.duct_type === role),
        ) : [];
        if (takesDrawnDucts) collectMvhrDuctTopologyWarnings(ducts, { unitPoint }).forEach((warning) => {
          warnings.push(geo(warning.message));
        });

        const terminals = linkedMvhrTerminals(mechVentElement.name);
        const unfilled = (['intake', 'exhaust'] as const).filter((role) => !terminals.some((terminal) => terminal.terminal_type === role));
        // A linked terminal with no type has its own error ("Terminal Type is required"): until its
        // type is chosen, the unit does not also ask for terminals.
        const untyped = terminals.some((terminal) => !isMvhrTerminalRole(terminal.terminal_type));
        const missingTerminals = untyped ? [] : unfilled;
        // One fault, one item: what the unit still needs linked, ducts and terminals together.
        const missing = [
          ...(missingRoles.length ? [`${LIST_FORMAT.format(missingRoles)} duct${missingRoles.length > 1 ? 's' : ''}`] : []),
          ...(missingTerminals.length ? [`${LIST_FORMAT.format(missingTerminals)} terminal${missingTerminals.length > 1 ? 's' : ''}`] : []),
        ];
        if (missing.length) {
          const message = `MVHR needs linked ${missing.join(', and ')}`;
          // No ducts, or a missing terminal, blocks the run; some duct roles missing is a warning.
          if ((takesDrawnDucts && ducts.length === 0) || missingTerminals.length) {
            issues.push((takesDrawnDucts && ducts.length === 0 && complianceValidationEnabled ? fhs : geo)(message, 'vent_type'));
          } else {
            warnings.push(geo(message));
          }
        }
        for (const role of ['intake', 'exhaust'] as const) {
          const roleTerminals = terminals.filter((terminal) => terminal.terminal_type === role);
          if (roleTerminals.length > 1) {
            issues.push(geo(`MVHR accepts one ${role} terminal`));
          }
          const roleDucts = ducts.filter((duct) => duct.duct_type === role);
          if (
            roleTerminals.length === 1 &&
            roleDucts.length > 0 &&
            !terminalConnectsToDuctEndpoint(roleTerminals[0]!, roleDucts)
          ) {
            warnings.push(geo(`${role} terminal is not near a matching duct endpoint`));
          }
        }
      }
      break;
    }

    case 'CombustionAppliances': {
      const combustionElement = element as CombustionAppliances;
      if (!combustionElement.appliance_type || combustionElement.appliance_type.trim() === '') {
        issues.push(geo('Appliance Type is required', 'appliance_type'));
      }
      if (!combustionElement.exhaust_situation || combustionElement.exhaust_situation.trim() === '') {
        issues.push(geo('Exhaust Situation is required', 'exhaust_situation'));
      }
      if (!combustionElement.fuel_type || combustionElement.fuel_type.trim() === '') {
        issues.push(geo('Fuel Type is required', 'fuel_type'));
      }
      if (!combustionElement.supply_situation || combustionElement.supply_situation.trim() === '') {
        issues.push(geo('Supply Situation is required', 'supply_situation'));
      }
      break;
    }

    case 'OnSiteGeneration': {
      const onSiteElement = element as OnSiteGeneration;
      // Peak power, pitch, orientation, base height, width and height are the HEM schema's: the
      // converter names a blank or out-of-range one on the array (/OnSiteGeneration/<name>/<field>).
      // An existing building's panels state their mounting type: it has no default.
      if (targetRules(context.schemaPort, context.complianceSettings ?? {}).constructionBands && !onSiteElement.extra_json?.mounting_type) {
        issues.push(geo('Mounting type is not set', 'mounting_type'));
      }
      if (
        typeof onSiteElement.pitch === 'number' &&
        onSiteElement.pitch > 0 &&
        onSiteElement.coordinates &&
        onSiteElement.coordinates.length >= 3
      ) {
        pushSelfIntersectingSlopedPolygonWarning(
          onSiteElement.coordinates,
          warnings,
          'PV footprint self-intersects; width, height and footprint area may be misleading',
        );
      }
      // No array of panels gives more than PV_MOST_KWP_PER_M2 for each m² of its width times its height.
      if (
        isPositiveFiniteNumber(onSiteElement.peak_power)
        && isPositiveFiniteNumber(onSiteElement.width)
        && isPositiveFiniteNumber(onSiteElement.height)
      ) {
        const arrayAreaM2 = onSiteElement.width * onSiteElement.height;
        const mostKwp = arrayAreaM2 * PV_MOST_KWP_PER_M2;
        if (onSiteElement.peak_power > mostKwp) {
          warnings.push(geo(
            `Peak power ${formatNumberForIssue(onSiteElement.peak_power)} kWp is too high for ${formatNumberForIssue(arrayAreaM2)} m² of panels. Panels give at most ${formatNumberForIssue(mostKwp)} kWp here. Check the peak power, width and height.`,
            'peak_power',
          ));
        }
      }
      // A panel past its roof's edge: its host roof, or, stretched until its centre is off the roof (no
      // host), the roof it still overlaps.
      if (elementsById && (onSiteElement.coordinates?.length ?? 0) > 0) {
        const roofId = onSiteElement._pvHostRoofId ?? findOverlappedRoofId(onSiteElement, elementsById);
        const roof = roofId ? elementsById[roofId] : undefined;
        if (roof?.type === 'BuildingElementOpaque' && !isPanelFullyOnRoof(onSiteElement, roof as BuildingElementOpaque)) {
          warnings.push(geo(`Panel extends beyond ${roof.name || 'its roof'}`, 'coordinates'));
        }
      }
      // Soft host link: when the panel is attached to a roof, surface non-blocking warnings if
      // the panel hangs off the roof or its (overridden) properties diverge from the roof's.
      if (onSiteElement._pvHostRoofId && elementsById) {
        const host = elementsById[onSiteElement._pvHostRoofId];
        if (host && host.type === 'BuildingElementOpaque') {
          const hostRoof = host as BuildingElementOpaque;
          const hostName = hostRoof.name || 'host roof';
          const derived = deriveFromHostRoof(
            onSiteElement,
            hostRoof,
            floors ? effectiveFloors() : undefined,
            context.globalOrientationOffset,
          );
          const epsAng = 0.5;
          // A base height entered to one decimal (6.3 for 6.32 m) is the same height.
          const epsBh = 0.05;
          if (
            typeof onSiteElement.pitch === 'number' &&
            typeof derived.pitch === 'number' &&
            Math.abs(onSiteElement.pitch - derived.pitch) > epsAng
          ) {
            warnings.push(
              geo(`Pitch differs from ${hostName} (${roundToTwoDecimals(derived.pitch)}°)`, 'pitch'),
            );
          }
          if (
            typeof onSiteElement.orientation360 === 'number' &&
            typeof derived.orientation360 === 'number' &&
            Math.abs(onSiteElement.orientation360 - derived.orientation360) > epsAng
          ) {
            warnings.push(
              geo(
                `Orientation differs from ${hostName} (${roundToTwoDecimals(derived.orientation360)}°)`,
                'orientation360',
              ),
            );
          }
          if (
            typeof onSiteElement.base_height === 'number' &&
            typeof derived.base_height === 'number' &&
            Math.abs(onSiteElement.base_height - derived.base_height) > epsBh
          ) {
            warnings.push(
              geo(
                `Base height differs from ${hostName} surface (${derived.base_height} m)`,
                'base_height',
              ),
            );
          }
        }
      }
      break;
    }

    case 'ElectricBattery': {
      const batteryElement = element as ElectricBattery;
      const capacityProblem = elementSchemaTakesField(schemaPort, 'ElectricBattery', 'capacity')
        ? numberProblem('Capacity', batteryElement.capacity, BATTERY_CAPACITY_KWH) : undefined;
      if (capacityProblem) issues.push(geo(capacityProblem, 'capacity'));
      const efficiencyProblem = elementSchemaTakesField(schemaPort, 'ElectricBattery', 'charge_discharge_efficiency_round_trip')
        ? numberProblem('Round-trip efficiency', batteryElement.charge_discharge_efficiency_round_trip, FRACTION) : undefined;
      if (efficiencyProblem) issues.push(geo(efficiencyProblem, 'charge_discharge_efficiency_round_trip'));
      // Unset is the DESNZ-defined default (outside) for a target that takes the battery's grid inputs.
      const locationDefaulted = !batteryElement.battery_location
        && targetRules(context.schemaPort, context.complianceSettings ?? {}).batteryGridInputs;
      if (!locationDefaulted && batteryElement.battery_location !== 'inside' && batteryElement.battery_location !== 'outside') {
        issues.push(geo('Battery Location must be "inside" or "outside"', 'battery_location'));
      }
      break;
    }

    case 'System': {
      const sysElement = element as System;
      const validSubcategories = [
        'HeatSourceWarmAir',
        'HeatSourceWet',
        'HotWaterSource',
        'HotWaterDemand',
        'InfiltrationVentilation',
        'SpaceCoolSystem',
        'SpaceHeatSystem',
        'WWHRS',
        ZONE_UNCONDITIONED,
      ];
      if (!sysElement.subcategory || !validSubcategories.includes(sysElement.subcategory)) {
        issues.push(geo('Choose a category', 'subcategory'));
      }
      if (sysElement.subcategory === ZONE_UNCONDITIONED && !sysElement.isPlaceholder) {
        const root = rootSchemaFor(context);
        const problems = takesUnconditionedZones(root, takesHemieForm(context))
          ? Object.values(readRecord(readRecord(sysElement.extra_json)[ZONE_UNCONDITIONED])).flatMap((zone) => unconditionedZoneIssues(zone, root))
          : ['This model cannot have unconditioned zones. Delete this row.'];
        // One issue: issues are kept one per field.
        if (problems.length) issues.push(schema(problems.join(' '), 'extra_json'));
        break;
      }
      const preset = sysElement.system_preset;
      const hasPresetName = typeof preset === 'string' && preset.trim() !== '';
      const extraJson = sysElement.extra_json;
      const hasPcdbPayload =
        extraJson &&
        typeof extraJson === 'object' &&
        !Array.isArray(extraJson) &&
        (extraJson as Record<string, unknown>)._pcdb &&
        typeof (extraJson as Record<string, unknown>)._pcdb === 'object' &&
        !Array.isArray((extraJson as Record<string, unknown>)._pcdb);
      const isSpaceHeatSystem = sysElement.subcategory === 'SpaceHeatSystem';
      const hasSpaceHeatSystemPayload = systemElementProvidesSpaceHeatSystem(sysElement);
      if (isSpaceHeatSystem && extraJson && typeof extraJson === 'object' && !Array.isArray(extraJson)) {
        // Core needs [charge, output] pairs; no schema states the inner length, so it fails only at run.
        for (const heater of Object.values((extraJson as Record<string, unknown>).SpaceHeatSystem ?? {})) {
          for (const field of ['dry_core_min_output', 'dry_core_max_output']) {
            const rows = (heater as Record<string, unknown> | null)?.[field];
            if (Array.isArray(rows) && rows.some((row) => !Array.isArray(row) || row.length !== 2)) {
              issues.push(geo(`${resolveFieldLabelContent(field)}: each row needs two values, charge level and power.`, 'system_preset'));
            }
          }
        }
      }
      if (!sysElement.isPlaceholder && isSpaceHeatSystem && !hasSpaceHeatSystemPayload) {
        issues.push(
          geo(
            // A products target (HEM:EPC) has no presets: the heating type and its inputs are what it needs.
            targetRules(schemaPort, context.complianceSettings ?? {}).hemDatabaseProducts
              ? 'This space heating has no heating type. Choose the type, then enter its inputs.'
              : 'This space heating has no inputs. Choose a preset, or enter its inputs in Advanced.',
            'system_preset',
          ),
        );
      }
      if (
        !sysElement.isPlaceholder &&
        !hasPresetName &&
        !hasPcdbPayload &&
        // A products target (EPC) has no library presets: its systems take products.
        !targetRules(schemaPort, context.complianceSettings ?? {}).hemDatabaseProducts &&
        !(isSpaceHeatSystem && !hasSpaceHeatSystemPayload)
      ) {
        warnings.push(
          geo(
            'No system preset selected — pick a library preset or complete required fields in Advanced',
            'system_preset',
          ),
        );
      }
      const ecaasOnlyProducts = ecaasOnlyProductLabels(extraJson);
      if (ecaasOnlyProducts.length > 0) {
        warnings.push(geo(ecaasOnlyProductMessage(ecaasOnlyProducts), 'extra_json'));
      }
      if (elementsById && !sysElement.isPlaceholder) {
        const hasExhaustAirHeatPump = [...heatSourceWetReferenceMap([sysElement]).values()].some(
          (source) => source.type === 'HeatPump' &&
            ['ExhaustAirMEV', 'ExhaustAirMVHR', 'ExhaustAirMixed'].includes(String(source.source_type)),
        );
        if (hasExhaustAirHeatPump) {
          const ventTypes = Object.values(elementsById).flatMap((candidate) => {
            if (candidate.isPlaceholder) return [];
            const extra = readRecord(candidate.extra_json);
            if (candidate.type === 'MechanicalVentilation') {
              return [candidate.vent_type ?? extra.vent_type];
            }
            if (candidate.type !== 'System' || candidate.subcategory !== 'InfiltrationVentilation') return [];
            const ventilation = readRecord(extra.InfiltrationVentilation);
            return Object.values(readRecord(ventilation.MechanicalVentilation)).map((unit) => readRecord(unit).vent_type);
          });
          // HEM rejects any incompatible unit, even alongside compatible ventilation.
          if (ventTypes.some((type) => type === 'Intermittent MEV' || type === 'Decentralised continuous MEV')) {
            issues.push(geo('Exhaust-air heat pumps cannot be combined with Intermittent MEV or Decentralised continuous MEV', 'extra_json'));
          } else if (!ventTypes.some((type) => type === 'Centralised continuous MEV' || type === 'MVHR')) {
            issues.push(geo('Exhaust-air heat pumps require Centralised continuous MEV or MVHR ventilation', 'extra_json'));
          }
        }
      }
      if (elementsById) {
        for (const msg of duplicateSystemDefinitionMessagesForElement(
          element,
          Object.values(elementsById),
          !!complianceValidationEnabled,
        )) {
          issues.push(geo(msg, 'extra_json'));
        }
      }
      break;
    }
  }

  // Schema checks are an explicit host capability. The Community composition may
  // omit them while retaining all schema-independent geometry validation.
  // A ventilation system's type decides its inputs: until it is chosen, "Vent Type is required" is the one message.
  const ventTypeUnchosen = element.type === 'MechanicalVentilation' && !(element as MechanicalVentilation).vent_type?.trim();
  if (schemaPort.availability === 'available' && !ventTypeUnchosen) {
    const schemaSubtype = schemaPort.getSchemaSubtypeForElementData(
      element.type,
      element as unknown as Record<string, unknown>,
    );

    // The selected target decides the schema; turning compliance checks off never switches it.
    const schemaMode = targetSchemaMode(schemaPort);
    const activeSubschema = schemaPort.getElementSubschema(schemaMode, element.type, schemaSubtype);
    if (activeSubschema) {
      const elementData = element as unknown as Record<string, unknown>;
      const extraJson = readRecord(elementData.extra_json);
      const opaqueFabricVariant =
        element.type === 'BuildingElementOpaque'
          ? classifyOpaqueFabricVariantFromElement(elementData as Record<string, unknown>)
          : undefined;
      const issueFactory = complianceValidationEnabled ? fhs : schema;
      const schemaProperties = readRecord(activeSubschema.properties);
      const requiredFields: string[] = Array.isArray(activeSubschema.required)
        ? activeSubschema.required.filter((field): field is string => typeof field === 'string')
        : [];
      const conditionalRequiredFields = schemaPort.getConditionalRequiredFields(
        schemaMode,
        element.type,
        elementData,
        schemaSubtype,
      );
      const reportedFields = new Set(issues.map((issue) => issue.fieldKey));
      const rules = targetRules(schemaPort, context.complianceSettings ?? {});
      const hiddenFields = new Set([...(rules.hiddenFields[element.type] ?? []), ...(rules.optionalFields[element.type] ?? []),
        ...(schemaSubtype ? rules.optionalFields[`${element.type}:${schemaSubtype}`] ?? [] : [])]);
      // A schema that takes the U-value or the thermal resistance, not both (`oneOf`): one message, not a "required" on one of them.
      const takesUOrR = Array.isArray(activeSubschema.allOf)
        && activeSubschema.allOf.some((block) => !block?.if && Array.isArray(block?.oneOf)
          && block.oneOf.some((branch: { required?: string[] }) => branch.required?.includes('thermal_resistance_construction')));
      const stated = (field: string) => {
        const value = elementData[field] ?? extraJson[field];
        return value !== undefined && value !== null && value !== '';
      };
      let allRequiredFields = [...new Set([...requiredFields, ...conditionalRequiredFields])];
      // A wall's, roof's or partition's layers give its U-value and resistance: the converter derives them.
      const layersGiveUR = element.type !== 'BuildingElementGround' && !!parseVulcanAssemblyV1FromExtraJson(extraJson);
      if (layersGiveUR) allRequiredFields = allRequiredFields.filter((field) => field !== 'u_value' && field !== 'thermal_resistance_construction');
      // A PV array on another array's inverter: that array must be a PV array with its own inverter.
      const sharedWith = element.type === 'OnSiteGeneration' ? extraJson.inverter_shared_with : undefined;
      const pvSharesAHostInverter = typeof sharedWith === 'string' && !!sharedInverterHost(element, Object.values(elementsById ?? {}));
      if (typeof sharedWith === 'string' && !pvSharesAHostInverter) {
        issues.push(issueFactory(`It shares the inverter of '${sharedWith}', which is not a PV array with its own inverter. Choose its inverter.`, 'inverter_shared_with'));
      }
      // Shared PV: the dwelling's share is a percentage above 0, at most 100.
      const share = element.type === 'OnSiteGeneration' ? extraJson.dwelling_share : undefined;
      if (share !== undefined && !(typeof share === 'number' && share > 0 && share <= 100)) {
        issues.push(issueFactory('Enter the share for this dwelling as a percentage above 0, at most 100.', 'dwelling_share'));
      }
      if (takesUOrR) {
        allRequiredFields = allRequiredFields.filter((field) => field !== 'thermal_resistance_construction');
        // Layers give both (the converter derives them): nothing to state.
        const both = !layersGiveUR && stated('u_value') && stated('thermal_resistance_construction');
        // Neither stated is a missing input: the target's live check says whether the run needs one.
        const neither = !rules.liveTargetCheck && !layersGiveUR && !stated('u_value') && !stated('thermal_resistance_construction') && !hiddenFields.has('u_value')
          && !(context.defaultsLookup?.hasDefaultValue ?? hasDefaultValue)('u_value', element.type, activeSubschema as unknown as { properties?: Record<string, { default?: unknown } | undefined> }, undefined, opaqueFabricVariant);
        if (neither) issues.push(issueFactory('Enter the U-value or the thermal resistance.', 'u_value'));
        if (both) issues.push(issueFactory('Enter the U-value or the thermal resistance, not both.', 'u_value'));
      }
      // Construction bands: a heat capacity band the element's construction has no value for.
      const heatCapacity = elementData.areal_heat_capacity ?? extraJson.areal_heat_capacity;
      if (rules.constructionBands && typeof heatCapacity === 'string') {
        const bands = hemieHeatCapacityBands(hemieConstructionType(element, Object.values(elementsById ?? {}), statedBuildType(context.complianceSettings)));
        if (bands && !bands.includes(heatCapacity)) {
          issues.push(schema(bands.length
            ? `Areal heat capacity '${heatCapacity}' does not apply here. Choose ${bands.slice(0, -1).join(', ')} or ${bands[bands.length - 1]}, or enter a number in J/m²·K.`
            : `Enter the areal heat capacity as a number in J/m²·K.`, 'areal_heat_capacity'));
        }
      }

      // A floor with no type yet: a field only some floor types take waits for the type.
      const requiredByEveryFloorType = element.type === 'BuildingElementGround' && !schemaSubtype
        ? (Object.keys(GROUND_FLOOR_TYPE_LABELS) as string[])
          .map((floorType) => schemaPort.getElementSubschema(schemaMode, element.type, floorType)?.required)
          .reduce<Set<string> | null>((common, required) => {
            const fields = new Set(Array.isArray(required) ? required.filter((f): f is string => typeof f === 'string') : []);
            return common ? new Set([...common].filter((f) => fields.has(f))) : fields;
          }, null)
        : null;
      // A live target check owns which inputs block the run (its items show on the element):
      // the schema's required list stands in only without one.
      for (const field of rules.liveTargetCheck ? [] : allRequiredFields) {
        // The converter builds it from other inputs, or the target hides it or leaves it optional:
        // no panel asks for it, so it is never "Enter the …".
        if (converterBuilds(element.type, field) || hiddenFields.has(field)) continue;
        // A pipe or duct with no insulation (0 mm) takes its conductivity and a surface that is not
        // reflective from the converter (`insulation_facts`).
        if ((element.type === 'WaterPipework' || element.type === 'MechanicalVentilationDuctwork')
          && ['insulation_thermal_conductivity', 'surface_reflectivity', 'reflective'].includes(field)
          && extraJson?.insulation_thickness_mm === 0) continue;
        if (rules.constructionBands && existingBuildingIgnores(element, field)) continue;
        // A PV array on another array's inverter states no inverter of its own (one system).
        if (pvSharesAHostInverter && field.startsWith('inverter_')) continue;
        if (requiredByEveryFloorType && field !== 'floor_type' && !requiredByEveryFloorType.has(field)) continue;
        // Check if field exists in element directly or in extra_json
        // Also check for null/undefined values (they count as missing)
        // NOTE: OnSiteGeneration has a naming collision:
        // - In GeometryCanvas state, element.type is the element-kind (e.g. "OnSiteGeneration")
        // - In the FHS schema, OnSiteGeneration.<name>.type is the PV system kind and must be "PhotovoltaicSystem"
        // In the UI we store the PV system kind as generation_type, so map it here for schema checks.
        const isOnSiteTypeCollision = element.type === 'OnSiteGeneration' && field === 'type';
        const fieldValue = isOnSiteTypeCollision
          ? (elementData.generation_type ?? extraJson.generation_type ?? extraJson.type)
          : (
            element.type === 'BuildingElementOpaque' && field === 'area'
                    ? (elementsById ? getElementEffectiveArea(element, elementsById, effectiveFloors(), context.globalOrientationOffset) : elementData[field] ?? extraJson[field])
              : (elementData[field] ?? extraJson[field])
          );
        const hasField = isOnSiteTypeCollision
          ? (('generation_type' in elementData) || (extraJson && ('generation_type' in extraJson || 'type' in extraJson)))
          : (field in elementData || (extraJson && field in extraJson));
        const hasValue = requiredSchemaFieldHasValue(
          field,
          hasField,
          fieldValue,
          { properties: schemaProperties },
        );

        if (!hasValue) {
          // A blank cell in the element's own CSV column takes nothing from the defaults template,
          // and nor does any field of a row the converter builds alone (ROW_ONLY_ELEMENT_TYPES).
          const fromRow = isOnSiteTypeCollision || isElementCsvColumn(element.type, field) || ROW_ONLY_ELEMENT_TYPES.has(element.type);
          if (fromRow && derivedFromOwnColumns(element, field, context.globalOrientationOffset, elementsById)) continue;
          // A field-specific check above already reports it.
          if (reportedFields.has(field)) continue;
          // While defaults are still loading, assume template defaults exist to
          // avoid showing false "required" errors that disappear once defaults arrive.
          const fromTemplate = !fromRow;
          if (defaultsLoading && fromTemplate) continue;

          // Check if field has a default value (from defaults template or schema)
          // If a default exists, don't add a validation issue (defaults will be applied)
          // For MechanicalVentilation, pass vent_type as subtype to filter defaults correctly
          const hasDefault = fromTemplate && (context.defaultsLookup?.hasDefaultValue ?? hasDefaultValue)(
            field,
            element.type,
            activeSubschema as unknown as {
              properties?: Record<string, { default?: unknown } | undefined>;
            },
            element.type === 'MechanicalVentilation' ? schemaSubtype : undefined,
            opaqueFabricVariant,
          );

          if (!hasDefault) {
            // Format field name for display (convert snake_case to Title Case)
            // Name the field as its form label shows it, unit included (e.g. "Thickness Walls (m)").
            const presentation = resolveFieldPresentation({
              mode: schemaMode,
              propertyKey: field,
              elementType: element.type,
              label: resolveFieldLabelContent(field, undefined, element.type),
            }, schemaPort);
            const unit = fieldUnitForAdornment(presentation);
            // The form shows a stopped fan's leakage as its two parts (DirectAdvancedFields), so name those.
            const displayName = field === 'leakage_when_stopped'
              ? ['back_draught_protection', 'diameter'].map((part) => resolveFieldLabelContent(part, undefined, element.type)).join(' and ')
              : unit ? `${presentation.label} (${unit})` : presentation.label;
            issues.push(issueFactory(enterFieldMessage(displayName, missingFieldKindFor(field, schemaMode, schemaProperties[field])), field));
          }
        }
      }

      // Additionally validate schema constraints (min/max/enum/etc.) for any values
      // the user has set. This catches cases that are not "missing required fields"
      // but still fail active-schema validation on save.
      for (const [field, fieldSchema] of Object.entries(schemaProperties)) {
        const isOnSiteTypeCollision = element.type === 'OnSiteGeneration' && field === 'type';
        const fieldValue = isOnSiteTypeCollision
          ? (elementData.generation_type ?? extraJson.generation_type ?? extraJson.type)
          : (
            element.type === 'BuildingElementOpaque' && field === 'area'
                  ? (elementsById ? getElementEffectiveArea(element, elementsById, effectiveFloors(), context.globalOrientationOffset) : elementData[field] ?? extraJson[field])
              : (elementData[field] ?? extraJson[field])
          );
        if (fieldValue === null || fieldValue === undefined) continue;
        // A joined bay floor's area is added to its ground floor's: the floor's own limits do not apply to it.
        if (joinedGround && (field === 'area' || field === 'total_area')) continue;
        // A wall's area comes from its width and height: with no height, the height message says it.
        if (element.type === 'BuildingElementOpaque' && field === 'area' && fieldValue === 0 && !(Number(elementData.height) > 0)) continue;

        // Only run AJV validation for fields that actually declare constraints,
        // to keep this lightweight.
        const fs = readRecord(fieldSchema);
        const hasConstraints =
          fs.minimum !== undefined ||
          fs.maximum !== undefined ||
          fs.exclusiveMinimum !== undefined ||
          fs.exclusiveMaximum !== undefined ||
          (Array.isArray(fs.enum) && fs.enum.length > 0);

        if (!hasConstraints) continue;
        // An existing building takes a basement wall height of 0 (a basement wholly below ground).
        if (field === 'height_basement_walls' && fieldValue === 0 && takesHemieForm(context)) continue;

        const v = schemaPort.validateProperty(
          schemaMode,
          element.type,
          schemaSubtype,
          field,
          fieldValue,
        );
        if (!v.valid && v.errors && v.errors.length > 0) {
          // The field's label as the editor shows it (one owner), not its key.
          const displayName = resolveFieldLabelContent(field, undefined, element.type);
          issues.push(issueFactory(`${displayName} — ${v.errors[0]}`, field));
        }
      }
    }
  }

  // FHS strict: areal heat capacity on fabric elements must be a class on the target's scale, unless the
  // target takes a number for the element type (the schema then states its range).
  // Use the same effective value as the construction table / HEM merge: extra_json, assembly envelope,
  // then project defaults_template (via getDefaultValueForElementField inside effectiveFabricDisplayValues).
  const fabricTypesForArealHeat = [
    'BuildingElementOpaque',
    'BuildingElementGround',
    'BuildingElementAdjacentConditionedSpace',
    'BuildingElementAdjacentUnconditionedSpace_Simple',
    'BuildingElementPartyWall',
  ];
  const arealWrite = arealHeatCapacityWrite(targetRules(context.schemaPort, context.complianceSettings ?? {}).arealHeatCapacity, element.type);
  if (
    complianceValidationEnabled &&
    !defaultsLoading &&
    arealWrite !== 'number' &&
    fabricTypesForArealHeat.includes(element.type)
  ) {
    const eff = effectiveFabricDisplayValues(element, arealWrite, context.defaultsLookup);
    const kJ = eff.arealHeat_kJ_m2K;
    if (kJ != null && Number.isFinite(kJ)) {
      const ahc = kJ * 1000;
      if (!matchesArealHeatCapacityClass(ahc, arealWrite)) {
        const values = Object.values(AREAL_HEAT_CAPACITY_CLASSES[arealWrite]).map((v) => v.toLocaleString('en-GB')).join(' / ');
        issues.push(
          fhs(
            `FHS: areal heat capacity must be one of ${values} J/(m²·K) (effective ${Math.round(ahc)})`,
            'areal_heat_capacity',
          ),
        );
      }
    }
  }

  // method-note: fhs-thermal-mass-class
  // A class target reads its lightest class as that class's value, so an element whose layers (or
  // a number set aside when the target changed) give less runs with more thermal mass than it has.
  if (arealWrite !== 'number' && fabricTypesForArealHeat.includes(element.type)) {
    const lightWarning = belowLightestClassWarning(readRecord((element as { extra_json?: unknown }).extra_json), arealWrite);
    if (lightWarning) warnings.push(geo(lightWarning, 'areal_heat_capacity'));
  }

  if (dbg) {
    const dt = performance.now() - t0;
    // Keep a tiny counter on the debug object (stored on window) so it survives HMR.
    dbg.calls = (dbg.calls ?? 0) + 1;
    dbg.ms = (dbg.ms ?? 0) + dt;
    const every = dbg.logEvery ?? 200;
    if (dbg.calls % every === 0) {
      console.info('[validateElement][debug]', {
        calls: dbg.calls,
        msTotal: Math.round(dbg.ms),
        msAvg: Math.round((dbg.ms / dbg.calls) * 1000) / 1000,
        last: { type: element.type, name: element.name, hasContext: !!elementsById },
      });
    }
  }

  // A typed u_value vs thermal_resistance_construction: HEM stores construction R (layers only); U
  // includes ISO 13789 surface resistances. Ground / soil paths use a different U↔R relationship — skip.
  const layeredConstructionFabricTypes = [
    'BuildingElementOpaque',
    'BuildingElementTransparent',
    'BuildingElementAdjacentConditionedSpace',
    'BuildingElementAdjacentUnconditionedSpace_Simple',
    'BuildingElementPartyWall',
  ];
  // An element on Layers takes U and R from its layers (derived, not stored): no mismatch to raise.
  const onLayers = !!parseVulcanAssemblyV1FromExtraJson((element as { extra_json?: unknown }).extra_json);
  if (layeredConstructionFabricTypes.includes(element.type) && !onLayers) {
    const elData = element as unknown as Record<string, unknown>;
    const extra = readRecord(elData.extra_json);
    const rValue = elData.thermal_resistance_construction ?? extra.thermal_resistance_construction;
    const uValue = elData.u_value ?? extra.u_value;
    if (
      typeof rValue === 'number' && Number.isFinite(rValue) && rValue > 0 &&
      typeof uValue === 'number' && Number.isFinite(uValue) && uValue > 0
    ) {
      const pitchRaw = elData.pitch ?? extra.pitch;
      const pitchDeg =
        typeof pitchRaw === 'number' && Number.isFinite(pitchRaw) ? pitchRaw : 90;
      const { u: expectedU } = computeOpaqueUAndTotals(rValue, pitchDeg);
      if (Math.abs(uValue - expectedU) >= 0.02) {
        const fmtU = roundToTwoDecimals(expectedU).toFixed(2);
        const fmtR = roundToTwoDecimals(rValue).toFixed(2);
        warnings.push(
          geo(
            `U/R mismatch — expected U≈${fmtU} W/m²·K from construction R=${fmtR} m²·K/W (incl. ISO 13789 surface resistances)`,
            'u_value',
          ),
        );
      }
    }
  }

  // Warning checks (only if elementsById is provided for context)
  if (elementsById) {
    // Check for FHS zone consolidation warning
    // This warning appears on elements in zones that will be consolidated
    if (element.zoneId && !element.isPlaceholder) {
      if (complianceValidationEnabled) {
        const realZones = zones.filter(z => !z.isPlaceholder);
        if (realZones.length > 1) {
          // FHS consolidation keeps the first defined real zone.
          const firstZone = realZones[0];
          const elementZone = zones.find(z => z.id === element.zoneId);

          // If this element belongs to a zone that will be consolidated (not the first zone)
          if (elementZone && elementZone.id !== firstZone.id) {
            warnings.push(geo(`"${elementZone.name}"→"${firstZone.name}" (FHS)`, 'zoneId'));
          }
        }
      }
    }

    if (element.type === 'BuildingElementGround' && !element.isPlaceholder) {
      const ground = element as BuildingElementGround;
      // A non-basement ground element drawn on an upper canvas storey is almost always a legacy
      // room-tool artefact — it exports ground-contact fabric on a floor that isn't the ground.
      // Basements (z < 0) and the ground storey (z = 0) never warn.
      if (!isBasementGroundElement(ground)) {
        const canvasFloorZ = getElementCanvasFloorZValue(element, floors);
        if (canvasFloorZ !== undefined && canvasFloorZ >= 1) {
          warnings.push(
            geo(
              'Ground-contact floor above the ground storey — change the element type if this should be an internal or exposed floor',
            ),
          );
        }
      }
    }

    // Windows, rooflights and doors without parents. A drawn opening with no host adds its area
    // without removing it from any wall or roof, so the engine input is wrong: block it.
    if (element.type === 'BuildingElementTransparent' ||
        (element.type === 'BuildingElementOpaque' && (element as BuildingElementOpaque).is_external_door)) {
      if (!element.parent_element || element.parent_element.trim() === '') {
        if (element.coordinates?.length) {
          // What is wrong, then what to do: the On row (a window) or Parent element (a door) sets it.
          issues.push(geo(element.type === 'BuildingElementTransparent'
            ? 'Pick the wall or roof this window is on. Until then it isn\'t taken off any wall\'s area.'
            : 'Pick the wall this door is in. Until then it isn\'t taken off any wall\'s area.', 'parent_element'));
        } else {
          warnings.push(geo('Choose the wall or roof it sits in.', 'parent_element'));
        }
      } else if (elementsById && element.coordinates?.length === 2) {
        // A wall opening must lie on its wall, as a rooflight must lie on its roof.
        const parent = Object.values(elementsById).find((candidate) => candidate.name === element.parent_element);
        if (parent?.type === 'BuildingElementOpaque' && parent.coordinates?.length === 2) {
          if (!isOpeningWithinWallLine(element, parent)) {
            issues.push(geo(`Opening extends beyond ${parent.name}`, 'coordinates'));
          } else {
            const outsideFace = openingOutsideWallFaceIssue(element, parent, effectiveFloors());
            if (outsideFace) issues.push(geo(outsideFace, 'base_height'));
          }
        }
      }
    }

    const floorControlParent = getFloorControlParentElement(element, elementsById);
    const parentControlledFloorZ = getParentControlledFloorZ(element, elementsById, floors);
    if (floorControlParent && parentControlledFloorZ !== undefined) {
      const hasExplicitFloorId = typeof element.floorId === 'string' && element.floorId.trim() !== '';
      const canCompareFloor =
        !preservesCoordinateZForParentControlledFloor(element) || hasExplicitFloorId;
      const elementFloorZ = canCompareFloor ? getElementCanvasFloorZValue(element, floors) : undefined;
      if (elementFloorZ !== undefined && Math.floor(elementFloorZ) !== Math.floor(parentControlledFloorZ)) {
        warnings.push(
          geo(
            `Floor is inherited from parent ${floorControlParent.name || 'element'}`,
            'floorId',
          ),
        );
      }
    }

    // A bay's or conservatory's members are drawn by the part, not snapped by hand.
    const drawnByPart = getHemieBundle(element) !== null;
    // Warning 2: BuildingElementOpaque (line type) not external doors missing snaps
    if (element.type === 'BuildingElementOpaque' && !drawnByPart) {
      const opaque = element as BuildingElementOpaque;
      if (!opaque.is_external_door && opaque.coordinates && opaque.coordinates.length === 2) {
        const snappedCount = getWallSupportedSnappedVertices(opaque, elementsById).size;
        if (snappedCount < 2) {
          warnings.push(geo('Its ends do not meet other walls. Snap them to the walls it joins.'));
        }
      }
    }

    // Warning 3: Ground elements overlapping on multiple floors
    if (element.type === 'BuildingElementGround' && element.coordinates && element.coordinates.length >= 3) {
      const elementZ = element.coordinates[0]?.z;
      for (const otherId of Object.keys(elementsById)) {
        const other = elementsById[otherId];
        if (other.id === element.id || other.type !== 'BuildingElementGround' || !other.coordinates || other.coordinates.length < 3) continue;
        const otherZ = other.coordinates[0]?.z;
        // Check if same x,y position but different z (different floors)
        if (otherZ !== elementZ && elementZ > otherZ) {
          // Simple bounding box check for overlap
          const xs1 = element.coordinates.map(c => c.x);
          const ys1 = element.coordinates.map(c => c.y);
          const xs2 = other.coordinates.map(c => c.x);
          const ys2 = other.coordinates.map(c => c.y);
          const minX1 = Math.min(...xs1); const maxX1 = Math.max(...xs1);
          const minY1 = Math.min(...ys1); const maxY1 = Math.max(...ys1);
          const minX2 = Math.min(...xs2); const maxX2 = Math.max(...xs2);
          const minY2 = Math.min(...ys2); const maxY2 = Math.max(...ys2);
          if (!(maxX1 < minX2 || maxX2 < minX1 || maxY1 < minY2 || maxY2 < minY1)) {
            warnings.push(geo('Another ground floor lies under this one. Only the lowest floor touches the ground: make this one an internal or exposed floor.'));
            break;
          }
        }
      }
    }

    // Warning 4: Polygon objects with unsnapped vertices (only for specific element types)
    const polygonCapableTypes = [
      'BuildingElementOpaque',
      'BuildingElementGround',
      'BuildingElementAdjacentConditionedSpace',
      'BuildingElementAdjacentUnconditionedSpace_Simple',
      'BuildingElementPartyWall',
    ];
    if (!drawnByPart && element.coordinates && element.coordinates.length >= 3 && polygonCapableTypes.includes(element.type)) {
      const shape = getElementShape(element);
      if (shape === 'polygon') {
        const snappedCount = getWallSupportedSnappedVertices(element, elementsById).size;
        const totalVertices = element.coordinates.length;
        if (snappedCount < totalVertices) {
          warnings.push(geo(`${totalVertices - snappedCount} corners do not meet the walls. Snap them to the walls.`));
        }
      }
    }

    // Warning 5: base_height on upper floors should sit inside the storey it belongs to.
    // - Below the slab → the user likely entered a height-above-floor instead of an absolute height.
    // - Above the storey ceiling → either the element is on the wrong floor or the floor heights need adjusting.
    // - Fabric whose projected top edge clears the ceiling → flagged separately so users can correct
    //   either the element height/pitch or the storey height in the floor picker.
    // Adjacent/party types are excluded — HEM has no fabric base_height there; optional `_base_height` / base_height is for 3D plot only.
    if (floors && floors.length > 0) {
      const fabricWithBaseHeight = ['BuildingElementOpaque', 'BuildingElementTransparent'] as const;
      if (fabricWithBaseHeight.includes(element.type as (typeof fabricWithBaseHeight)[number]) && !element.isPlaceholder && !isBundlePart(element)) {
        const coords = element.coordinates;
        if (coords && coords.length > 0) {
          const z = coords[0].z;
          if (typeof z === 'number' && Number.isFinite(z)) {
            const floorZIndex = Math.floor(z);
            const bh = (element as { base_height?: unknown }).base_height;
            const hasBaseHeight = typeof bh === 'number' && Number.isFinite(bh);
            // The storey's own walls set its base, so judge this element against the stack below, not against itself.
            const effFloors = effectiveFloors().map(floor => (floor.zIndex === floorZIndex ? { ...floor, wallBase: undefined } : floor));
            if (floorZIndex !== 0 && hasBaseHeight) {
              const plate = calculateDerivedBaseHeight(z, effFloors);
              const TOL = 0.05;
              if ((bh as number) + TOL < plate) {
                warnings.push(
                  geo(
                    `Base height ${bh} m < slab ~${plate} m — use height above ground`,
                    'base_height',
                  ),
                );
              }
            }
            if (hasBaseHeight) {
              const floor = floors.find((f) => f.zIndex === floorZIndex);
              if (floor) {
                const storey = getEffectiveStoreyHeight(floor, allElements);
                if (storey > 0) {
                  const plate = calculateDerivedBaseHeight(z, effFloors);
                  const ceiling = plate + storey;
                  const TOL = 0.05;
                  if ((bh as number) > ceiling + TOL) {
                    warnings.push(
                      geo(
                        `Base height ${bh} m > storey ceiling ~${roundToTwoDecimals(ceiling)} m`,
                        'base_height',
                      ),
                    );
                  }
                  const elementHeight = (element as { height?: unknown }).height;
                  // A cold loft's roof rises above the storey it is drawn on, outside the dwelling.
                  if (
                    (element as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof !== true &&
                    typeof elementHeight === 'number' &&
                    Number.isFinite(elementHeight) &&
                    elementHeight > 0
                  ) {
                    const verticalHeight = projectedVerticalHeightForStoreyCheck(
                      element as { pitch?: unknown },
                      elementHeight,
                    );
                    const top = (bh as number) + verticalHeight;
                    // A storey wall is checked against the storey above (wallIntoStoreyAboveMessage):
                    // on the top storey, or with no storey above, it may rise as a gable or vault.
                    if (top > ceiling + TOL && !isVerticalLineWall(element)) {
                      warnings.push(
                        geo(
                          `Top of element ~${roundToTwoDecimals(top)} m > storey ceiling ~${roundToTwoDecimals(ceiling)} m`,
                          'height',
                        ),
                      );
                    }
                  }
                }
              }
            }
            if (element.type === 'BuildingElementOpaque' && isExternalLineWall(element) && allElements.length > 0) {
              const suspendedTarget = findSuspendedGroundSurfaceForLineElement(element, allElements);
              if (suspendedTarget) {
                const baseEl = elementBaseElevationMForTb(element, effFloors);
                if (Math.abs(baseEl - suspendedTarget.surfaceM) > SUSPENDED_FLOOR_BASE_HEIGHT_TOLERANCE_M) {
                  warnings.push(
                    geo(
                      `Base height should match suspended floor upper surface ~${roundToTwoDecimals(suspendedTarget.surfaceM)} m`,
                      'base_height',
                    ),
                  );
                }
              }
              const basementTarget = findLinkedBasementGroundForLineElement(element, allElements);
              if (basementTarget) {
                const baseEl = elementBaseElevationMForTb(element, effFloors);
                if (Math.abs(baseEl - basementTarget.targetBaseHeightM) > SUSPENDED_FLOOR_BASE_HEIGHT_TOLERANCE_M) {
                  const targetLabel = basementTarget.ground.floor_type === 'Unheated_basement'
                    ? 'unheated basement wall height above ground'
                    : 'basement floor surface';
                  warnings.push(
                    geo(
                      `Base height should match ${targetLabel} ~${roundToTwoDecimals(basementTarget.targetBaseHeightM)} m`,
                      'base_height',
                    ),
                  );
                }
              }
            }
          }
        }
      }
    }
  }

  const label = element.name && element.name.trim()
    ? `${element.name.trim()} (${element.type})`
    : element.type;
  const prefix = label ? `${label}: ` : '';
  const withPrefix = (item: ValidationIssue): ValidationIssue => ({
    ...item,
    message: prefix ? `${prefix}${item.message}` : item.message,
  });
  const host = context.hostFindings;
  const withHost = withHostFindings(issues, warnings, host?.elements?.[element.id], host?.blockingWarnings);
  const prefixedIssues = withHost.issues.map(withPrefix);
  const prefixedWarnings = [...withHost.warnings, ...(host?.elementWarnings?.[element.id] ?? []),
    ...(context.heatingSizingWarnings?.get(element.id) ?? [])].map(withPrefix);

  const deduplicateByFieldKey = (items: ValidationIssue[]): ValidationIssue[] => {
    const sourcePriority: Record<ValidationSource, number> = { geometry: 0, schema: 1, fhs: 2, sizing: 3 };
    const byFieldKey = new Map<string, ValidationIssue>();
    const noFieldKey: ValidationIssue[] = [];
    for (const item of items) {
      if (!item.fieldKey) {
        noFieldKey.push(item);
        continue;
      }
      const existing = byFieldKey.get(item.fieldKey);
      if (!existing || sourcePriority[item.source] < sourcePriority[existing.source]) {
        byFieldKey.set(item.fieldKey, item);
      }
    }
    return [...byFieldKey.values(), ...noFieldKey];
  };
  const dedupedIssues = deduplicateByFieldKey(prefixedIssues);
  const dedupedWarnings = deduplicateByFieldKey(prefixedWarnings);

  return {
    hasIssues: dedupedIssues.length > 0,
    issues: dedupedIssues,
    hasWarnings: dedupedWarnings.length > 0,
    warnings: dedupedWarnings,
    hasMissingElements: false,
    missingElements: []
  };
};

export type GeometryValidationSummary = {
  warnings: string[];
  criticalIssues: string[];
  missingElements: MissingElement[];
};

export const collectGeometryValidation = (
  zones: Zone[],
  elements: Element[],
  options: {
    schemaPort: GeometrySchemaPort;
    floors?: Floor[];
    spaceLabels?: SpaceLabel[];
    partOActiveCoolingRequired?: boolean;
    partFContext?: PartFDetectionContext;
    defaultsLoading?: boolean;
    junctionPsiWorkspaceByType?: Record<string, number>;
    complianceSettings?: GlobalSettingsShape;
    globalOrientationOffset?: number;
  },
): GeometryValidationSummary => {
  // The selected target's rules, as in the editor; the file's ComplianceValidationEnabled row plays no part.
  const flags = targetValidationFlags(options.schemaPort, options.complianceSettings ?? {});
  const { complianceValidationEnabled } = flags;
  const warnings: string[] = [];
  const criticalIssues: string[] = [];
  const elementsById: Record<string, Element> = {};

  elements.forEach((element) => {
    if (!element?.id) return;
    elementsById[element.id] = element;
  });

  const linearThermalBridgeIssues = findLinearThermalBridgeIssues(elements, options.floors ?? []);
  const bridgingOffered = simplifiedThermalBridgingOffered(options.schemaPort, 'fhs');
  const floorStackWarningElementIds = options.floors
    ? getFloorStackWarningElementIds(elements, options.floors)
    : new Set<string>();

  const elementIds = elements.map((element) => element.id);
  elements.forEach((element) => {
    if (element.isPlaceholder) return;
    const validation = validateElementCore(element, {
      schemaPort: options.schemaPort,
      elementsById,
      elementIds,
      zones,
      floors: options.floors,
      globalOrientationOffset: options.globalOrientationOffset,
      ...flags,
      complianceSettings: options.complianceSettings,
      numberOfBedrooms: options.complianceSettings?.NumberOfBedrooms,
      defaultsLoading: options.defaultsLoading,
      junctionPsiWorkspaceByType: options.junctionPsiWorkspaceByType,
      linearThermalBridgeIssues,
      floorStackWarningElementIds,
    });
    warnings.push(...validation.warnings.map(w => w.message));
    criticalIssues.push(...validation.issues.map(i => i.message));
  });

  const primaryFhsZoneId = zones.find((zone) => !zone.isPlaceholder)?.id;
  zones.forEach((zone) => {
    if (zone.isPlaceholder) return;
    const validation = validateZone(zone, {
      elementsById,
      complianceValidationEnabled,
      primaryFhsZoneId,
      simplifiedThermalBridgingOffered: bridgingOffered,
      constructionBands: targetRules(options.schemaPort, options.complianceSettings ?? {}).constructionBands,
    });
    warnings.push(...validation.warnings.map(w => w.message));
    criticalIssues.push(...validation.issues.map(i => i.message));
  });

  if (options.spaceLabels) {
    const spaceLabelValidation = validateSpaceLabels(
      Object.fromEntries(options.spaceLabels.map((label) => [label.id, label])),
      options.spaceLabels.map((label) => label.id),
      { zones, elementsById, complianceValidationEnabled },
    );
    warnings.push(...spaceLabelValidation.warnings.map((w) => w.message));
    criticalIssues.push(...spaceLabelValidation.issues.map((i) => i.message));
  }

  const missingElements = detectMissingElements(
    zones,
    elementsById,
    { ...flags, partOActiveCoolingRequired: options.partOActiveCoolingRequired },
    options.partFContext,
    options.floors,
    bridgingOffered,
  );
  const partFInput = options.partFContext
    ? partFInputFromContext(options.partFContext, elements)
    : null;
  if (flags.buildingRegulationsChecks && !partFInput) {
    warnings.push(
      'Part F ventilation sufficiency was not checked (dwelling room counts missing).',
    );
  }
  if (options.complianceSettings) {
    warnings.push(
      ...collectGlobalSettingsWarnings({
        elements,
        floors: options.floors,
        zones,
        complianceValidationEnabled,
        complianceSettings: options.complianceSettings,
        globalOrientationOffset: options.globalOrientationOffset,
        storeysFromConversion: targetRules(options.schemaPort, options.complianceSettings).constructionBands,
        targetRoot: options.schemaPort.availability === 'available' ? options.schemaPort.getRootSchema(targetSchemaMode(options.schemaPort)) : undefined,
      }),
    );
  }

  const summary = {
    warnings,
    criticalIssues,
    missingElements,
  };
  return summary;
};
