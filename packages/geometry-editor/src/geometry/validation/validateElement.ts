// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { hasOutdatedCalculatedPsi, isConstructionDetailPsi, solveOfCalculatedPsi } from '../thermalBridge/calculatedPsi';
import { isColdRoofPlane, isRoofPlane, isRoofLikeOpaqueElement } from '../../lib/roofElement';
import { heatedSpace } from '../../lib/heatedSpace';
import { atEditorDefaultCoords } from '../../lib/overrideProvenance';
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
import { clipOr, robustClipping } from '../../lib/fitRoof';
import {
  CONTEXT_SHADING_DEFAULT_CENTRE,
  CONTEXT_SHADING_RESERVED_NAME,
  deriveContextShading,
  generatedNeighbourDerivation,
  resolveContextShadingCentre, contextShadingLeftOut } from '../../lib/contextShadingGeometry';
import { isContextGeneratedElement, uncheckedOverlapProblem } from '../../lib/developmentContextShading';
import { elementSchemaTakesField, elementTypeAvailability, missingFieldKindFor, requiredSuppliedApplianceKeys, schemaRequiresHotWaterTap, schemaRequiresRootInput, schemaRequiresZoneInput, simplifiedThermalBridgingOffered } from '../../lib/schemaCache';
import { bayFloorConstruction, bayFloorGround, inExternalElement, isConservatoryGlazing, windowSections } from '../../lib/hemieBundles';
import { HEM_UNHEATED_PITCHED_ROOF_MAX_PITCH_DEG } from '../../lib/elementArea';
import geometryTolerances from '../../../../../crates/vulcan-model-transform/src/geometry_tolerances.json';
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
  missingPartFields, windowOpeningRepairMessages,
  allowedWindowShadingTypes,
  windowPartsArePhysical,
  type WindowOpeningField,
  type WindowOpeningRow,
  type WindowOpeningSource,
} from '../../lib/windowOpenings';
import { classifyOpaqueFabricVariantFromElement } from '../../lib/opaqueFabricVariant';
import type { SchemaNode } from '../../lib/schemaTypes';
import { existingBuildingPipeLimits } from '../../lib/schemaUtils';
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
  OnSiteGeneration,
  ElectricBattery,
  System,
} from '../types';
import { SYSTEM_SUBCATEGORIES } from '../types';
import { isNoHeatSourceLinkError, withHostFindings, type HostValidationFindings, type MissingElement, type ValidationResult, type ValidationIssue, type ValidationSource } from './types';
import { NO_ROOF_CODE, type IssueFix } from '../../types/buildErrors';
import { validateZone } from './validateZone';
import {
  detectMissingElements,
  type MissingElementChecks,
  systemElementProvidesSpaceHeatSystem,
  type PartFDetectionContext,
} from './detectMissingElements';
import type { PartFFinding } from './partF/rules';
import { selectPartFData } from './partF/selector';
import type { Floor, SpaceLabel } from '../types';
import { dwellingCountMismatchWarning, getDwellingCountSpaceLabelMismatchState } from '../../lib/spaceLabelDerivation';
import { repeatedNameIds } from '../../lib/elementNameDuplicates';
import { validateSpaceLabels } from './validateSpaceLabels';
import {
  calculateDerivedBaseHeight,
  getCumulativeBaseHeightsByFloorId,
  getEffectiveStoreyHeight,
  isVerticalLineWall,
  roofAboveWalls, standsInItsRoof,
  wallOutlineRings,
  windowRise,
  storeyWallFoot,
  areasWithNoFloorFaults,
  outsideWallsInFloors,
  floorsWithEffectiveZones,
  heightToCeilingAbove,
  storeyOverRuns,
  groundWallTopMisses,
  type AreaWithNoFloor,
  type FloorKind,
} from '../../lib/zoneDerivation';
import { judgedByWallBelow, standsOnWallBelow, wallAbove, wallBelowIssue, wallBelowMessage, wallsAlong, wallsBelow } from '../../lib/wallBelow';
import { isHouseType } from '../../lib/dwellingStorey';
import { fhsFloorCodeForCanvasFloor } from '../../lib/storeySemantics';
import { OPENING_OVERLAP_TOL_M, openingsOnWall } from '../../lib/openingsOnWall';
import { deriveFromHostRoof, findOverlappedRoofId, hostSurface, isOpeningWithinWallLine, isPanelFullyOnRoof, roofOver } from '../../lib/pvHostDerivation';
import {
  getAreaBasedElementExportGeometry,
  getElementEffectiveArea,
  openingsCoverElement,
  getOpeningAboveStoreyCeiling,
  getWallAboveStoreyCeiling,
  type WallAboveStoreyCeiling,
  getElementGrossArea,
  hasStoredGeometryFace,
} from '../../lib/elementArea';
import { isFloorZoneFace, lineFaceEnvelope, lineFaceTopRange, openingInWallFace, readProfiledLineFace, WALL_SHAPE_FIELD, wallFaceProblem } from '../../lib/profileLineFace';
import { deriveWallEdgeFromRoofs, wallLeavesRoofsAtM } from '../../lib/wallEdgeFromRoofs';
import {
  deriveRoofCutout,
  distToRing,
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
import { lacksMaterial } from '../../lib/assemblyFabric';
import { AREAL_HEAT_CAPACITY_CLASSES, arealHeatCapacityWrite, computeOpaqueUAndTotals, matchesArealHeatCapacityClass, uValueAboveSurfaceResistancesMessage } from '../../lib/assemblyCalculator';
import { effectiveFabricDisplayValues } from '../../lib/multiSelectAssemblyApply';
import { withStatedIsHeatNetwork } from '../../lib/systemSchemaFlatten';
import { ownMaterials } from '../../lib/assemblyUserLibrary';
import { layerWrittenFields, parseVulcanAssemblyV1FromExtraJson, TYPED_AREAL_HEAT_CAPACITY_KEY } from '../../lib/assemblyAppliedUi';
import { roundToTwoDecimals, isVerticalPitch, pitchFacing } from '../constants';
import { missingRiseMessage } from '../../lib/serviceLineDrawModes';
import { thermalBridgeLinearHasPositiveRun } from '../../lib/thermalBridgeLinearGeometry';
import { elementBaseElevationMForTb } from '../../lib/geometry3dMapper';
import { isBasementGroundElement } from '../../lib/basementGeometry';
import { GROUND_FLOOR_BASE_TOLERANCE_M, groundFloorBase, groundFloorBaseFix, groundFloorStoreyMove, isBundlePart, partBasementOnEpc, type GroundFloorStoreyMove } from '../../lib/groundFloorBase';
import { storeyOfPoints } from '../../lib/suspendedFloorGeometry';
import { GROUND_FLOOR_TYPE_LABELS } from '../../lib/groundFloor';
import { isExternalLineWall } from '../thermalBridge/proposeExternalCorners';
import type { LinearThermalBridgeIssue } from '../thermalBridge/findLinearThermalBridgeIssues';
import { findLinearThermalBridgeIssues } from '../thermalBridge/findLinearThermalBridgeIssues';
import { DOOR_HOST_TYPES, getWallSupportedSnappedVertices, windowWallRefusal } from '../../lib/snapUtils';
import {
  collectGlobalSettingsWarnings,
  resolveEffectiveVentilationZoneBaseHeight,
  usesEpcGlobalValues,
  writtenBuildType,
  type GlobalSettingsShape,
} from '../../lib/globalSettingsValidation';
import { span } from '../../lib/hostedStoreysOnOpen';
import { DRAWN_AT_ZERO_TOLERANCE_M, ventilationZoneBaseFrame, type VentilationZoneBaseFrame } from '../../lib/effectiveDwellingDetails';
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
import { FLOOR_STACK_TOLERANCE_M, getElementCanvasFloorZValue, networkPoint3 } from '../../lib/elementCanvasFloor';
import {
  collectMvhrDuctTopologyWarnings,
  isMvhrTerminalHost,
  primaryPipeRunGap,
  terminalConnectsToDuctEndpoint,
} from '../../lib/mvhrDuctwork';
import { compassPoint, hostFacing, isFanHost, takesHostFacing } from '../../lib/parentOrientation';
import { isPointInPolygon2D } from '../../lib/pointInPolygon';
import { MVHR_DUCT_ROLES, isMvhrDuctRole, isMvhrTerminalRole } from '../../lib/mvhrRoles';
import { bayOpeningInHost, getHemieBundle, getHemieBundleMembers, getHostSplit, hemieBundleHostProblem, hemieBundleMissing } from '../../lib/hemieBundles';
import { drawnRoofFaults, fittedRoofAnchorOf, roofAbutsNothingError, roofAnchor, roofBlankNotice, roofFaultIssueOf, rooflessParts, coversOwnPartOnly, topOver, perRoofBasis, roofOffItsWalls, roofOutline, roofParameters, roofUncoveredWarnings, roomEavesWarning, roomFloorSplitError, wallOffEaves, type RoofBasis, type RoofBasisMemo } from '../../lib/roofPart';
import { hemieConstructionType, hemieHeatCapacityBands, statedBuildType } from '../../lib/hemieFabric';
import { enterFieldMessage, resolveFieldLabelContent, unansweredSlopeMessage } from '../../lib/schemaDescriptionOverrides';
import { groundPerimeterProblem } from '../../lib/groundFloorArea';
import { numberProblem, positiveMessage, rangeMessage, type Range } from '../../lib/rangeMessage';
import { limitation } from '../../lib/fixSentence';
import { adjacentUnconditionedZone, takesUnconditionedZones, unconditionedZoneIssues, unconditionedZoneNames, ZONE_UNCONDITIONED } from '../../lib/unconditionedZones';

const BATTERY_CAPACITY_KWH: Range = { min: 0, minExclusive: true, max: 50, unit: 'kWh' };
const FRACTION: Range = { min: 0, max: 1 };
const ORIENTATION_DEGREES: Range = { min: 0, max: 360, unit: '°' };
const PITCH_DEGREES: Range = { min: 0, max: 180, unit: '°' };

// ---------------- Module-level pure helpers ----------------
// Hoisted from inside `validateElementCore` because they have no closure state. Available to
// per-type validators that move into separate files in subsequent refactors.


const geoIssue = (message: string, fieldKey?: string): ValidationIssue =>
  ({ message, source: 'geometry', fieldKey });
const schemaIssue = (message: string, fieldKey?: string): ValidationIssue =>
  ({ message, source: 'schema', fieldKey });
const fhsIssue = (message: string, fieldKey?: string): ValidationIssue =>
  ({ message, source: 'fhs', fieldKey });

/** Stable validation metadata shared by canonical validation and the floor-picker projection. */
export const FLOOR_STACK_WARNING_FIELD_KEY = 'floor_stack';
/** Where a wall that does not meet the next storey is fixed: a lower wall at its height, an upper or misplaced wall at its base height. */
export type FloorStackFix = 'height' | 'base_height';
export const FLOOR_STACK_WARNING_MESSAGES: Readonly<Record<FloorStackFix, string>> = {
  height: 'The top of this wall does not meet the walls of the storey above. Change the height of this wall to reach the base of the storey above.',
  base_height: 'The base of this wall does not meet the storey below. Change the base height of this wall to the top of the storey below.',
};
/**
 * An external wall of a storey that does not stand on the ground floor under it (`groundFloorBase`): that floor and
 * the base it gives (m). Null for any other element, and for a wall of a storey whose base is the one fix
 * (`groundFloorStoreyMove`): the floor names that once.
 */
function groundFloorMiss(wall: Element, allElements: Element[], floors: readonly Floor[], stack: readonly StackFloor[]): { ground: BuildingElementGround; base: number } | null {
  const z = wall.coordinates?.[0]?.z;
  if (wall.type !== 'BuildingElementOpaque' || wall.isPlaceholder || isBundlePart(wall) || typeof z !== 'number' || !Number.isFinite(z)) return null;
  const target = groundFloorBase(wall, allElements);
  if (!target) return null;
  // The storey's own walls set its base, so judge the wall against the stack below, not against itself.
  const storeyStack = stack.map((floor) => (floor.zIndex === Math.floor(z) ? { ...floor, wallBase: undefined } : floor));
  if (Math.abs(elementBaseElevationMForTb(wall, storeyStack) - target.base) <= GROUND_FLOOR_BASE_TOLERANCE_M) return null;
  return groundFloorStoreyMove(storeyOfPoints(wall.coordinates), allElements, floors, stack) ? null : target;
}

/**
 * The move that puts the storey of ground floor `ground` on it (`groundFloorStoreyMove`), when that floor is the
 * storey's: the floor's warning names it, and its fix (`storey_base`) makes it.
 */
export function groundFloorStoreyMiss(ground: Element, allElements: Element[], floors: readonly Floor[], stack: readonly StackFloor[] = effectiveFloorsOf(floors as Floor[], allElements)): GroundFloorStoreyMove | undefined {
  if (ground.type !== 'BuildingElementGround' || ground.isPlaceholder) return undefined;
  const move = groundFloorStoreyMove(storeyOfPoints(ground.coordinates), allElements, floors, stack);
  return move?.ground.id === ground.id ? move : undefined;
}

/** What the ground floor gives a wall's base, in the wall's warning. */
const groundFloorBaseWords = (ground: BuildingElementGround) => {
  if (ground.floor_type === 'Unheated_basement') return "the top of the unheated basement's walls";
  if (isBasementGroundElement(ground)) return 'the basement floor surface';
  return 'the top of the suspended floor';
};

/** Where the walls of a storey on this ground floor stand, in the floor's own warning. */
const groundFloorBaseHere = (ground: BuildingElementGround) => {
  if (ground.floor_type === 'Unheated_basement') return "the top of this basement's walls";
  return isBasementGroundElement(ground) ? 'this basement floor' : 'the top of this floor';
};

/** The floor picker's words for a storey with such a wall: the fix is on each wall. */
export const FLOOR_STACK_FLOOR_MESSAGE = 'Walls of this storey and the next do not meet. Change the height or base height of each wall with a warning.';

/**
 * The most peak power (kWp) a m² of panels can give. Peak power is rated at 1000 W/m² (IEC 61215
 * standard test conditions), so it is the module's efficiency in kW/m². The best modules on sale give
 * 25% (TaiyangNews TOP SOLAR MODULES, October 2026: Aiko and LONGi back-contact modules). 0.26 leaves
 * room for a width and height measured to the cm.
 */
const PV_MOST_KWP_PER_M2 = 0.26;

type FloorStackInterval = {
  elementId: string;
  wall: Element;
  bottomM: number;
  topM: number;
};


/** How far a lower wall may stand from the upper storey's outline and still carry it: a wall's thickness. */
const UNDER_PLAN_ALLOWANCE_M = 0.5;

/** Where `opening` lies along its wall `host`, as t from the wall's first point (0..1); null for one not drawn as a line. */
function openingSpanOn(host: Element, opening: Element): [number, number] | null {
  const [p, q] = host.coordinates ?? [];
  const ends = opening.coordinates ?? [];
  const length2 = p && q ? (q.x - p.x) ** 2 + (q.y - p.y) ** 2 : 0;
  if (!p || !q || ends.length < 2 || !(length2 > 0)) return null;
  const ts = ends.map((c) => ((c.x - p.x) * (q.x - p.x) + (c.y - p.y) * (q.y - p.y)) / length2);
  return [Math.min(...ts), Math.max(...ts)];
}

/**
 * Whether wall `lower`'s middle half (so a wall that only meets the outline at an end does not count)
 * lies inside the plan rings, or within a wall's thickness of their outline: all of it, so the side
 * wall of a porch or a shallow extension does not count either.
 */
function wallUnderPlan(lower: Element, rings: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>): boolean {
  const [a, b] = lower.coordinates;
  if (!a || !b) return false;
  return [0.25, 0.5, 0.75].every((t) => {
    const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    return rings.some((ring) => isPointInPolygon2D(p, ring) || distToRing(p, ring) <= UNDER_PLAN_ALLOWANCE_M);
  });
}

/** A wall that does not meet the next storey: the field that fixes it and, for a lower wall, the one height (m) that meets the base of the storey above, `top` (m). */
export type FloorStackWarning = Readonly<{ fix: FloorStackFix; height?: number; top?: number }>;

/** Each wall that does not meet the next storey, with the field that fixes it. */
export function getFloorStackWarnings(elements: Element[], floors: Floor[]): Map<string, FloorStackWarning> {
  const affected = new Map<string, FloorStackFix>();
  if (floors.length === 0) return new Map();
  // A wall that is the lower wall of one storey pair and the upper wall of the next keeps its first fix.
  const flag = (elementId: string, fix: FloorStackFix) => { if (!affected.has(elementId)) affected.set(elementId, fix); };
  // The tops (m) a lower wall's height must reach: the base of each upper wall it carries.
  const reach = new Map<string, number[]>();
  const lowerTo = (interval: FloorStackInterval, top: number) => {
    flag(interval.elementId, 'height');
    reach.set(interval.elementId, [...(reach.get(interval.elementId) ?? []), top]);
  };
  const bottoms = new Map<string, number>();

  const baseHeightsByFloorId = getCumulativeBaseHeightsByFloorId(floors, elements);
  const floorByZ = new Map(floors.map((floor) => [floor.zIndex, floor]));
  const byFloorZ = new Map<number, FloorStackInterval[]>();
  const elementsById = Object.fromEntries(elements.map((element) => [element.id, element]));
  // A ground-storey wall on its ground floor whose top is under the storey above (`groundWallTopMisses`) has that
  // message: the storey above stands where it should, so the pair of storeys is not put in doubt.
  const misses = topMissesOf(floors, elements);
  const groundTopLow = misses !== undefined && elements.some((wall) => misses.shown(wall) !== undefined);

  for (const element of elements) {
    // The wall above a bay or a conservatory stands on that part's roof, not on its storey's base.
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
    // resolves to. An unresolved slab is deliberately not replaced with a guessed elevation. A wall
    // on a wall below is judged by that wall (`wallBelow.ts`), not the slab.
    // A wall over a ground floor (suspended or basement) on a storey with nothing below it stands on the base that floor
    // gives, not on the others' base, typed or not: the ground-floor check judges it and gives its fix (`groundFloorMiss`).
    const groundOwns = !floorByZ.has(floorZ - 1) && groundFloorBase(element, elements) !== null;
    if (
      !groundOwns &&
      authoredBaseM !== null &&
      slabM !== null &&
      Math.abs(authoredBaseM - slabM) > FLOOR_STACK_TOLERANCE_M &&
      !judgedByWallBelow(element, elements)
    ) {
      flag(element.id, 'base_height');
    }

    const bottomM = authoredBaseM ?? slabM;
    if (bottomM === null) continue;

    // A wall that runs past the slab above has its own warning (wallIntoStoreyAboveMessage) and
    // counts only up to that slab, so it does not put every wall of both storeys in doubt.
    const intoStoreyAbove = getWallAboveStoreyCeiling(element, elementsById, floors);
    const intervals = byFloorZ.get(floorZ) ?? [];
    bottoms.set(element.id, bottomM);
    intervals.push({
      elementId: element.id,
      wall: element,
      bottomM,
      // A wall Vulcan stepped where the storey above is over a part of it carries that storey at its step, not at its mean height.
      topM: bottomM + (intoStoreyAbove ? intoStoreyAbove.ceilingAboveFootM : isFloorZoneFace(element) ? lineFaceEnvelope(element).top : height),
    });
    byFloorZ.set(floorZ, intervals);
  }

  for (const floor of floors) {
    const lower = byFloorZ.get(floor.zIndex);
    const upper = byFloorZ.get(floor.zIndex + 1);
    if (!lower || !upper || lower.length === 0 || upper.length === 0 || (groundTopLow && floor.zIndex === 0)) continue;

    // The upper storey stands on the lower walls under its plan; a wall that lies wholly outside it
    // (a lower extension's) is no gap. With no closed plan above, or no lower wall under it, it
    // stands on the tallest lower wall. Compare that lower envelope with the first upper wall
    // envelope so a real gap or overlap is surfaced, while a height override with no adjacent
    // geometry remains valid.
    const rings = wallOutlineRings(upper.map((interval) => interval.wall), floor.zIndex + 1).map((ring) => ring.map(([x, y]) => ({ x, y })));
    const underUpper = lower.filter((interval) => wallUnderPlan(interval.wall, rings));
    const carrying = underUpper.length ? underUpper : lower;
    const lowerTopM = Math.max(...carrying.map((interval) => interval.topM));
    // An upper wall over lower walls along its line stands on them (a lower extension's on its own
    // walls); the rest stand on the carrying walls together. One the wall-below check judges has
    // its message there, with Use.
    const along = (upperWall: Element) => lower.filter((interval) => wallsAlong(interval.wall, upperWall));
    const free = upper.filter((interval) => along(interval.wall).length === 0);
    const judged = upper.filter((u) => judgedByWallBelow(u.wall, elements));
    // The walls under a judged wall are its fault's, not this check's: one fault, one message.
    const underJudged = new Set(judged.flatMap((u) => along(u.wall).map((l) => l.elementId)));
    for (const interval of upper.filter((u) => !free.includes(u) && !judged.includes(u))) {
      const under = along(interval.wall);
      if (Math.abs(Math.max(...under.map((u) => u.topM)) - interval.bottomM) <= FLOOR_STACK_TOLERANCE_M) continue;
      under.filter((u) => !underJudged.has(u.elementId)).forEach((u) => lowerTo(u, interval.bottomM));
      flag(interval.elementId, 'base_height');
    }
    if (!free.length) continue;
    const upperBottomM = Math.min(...free.map((interval) => interval.bottomM));
    if (Math.abs(lowerTopM - upperBottomM) <= FLOOR_STACK_TOLERANCE_M) continue;

    carrying.forEach((interval) => { if (!underJudged.has(interval.elementId)) lowerTo(interval, upperBottomM); });
    free.forEach((interval) => flag(interval.elementId, 'base_height'));
  }

  // A height only where every upper wall the wall carries asks the same top, and it changes the wall.
  return new Map([...affected].map(([id, fix]) => {
    const tops = reach.get(id) ?? [];
    const top = fix === 'height' && tops.length && tops.every((t) => Math.abs(t - tops[0]!) <= FLOOR_STACK_TOLERANCE_M) ? roundToTwoDecimals(tops[0]!) : undefined;
    const height = top === undefined ? undefined : roundToTwoDecimals(top - bottoms.get(id)!);
    return [id, height !== undefined && stackHeightFits(elementsById[id]!, height, top!, elements) ? { fix, height, top } : { fix }];
  }));
}

/**
 * Whether `height` is one Vulcan can set on `wall` to meet the storey above at `top`: it changes the wall, the wall
 * has no stored face (a stepped or profiled wall's face owns its shape, its height only follows it), and it puts no
 * fault in: the wall above the eaves of its roof (`wallOffEaves`), or an opening of the wall above its new top.
 */
function stackHeightFits(wall: Element, height: number, top: number, elements: Element[]): boolean {
  const now = (wall as { height?: number }).height!;
  if (!(height > 0) || Math.abs(height - now) <= FLOOR_STACK_TOLERANCE_M || hasStoredGeometryFace(wall)) return false;
  if (wallOffEaves({ ...wall, height } as Element, elements)?.above) return false;
  // An opening (a window or a door) names its wall as its parent; one with no base or height may stand anywhere.
  return elements.every((e) => {
    if (e.parent_element !== wall.name || e.zoneId !== wall.zoneId) return true;
    const { base_height: base, height: tall } = e as { base_height?: unknown; height?: unknown };
    return typeof base === 'number' && typeof tall === 'number' && base + tall <= top + FLOOR_STACK_TOLERANCE_M;
  });
}

/**
 * The floor-stack warning on `element` (`getFloorStackWarnings`), as the editor and the overheating check show it: a
 * wall on the lowest storey names its storey's base, a lower wall the height that meets the storey above (its fix
 * `stack_height`, Use). Null when the wall meets the next storey.
 */
export function floorStackWarning(element: Element, allElements: Element[], floors: Floor[], warnings?: ReadonlyMap<string, FloorStackWarning>): ValidationIssue | null {
  const found = (warnings ?? getFloorStackWarnings(allElements, floors)).get(element.id);
  if (!found) return null;
  if (found.height !== undefined) {
    return { ...geoIssue(`The top of this wall does not meet the base of the storey above, ${found.top} m. Set the height of this wall to ${found.height} m.`, FLOOR_STACK_WARNING_FIELD_KEY), fix: 'stack_height' };
  }
  // A wall on a storey with none below (a typed ground-floor base) is set to its own storey's base.
  const stackFloor = found.fix === 'base_height' ? floors.find((f) => f.zIndex === Math.floor(element.coordinates[0]?.z ?? 0)) : undefined;
  if (!stackFloor || floors.some((f) => f.zIndex === stackFloor.zIndex - 1)) return geoIssue(FLOOR_STACK_WARNING_MESSAGES[found.fix], FLOOR_STACK_WARNING_FIELD_KEY);
  // The storey's base from the stack, not from this wall (the storey's own walls set its base).
  const storeyBase = roundToTwoDecimals(calculateDerivedBaseHeight(stackFloor.zIndex,
    effectiveFloorsOf(floors, allElements).map((f) => (f.zIndex === stackFloor.zIndex ? { ...f, wallBase: undefined } : f))));
  return geoIssue(`The base of this wall is not the base of ${fhsFloorCodeForCanvasFloor(stackFloor.zIndex)}, ${storeyBase} m. Change the base height of this wall to ${storeyBase} m.`, FLOOR_STACK_WARNING_FIELD_KEY);
}

/**
 * The warning on a wall that runs past its storey into a storey with walls of its own
 * (`getWallAboveStoreyCeiling`). The part above the slab is not exported as this wall.
 */
export function wallIntoStoreyAboveMessage(above: WallAboveStoreyCeiling): string {
  return `This wall runs into ${fhsFloorCodeForCanvasFloor(above.storeyAboveZ)}. Its ${formatNumberForIssue(above.areaAboveM2)} m² above that floor is not counted. Lower the wall to the floor of ${fhsFloorCodeForCanvasFloor(above.storeyAboveZ)}, or split the wall.`;
}

function formatNumberForIssue(value: number): string {
  const rounded = roundToTwoDecimals(value);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

const windowOpeningFieldIssue = (el: BuildingElementTransparent, field: WindowOpeningField): ValidationIssue =>
  geoIssue(positiveMessage(resolveFieldLabelContent(field), el[field]), field);

/** Python's math.isclose with the arguments a9 uses (default rel_tol, abs_tol=1e-10). */
const closeEnough = (a: number, b: number): boolean =>
  Math.abs(a - b) <= Math.max(1e-9 * Math.max(Math.abs(a), Math.abs(b)), 1e-10);
const strictlyAbove = (a: number, limit: number): boolean => a > limit && !closeEnough(a, limit);

/**
 * An open area larger than its window (height x width), on every target: no window has one, and an open
 * keeps a saved one (windowOpenAreasOnOpen is keyed to its writer), so the editor asks for the fix.
 * The converter's `check_opening_limits` says the same on a8 and a9.
 */
function openAreaOverWindowIssue(openArea: number, width: number, height: number, several: boolean): ValidationIssue | undefined {
  if (!(width > 0) || !(height > 0) || !strictlyAbove(openArea, height * width)) return undefined;
  // Down to 2 dp, so the value named is one the check accepts.
  const limit = `${formatNumberForIssue(Math.floor(height * width * 100 + 1e-9) / 100)} m²`;
  return several
    ? geoIssue(`The open areas of the openings are more than the window area (height × width, ${limit}). Make their total ${limit} or less.`, 'window_part_list')
    : geoIssue(`The open area is more than the window area (height × width, ${limit}). Enter ${limit} or less.`, 'max_window_open_area');
}

/**
 * a9 core (`input.py`) and wrapper (`window_validation.py`) checks, made before the run.
 * Heights are ground-relative here, so the sill needs no shift to match the wrapper's zone frame.
 */
function physicalOpeningLimitIssues(
  rows: readonly WindowOpeningRow[],
  geometry: { width: number; height: number; baseHeight: number | undefined },
  pitch: number | undefined,
): ValidationIssue[] {
  const { width, height, baseHeight } = geometry;
  if (!(width > 0) || !(height > 0)) return [];
  const issues: ValidationIssue[] = [];
  const several = rows.length > 1;
  const totalOpenArea = rows.reduce((sum, row) => sum + (row.max_window_open_area ?? 0), 0);
  const overWindow = openAreaOverWindowIssue(totalOpenArea, width, height, several);
  if (overWindow) issues.push(overWindow);
  // A roof window's height runs up the slope: its head is height x sin(pitch) above its sill (`windowRise`),
  // as the converter's `sill_and_head` reads it. With no base height there is no sill to check against.
  const head = baseHeight === undefined ? undefined : baseHeight + height * windowRise(pitch);
  rows.forEach((row, index) => {
    const name = (field: string, single: string) => several ? `Part ${index + 1} ${field}` : single;
    if (row.free_area_height !== undefined && strictlyAbove(row.free_area_height, height)) {
      issues.push(geoIssue(
        `${name('free height', resolveFieldLabelContent('free_area_height'))} (${formatNumberForIssue(row.free_area_height)} m) is greater than the window height (${formatNumberForIssue(height)} m). Reduce the ${name('free height', resolveFieldLabelContent('free_area_height'))} to the window height or less.`,
        several ? 'window_part_list' : 'free_area_height',
      ));
    }
    const mid = row.mid_height;
    if (mid !== undefined && baseHeight !== undefined && head !== undefined && (strictlyAbove(baseHeight, mid) || strictlyAbove(mid, head))) {
      issues.push(geoIssue(
        `${name('mid height', resolveFieldLabelContent('mid_height'))} (${formatNumberForIssue(mid)} m) is outside the window (${formatNumberForIssue(baseHeight)} m to ${formatNumberForIssue(head)} m above ground). Enter a ${name('mid height', resolveFieldLabelContent('mid_height'))} inside the window.`,
        several ? 'window_part_list' : 'mid_height',
      ));
    }
  });
  return issues;
}

/**
 * Follows the converter on a8/a9. On a7, or when no schema can say (`physical` null), the
 * zero column checks stay in force, with the blank ones the converter does not work out, and divisions with different heights can run.
 */
function validateWindowOpenings(
  el: BuildingElementTransparent,
  physical: boolean | null,
  getGeometry: () => { width: number; height: number; baseHeight: number | undefined },
): ValidationIssue[] {
  const openings = classifyWindowOpenings(el as unknown as WindowOpeningSource);
  if (physical !== true) {
    const issues: ValidationIssue[] = [];
    for (const field of ['free_area_height', 'mid_height', 'max_window_open_area'] as const) {
      const value: unknown = el[field];
      const blank = value === undefined || value === null || value === '';
      // The converter works out a blank mid height from the drawing on every target, and on a7 a blank open area from
      // How it opens, which it asks for at that field.
      if (blank && (field === 'mid_height' || (field === 'max_window_open_area' && physical === false))) continue;
      if (!isPositiveFiniteNumber(value)) issues.push(windowOpeningFieldIssue(el, field));
    }
    if (isPositiveFiniteNumber(el.max_window_open_area)) {
      const { width, height } = getGeometry();
      const overWindow = openAreaOverWindowIssue(el.max_window_open_area, width, height, false);
      if (overWindow) issues.push(overWindow);
    }
    if (openings.kind === 'rows' && openings.source === 'parts' && physical === false) {
      // Its fix is the Advanced Fields control's (`buildConvertToSingleOpeningPatch`), as a button (`single_opening`).
      issues.unshift({ ...geoIssue('This HEM version cannot use window parts with their own free height and open area. Convert the window parts to a single opening.',
        'window_part_list'), fix: 'single_opening' });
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
      // A blank open area is the converter's to explain (How it opens, Opens to or a typed value: its message lands on
      // the field), so the editor does not say it twice.
      return openings.missing.flatMap((field) => field === 'max_window_open_area' ? [] : [windowOpeningFieldIssue(el, field)]);
    case 'rows':
      return physicalOpeningLimitIssues(openings.rows, getGeometry(), typeof el.pitch === 'number' ? el.pitch : undefined);
    case 'repair':
      // Each part's blank is at its own field, as one opening's is; its open area is the converter's to explain there.
      if (openings.reason === 'incomplete_parts') {
        return missingPartFields(el as unknown as WindowOpeningSource).flatMap(({ index, field, value }) => field === 'max_window_open_area' ? [] : [geoIssue(
          positiveMessage(`${resolveFieldLabelContent(field)} for opening ${index + 1}`, value), `window_part_list.${index}.${field}`)]);
      }
      return windowOpeningRepairMessages(openings).map((message) => geoIssue(message, 'window_part_list'));
  }
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** An emitter unit count the converter accepts: a whole number of 1 or more. */
const isWholeUnitCount = (value: unknown): boolean => typeof value === 'number' && Number.isInteger(value) && value >= 1;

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
        `The width differs from the drawn width (${formatNumberForIssue(derived.width)} m). Enter the drawn width, or redraw the element to the typed width.`,
        'width',
      ),
    );
  }
  if (heightOverride && slopedDimensionDiffers((element as { height?: unknown }).height, derived.height)) {
    warnings.push(
      geoIssue(
        `The height differs from the drawn height (${formatNumberForIssue(derived.height)} m). Enter the drawn height, or redraw the element to the typed height.`,
        'height',
      ),
    );
  }
}

/** How far the drawn (shoelace) plan area may differ from the area a shape encloses, m² (coordinates are to 1 cm). */
const CROSSING_AREA_TOL_M2 = 0.01;

/**
 * Whether a shape whose edges cross gives a drawn area that is not the area it encloses: the lobes
 * of a bow-tie wind opposite ways and cancel. A shape that only touches itself (two parts joined
 * along one line, as a conservatory roof over a T can be) keeps its area. A cut polygon-clipping
 * cannot make leaves the area unknown, so it counts as wrong.
 */
function crossingChangesArea(coordinates: ReadonlyArray<{ x: number; y: number }>): boolean {
  const ring = coordinates.map((p) => [p.x, p.y] as [number, number]);
  const enclosed = clipOr(
    () => robustClipping('union', [ring]).reduce((sum, polygon) => sum + polygon.reduce((s, r, k) => {
      const a = calculatePolygonArea(r.map(([x, y]) => ({ x, y, z: 0 })));
      return k === 0 ? s + a : s - a;
    }, 0), 0),
    () => null,
  );
  return enclosed === null
    || Math.abs(enclosed - calculatePolygonArea(coordinates.map((p) => ({ x: p.x, y: p.y, z: 0 })))) > CROSSING_AREA_TOL_M2;
}

/**
 * A sloped shape whose edges cross: an issue when that makes its drawn area wrong (the save writes
 * that area), else a warning that its width and height do not describe the shape.
 */
function pushSelfIntersectingSlopedPolygonWarning(
  coordinates: ReadonlyArray<{ x: number; y: number }> | undefined,
  warnings: ValidationIssue[],
  issues: ValidationIssue[],
  message = 'The sloped shape crosses itself: its area is right, but its width and height do not describe the shape. Redraw the shape so that its edges do not cross.',
): void {
  if (!coordinates || !hasSelfIntersectingPolygonEdges(coordinates)) return;
  if (crossingChangesArea(coordinates)) {
    issues.push(geoIssue('The edges of this shape cross, so its area is wrong. Move its points so that no edges cross.', 'coordinates'));
  } else {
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
function partFFieldKeyForRule(rule: PartFFinding['rule']): string | undefined {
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
  /**
   * Global inputs used to resolve the same ventilation-zone base height written on save, and the Fabric tab's rows a roof's
   * fixes draw with (`RoofBasis`).
   */
  complianceSettings?: GlobalSettingsShape & { hemieSettings?: Record<string, string> };
  /** The choices the target cannot run, from its last check (`unsupportedChoices.ts`). */
  unsupportedChoices?: readonly UnsupportedChoice[];
  /**
   * Load order of `elementsById`: the save and the converter take the last Systems row's base in
   * this order. Without it the base reads `elementsById` order.
   */
  elementIds?: readonly string[];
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
  floorStackWarnings?: ReadonlyMap<string, FloorStackWarning>;
  /** {@link repeatedNameIds}: the elements to rename. */
  repeatedNameIds?: ReadonlySet<string>;
  /** What changed at a thermal bridge since its ψ was calculated, as the start of a sentence. The host has the junction calculation. */
  changedSinceCalculation?: (bridge: Element) => string | null;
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
  const names: [string, string][] = [];
  for (const e of elements) {
    if (e.type !== 'System' || e.subcategory !== 'SpaceHeatSystem') continue;
    const name = e.name?.trim() || null;
    const fragment = systemFragment(e, 'SpaceHeatSystem');
    if (!fragment) {
      if (name) names.push([name, name]);
      continue;
    }
    const keys = Object.keys(fragment);
    for (const key of keys) if (!alias.has(key)) alias.set(key, key);
    if (name && keys.length === 1) names.push([name, keys[0]]);
    else if (name && Object.prototype.hasOwnProperty.call(fragment, name)) names.push([name, name]);
  }
  // A link names a row as the screen shows it, so a name comes before another row's key.
  for (const [name, key] of names) alias.set(name, key);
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
 * A heat source with one size (`oneSize`) that is too big has nothing to change, so only its Sizing block says it; one
 * that is too small asks for the U-values only.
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
  // The flag says the verdict and its fix, for the elements list. The element panel shows its Sizing
  // block (the verdict, numbers, range and basis) instead of this flag.
  for (const s of sizing.result.heatSources) {
    if (s.status !== 'ok' || s.designLossKw === null) continue;
    const kind = s.kind === 'HeatPump' ? 'heat pump' : 'boiler';
    let verdict: string;
    if (s.verdict === 'too-small' && s.maxKw !== null) verdict = `too small for the ${subject} on the design day. ${s.oneSize ? 'Check the U-values.' : `Choose a larger ${kind}, or check the U-values.`}`;
    else if (s.verdict === 'too-big' && s.minKw !== null && !s.oneSize) verdict = `too big for the ${subject}, so it switches on and off all year. Choose a smaller ${kind}, or check the U-values.`;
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
    const message = `The radiators are too small at ${fmtFlow(s.flowTempAtDesignC, false)} flow. Add radiator output, or raise the flow temperature.`;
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
    const { width, height, baseHeight } = getAreaBasedElementExportGeometry(element, globalOrientationOffset);
    if (field !== 'base_height') return (field === 'width' ? width : height) > 0;
    // A window's plan line lies on the floor and does not give its height above it; nor does a wall
    // with no base height (open gives a drawn one its storey's base: placeWallsWithoutBase).
    const placed = element.type === 'BuildingElementOpaque' || (element.coordinates?.length ?? 0) >= 3;
    return placed && (width > 0 || height > 0) && baseHeight !== undefined;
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
  return length > 0 && !atEditorDefaultCoords(element);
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
        `The design outdoor air flow rate, ${formatNumberForIssue(flow)} m³/h, is unusually high for a dwelling. Enter the design outdoor air flow rate in m³/h.`,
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
        `The SFP in-use factor, ${formatNumberForIssue(sfpInUseFactor)}, is above the typical range of 1–2.5. Enter the SFP in-use factor as a decimal number, such as 1.45.`,
        'SFP_in_use_factor',
      ),
    );
  }

  const measuredFanPower = valueFor('measured_fan_power');
  const measuredAirFlowRate = valueFor('measured_air_flow_rate');
  if (hasField('measured_fan_power') && !isPositiveFiniteNumber(measuredFanPower)) {
    issues.push(geoIssue('Enter a measured fan power above 0 W.', 'measured_fan_power'));
  }
  if (hasField('measured_air_flow_rate') && !isPositiveFiniteNumber(measuredAirFlowRate)) {
    issues.push(geoIssue('Enter a measured air flow rate above 0 l/s.', 'measured_air_flow_rate'));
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
        `The effective SFP is ${formatNumberForIssue(effectiveSfp)} W/(l/s) after the in-use factor, which is unusually high. Enter the fan power in W and the air flow rate in l/s.`,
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
    wrappedNames.forEach((name) => map.set(name, readRecord(wrapped[name])));
  }
  return map;
};

// "a", "a and b", "a, b and c" (Intl.ListFormat is outside the Community TS lib).
const LIST_FORMAT = {
  format: (items: readonly string[]) =>
    items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`,
};

/**
 * What the walls below a space open to the storey below take, once the walls `area` names are deleted: each wall of
 * the storey below along them rises to the roof over it (Shape's Top set to Under roof, which fits a wall no storey
 * is over to the roof two storeys up: `wallEdgeFromRoofs`), else to this storey's ceiling (the Height from the floor
 * picker's Base and Ceiling height). A wall the floor above is over in part stops under it there: the assessor
 * splits it where that floor starts. Null when no wall below runs along them.
 */
function openToStoreyBelowFix(area: AreaWithNoFloor, elements: Element[], context: ValidationContext): string | null {
  const after = elements.filter((el) => !area.walls.includes(el));
  const below = after.filter((el) => isVerticalLineWall(el) && Math.floor(el.coordinates[0]?.z ?? 0) === area.level - 1
    && area.walls.some((wall) => wallsAlong(el, wall)));
  if (!below.length) return null;
  const floors = context.floors ?? [];
  const height = heightToCeilingAbove(area.level, floors, floorsWithEffectiveZones(floors, takesHemieForm(context)), elements);
  const raiseTo = height === undefined
    ? `the Base of ${fhsFloorCodeForCanvasFloor(area.level)} plus its Ceiling height, less the Base of ${fhsFloorCodeForCanvasFloor(area.level - 1)}`
    : `${height.toFixed(2)} m`;
  // Each wall below under the space, whole or in parts (where no floor above is over it), by what its top takes.
  const offset = context.globalOrientationOffset ?? 0;
  const splits: string[] = [];
  const whole = { roof: [] as string[], height: [] as string[] };
  const parts = { roof: false, height: false };
  for (const wall of below) {
    const runs = storeyOverRuns(wall, after);
    const [p, q] = wall.coordinates as [{ x: number; y: number; z?: number }, { x: number; y: number; z?: number }];
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    const at = (u: number) => ({ ...p, x: p.x + u * (q.x - p.x), y: p.y + u * (q.y - p.y) });
    // The parts no floor above is over: the gaps between the runs it is over.
    const cuts = [0, ...runs.flat(), 1];
    const open: Array<[number, number]> = [];
    for (let i = 0; i < cuts.length; i += 2) if (cuts[i + 1]! - cuts[i]! > 1e-9) open.push([cuts[i]!, cuts[i + 1]!]);
    if (!open.length) continue;
    const points = runs.flat().filter((t) => t > 1e-9 && t < 1 - 1e-9);
    if (points.length) {
      splits.push(`'${wall.name}' ${LIST_FORMAT.format(points.map((t) => {
        // Measured from the nearer end, named by the compass point it lies towards.
        const [end, from] = t <= 0.5 ? [p, q] : [q, p];
        const bearing = (Math.atan2(end.x - from.x, end.y - from.y) * 180) / Math.PI - offset;
        return `${(Math.min(t, 1 - t) * length).toFixed(2)} m from its ${COMPASS_WORDS[compassPoint(bearing)]} end`;
      }))}`);
    }
    for (const [from, to] of open) {
      const part = points.length ? { ...wall, id: `${wall.id}:open`, coordinates: [at(from), at(to)] } as Element : wall;
      const top = wallLeavesRoofsAtM(part, [...after.filter((el) => el.id !== wall.id), part]) === null ? 'roof' : 'height';
      if (points.length) parts[top] = true;
      else whole[top].push(`'${wall.name}'`);
    }
  }
  const named = (top: 'roof' | 'height') => LIST_FORMAT.format([...whole[top], ...(parts[top] ? ['the parts under the space'] : [])]);
  const splitOn = splits.length < 2 ? splits[0] : [splits.slice(0, -1).join(', '), splits[splits.length - 1]].join(', and on ');
  const steps = [
    ...(splits.length ? [`Then use Split wall on ${splitOn}.`] : []),
    ...(whole.roof.length || parts.roof ? [`Then set Top in Shape to Under roof for ${named('roof')}.`] : []),
    ...(whole.height.length || parts.height ? [`Then set the Height of ${named('height')} to ${raiseTo}.`] : []),
  ];
  return steps.length ? steps.join(' ') : null;
}

/** The compass points the UI shows (`compassPoint`), as words. */
const COMPASS_WORDS: Record<string, string> = {
  N: 'north', NE: 'north-east', E: 'east', SE: 'south-east', S: 'south', SW: 'south-west', W: 'west', NW: 'north-west',
};

// Mirrors the merge's `NAMED_UI_ONLY_EXTRA_JSON_KEYS` / `NAME_KEYED_LEVELS` in
// `crates/vulcan-model-transform/src/builder.rs`: UI-only keys are stripped from an entry before
// rows are compared, except at levels whose keys are user-chosen names. Paths are relative to one
// named entry. Keep in step with the merge, or the E060 warning below lies.
const MERGE_UI_ONLY_KEYS = new Set(['psi_source', 'vulcan_assembly_v1', 'ru_calculator_state_v1', 'thermal_bridge_solver']);
const MERGE_SECTION_LABELS: Record<string, string> = {
  HeatSourceWet: 'heat source',
  HotWaterSource: 'hot water source',
  SpaceCoolSystem: 'space cooling',
  SpaceHeatSystem: 'space heating',
};
const MERGE_NAME_KEYED_ENTRY_LEVELS: Record<string, string[]> = {
  HeatSourceWet: ['boiler/cost_schedule_hybrid', 'boiler/cost_schedule_hp'],
  HotWaterSource: ['HeatSource'],
  SpaceCoolSystem: [],
  SpaceHeatSystem: [],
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
 * HeatSourceWet / HotWaterSource / SpaceCoolSystem name with different content fail the merge; identical repeats are fine.
 * Two space heating rows are two heaters, so one name on both fails with any content (`merge_space_heat_row`). Returns the messages that involve `element`.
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
      } else if (section === 'SpaceHeatSystem' || previous.payload !== payload) {
        if (previous.row.id === element.id || row.id === element.id) {
          // A rename gives a row its own key (`withSystemKeys`); a model takes one hot water source, which keeps its name.
          const fix = section === 'HotWaterSource' ? 'A model takes one hot water source. Remove one of the two systems.' : 'Rename or remove one of the two systems.';
          // The converter's words (`merge_csv_owned_entries`), so the editor and a run say the same.
          messages.push(`Systems '${previous.row.name}' and '${row.name}' both set ${MERGE_SECTION_LABELS[section]} '${name}'${section === 'SpaceHeatSystem' ? '' : ', to different values'}. ${fix}`);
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
    } else if (subcategory === 'SpaceHeatSystem' && extra.SpaceHeatSystem) {
      // The merge reads a space heating row's wrapped entries only.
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
  const sentence = (source: string, j: number) => limitation('E_LIGHTEST_HEAT_CAPACITY',
    `${source} ${kJ(j)}, but the lightest class is ${kJ(lightest)}, so the run gives this element more thermal mass than it has. HEM has no lighter class.`);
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
/** From here up a conductivity is a metal's: a λ typed for a material that is not one is a slip (40 for 0.04). */
const METAL_LAMBDA_CHECK = 10;
/** The density of the lightest metal, aluminium: that of a dense stone, such as granite, is lower. */
const METAL_DENSITY_CHECK = 2700;
const OPAQUE_U_TO_R_TYPES = ['BuildingElementOpaque', 'BuildingElementAdjacentConditionedSpace', 'BuildingElementAdjacentUnconditionedSpace_Simple'];

/** Warnings on a fabric element's height (a wall's), U-value and own materials' λ far outside what a home has. */
function pushFarOutWarnings(
  element: { type: string; height?: unknown; pitch?: unknown; extra_json?: Record<string, unknown> | null },
  warnings: ValidationIssue[],
  geo: (message: string, fieldKey?: string) => ValidationIssue,
  wall: boolean,
): void {
  if (wall && typeof element.height === 'number' && element.height > WALL_HEIGHT_CHECK_M) {
    warnings.push(geo(`The height is more than ${WALL_HEIGHT_CHECK_M} m. Check the height.`, 'height'));
  }
  // A party wall's U-value goes through HEM's own party wall rules.
  const u = element.type === 'BuildingElementPartyWall' ? undefined : element.extra_json?.u_value;
  // HEM turns every element's U-value into a construction resistance (1/U less the surface resistances). A window's
  // is not checked here: single glazing in a metal frame, 5.7 W/(m²·K), is under the 5.79 limit, and a window up to 7 is
  // a stated value (U_VALUE_CHECK); HEM still runs it, with a negative resistance.
  const tooHigh = typeof u === 'number' && OPAQUE_U_TO_R_TYPES.includes(element.type)
    ? uValueAboveSurfaceResistancesMessage(u, resolveBuildingElementPitch(element as Parameters<typeof resolveBuildingElementPitch>[0]) ?? 90) : null;
  if (tooHigh) warnings.push(geo(tooHigh, 'u_value'));
  else if (typeof u === 'number' && u > U_VALUE_CHECK) {
    warnings.push(geo(`The U-value is more than ${U_VALUE_CHECK} W/(m²·K). Check the U-value.`, 'u_value'));
  }
  for (const { name, lambda_W_mK: lambda, density_kg_m3: density } of ownMaterials(parseVulcanAssemblyV1FromExtraJson(element.extra_json)?.assemblySnapshot?.layers ?? [])) {
    if (lambda >= METAL_LAMBDA_CHECK && !(density && density >= METAL_DENSITY_CHECK)) {
      warnings.push(geo(`The thermal conductivity of ${name} is ${lambda} W/m·K, which is that of a metal. Check the thermal conductivity: open the layer and click Edit. Enter the density of a metal there.`, 'vulcan_assembly_v1'));
    }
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
      'This surface is flat. Set its pitch to 0° for a ceiling or 180° for a floor.',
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
        'An unheated pitched roof is a sloped shape. Draw the roof as a sloped shape, or clear Unheated pitched roof.',
        'is_unheated_pitched_roof',
      ),
    );
  }

  if (element.is_unheated_pitched_roof === true && shape === 'sloped-polygon') {
    const pitch = effectiveElementPitchDeg(element);
    if (pitch >= HEM_UNHEATED_PITCHED_ROOF_MAX_PITCH_DEG) {
      warnings.push(
        geo(
          'At a pitch of 60° or more, HEM takes an unheated pitched roof as a normal pitched roof. Enter a pitch below 60°, or clear Unheated pitched roof.',
          'pitch',
        ),
      );
    }

    const extra = element.extra_json && typeof element.extra_json === 'object' && !Array.isArray(element.extra_json)
      ? element.extra_json as Record<string, unknown>
      : {};
    if (Object.prototype.hasOwnProperty.call(extra, UNHEATED_PITCHED_ROOF_CEILING_ELEVATION_KEY)) {
      const ceilingElevation = readAuthoredUnheatedPitchedRoofCeilingElevationM(element);
      // A stored value the reader cannot take (below 0 m, or not a number) is never replaced by the
      // value Vulcan works out: the run stops until the assessor enters a value or clears it.
      if (ceilingElevation === null) {
        issues.push(
          geo(
            'Ceiling / heat-loss boundary elevation is not a number of 0 m or more. Enter a new value, or clear the value to use the value Vulcan works out.',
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
              'The ceiling elevation is above the roof base height. Enter a value at or below the roof base height.',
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
          'An external door is a vertical opening drawn as a line. Draw the door as a line on a wall, or clear External door.',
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

/**
 * Names each window, door or bay opening on `wall` that overlaps `opening` there, both along the
 * wall and in height: the overlapped area would be taken off the wall twice. A window over a door
 * shares its span but not its height, so it passes.
 */
function openingOverlapIssues(opening: Element, wall: Element, elementsById: Record<string, Element>, floors: Floor[]): string[] {
  const spans = openingsOnWall(wall, elementsById, floors);
  const self = spans.find((s) => s.id === opening.id);
  if (!self) return [];
  const subject = self.label.startsWith('bay') ? 'The bay' : 'It';
  return spans
    .filter((o) => o !== self
      && Math.min(o.to, self.to) - Math.max(o.from, self.from) > OPENING_OVERLAP_TOL_M
      && Math.min(o.top, self.top) - Math.max(o.bottom, self.bottom) > OPENING_OVERLAP_TOL_M)
    .map((o) => `${subject} overlaps ${o.label} on wall '${wall.name}'. Move one opening, or make one opening smaller.`);
}

/**
 * Names a wall opening that is not inside the shape of its host wall's profiled face
 * (`openingInWallFace`). Null when it fits or the wall has no profiled face.
 */
function openingOutsideWallFaceIssue(opening: Element, wall: Element, floors: StackFloor[]): string | null {
  if (!readProfiledLineFace(wall.extra_json) || opening.coordinates?.length !== 2 || wall.coordinates?.length !== 2) return null;
  const outside = !openingInWallFace(opening, wall, elementBaseElevationMForTb(opening, floors), elementBaseElevationMForTb(wall, floors));
  return outside ? `Opening is not inside the shape of wall "${wall.name}". Move the opening, or change its size to fit the wall.` : null;
}

/**
 * A wall edge fitted to the roofs (On roof, Under roof) that no roof now covers: the store fits each
 * other one again (`refitRoofWallEdges`), but this one has no fit, so its old shape would run.
 */
function noRoofForFitWarning(
  element: Element,
  elements: Element[],
  floors: StackFloor[],
  globalOrientationOffset: number | undefined,
): string | null {
  const face = readProfiledLineFace((element as { extra_json?: unknown }).extra_json);
  if (!face) return null;
  const lost = (['top', 'bottom'] as const).find((edge) => face[`${edge}_mode`] === 'roof' && !deriveWallEdgeFromRoofs(
    element, elements, floors, globalOrientationOffset, edge, edge === 'top' ? face.bottom_profile : face.top_profile));
  if (!lost) return null;
  return lost === 'top'
    ? 'No roof is over this wall now. Set its top to Flat or Custom.'
    : 'No roof is under this wall now. Set its bottom to Flat or Custom.';
}

/**
 * Footprints of walls standing on a roof that do not close or are not clear (roofCutouts.ts), named
 * on the roof and on each wall involved, so the list takes the user to either. Each blocks the run
 * but `cannotDraw` (only the 3D view leaves the cut out): a footprint that does not close, is not
 * clear or cannot be cut is not cut from the roof, so its gross area would go to HEM, and a wall
 * that faces into its footprint goes with the opposite bearing.
 */
function roofFootprintIssues(
  element: Element,
  elements: Element[],
  floors: StackFloor[],
  globalOrientationOffset: number | undefined,
): Array<{ message: string; blocking: boolean }> {
  if (element.type !== 'BuildingElementOpaque' && !isFootprintWall(element)) return [];
  if (!modelMayHaveRoofCutouts(elements)) return [];
  // Each roof's derivation is shared across the pass; a wall reads the issues that name it.
  const roofs = isFootprintWall(element) ? roofsForCutouts(elements, globalOrientationOffset) : [element];
  return roofs.flatMap((roof) => (deriveRoofCutout(roof, elements, floors, globalOrientationOffset)?.issues ?? [])
    .flatMap((issue) => (roof.id === element.id || issue.wallNames.includes(element.name)
      ? [{ message: roofFootprintIssueMessage(roof.name, issue), blocking: issue.kind !== 'cannotDraw' }] : [])));
}

/**
 * How far an opening may lie off its host wall, across it or past an end, and still be on it; and how far a roof may
 * reach past its walls (`roofExtendsPastWalls`), which a fitted roof's outline keeps to (roofPart.ts `simplify`).
 */
export const { host_wall_tol_m: HOST_WALL_TOLERANCE_M } = geometryTolerances;
/** How far a wall's middle may lie from an outline and still be on it (the outline's noding step). */
const OUTLINE_JOIN_M = 0.1;

/** Each roof part's issue when its walls have left it (`roofOffItsWalls`), per model and roof (`perRoofBasis`). */
const roofsOffWalls: RoofBasisMemo<{ anchorId: string; message: string; refit: boolean } | null> = new WeakMap();

/** The issue of `member`'s roof part when its walls have left it (`roofOffItsWalls`), with the anchor it goes on; else null. */
function roofOffWalls(member: Element, elementsById: Record<string, Element>, allElements: Element[], basis: RoofBasis) {
  const bundle = getHemieBundle(member);
  if (bundle?.kind !== 'roof') return null;
  return perRoofBasis(roofsOffWalls, elementsById, basis, bundle.bundle_id, () => {
    const anchor = roofAnchor(getHemieBundleMembers(allElements, bundle.bundle_id));
    const off = anchor ? roofOffItsWalls(anchor, allElements, basis) : null;
    return off && { anchorId: anchor!.id, ...off };
  });
}

/** A floor of each kind to draw, by its element type and the choices that make it a floor, as the editor shows them. */
const FLOOR_LIKE: Record<FloorKind, string> = {
  ground: 'a Ground floor there',
  party: "an Internal element polygon there with Surface set to 'Floor' and Party floor set to Yes",
  internal: "an Internal element polygon there with Surface set to 'Floor'",
  unheated: "an Unheated boundary polygon there with Surface set to 'Floor'",
  exposed: "an External surface polygon there with Surface set to 'Floor'",
};

/** Each storey's parts with no roof over them (`rooflessParts`), per elements map. */
const rooflessByStorey = new WeakMap<object, Map<number, ReturnType<typeof rooflessParts>>>();

/**
 * The rule: a part of a storey that no roof covers stops the run wherever the converter would run the model with that
 * part open to the sky, so with no heat loss through its top: a wrong building. That is a house as the saved model gives
 * the converter its build type (`writtenBuildType`: stated and not a flat or maisonette, or, on a converter that works it
 * out from the party walls, none stated; those never give a flat), on a target that takes each drawn element, with some
 * roof drawn (`rooflessParts`). Not an existing building on HEM:EPC: its HEMIE form takes each part's roof from its plan,
 * and names a part with no roof itself (E_EPC_HEMIE_NO_ROOF). The converter's house-wide W_NO_ROOF (no roof at all)
 * stays a warning with its To add row; whether that one should stop the run is a separate converter question.
 * The issue goes on the part's first own wall. A stated flat or maisonette with a top over some of it gets advice, not a
 * stop: a neighbour's floor may be over the rest, and one with no top of its own (a bay's or a conservatory's roof is not one) may have only neighbours above.
 */
function rooflessPartIssue(wall: Element, elementsById: Record<string, Element>, allElements: Element[], context: ValidationContext): { message: string; house: boolean } | null {
  if (!isFootprintWall(wall)) return null;
  const settings = context.complianceSettings ?? {};
  const rules = targetRules(context.schemaPort, settings);
  const buildType = writtenBuildType(settings, rules);
  const house = isHouseType(buildType) ?? (rules.derivedMetadataRows?.includes('General_build_type') || undefined);
  if (house === undefined || isExistingOnEpc(context)) return null;
  const z = Math.floor(wall.coordinates[0]?.z ?? 0);
  let byStorey = rooflessByStorey.get(elementsById);
  if (!byStorey) rooflessByStorey.set(elementsById, (byStorey = new Map()));
  if (!byStorey.has(z)) byStorey.set(z, rooflessParts(allElements, z));
  const part = byStorey.get(z)!.find(({ walls }) => walls[0]!.id === wall.id);
  if (!part || (!house && !allElements.some((e) => !coversOwnPartOnly(e) && topOver(allElements, z)(e)))) return null;
  const names = LIST_FORMAT.format(part.walls.map((w) => `'${w.name}'`));
  const fix = house ? 'Draw its roof.' : 'Draw a roof or party ceiling there.';
  return { house, message: `${part.open ? `${+part.open.toFixed(2)} m²` : 'The part'} of the storey inside ${part.walls.length > 1 ? 'walls' : 'wall'} ${names} has no ${house ? 'roof' : 'roof or party ceiling'} drawn over it. ${fix}` };
}

/** Whether the run is HEM:EPC for an existing building, whose form works out each part's roof and gables from its plan. */
const isExistingOnEpc = (context: ValidationContext): boolean => targetRules(context.schemaPort, context.complianceSettings ?? {}).modelProfile === 'epc'
  && (context.complianceSettings as { IsExistingBuilding?: unknown } | undefined)?.IsExistingBuilding === true;

/**
 * What a heated roof drawn by hand leaves to settle (`heatedSpace`). On the first of the walls of a storey that it goes on past: one
 * notice for each storey, as a loft and a room behind them are one drawing, and the run counts a room. On a slope that is too low. On the
 * first of the slopes that are open at an end or a high side: one notice for the home.
 */
function heatedRoofNotice(element: Element, elementsById: Record<string, Element>, floors: Floor[], context: ValidationContext): { message: string; field: string } | null {
  const elements = Object.values(elementsById);
  const space = heatedSpace(elements, floors, context.globalOrientationOffset ?? 0);
  const past = space?.past.get(Math.floor(element.coordinates?.[0]?.z ?? 0));
  if (past?.walls[0]!.id === element.id) {
    const names = LIST_FORMAT.format(past.walls.map((wall) => `'${wall.name}'`));
    const [walls, internal] = past.walls.length === 1 ? ['wall', 'an Internal element'] : ['walls', 'Internal elements'];
    const at = past.height === undefined ? '' : `, with a base height of ${past.height} m,`;
    return { field: 'coordinates', message: `The heated roof goes on past ${walls} ${names}. End the heated roof at the ${walls}${at} and draw an unheated pitched roof over any loft behind, or make the ${walls} ${internal} if a room is behind.` };
  }
  const open = space && !isExistingOnEpc(context) ? space.open : [];
  const [slopes, walls] = (['slope', 'wall'] as const).map((part) => elements.filter((el) => open.some((end) => end[part] === el))) as [Element[], Element[]];
  if (slopes[0]?.id === element.id) {
    const listed = (kind: string, all: Element[]) => `${kind}${all.length > 1 ? 's' : ''} ${LIST_FORMAT.format(all.map(({ name }) => `'${name}'`))}`;
    return { field: 'coordinates', message: `The heated space under ${listed('roof slope', slopes)} is open at the side. Draw a wall there, ${walls.length ? `from the top of ${listed('wall', walls)} ` : ''}up to the roof.` };
  }
  const low = space?.low.get(element.id);
  if (!low) return null;
  return { field: 'base_height', message: isVerticalLineWall(low.meets)
    ? `Roof slope '${element.name}' starts ${low.by} m below the top of wall '${low.meets.name}'. Set its base height to ${low.base} m, or lower the wall to it.`
    : `Roof slope '${element.name}' ends ${low.by} m below roof slope '${low.meets.name}' where they meet. Set its base height to ${low.base} m, correct its pitch, or draw the wall between them.` };
}

/** Each zone's wall outlines, per elements map: every storey's rings its boundary walls close, and the walls outside them all. */
const zoneWallOutlines = new WeakMap<object, Map<string, { rings: Array<Array<{ x: number; y: number }>>; loose: Array<[{ x: number; y: number }, { x: number; y: number }]> }>>();

/** Whether more than `OUTLINE_JOIN_M` of the line a→b lies on or inside `ring`: each piece of it between the ring's edges, read at its middle. */
function lineInside(a: { x: number; y: number }, b: { x: number; y: number }, ring: Array<{ x: number; y: number }>): boolean {
  const r = { x: b.x - a.x, y: b.y - a.y };
  const cuts = ring.flatMap((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    const s = { x: q.x - p.x, y: q.y - p.y };
    const d = r.x * s.y - r.y * s.x;
    if (Math.abs(d) < 1e-12) return [];
    const t = ((p.x - a.x) * s.y - (p.y - a.y) * s.x) / d;
    const u = ((p.x - a.x) * r.y - (p.y - a.y) * r.x) / d;
    return t > 0 && t < 1 && u >= 0 && u <= 1 ? [t] : [];
  });
  const ts = [0, ...cuts.sort((x, y) => x - y), 1];
  return ts.slice(1).some((t, i) => {
    const m = (ts[i]! + t) / 2;
    const q = { x: a.x + r.x * m, y: a.y + r.y * m };
    return (t - ts[i]!) * Math.hypot(r.x, r.y) > OUTLINE_JOIN_M && (isPointInPolygon2D(q, ring) || distToRing(q, ring) <= OUTLINE_JOIN_M);
  });
}

/**
 * Whether a roof reaches past the walls that bound its zone in plan: a vertex outside every outline
 * those walls close on any storey (`wallOutlineRings`), by more than the tolerance. A terrace's roof
 * sits on its party walls too, so every boundary wall counts (`isFootprintWall`). A wall outside every
 * outline (an extension drawn with a gap) leaves the outline unknown where it stands: no answer for a
 * roof a stretch of it is on or under (`lineInside`), rather than a warning against the other walls. A
 * roof it only touches at an end, or that is away from it, is still read.
 */
export function roofExtendsPastWalls(roof: Element, elementsById: Record<string, Element>): boolean {
  let byZone = zoneWallOutlines.get(elementsById);
  if (!byZone) zoneWallOutlines.set(elementsById, (byZone = new Map()));
  const zone = roof.zoneId ?? '';
  const { rings, loose } = byZone.get(zone) ?? (() => {
    const byStorey = new Map<number, Element[]>();
    for (const wall of Object.values(elementsById)) {
      if (!isFootprintWall(wall) || wall.zoneId !== roof.zoneId) continue;
      const z = Math.floor(wall.coordinates[0]?.z ?? 0);
      byStorey.set(z, [...(byStorey.get(z) ?? []), wall]);
    }
    const rings = [...byStorey].flatMap(([z, walls]) => wallOutlineRings(walls, z).map((ring) => ring.map(([x, y]) => ({ x, y }))));
    // A wall whose middle is on or inside an outline is enclosed: a house wall behind a bay, or a gable of a room in the
    // roof over the storey below. The others are loose.
    const loose = [...byStorey.values()].flat().map((wall) => [wall.coordinates[0]!, wall.coordinates[1]!] as [{ x: number; y: number }, { x: number; y: number }])
      .filter(([a, b]) => {
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        return !rings.some((ring) => isPointInPolygon2D(mid, ring) || distToRing(mid, ring) <= OUTLINE_JOIN_M);
      });
    const found = { rings, loose };
    byZone.set(zone, found);
    return found;
  })();
  if (!rings.length || loose.some(([a, b]) => lineInside(a, b, roof.coordinates))) return false;
  return roof.coordinates.some((p) => !rings.some((ring) => isPointInPolygon2D(p, ring) || distToRing(p, ring) <= HOST_WALL_TOLERANCE_M));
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
  const root = port.getRootSchema(targetSchemaMode(port)) as SchemaNode | null;
  const start = root?.properties?.HotWaterDemand;
  if (!root || !start) return undefined;
  const nodes = new Map<string, SchemaNode[]>();
  const seen = new Set<unknown>();
  const walk = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    const node = value as SchemaNode;
    if (typeof node.$ref === 'string') walk(root.$defs?.[node.$ref.split('/').pop()!]);
    for (const [key, value] of Object.entries(node.properties ?? {})) nodes.set(key, [...(nodes.get(key) ?? []), value]);
    for (const key of ['anyOf', 'oneOf', 'allOf'] as const) if (Array.isArray(node[key])) node[key].forEach(walk);
    for (const key of ['additionalProperties', 'then', 'else'] as const) walk(node[key]);
    Object.values(node.properties ?? {}).forEach((child) => { if (child !== node.properties) walk(child); });
  };
  // The node that holds the section's properties, through `$ref` and `anyOf` wrappers (EPC allows null).
  const withProperties = (node: SchemaNode | undefined, depth = 0): SchemaNode | undefined => {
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

/** The fix for a window or door that is off its wall or runs past an end of it. */
const openingOnWallFix = (opening: Element, wall: Element) => `Move or narrow '${opening.name}' to fit on '${wall.name}', or make the wall longer.`;

/** Whether both ends of a straight opening lie on the straight host wall; other shapes are not judged. */
export function isOnHostWall(opening: Element['coordinates'] | undefined, wall: Element['coordinates'] | undefined): boolean {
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

/**
 * The host gives a schema that has not loaded yet: a check that reads it asks nothing until it is there, never a guess
 * (the app's live check, which converts against the target's own files, holds Run meanwhile). A host with no schema
 * (`unavailable`: the command line) keeps its checks.
 */
const schemaLoading = (port: GeometrySchemaPort): boolean =>
  port.availability === 'available' && !port.getRootSchema(targetSchemaMode(port));

/** A context with no floors: one list, so the roof fault issues it reads keep their memo (`roofFaultIssueOf`). */
const NO_ROOF_FLOORS: Floor[] = [];

/** What a roof's fit and its fixes read besides the elements (`RoofBasis`), from the check's context. */
function roofBasis(context: ValidationContext): RoofBasis {
  const floors = context.floors ?? NO_ROOF_FLOORS;
  const existing = takesHemieForm(context);
  return { floors, floorsForZones: () => floorsWithEffectiveZones(floors, existing), globalOrientationOffset: context.globalOrientationOffset ?? 0, complianceSettings: context.complianceSettings ?? {}, existingBuilding: () => existing };
}

/** The model takes HEMIE form (`constructionBands`): the conversion reads categories and defaults where a new build reads drawn detail. */
const takesHemieForm = (context: ValidationContext): boolean =>
  targetRules(context.schemaPort, context.complianceSettings ?? {}).constructionBands;

const ventilationBaseFrames = new WeakMap<Element[], WeakMap<object, WeakMap<object, VentilationZoneBaseFrame | undefined>>>();
const NO_FLOORS = {};
/** `groundWallTopMisses` once per validation pass: the store replaces the elements and floors arrays on change. */
const topMisses = new WeakMap<Element[], WeakMap<object, ReturnType<typeof groundWallTopMisses>>>();
function topMissesOf(floors: readonly Floor[], elements: Element[]): ReturnType<typeof groundWallTopMisses> {
  let byFloors = topMisses.get(elements);
  if (!byFloors) topMisses.set(elements, (byFloors = new WeakMap()));
  if (!byFloors.has(floors)) byFloors.set(floors, groundWallTopMisses(floors, elements));
  return byFloors.get(floors);
}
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

const groundedFloors = new WeakMap<VentilationZoneBaseFrame, Floor[]>();
/**
 * `floors` as the base checks read them. In a dwelling drawn at its height above the ground, the zone base's own
 * (`ventilationZoneBaseFrame`), the ground storey stands where its lowest outside wall does, not at 0, so no check asks
 * to lower its walls. A base typed for the storey stays.
 */
export function floorsAtDwellingLevel(floors: Floor[], elements: Element[], complianceSettings: GlobalSettingsShape | undefined): Floor[] {
  const frame = complianceSettings && ventilationZoneBaseFrameFor(elements, floors, complianceSettings);
  if (!frame || frame.problem !== undefined || frame.drawingZ <= DRAWN_AT_ZERO_TOLERANCE_M) return floors;
  const known = groundedFloors.get(frame);
  if (known) return known;
  const feet = elements.flatMap((el) => (el.type === 'BuildingElementOpaque' && !el.is_external_door && isVerticalLineWall(el) && !isBundlePart(el)
    && storeyOfPoints(el.coordinates) === 0 && typeof el.base_height === 'number' ? [el.base_height] : []));
  const level = Math.min(...feet);
  const raised = feet.length && level > DRAWN_AT_ZERO_TOLERANCE_M
    ? floors.map((floor) => (floor.zIndex === 0 && floor.baseHeightUserOverride !== true ? { ...floor, baseHeight: level, baseHeightUserOverride: true } : floor))
    : floors;
  groundedFloors.set(frame, raised);
  return raised;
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
  // A plot's object Vulcan could not check against this dwelling: its copy may shade from inside it.
  const unchecked = element.type === 'ContextShading' ? uncheckedOverlapProblem(element) : null;
  if (unchecked) issues.push(geoIssue(unchecked, 'coordinates'));
  const wallFaceIssue = profiledWallFaceIssue(element);
  if (wallFaceIssue) issues.push(geoIssue(wallFaceIssue, WALL_SHAPE_FIELD));
  // A bay or conservatory whose host wall moved or went: named on its anchor, with Place again where that fixes it.
  const bundleHostIssue = context.elementsById && getHemieBundle(element)?.role === 'front-wall'
    ? hemieBundleHostProblem(element, Object.values(context.elementsById))
    : null;
  if (bundleHostIssue) {
    issues.push({ ...geoIssue(bundleHostIssue.message, bundleHostIssue.field ?? 'coordinates'), ...(bundleHostIssue.placeAgain ? { fix: 'place_again' as const } : {}) });
  }
  // A bay netted from its wall is an opening in it: named where it overlaps a window or door there.
  const bayHost = !bundleHostIssue && context.elementsById && bayOpeningInHost(element, Object.values(context.elementsById))
    ? Object.values(context.elementsById).find((e) => e.name === element.parent_element && e.zoneId === element.zoneId)
    : undefined;
  if (bayHost) {
    for (const overlap of openingOverlapIssues(element, bayHost, context.elementsById!, context.floors ?? [])) issues.push(geoIssue(overlap, 'coordinates'));
  }
  // A required input the part still lacks: nothing is drawn or entered for it.
  // A part whose host went is placed again or deleted first: what it lacks is for the part placed again.
  const bundleMissing = !bundleHostIssue && context.elementsById && getHemieBundle(element)?.role === 'front-wall'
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

  const pushMissingRise = (line: Element, heightAtEnd: string): void => {
    const message = missingRiseMessage(line);
    if (message) issues.push(geo(message, heightAtEnd));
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
  // A roof drawn a storey over the walls it sits on, as the converter takes a part's roof: every
  // corner on a wall of the storey below whose top its base is at. Judged there, not on the storey
  // it is drawn on. Its base can be under that storey's floor (a lower part's roof) or over it (an
  // extension taller than the storey below): the walls its corners are on decide, not the floor.
  const restsOnStoreyBelow = (): boolean => {
    const pitch = (element as { pitch?: unknown }).pitch;
    const base = (element as { base_height?: unknown }).base_height;
    const coords = element.coordinates;
    const z = coords?.[0]?.z;
    if (element.type !== 'BuildingElementOpaque' || !elementsById || !floors?.length || !coords || coords.length < 3
      || typeof pitch !== 'number' || !Number.isFinite(pitch) || pitchFacing(pitch) !== 'up'
      || typeof base !== 'number' || !Number.isFinite(base) || typeof z !== 'number' || Math.floor(z) < 1) return false;
    // Each corner on a wall below whose top the roof's base is at (within 0.05 m): the walls its
    // corners are on, not the storey's lowest walls.
    const below = { ...element, coordinates: coords.map((c) => ({ ...c, z: (c.z ?? 0) - 1 })) };
    const onTopOf = new Set<number>();
    const onAnyWall = new Set<number>();
    // A wall with no base (a party wall) stands on its storey's base; none when that is unknown.
    const footOf = storeyWallFoot(floors, allElements);
    for (const wall of allElements) {
      if (!isVerticalLineWall(wall) || Math.floor(wall.coordinates[0]?.z ?? 0) !== Math.floor(z) - 1) continue;
      const on = getWallSupportedSnappedVertices(below, { [below.id]: below, [wall.id]: wall });
      for (const index of on) onAnyWall.add(index);
      const foot = footOf(wall);
      if (foot === undefined) continue;
      const top = foot + ((wall as { height?: unknown }).height as number);
      if (!Number.isFinite(top) || Math.abs(base - top) > 0.05) continue;
      for (const index of on) onTopOf.add(index);
    }
    // A corner where walls of different heights meet passes on any one of them at the roof's base.
    // A corner on no wall below (over the open joint to a taller part, where storey z starts at
    // that part's walls) passes when it meets another element on its own storey, as Warning 4 asks.
    // Two roof halves over an open joint may meet only each other there, as Warning 4 accepts; at
    // least one corner must still be on a wall at the roof's base.
    if (onTopOf.size === 0) return false;
    const met = getWallSupportedSnappedVertices(element, elementsById);
    return coords.every((_, index) => onTopOf.has(index) || (!onAnyWall.has(index) && met.has(index)));
  };
  const stackWarning = floors ? floorStackWarning(element, allElements, floorsAtDwellingLevel(floors, elementsForBase, context.complianceSettings), context.floorStackWarnings) : null;
  if (stackWarning) warnings.push(stackWarning);
  if (context.repeatedNameIds?.has(element.id)) warnings.push(geo(`Another element is named '${element.name}'. Rename this element.`, 'name'));
  const aboveCeiling = elementsById && floors ? getWallAboveStoreyCeiling(element, elementsById, floors) : null;
  if (aboveCeiling) warnings.push(geo(wallIntoStoreyAboveMessage(aboveCeiling), 'height'));
  // Its wall counts only its part below that ceiling and the wall of the storey above is not netted
  // of it, so the run would count the opening's area twice: an issue.
  const openingAboveCeiling = elementsById && floors ? getOpeningAboveStoreyCeiling(element, elementsById, floors) : null;
  if (openingAboveCeiling) {
    issues.push(geo(
      `This opening is above the ceiling of the storey of '${openingAboveCeiling.wallName}', in ${fhsFloorCodeForCanvasFloor(openingAboveCeiling.storeyAboveZ)}. Put the opening in the ${fhsFloorCodeForCanvasFloor(openingAboveCeiling.storeyAboveZ)} wall.`,
      'base_height',
    ));
  }
  const heatedRoof = elementsById && floors ? heatedRoofNotice(element, elementsById, floors, context) : null;
  if (heatedRoof) warnings.push(geo(heatedRoof.message, heatedRoof.field));
  const noRoofForFit = elementsById
    ? noRoofForFitWarning(element, allElements, effectiveFloors(), context.globalOrientationOffset)
    : null;
  if (noRoofForFit) issues.push(geo(noRoofForFit, WALL_SHAPE_FIELD));
  // A roof above the walls under it (a lift an earlier storey edit left, or a typed base): Rest on walls puts it down.
  const aboveWalls = elementsById ? roofAboveWalls(element, allElements, effectiveFloors()) : null;
  if (aboveWalls) warnings.push({ ...geo(`${element.name} sits ${aboveWalls.gap} m above its walls. Lower the roof onto its walls.`, 'base_height'), fix: 'rest_on_walls' });
  // A wall off the eaves of the roof, fitted or drawn, that sits on most of its storey's walls. Above them, the run counts
  // the strip above the eaves as wall and as roof: an error, whose fix sets the wall to the eaves (owner, 21 Dec).
  const offEaves = elementsById ? wallOffEaves(element, allElements) : null;
  // A base at or above the eaves has no height that meets them: the issue names the base, with no fix button.
  if (offEaves?.above && offEaves.height === null) issues.push(geo(offEaves.message, 'base_height'));
  else if (offEaves?.above) issues.push({ ...geo(offEaves.message, 'height'), fix: 'eaves_height' });
  else if (offEaves) warnings.push(geo(offEaves.message, 'height'));
  // The floor zone and the wall steps under the room would go to HEM wrong: an error, so the run stops.
  const splitError = elementsById ? roomFloorSplitError(element, allElements) : null;
  if (splitError) issues.push(geo(splitError, 'roomLength'));
  // An edge set to abuts with nothing above it draws no wall: an error, so the run stops.
  const abutsError = elementsById ? roofAbutsNothingError(element, allElements) : null;
  if (abutsError) issues.push(geo(abutsError, 'edges'));
  // A set-in room with a thin strip of eaves: most often a width measured on other wall lines.
  const eavesWarning = elementsById ? roomEavesWarning(element, allElements) : null;
  if (eavesWarning) warnings.push(geo(eavesWarning, 'roomWidth'));
  const roofless = elementsById ? rooflessPartIssue(element, elementsById, allElements, context) : null;
  if (roofless?.house) issues.push({ ...geo(roofless.message), fix: 'fit_roof' });
  else if (roofless) warnings.push(geo(roofless.message));
  if (elementsById) {
    const isWall = isFootprintWall(element);
    for (const { message, blocking } of roofFootprintIssues(element, allElements, effectiveFloors(), context.globalOrientationOffset)) {
      (blocking ? issues : warnings).push(geo(message, isWall ? 'height' : 'area'));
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
    issues.push(geo('Enter a name.', 'name'));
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
    if (hosts.length > 1) issues.push(geo(`Two elements are named '${element.parent_element}'. Rename one of the two elements.`, 'parent_element'));
    // An outside wall's opening is judged with the openings below (isOpeningWithinWallLine); this judges a door's
    // party wall or wall to an unheated space. HEM takes the whole opening off its wall, on every target.
    else if (host && host.type !== 'BuildingElementOpaque' && !isOnHostWall(element.coordinates, host.coordinates)) {
      issues.push(geo(openingOnWallFix(element, host), 'coordinates'));
    }
  }

  // A roof Vulcan fitted whose walls moved since, or no longer reach its eaves, with no Refit: its planes no longer
  // stand on the walls, and the run would take them as they are. One issue for the roof, on its anchor, with Refit.
  // Walls that close no outline now, or a fit Vulcan cannot make, give the roof editor's problem, which names its fix.
  const basis = roofBasis(context);
  const offWalls = elementsById ? roofOffWalls(element, elementsById, allElements, basis) : null;
  if (offWalls?.anchorId === element.id) issues.push({ ...geo(offWalls.message), ...(offWalls.refit ? { fix: 'refit' as const } : {}) });
  // A fitted roof with a measurement it needs left blank: the run would take another roof (a room as a cold loft).
  const fittedTo = elementsById && !offWalls ? roofParameters(element) : null;
  // A slope changed by hand keeps it while the slopes are still all the cold loft's.
  const asRoom = !!fittedTo && (!fittedTo.drawn || (fittedTo.use === 'room' && getHemieBundleMembers(allElements, getHemieBundle(element)!.bundle_id)
    .every((e) => !getHemieBundle(e)!.role.startsWith('slope') || isColdRoofPlane(e, allElements))));
  const outline = fittedTo?.outline && asRoom ? roofOutline(allElements, fittedTo) : null;
  const blank = outline && !('problem' in outline) ? roofBlankNotice(getHemieBundle(element)!.bundle_name ?? element.name, outline, fittedTo!) : null;
  if (blank) issues.push(geo(blank.message, blank.field));
  // A fitted roof part that is not sound (a slope past its ridge, eaves inside the house): the run would take it as
  // drawn. One issue for the roof, on its anchor, that names the wall to change or says to change the planes.
  const fault = elementsById && !offWalls && !blank && roofParameters(element) ? roofFaultIssueOf(element, elementsById, basis) : null;
  if (fault) issues.push(geo(fault, 'edges'));
  // A fitted roof that leaves some of the storey's floor under no roof: the run takes it as fitted, so a warning.
  if (elementsById && !offWalls && !fault) for (const said of roofUncoveredWarnings(element, elementsById)) warnings.push(geo(said, 'edges'));
  // Roof planes the assessor drew, a part's or loose, read as drawn: a fault stops the run and the fix is to change them.
  if (elementsById && !offWalls) for (const { message, fix } of drawnRoofFaults(elementsById, basis).get(element.id) ?? []) issues.push({ ...geo(message, 'coordinates'), ...(fix ? { fix } : {}) });
  // A roof drawn past the walls is a drawing error: eaves overhang is not roof area, and nothing clips
  // it, so the run would take the overhang as roof area. An issue. A roof off its walls has the issue above.
  if (elementsById && !offWalls && element.type === 'BuildingElementOpaque' && typeof element.pitch === 'number'
    && element.pitch <= HEM_UNHEATED_PITCHED_ROOF_MAX_PITCH_DEG && (element.coordinates?.length ?? 0) >= 3) {
    if (roofExtendsPastWalls(element, elementsById)) {
      // A fitted roof part's planes follow its walls when it is fitted again (Refit); planes saved as drawn, as other planes, the assessor draws again.
      issues.push(fittedRoofAnchorOf(element, allElements)
        ? { ...geo('The roof extends past the walls. Refit the roof to its walls: an eaves overhang is not roof area.', 'coordinates'), fix: 'refit' }
        : geo('The roof extends past the walls. Draw the roof to the walls: an eaves overhang is not roof area.', 'coordinates'));
    }
  }

  // Walls that enclose an area no floor covers, where HEM gets a wrong value (`areasWithNoFloorFaults`): one error for
  // each area, on the first wall along it. The fix names the element type and the Surface choice as the editor shows them.
  if (elementsById && isVerticalLineWall(element)) {
    for (const area of areasWithNoFloorFaults(elementsById, zones)) {
      if (area.walls[0]?.id !== element.id) continue;
      const one = area.walls.length === 1;
      const names = LIST_FORMAT.format(area.walls.map((wall) => `'${wall.name}'`));
      const fault = `${one ? 'Wall' : 'Walls'} ${names} on ${fhsFloorCodeForCanvasFloor(area.level)} ${one ? 'encloses' : 'enclose'} ${area.areaM2.toFixed(1)} m² that no floor covers`;
      const move = one ? 'move the wall to the edge of the floors' : 'move the walls to the edges of the floors';
      const these = one ? 'this wall' : 'these walls';
      // The lowest storey drawn: the ground floor of a house, and of a flat only on the building's own ground storey.
      const settings = context.complianceSettings ?? {};
      const house = isHouseType(writtenBuildType(settings, targetRules(context.schemaPort, settings)));
      const overOthers = house || settings.storey_of_dwelling === 1 ? false
        : house === false && (settings.storey_of_dwelling ?? 0) > 1 ? true : undefined;
      const missing = area.missing === 'ground' && overOthers ? 'unknown' : area.missing;
      // The drawing does not show what is under the lowest storey. The floor beside the area is only the most likely kind.
      const beside = missing === 'ground' || missing === 'unknown' ? area.beside : undefined;
      if (beside || missing === 'ground') {
        const other = !beside && overOthers === undefined && area.wholeStorey
          ? ". Under a flat over another home, draw an Internal element polygon with Surface set to 'Floor' and Party floor set to Yes"
          : `${beside ? ', like the floor beside it' : ''}, or another kind of floor if something else is below`;
        issues.push(geo(`${fault}. Draw ${FLOOR_LIKE[beside ?? 'ground']}${other}. Or ${move}.`, 'coordinates'));
      }
      else if (area.missing === 'exposed') {
        issues.push(geo(`${fault}. Draw an External surface polygon there, with Surface set to 'Floor: outside is below (180°)'. Over an unheated space such as a garage, draw an Unheated boundary polygon with 'Floor: other side is below (180°)'.`, 'coordinates'));
      } else if (missing === 'unknown') {
        issues.push(geo(`${fault}. Draw the floor there, with Surface set to 'Floor': an Internal element polygon with Party floor set to Yes over another home, an Unheated boundary polygon over an unheated space, or an External surface polygon over outside air.`, 'coordinates'));
      } else {
        // A storey with no floor at all is no space open to the storey below: its area is missing from the treated floor
        // area, and its floor is the fix.
        const open = area.wholeStorey ? null : openToStoreyBelowFix(area, Object.values(elementsById), context);
        issues.push(geo(`${fault}. Draw an Internal element polygon there.${open ? ` For a space open to the storey below, delete ${these}. ${open}` : ''}`, 'coordinates'));
      }
    }
  }

  // An outside wall inside a floor: HEM gets a wrong floor area, or a heat loss through a wall inside the home, whichever the
  // assessor means.
  const wallsInFloor = (elementsById && outsideWallsInFloors(elementsById, floors ?? NO_ROOF_FLOORS, context.globalOrientationOffset ?? 0).get(element.id)) ?? [];
  if (wallsInFloor.length) {
    const [wall, edge, part] = wallsInFloor.length === 1 ? ['an outside wall', 'edge', 'part of the wall that is'] : ['outside walls', 'edges', 'parts of the walls that are'];
    issues.push(geo(`The floor is on both sides of ${wall}. Move the floor's ${edge} to ${LIST_FORMAT.format(wallsInFloor.map(({ name }) => `'${name}'`))}, or delete the ${part} inside the home.`, 'coordinates'));
  }

  // Type-specific validation
  switch (element.type) {
    case 'BuildingElementOpaque': {
      const el = element as BuildingElementOpaque;
      const shape = getElementShape(el);
      // The converter blocks a drawing that does not place the ventilation zone base (E069).
      const frame = context.complianceSettings && ventilationZoneBaseFrameFor(elementsForBase, floors, context.complianceSettings);
      if (frame?.problem && frame.problemElementIds?.includes(el.id)) issues.push({ ...geo(`${frame.problem} ${frame.problemAction}`, 'base_height'), ...(frame.drawnBase !== undefined && { fix: 'zone_base' as const }) });

      if (shape === 'sloped-polygon' && el.coordinates && el.coordinates.length >= 3) {
        const derivedDimensions = deriveSlopedElementDimensions(el, context.globalOrientationOffset);
        pushSelfIntersectingSlopedPolygonWarning(el.coordinates, warnings, issues);

        if (!derivedDimensions || derivedDimensions.width === 0) {
          issues.push(geo(positiveMessage('Width', derivedDimensions?.width), 'width'));
        }
        if (!derivedDimensions || derivedDimensions.height === 0) {
          issues.push(geo(positiveMessage('Height', derivedDimensions?.height), 'height'));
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
          issues.push(geo(positiveMessage('Width', derivedWidth), 'width'));
        }
        if (derivedHeight === 0) {
          issues.push(geo(positiveMessage('Height', derivedHeight), 'height'));
        }
        // Area is derived from polygon, so only warn if truly problematic
        if (derivedArea === 0) {
          warnings.push(geo('The area is 0. Check its drawn points.', 'area'));
        }
      } else {
        // Use stored values for line elements. A wall that a bay or a conservatory takes the whole of has no width left:
        // its row keeps its place for when the part goes, and the run leaves it out.
        const [from, to] = el.coordinates ?? [];
        const takenWhole = getHostSplit(el)?.host === true && from !== undefined && to !== undefined && from.x === to.x && from.y === to.y;
        if (!takenWhole && !isPositiveFiniteNumber(el.width)) issues.push(geo(positiveMessage('Width', el.width), 'width'));
        if (!isPositiveFiniteNumber(el.height)) issues.push(geo(positiveMessage('Height', el.height), 'height'));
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
        pushSelfIntersectingSlopedPolygonWarning(el.coordinates, warnings, issues);

        if (!derivedDimensions || derivedDimensions.width === 0) {
          issues.push(geo(positiveMessage('Width', derivedDimensions?.width), 'width'));
        }
        if (!derivedDimensions || derivedDimensions.height === 0) {
          issues.push(geo(positiveMessage('Height', derivedDimensions?.height), 'height'));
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
          issues.push(geo(positiveMessage('Width', derivedWidth), 'width'));
        }
        if (derivedHeight === 0) {
          issues.push(geo(positiveMessage('Height', derivedHeight), 'height'));
        }
        // Area is derived from polygon, so only warn if truly problematic
        if (derivedArea === 0) {
          warnings.push(geo('The area is 0. Check its drawn points.', 'area'));
        }
      } else {
        // Use stored values for line elements
        if (!isPositiveFiniteNumber(el.width)) issues.push(geo(positiveMessage('Width', el.width), 'width'));
        if (!isPositiveFiniteNumber(el.height)) issues.push(geo(positiveMessage('Height', el.height), 'height'));
      }
      pushFarOutWarnings(el, warnings, geo, false);
      // Window-specific checks (only for transparent elements)
      if (!isPositiveFiniteNumber(el.frame_area_fraction) && !leftToTarget(el.type, 'frame_area_fraction')) {
        issues.push(geo(positiveMessage('Frame area fraction', el.frame_area_fraction), 'frame_area_fraction'));
      }
      // HEMIE takes the opening type in place of the FHS opening inputs, and gives it no default
      // (DESNZ-defined); a conservatory window is closed unless stated.
      const constructionBands = targetRules(schemaPort, context.complianceSettings ?? {}).constructionBands;
      const sections = windowSections(el);
      // The converter checks several sections, their opening types and widths (`hemie.rs` `section_errors`).
      if (constructionBands
        && sections.length < 2 && !sections[0]?.windowType
        && !(elementsById && isConservatoryGlazing(el, elementsById))) {
        issues.push(geo('Opening type is not set. Choose how this window opens.', 'window_sections'));
      }
      // A window in a wall with no sill: the form asks for it as Sill, and its mid height follows from it, so only the sill is asked.
      const sillWall = el.coordinates?.length === 2 && typeof el.base_height !== 'number' && elementsById
        ? Object.values(elementsById).find((e) => e.name === el.parent_element && e.zoneId === el.zoneId && isVerticalLineWall(e)) : undefined;
      // Every list of issues names the element, so the message does not: the same message on several windows is one.
      if (sillWall) issues.push(geo('Enter the sill height.', 'base_height'));
      if (!constructionBands) issues.push(...validateWindowOpenings(
        el,
        windowPartsArePhysical(schemaPort, targetSchemaMode(schemaPort)),
        () => getAreaBasedElementExportGeometry(el, context.globalOrientationOffset),
      ).filter((issue) => !(sillWall && issue.fieldKey === 'mid_height')));
      if (complianceValidationEnabled && context.complianceSettings) {
        const ventilationZoneBaseHeight = ventilationZoneBaseFrameFor(elementsForBase, floors, context.complianceSettings)?.drawingZ;
        if (ventilationZoneBaseHeight !== undefined) {
          const windowBaseHeight = getAreaBasedElementExportGeometry(el, context.globalOrientationOffset).baseHeight;
          if (windowBaseHeight !== undefined && windowBaseHeight < ventilationZoneBaseHeight) {
            issues.push(
              fhs(
                `Window base height (${formatNumberForIssue(windowBaseHeight)} m) is below the ventilation zone base, drawn at ${formatNumberForIssue(ventilationZoneBaseHeight)} m. Raise the window base height to ${formatNumberForIssue(ventilationZoneBaseHeight)} m or more.`,
                'base_height',
              ),
            );
          }
        }
      }
      // A roof window on no roof (a refit left no plane under it) keeps the tilt and facing it had,
      // which no roof now gives it: the run stops until it is on a roof.
      if (!el.parent_element && (el.coordinates?.length ?? 0) >= 3 && !getHemieBundle(el)) {
        issues.push(geo('This element is not on a roof. Move the element onto a roof.', 'parent_element'));
      }
      if (el.parent_element && elementsById && el.coordinates && el.coordinates.length >= 3) {
        const parent = Object.values(elementsById).find((candidate) => candidate.name === el.parent_element);
        if (
          parent &&
          parent.type === 'BuildingElementOpaque' &&
          Array.isArray(parent.coordinates) &&
          parent.coordinates.length >= 3 &&
          !isPanelFullyOnRoof(el, hostSurface(parent as BuildingElementOpaque, elementsById))
        ) {
          issues.push(geo(`Move or resize '${el.name}' to fit on '${parent.name}'.`, 'coordinates'));
        }
        const over = parent?.type === 'BuildingElementOpaque' ? roofOver(el, parent as BuildingElementOpaque, elementsById) : undefined;
        if (over) issues.push(geo(`'${el.name}' is under '${over.name}'. Move '${el.name}' to a part of '${parent!.name}' with no other roof above.`, 'coordinates'));
      }
      pushHorizontalPolygonPitchIssueIfNeeded(element, issues, geo);
      break;
    }

    case 'BuildingElementGround': {
      const groundElement = element as BuildingElementGround;
      if (!isPositiveFiniteNumber(groundElement.area)) {
        issues.push(geo(positiveMessage('Area', groundElement.area), 'area'));
      }
      if (!isPositiveFiniteNumber(groundElement.total_area) && !leftToTarget(element.type, 'total_area')) {
        issues.push(geo(positiveMessage('Total area', groundElement.total_area), 'total_area'));
      }
      const perimeterProblem = leftToTarget(element.type, 'perimeter') ? undefined
        : groundPerimeterProblem(elementsById ?? { [element.id]: groundElement }, groundElement);
      if (perimeterProblem) issues.push(geo(perimeterProblem, 'perimeter'));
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
      pushFarOutWarnings(adjacentElement, warnings, geo, false);
      if (element.type === 'BuildingElementPartyWall' && getElementShape(adjacentElement) !== 'line') {
        issues.push(geo('A party wall is one straight wall. Draw the party wall as a line.', 'coordinates'));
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
        pushSelfIntersectingSlopedPolygonWarning(adjCoords, warnings, issues);

        if (!derivedDimensions || derivedDimensions.width === 0) {
          issues.push(geo(positiveMessage('Width', derivedDimensions?.width), 'width'));
        }
        if (!derivedDimensions || derivedDimensions.height === 0) {
          issues.push(geo(positiveMessage('Height', derivedDimensions?.height), 'height'));
        }
        if (!derivedDimensions || derivedDimensions.area === 0) {
          issues.push(geo(positiveMessage('Area', derivedDimensions?.area), 'area'));
        }
        pushSlopedDimensionOverrideWarnings(adjacentElement, warnings, context.globalOrientationOffset);
      } else if (usePolygonDerivedAdjacentValidation) {
        // Horizontal-ish polygons (internal floors / ceilings): derive metrics from plan footprint
        const derivedArea = planArea;
        const derivedWidth = Math.sqrt(derivedArea);
        const derivedHeight = derivedWidth;

        if (derivedWidth === 0) {
          issues.push(geo(positiveMessage('Width', derivedWidth), 'width'));
        }
        if (derivedHeight === 0) {
          issues.push(geo(positiveMessage('Height', derivedHeight), 'height'));
        }
        if (derivedArea === 0) {
          issues.push(geo(positiveMessage('Area', derivedArea), 'area'));
        }
      } else {
        // Line segments and vertical faces (zero XY footprint): same rules as opaque line walls — width & height only
        if (!isPositiveFiniteNumber(adjacentElement.width)) {
          issues.push(geo(positiveMessage('Width', adjacentElement.width), 'width'));
        }
        if (!isPositiveFiniteNumber(adjacentElement.height)) {
          issues.push(geo(positiveMessage('Height', adjacentElement.height), 'height'));
        }
      }

      const namedZone = element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' ? adjacentUnconditionedZone(element) : undefined;
      if (namedZone !== undefined && !element.isPlaceholder) {
        // An existing building never takes them; any other model is judged once its schema has loaded.
        if ((takesHemieForm(context) || !schemaLoading(context.schemaPort)) && !takesUnconditionedZones(rootSchemaFor(context), takesHemieForm(context))) {
          issues.push(schema('This model cannot have unconditioned zones. Choose Resistance and enter the unheated space\'s resistance.', ZONE_UNCONDITIONED));
        } else if (elementsById && !unconditionedZoneNames(Object.values(elementsById)).includes(namedZone)) {
          issues.push({ ...schema(`Next to unconditioned zone '${namedZone}', which the model does not have. Choose a zone or add one.`, ZONE_UNCONDITIONED), fix: 'link' });
        }
      } else if (element.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' && !element.isPlaceholder
        && !leftToTarget(element.type, 'thermal_resistance_unconditioned_space')) {
        const unheated = element as BuildingElementAdjacentUnconditionedSpace_Simple;
        const ru = unheated.extra_json?.thermal_resistance_unconditioned_space;
        if (typeof ru !== 'number' || !Number.isFinite(ru) || ru <= 0) {
          issues.push(
            schema(
              'Enter R_u (the thermal resistance of the unheated space), or work out R_u with Calculate R_u',
              'thermal_resistance_unconditioned_space',
            ),
          );
        } else if (ru > 3) {
          warnings.push(
            fhs(
              'R_u is more than 3 m²·K/W, the most HEM takes. Enter 3 or less.',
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
        issues.push(geo(positiveMessage('Length', linearElement.length || undefined), 'length'));
      }
      pushMissingRise(linearElement, 'tb_z1');
      if (typeof linearElement.linear_thermal_transmittance !== 'number' || !Number.isFinite(linearElement.linear_thermal_transmittance)) {
        issues.push(geo('Enter the linear thermal transmittance.', 'linear_thermal_transmittance'));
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
        const changedAtJunction = context.changedSinceCalculation?.(linearElement);
        if (hasOutdatedCalculatedPsi(linearElement)) {
          warnings.push(
            geo('An earlier method calculated this ψ. Enter another ψ, or press Calculate value, then Solve and Use ψ.', 'linear_thermal_transmittance'),
          );
        } else if (changedAtJunction) {
          warnings.push(
            geo(`${changedAtJunction} changed after this ψ was calculated. Enter another ψ, or press Calculate value, then Solve and Use ψ.`, 'linear_thermal_transmittance'),
          );
        } else if (
          complianceValidationEnabled &&
          !solveOfCalculatedPsi(linearElement) &&
          !isConstructionDetailPsi(linearElement) &&
          !isWorkspacePsi &&
          !isApportionedPsi &&
          typeof junctionType === 'string' &&
          junctionType.trim() !== '' &&
          typeof psi === 'number' &&
          Number.isFinite(psi) &&
          inferPsiSourceFromValue(junctionType, psi) === 'custom'
        ) {
          warnings.push(
            geo(`ψ differs from the Table 3.7 value for ${junctionType}. Check the ψ value, or use the table value.`, 'linear_thermal_transmittance'),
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
        issues.push(geo('Enter the heat transfer coefficient.', 'heat_transfer_coeff'));
      }
      break;
    }

    case 'WindowShading': {
      const shadingElement = element as WindowShading;
      // The converter cannot place shading that names no window.
      if (!shadingElement.parent_element?.trim()) issues.push(geo('Choose the window.', 'parent_element'));
      if (!shadingElement.shading_type) {
        issues.push(geo('Choose the shading type.', 'shading_type'));
        break;
      }
      const allowedShadingTypes = allowedWindowShadingTypes(schemaPort, targetSchemaMode(schemaPort));
      if (allowedShadingTypes && !allowedShadingTypes.includes(shadingElement.shading_type)) {
        const windowName = shadingElement.parent_element?.trim();
        issues.push(geo(shadingElement.shading_type === 'reveal'
          ? `Reveal shading${windowName ? ` on window ${windowName}` : ''} does not run on this HEM version. Enter an overhang and two side fins.`
          : `Shading type ${shadingElement.shading_type} does not run on this HEM version. Choose another type.`, 'shading_type'));
        break;
      }
      if (shadingElement.shading_type === 'object') {
        // An existing building's conversion reads the obstacle's kind alone.
        if (takesHemieForm(context)) break;
        if (typeof shadingElement.distance !== 'number' || !Number.isFinite(shadingElement.distance) || shadingElement.distance < 0) {
          issues.push(geo('Enter the distance from the window to the shading, 0 m or more.', 'distance'));
        }
        if (!isPositiveFiniteNumber(shadingElement.height)) {
          issues.push(geo(positiveMessage('Height', shadingElement.height), 'height'));
        }
        if (shadingElement.transparency === undefined || shadingElement.transparency === null || shadingElement.transparency < 0) {
          issues.push(geo(numberProblem('Transparency', shadingElement.transparency, { min: 0 }) ?? rangeMessage('Transparency', { min: 0 }), 'transparency'));
        }
      } else {
        // For overhang/sidefin/reveal types, distance is user-input; the schema allows 0.
        if (typeof shadingElement.distance !== 'number' || !Number.isFinite(shadingElement.distance) || shadingElement.distance < 0) {
          issues.push(geo('Enter the distance from the window to the shading, 0 m or more.', 'distance'));
        }
        if (!isPositiveFiniteNumber(shadingElement.depth)) {
          issues.push(geo(positiveMessage('Depth', shadingElement.depth), 'depth'));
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
          ? positiveMessage('Efficacy', lightingElement.efficacy)
          : extra._lighting_grade === 'G' ? 'Choose an efficiency grade above G.' : 'Choose an efficiency grade.', 'efficacy'));
      }
      if (!lightingElement.simplified_lighting) {
        if (!isWholeUnitCount(lightingElement.count)) {
          issues.push(geo('Enter a whole number of 1 or more for the count.', 'count'));
        }
        if (!isPositiveFiniteNumber(lightingElement.power)) {
          issues.push(geo(positiveMessage('Power', lightingElement.power), 'power'));
        }
      }
      break;
    }

    case 'MechanicalVentilationDuctwork': {
      const ductElement = element as MechanicalVentilationDuctwork;
      if (!isMvhrDuctRole((ductElement as { duct_type?: unknown }).duct_type)) {
        issues.push(geo('Choose the duct type.', 'duct_type'));
      }
      if (!isPositiveFiniteNumber(ductElement.length)) {
        issues.push(geo(positiveMessage('Length', ductElement.length || undefined), 'length'));
      }
      pushMissingRise(ductElement, 'service_line_z1');
      const parentName = ductElement.parent_element?.trim();
      // The converter takes a duct only with the MVHR unit it names (builder.rs), so a duct with none
      // would leave the run without it.
      if (!parentName) {
        issues.push({ ...geo('Choose the MVHR unit this duct connects to.', 'parent_element'), fix: 'link' });
      } else if (elementsById) {
        const parentMatches = findNamedElements(parentName, mvhrUnits);
        const parent = parentMatches[0];
        if (parentMatches.length === 0) {
          issues.push({ ...geo(findNamedElements(parentName).length > 0
            ? 'Choose an MVHR unit.' : `The MVHR unit '${parentName}' is not in the model. Choose an MVHR unit.`, 'parent_element'), fix: 'link' });
        } else if (parentMatches.length > 1) {
          issues.push(geo(`Two MVHR units have the name '${parentName}'. Rename one of the MVHR units.`, 'parent_element'));

        } else if ((parent as MechanicalVentilation).vent_type?.trim() && (parent as MechanicalVentilation).vent_type !== 'MVHR') {
          issues.push({ ...geo(`'${parentName}' is not an MVHR unit. Choose an MVHR unit.`, 'parent_element'), fix: 'link' });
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
        issues.push(geo('Choose the terminal type.', 'terminal_type'));
      }
      const parentName = terminalElement.parent_element?.trim();
      const hostName = terminalElement.host_element?.trim();
      const parentMatches = parentName ? findNamedElements(parentName, mvhrUnits) : [];
      const hostMatches = hostName ? findNamedElements(hostName, terminalHosts) : [];
      const parent = parentMatches[0];

      if (!parentName) {
        issues.push({ ...geo('Choose the MVHR unit.', 'parent_element'), fix: 'link' });
      } else if (elementsById) {
        if (parentMatches.length === 0) {
          issues.push({ ...geo(findNamedElements(parentName).length > 0
            ? 'Choose an MVHR unit.' : `The MVHR unit '${parentName}' is not in the model. Choose an MVHR unit.`, 'parent_element'), fix: 'link' });
        } else if (parentMatches.length > 1) {
          issues.push(geo(`Two MVHR units have the name '${parentName}'. Rename one of the MVHR units.`, 'parent_element'));

        } else if ((parent as MechanicalVentilation).vent_type?.trim() && (parent as MechanicalVentilation).vent_type !== 'MVHR') {
          issues.push({ ...geo(`'${parentName}' is not an MVHR unit. Choose an MVHR unit.`, 'parent_element'), fix: 'link' });
        }
      }

      const manualOrientation = terminalElement.orientation360;
      const manualPitch = terminalElement.pitch;
      if (!hostName) {
        const orientationProblem = numberProblem('Manual external orientation', manualOrientation, ORIENTATION_DEGREES);
        if (orientationProblem) issues.push(geo(orientationProblem, 'orientation360'));
        const pitchProblem = numberProblem('Manual external pitch', manualPitch, PITCH_DEGREES);
        if (pitchProblem) issues.push(geo(pitchProblem, 'pitch'));
      } else if (elementsById && hostMatches.length > 1) {
        // A host that is not in the model, or not an outside wall or window, is the converter's (E040).
        issues.push(geo(`Two walls or windows have the name '${hostName}'. Rename one of the walls or windows.`, 'host_element'));
      }

      // Its height (1 to 60 m) and the way its host faces are the converter's (E040).
      if (elementsById && parent?.type === 'MechanicalVentilation' && (parent as MechanicalVentilation).vent_type === 'MVHR' && isMvhrTerminalRole(terminalElement.terminal_type)) {
        // A second terminal of its role is the converter's E040, named on the unit.
        const matchingDucts = linkedMvhrDucts(parent.name).filter((duct) => duct.duct_type === terminalElement.terminal_type);
        if (matchingDucts.length > 0 && !terminalConnectsToDuctEndpoint(terminalElement, matchingDucts)) {
          warnings.push(geo(`This terminal is not at the end of a ${terminalElement.terminal_type} duct. Move the terminal to the end of its ${terminalElement.terminal_type} duct.`, 'coordinates'));
        }
      }
      break;
    }

    case 'WetEmitter': {
      const emitterElement = element as WetEmitter;
      if (!emitterElement.subcategory) {
        issues.push(geo('Choose the emitter type.', 'subcategory'));
      }
      // The converter stops on any other unit_number (E055); blank is one radiator, and a fan coil then needs n_units (E_FAN_COIL_UNITS).
      if (emitterElement.unit_number !== undefined && !isWholeUnitCount(emitterElement.unit_number)) {
        issues.push(geo(emitterElement.subcategory === 'radiator'
          ? 'Enter a whole number of 1 or more for the number of units, or clear the number of units for one unit.'
          : 'Enter a whole number of 1 or more for the number of units.', 'unit_number'));
      }
      // A blank area takes extra_json's emitter_floor_area in the converter (schema check below).
      if (emitterElement.subcategory === 'ufh' && emitterElement.area !== undefined && !(emitterElement.area > 0)) {
        issues.push(geo('Enter an area above 0 m².', 'area'));
      }
      const linkedSpaceHeatSystemName =
        typeof emitterElement.space_heat_system === 'string'
          ? emitterElement.space_heat_system.trim()
          : '';
      if (!linkedSpaceHeatSystemName) {
        issues.push({ ...geo('Choose its space heating.', 'space_heat_system'), fix: 'link' });
      } else if (elementsById) {
        const linkedSystemExists = Object.values(elementsById).some((candidate) =>
          candidate.type === 'System'
          && (candidate as System).subcategory === 'SpaceHeatSystem'
          && candidate.name === linkedSpaceHeatSystemName
        );
        if (!linkedSystemExists) {
          issues.push({ ...geo(`Its space heating '${linkedSpaceHeatSystemName}' is not in the model. Choose its space heating, or add '${linkedSpaceHeatSystemName}'.`, 'space_heat_system'), fix: 'link' });
        }
      }
      break;
    }

    case 'WaterPipework': {
      const pipeworkElement = element as WaterPipework;
      // On HEM:FHS and HEM:EPC a primary pipe with no location takes the default, inside, shown on its field (FHS:
      // `builder.rs`, HEM:EPC: `fill_primary_pipe`, epc_mappings.rs). Core and a distribution pipe have none.
      const onCore = targetRules(context.schemaPort, context.complianceSettings ?? {}).modelProfile === 'core';
      const locationDefaulted = pipeworkElement.pipework_type === 'primary' && !onCore;
      if (!pipeworkElement.location && !locationDefaulted) {
        issues.push(geo('Choose the location.', 'location'));
      }
      if (pipeworkElement.pipework_type !== 'primary' && pipeworkElement.pipework_type !== 'distribution') {
        issues.push(geo('Choose the pipework type.', 'pipework_type'));
      }
      if (pipeworkElement.pipework_type === 'distribution' && !onCore) {
        warnings.push(geo('The run works out the distribution pipes itself and does not use this one. Delete this pipe, or choose Primary if this pipe runs between the heat source and the cylinder.', 'pipework_type'));
      }
      if (!isPositiveFiniteNumber(pipeworkElement.length)) {
        issues.push(geo(positiveMessage('Length', pipeworkElement.length || undefined), 'length'));
      }
      pushMissingRise(pipeworkElement, 'service_line_z1');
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
        issues.push(geo('Choose the appliance.', 'appliancekey'));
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
              `${duplicateNames.join(', ')} are each a ${applianceKey}, and the run takes one appliance of each type. Delete all but one ${applianceKey}.`,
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
      // A schema that has not loaded yet asks nothing (schemaLoading).
      const outletFields = hotWaterOutletFields(schemaPort, hotWaterElement.subcategory);
      const outletKnown = !schemaLoading(schemaPort);
      const outletDefaults = (field: string) => outletFields?.defaults(field) ?? false;
      const outletTakes = (field: string) => outletFields?.takes(field) ?? true;
      // A blank value is refused only when the target has no default for it; a typed value must be more than 0.
      const outletValueRefused = (field: string, value: unknown) =>
        outletKnown && (value === undefined || value === null || value === '' ? !outletDefaults(field) : !isPositiveFiniteNumber(value));
      if (!hotWaterElement.subcategory) {
        issues.push(geo('Choose the outlet type.', 'subcategory'));
      }
      if (hotWaterElement.subcategory === 'Bath' && outletValueRefused('size', hotWaterElement.size)) {
        issues.push(geo(positiveMessage('Size', hotWaterElement.size), 'size'));
      }
      // A bath too small for the occupants the target sets: target preparation (E_BATH_TOO_SMALL).
      if (
        hotWaterElement.subcategory !== 'InstantElecShower' &&
        hotWaterElement.subcategory !== 'Bath' &&
        outletValueRefused('flowrate', hotWaterElement.flowrate)
      ) {
        issues.push(geo(positiveMessage('Flow rate', hotWaterElement.flowrate), 'flowrate'));
      }
      if (hotWaterElement.subcategory === 'MixerShower' && outletKnown && outletTakes('allow_low_flowrate') && typeof hotWaterElement.allow_low_flowrate !== 'boolean') {
        issues.push(geo('Choose Yes or No for air pressure shower', 'allow_low_flowrate'));
      }
      if (hotWaterElement.subcategory === 'InstantElecShower' && outletValueRefused('rated_power', hotWaterElement.rated_power)) {
        issues.push(geo(positiveMessage('Rated power', hotWaterElement.rated_power), 'rated_power'));
      }

      // Core schema range validations (red errors)
      if (hotWaterElement.subcategory === 'OtherWaterUseDetails' && hotWaterElement.flowrate !== undefined) {
        if (hotWaterElement.flowrate < 0.1) {
          issues.push(geo('Enter a flow rate of 0.1 to 15 L/min.', 'flowrate'));
        }
        if (hotWaterElement.flowrate > 15) {
          issues.push(geo('Enter a flow rate of 15 L/min or less.', 'flowrate'));
        }
      }
      if (hotWaterElement.subcategory !== 'InstantElecShower' && hotWaterElement.flowrate !== undefined) {
        if (hotWaterElement.flowrate > 15) {
          issues.push(geo('Enter a flow rate of 15 L/min or less.', 'flowrate'));
        }
      }
      if (hotWaterElement.subcategory === 'InstantElecShower' && hotWaterElement.rated_power !== undefined) {
        if (hotWaterElement.rated_power > 30) {
          issues.push(geo('Enter a rated power of 30 kW or less.', 'rated_power'));
        }
      }
      // A mixer shower below 8 L/min that is not an air pressure shower: the target schema refuses it.
      break;
    }

    case 'ContextShading': {
      const contextElement = element as ContextShading;
      // Left out of the run (a tree Vulcan found), it sends nothing: its checks come back when the assessor includes it.
      if (contextShadingLeftOut(contextElement)) break;
      if (contextElement.shading_type !== 'obstacle' && contextElement.shading_type !== 'overhang') {
        issues.push(geo('Choose the shading type.', 'shading_type'));
      }
      // Wholly in stated distant shading quadrants it changes nothing, so its size is not checked.
      const unused = context.unusedContextShading?.includes(contextElement.name) ?? false;
      if (!unused && (typeof contextElement.height !== 'number' || !Number.isFinite(contextElement.height) || contextElement.height <= 0)) {
        issues.push(geo('Enter a height above 0 m.', 'height'));
      }
      // The converter leaves out a row with a blank angle or distance (E027).
      for (const [field, label] of [['start_angle', 'Start Angle'], ['end_angle', 'End Angle'], ['distance', 'Distance']] as const) {
        if (unused && field === 'distance') continue;
        if (!Number.isFinite(contextElement[field])) issues.push(geo(enterFieldMessage(label), field));
      }
      const others = Object.values(elementsById ?? {}).filter((other) =>
        other.type === 'ContextShading' && other.id !== contextElement.id && !other.isPlaceholder);
      if (others.some((other) => ((other as ContextShading).parent_element || null) !== (contextElement.parent_element || null))) {
        warnings.push(geo('External shading objects use different shading centres. Choose one centre for all the external shading objects.', 'parent_element'));
      }
      const touches = "The object touches or overlaps the dwelling's closest wall, and HEM needs a distance above 0";
      const partTouches = (part: { start_angle: number; end_angle: number; distance: number }, fix: string) =>
        `Direction ${part.start_angle}°–${part.end_angle}°: distance is ${part.distance} m. ${touches}. ${fix}`;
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
          issues.push(geo(`Distance is ${derived.distance} m. ${touches}. Move the object away from the wall.`, 'distance'));
        }
        if (derived.parts.length > 1) {
          derived.parts.forEach((part, index) => {
            if (!(part.distance > 0)) issues.push(geo(partTouches(part, 'Move the object away from the wall.'), `parts.${index}.distance`));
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
      if (!isPositiveFiniteNumber(ventsElement.mid_height_air_flow_path) && !leftToTarget(element.type, 'mid_height_air_flow_path')) {
        issues.push(geo(positiveMessage('Mid height air flow path', ventsElement.mid_height_air_flow_path), 'mid_height_air_flow_path'));
      }
      if (!isPositiveFiniteNumber(ventsElement.area_cm2)) {
        issues.push(geo(positiveMessage('Area', ventsElement.area_cm2), 'area_cm2'));
      }
      // A vent with no host is valid on HEM:FHS and on a HEM:EPC new building. The converter owns the one
      // refusal: on a HEM:EPC existing building, a vent more than 0.1 m from every wall.
      // Two hosts of one name stop the CSV parse (E007) before any element error, so the editor names them.
      if (ventsElement.parent_element?.trim() && findNamedElements(ventsElement.parent_element, ventParents).length > 1) {
        issues.push(geo(`Two elements are named '${ventsElement.parent_element}'. Rename one of the two elements.`, 'parent_element'));
      }
      if (buildingRegulationsChecks) appendPartFIssuesForElement(ventsElement.id);
      break;
    }

    case 'MechanicalVentilation': {
      const mechVentElement = element as MechanicalVentilation;
      if (!mechVentElement.vent_type || mechVentElement.vent_type.trim() === '') {
        issues.push(geo('Choose the ventilation type.', 'vent_type'));
      }
      pushMechanicalVentilationPerformanceValidation(mechVentElement, issues, warnings);
      const parentName = mechVentElement.parent_element?.trim();
      // Whether it sits in a wall or roof is its type's: until that is chosen, nothing asks to clear or change its wall.
      if (parentName && mechVentElement.vent_type?.trim()) {
        if (!canMechanicalVentilationInheritHostPlacement(mechVentElement.vent_type)) {
          warnings.push(geo('Only an MEV fan sits in a wall or roof. Clear the wall or roof that this system sits in.', 'parent_element'));
        } else if (elementsById) {
          const parentMatches = findNamedElements(parentName, allElements.filter(isFanHost));
          const point = mechVentElement.coordinates?.length === 1 ? mechVentElement.coordinates[0] : undefined;
          // A missing host is the converter's E_HOSTED_ELEMENT_HOST, shown on the fan.
          if (parentMatches.length === 0) {
            if (findNamedElements(parentName).length > 0) issues.push(geo(`'${parentName}' is not a wall or roof. Choose another wall or roof for this fan.`, 'parent_element'));
          } else if (parentMatches.length > 1) {
            issues.push(geo(`Two elements are named '${parentName}'. Rename one of the two elements.`, 'parent_element'));
          } else if (parentMatches[0]!.coordinates.length >= 3 && !(point && isPointInPolygon2D(point, parentMatches[0]!.coordinates))) {
            // Its height is the roof's at its point (roofFanMidHeight): off the roof it has none.
            issues.push(geo(`This fan is outside its roof '${parentName}'. Move the fan onto the roof.`, 'coordinates'));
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

        // A missing terminal, or a second one of a type, is the converter's (E040).
        const terminals = linkedMvhrTerminals(mechVentElement.name);
        if (missingRoles.length) {
          const ductWords = `${LIST_FORMAT.format(missingRoles)} duct${missingRoles.length > 1 ? 's' : ''}`;
          const message = `The MVHR has no ${ductWords}. Draw the ${ductWords} from the MVHR unit.`;
          // No ducts blocks the run; some duct roles missing is a warning.
          if (ducts.length === 0) {
            issues.push((complianceValidationEnabled ? fhs : geo)(message, 'vent_type'));
          } else {
            warnings.push(geo(message));
          }
        }
        for (const role of ['intake', 'exhaust'] as const) {
          const roleTerminals = terminals.filter((terminal) => terminal.terminal_type === role);
          const roleDucts = ducts.filter((duct) => duct.duct_type === role);
          if (
            roleTerminals.length === 1 &&
            roleDucts.length > 0 &&
            !terminalConnectsToDuctEndpoint(roleTerminals[0]!, roleDucts)
          ) {
            warnings.push(geo(`The ${role} terminal is not at the end of a ${role} duct. Move the ${role} terminal to the end of its ${role} duct.`));
          }
        }
      }
      break;
    }

    case 'OnSiteGeneration': {
      const onSiteElement = element as OnSiteGeneration;
      // Peak power, pitch, orientation, base height, width and height are the HEM schema's: the
      // converter names a blank or out-of-range one on the array (/OnSiteGeneration/<name>/<field>).
      // An existing building's panels state their mounting type: it has no default.
      if (targetRules(context.schemaPort, context.complianceSettings ?? {}).constructionBands && !onSiteElement.extra_json?.mounting_type) {
        issues.push(geo('Choose the mounting type.', 'mounting_type'));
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
          issues,
          'PV footprint self-intersects; its footprint area is right but its width and height do not describe the shape',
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
        if (roof?.type === 'BuildingElementOpaque' && !isPanelFullyOnRoof(onSiteElement, hostSurface(roof as BuildingElementOpaque, elementsById))) {
          warnings.push(geo(`The panel extends beyond ${roof.name || 'its roof'}. Move the panel onto the roof, or make the panel smaller.`, 'coordinates'));
        }
        const over = roof?.type === 'BuildingElementOpaque' ? roofOver(onSiteElement, roof as BuildingElementOpaque, elementsById) : undefined;
        if (over) warnings.push(geo(`The panel is under '${over.name}'. Move the panel to a part of '${roof!.name}' with no other roof above.`, 'coordinates'));
      }
      // Soft host link: when the panel is attached to a roof, surface non-blocking warnings if
      // the panel hangs off the roof or its (overridden) properties diverge from the roof's.
      if (onSiteElement._pvHostRoofId && elementsById) {
        const host = elementsById[onSiteElement._pvHostRoofId];
        if (host && isRoofPlane(host)) {
          const hostRoof = host as BuildingElementOpaque;
          const hostName = hostRoof.name || 'host roof';
          const derived = deriveFromHostRoof(
            onSiteElement,
            hostRoof,
            elementsById,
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
              geo(`The pitch differs from ${hostName} (${roundToTwoDecimals(derived.pitch)}°). Enter ${roundToTwoDecimals(derived.pitch)}° for panels that lie on ${hostName}.`, 'pitch'),
            );
          }
          if (
            typeof onSiteElement.orientation360 === 'number' &&
            typeof derived.orientation360 === 'number' &&
            Math.abs(onSiteElement.orientation360 - derived.orientation360) > epsAng
          ) {
            warnings.push(
              geo(
                `The orientation differs from ${hostName} (${roundToTwoDecimals(derived.orientation360)}°). Enter ${roundToTwoDecimals(derived.orientation360)}° for panels that lie on ${hostName}.`,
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
                `The base height differs from the surface of ${hostName} (${derived.base_height} m). Enter ${derived.base_height} m for panels that lie on ${hostName}.`,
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
        issues.push(geo('Choose inside or outside for the battery location.', 'battery_location'));
      }
      break;
    }

    case 'System': {
      const sysElement = element as System;
      if (!sysElement.subcategory || !(SYSTEM_SUBCATEGORIES as readonly string[]).includes(sysElement.subcategory)) {
        issues.push(geo('Choose a category', 'subcategory'));
      }
      if (sysElement.subcategory === ZONE_UNCONDITIONED && !sysElement.isPlaceholder) {
        const root = rootSchemaFor(context);
        // An existing building never takes them; any other model is judged once its schema has loaded.
        const problems = !takesHemieForm(context) && schemaLoading(context.schemaPort) ? []
          : takesUnconditionedZones(root, takesHemieForm(context))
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
              issues.push(geo(`Each row of ${resolveFieldLabelContent(field)} needs two values. Enter a charge level and a power in each row.`, 'system_preset'));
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
        !(isSpaceHeatSystem && !hasSpaceHeatSystemPayload) &&
        // With a live check, the converter asks a heat source with no type for its preset (`E_HEAT_SOURCE_TYPE`).
        !(sysElement.subcategory === 'HeatSourceWet' && targetRules(schemaPort, context.complianceSettings ?? {}).liveTargetCheck
          && ![...heatSourceWetReferenceMap([sysElement]).values()].some((source) => source.type))
      ) {
        warnings.push(
          geo(
            'The system has no preset. Pick a library preset, or complete the required fields in Advanced.',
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
            issues.push(geo('An exhaust air heat pump cannot run with intermittent MEV or decentralised continuous MEV. Change the ventilation to centralised continuous MEV or MVHR.', 'extra_json'));
          } else if (!ventTypes.some((type) => type === 'Centralised continuous MEV' || type === 'MVHR')) {
            issues.push(geo('An exhaust air heat pump needs centralised continuous MEV or MVHR. Add centralised continuous MEV or MVHR ventilation.', 'extra_json'));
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
  // A ventilation system's type decides its inputs: until it is chosen, "Choose the ventilation type." is the one message.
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
        const value = extraJson[field];
        return value !== undefined && value !== null && value !== '';
      };
      let allRequiredFields = [...new Set([...requiredFields, ...conditionalRequiredFields])];
      // A wall's, roof's or partition's layers give its U-value and resistance, once each has a material: the converter derives them.
      const envelope = parseVulcanAssemblyV1FromExtraJson(extraJson);
      const layersGiveUR = element.type !== 'BuildingElementGround' && !!envelope && !lacksMaterial(envelope.assemblySnapshot?.layers ?? []);
      if (layersGiveUR) allRequiredFields = allRequiredFields.filter((field) => field !== 'u_value' && field !== 'thermal_resistance_construction');
      // A PV array on another array's inverter: that array must be a PV array with its own inverter.
      const sharedWith = element.type === 'OnSiteGeneration' ? extraJson.inverter_shared_with : undefined;
      const pvSharesAHostInverter = typeof sharedWith === 'string' && !!sharedInverterHost(element, Object.values(elementsById ?? {}));
      if (typeof sharedWith === 'string' && !pvSharesAHostInverter) {
        issues.push({ ...issueFactory(`It shares the inverter of '${sharedWith}', which is not a PV array with its own inverter. Choose its inverter.`, 'inverter_shared_with'), fix: 'link' });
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
      const heatCapacity = extraJson.areal_heat_capacity;
      // A window's counts only in a party wall or a wall to an unheated space (`hemie.rs` `window_construction`).
      const notRead = element.type === 'BuildingElementTransparent' && inExternalElement(element, Object.values(elementsById ?? {}));
      if (rules.constructionBands && !notRead && typeof heatCapacity === 'string') {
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
            issues.push(issueFactory(field === 'is_unheated_pitched_roof' ? unansweredSlopeMessage(element.name)
              : enterFieldMessage(displayName, missingFieldKindFor(field, schemaMode, schemaProperties[field])), field));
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
        // Openings that cover it leave a net area of 0, which every target takes.
        if (element.type === 'BuildingElementOpaque' && field === 'area' && fieldValue === 0 && (!(Number(elementData.height) > 0)
          || (elementsById && openingsCoverElement(element, elementsById, effectiveFloors(), context.globalOrientationOffset)))) continue;

        // Only run AJV validation for fields that actually declare constraints,
        // to keep this lightweight. A field that may be blank (HEM:EPC's `anyOf: [{ minimum … }, { type: 'null' }]`)
        // states them in a branch.
        const fs = readRecord(fieldSchema);
        const hasConstraints = [fs, ...[fs.anyOf, fs.oneOf].flatMap((list) => (Array.isArray(list) ? list.map(readRecord) : []))]
          .some((node) => node.minimum !== undefined || node.maximum !== undefined
            || node.exclusiveMinimum !== undefined || node.exclusiveMaximum !== undefined
            || (Array.isArray(node.enum) && node.enum.length > 0));

        if (!hasConstraints) continue;
        // HEM:EPC reads a primary pipe only.
        const pipe = element.type === 'WaterPipework' && elementData.pipework_type === 'primary' && takesHemieForm(context) ? existingBuildingPipeLimits(rootSchemaFor(context), field) : undefined;
        if (pipe && typeof fieldValue === 'number' && (fieldValue < pipe.minimum || fieldValue > pipe.maximum)) {
          issues.push(issueFactory(`Enter the ${resolveFieldLabelContent(field, undefined, element.type).toLowerCase()} from ${pipe.minimum} to ${pipe.maximum} mm for an existing building.`, field));
          continue;
        }
        // An existing building takes a basement wall height of 0 (a basement wholly below ground).
        if (field === 'height_basement_walls' && fieldValue === 0 && takesHemieForm(context)) continue;
        // A suspended floor over bare ground has no insulation below its void: the converter sends a target that takes
        // only more than 0 the value for none.
        if (field === 'thermal_resist_insul' && fieldValue === 0) continue;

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
            `The areal heat capacity is ${Math.round(ahc)} J/(m²·K), and this HEM version takes only ${values} J/(m²·K). Choose one of the classes for the areal heat capacity.`,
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
    const rValue = extra.thermal_resistance_construction;
    const uValue = extra.u_value;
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
            `The U-value is not the ${fmtU} W/m²·K that its layers give (R ${fmtR} m²·K/W). Correct the U-value or the layers.`,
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

    // The walls of a storey that stand on its base, not on this ground floor: the storey's base moves them all.
    const storeyMiss = floors?.length ? groundFloorStoreyMiss(element, allElements, floors, effectiveFloors()) : undefined;
    if (storeyMiss) {
      const storey = fhsFloorCodeForCanvasFloor(storeyMiss.floor.zIndex);
      warnings.push({ ...geo(`The walls start at ${storeyMiss.from} m, but ${groundFloorBaseHere(storeyMiss.ground)} is at ${storeyMiss.base} m. Set the base of ${storey} to ${storeyMiss.base} m.`), fix: 'storey_base' });
    }
    if (element.type === 'BuildingElementGround' && !element.isPlaceholder) {
      const ground = element as BuildingElementGround;
      // On HEM:EPC a wall of the storey off this basement floor gives no message of its own (the wall's check above).
      const offBasement = (wall: Element) => {
        const miss = isExternalLineWall(wall) && floors?.length ? groundFloorMiss(wall, allElements, floors, effectiveFloors()) : null;
        return miss !== null && miss.ground.id === element.id && miss.base < 0;
      };
      if (takesHemieForm(context) && allElements.some(offBasement)) {
        warnings.push(geo(partBasementOnEpc(storeyOfPoints(element.coordinates), ground.name)));
      }
      // A non-basement ground element drawn on an upper canvas storey is almost always a legacy
      // room-tool artefact — it exports ground-contact fabric on a floor that isn't the ground.
      // Basements (z < 0) and the ground storey (z = 0) never warn.
      if (!isBasementGroundElement(ground)) {
        const canvasFloorZ = getElementCanvasFloorZValue(element, floors);
        if (canvasFloorZ !== undefined && canvasFloorZ >= 1) {
          warnings.push(
            geo(
              'This ground floor is above the ground storey. Change its type to internal or exposed floor, if the floor is one.',
            ),
          );
        }
      }
    }

    // Windows, rooflights and doors without parents. A drawn opening with no host adds its area
    // without removing it from any wall or roof, so the engine input is wrong: block it.
    if (element.type === 'BuildingElementTransparent' ||
        (element.type === 'BuildingElementOpaque' && (element as BuildingElementOpaque).is_external_door)) {
      // A roof window (three corners or more) on no roof has its own issue, which says it once: "This element is not on a roof".
      const roofWindowOffRoof = element.type === 'BuildingElementTransparent' && !element.parent_element && (element.coordinates?.length ?? 0) >= 3 && !getHemieBundle(element);
      if ((!element.parent_element || element.parent_element.trim() === '') && !roofWindowOffRoof) {
        if (element.coordinates?.length) {
          // What is wrong, then what to do: the On row (a window) or Parent element (a door) sets it.
          issues.push(geo(element.type === 'BuildingElementTransparent'
            ? 'Pick the wall or roof this window is on. Until then it isn\'t taken off any wall\'s area.'
            : 'Pick the wall this door is in. Until then it isn\'t taken off any wall\'s area.', 'parent_element'));
        } else {
          warnings.push(geo('Choose the wall or roof this opening sits in.', 'parent_element'));
        }
      } else if (elementsById && element.coordinates?.length === 2) {
        // A wall opening must lie on its wall, as a rooflight must lie on its roof.
        const parent = Object.values(elementsById).find((candidate) => candidate.name === element.parent_element);
        const rules = targetRules(context.schemaPort, context.complianceSettings ?? {});
        // A window in a wall the target takes none in (on HEM:FHS, a party wall or a wall to an unheated space): HEM's window is to outside air.
        // A conservatory glazes every side, and the converter takes glass on a party side as a party element (builder.rs
        // `openings_in_party_or_sheltered_walls_as_their_walls`).
        const refused = element.type === 'BuildingElementTransparent' && parent && !isConservatoryGlazing(element, elementsById)
          ? windowWallRefusal(parent, rules) : null;
        if (refused) {
          issues.push(geo(refused, 'parent_element'));
        } else if (parent && DOOR_HOST_TYPES.has(parent.type) && parent.coordinates?.length === 2) {
          // A party or unheated boundary wall's opening off its wall is named above (isOnHostWall), once.
          if (parent.type === 'BuildingElementOpaque' && !isOpeningWithinWallLine(element, parent)) {
            issues.push(geo(openingOnWallFix(element, parent), 'coordinates'));
          } else if (isOnHostWall(element.coordinates, parent.coordinates)) {
            for (const overlap of openingOverlapIssues(element, parent, elementsById, floors ?? [])) issues.push(geo(overlap, 'coordinates'));
            const outsideFace = openingOutsideWallFaceIssue(element, parent, effectiveFloors());
            if (outsideFace) issues.push(geo(outsideFace, 'base_height'));
          }
        }
      }
    }

    // A door set to No in a wall (an older editor offered it) is a door again on open
    // (`doorsSetToNoOnOpen`); one a file of this writer holds is the converter's E_WALL_IN_WALL, on
    // every target and shown on the Door field (`hemie::walls_in_walls`).

    const floorControlParent = getFloorControlParentElement(element, elementsById);
    const parentControlledFloorZ = getParentControlledFloorZ(element, elementsById, floors);
    // A duct may run to another storey than its unit: a riser does.
    if (floorControlParent && parentControlledFloorZ !== undefined && element.type !== 'MechanicalVentilationDuctwork') {
      const hasExplicitFloorId = typeof element.floorId === 'string' && element.floorId.trim() !== '';
      const canCompareFloor =
        !preservesCoordinateZForParentControlledFloor(element) || hasExplicitFloorId;
      const elementFloorZ = canCompareFloor ? getElementCanvasFloorZValue(element, floors) : undefined;
      if (elementFloorZ !== undefined && Math.floor(elementFloorZ) !== Math.floor(parentControlledFloorZ)) {
        warnings.push(
          geo(
            `This element is on another floor than ${floorControlParent.name || 'the element that holds it'}, which sets its floor. Move the element to the floor of ${floorControlParent.name || 'the element that holds it'}.`,
            'floorId',
          ),
        );
      }
    }

    // A vent or fan above the top of its wall (or of the wall its window is in), by the height it states.
    if (element.type === 'Vents' || element.type === 'MechanicalVentilation') {
      const zoneBase = element.type === 'Vents' ? 0
        : context.complianceSettings && ventilationZoneBaseFrameFor(elementsForBase, floors, context.complianceSettings)?.drawingZ;
      const wall = floorControlParent?.type === 'BuildingElementTransparent' ? getFloorControlParentElement(floorControlParent, elementsById) : floorControlParent;
      const foot = (wall as { base_height?: unknown } | null | undefined)?.base_height;
      const at = zoneBase === undefined ? undefined : span(element, zoneBase)?.[0];
      if (wall && isVerticalLineWall(wall) && typeof foot === 'number' && at !== undefined && zoneBase !== undefined) {
        const top = foot + lineFaceEnvelope(wall).top;
        if (at > top + 0.05) {
          const shown = (height: number) => `${roundToTwoDecimals(height - zoneBase)} m`;
          warnings.push(geo(
            `The air flow path height, ${shown(at)}, is above the top of its wall, about ${shown(top)}. Lower the height below ${shown(top)}${wallAbove(wall, allElements) ? `, or put ${element.name} in the wall above` : ''}.`,
            'mid_height_air_flow_path',
          ));
        }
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
          warnings.push(geo('Its ends do not meet other walls. Snap the wall ends to the walls they join.'));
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
            warnings.push(geo('Another ground floor lies under this one. Only the lowest floor touches the ground. Make this floor an internal or exposed floor.'));
            break;
          }
        }
      }
    }

    // Warning 4: Polygon objects with unsnapped vertices (only for specific element types). A floor with an
    // outside wall inside it has that error: its corners past the wall are the same fault.
    const polygonCapableTypes = [
      'BuildingElementOpaque',
      'BuildingElementGround',
      'BuildingElementAdjacentConditionedSpace',
      'BuildingElementAdjacentUnconditionedSpace_Simple',
      'BuildingElementPartyWall',
    ];
    if (!drawnByPart && !wallsInFloor.length && element.coordinates && element.coordinates.length >= 3 && polygonCapableTypes.includes(element.type)) {
      const shape = getElementShape(element);
      if (shape === 'polygon') {
        const totalVertices = element.coordinates.length;
        const snappedCount = restsOnStoreyBelow() ? totalVertices : getWallSupportedSnappedVertices(element, elementsById).size;
        if (snappedCount < totalVertices) {
          warnings.push(geo(`${totalVertices - snappedCount} corners do not meet the walls. Snap the corners to the walls.`));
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
            const storeyFloors = effectiveFloorsOf(floorsAtDwellingLevel(floors, elementsForBase, context.complianceSettings), allElements);
            const effFloors = storeyFloors.map(floor => (floor.zIndex === floorZIndex ? { ...floor, wallBase: undefined } : floor));
            // A wall off the top of the wall below it: the warning names that top and Use sets it.
            // A wall below on its ground floor whose top misses its storey's has that message (`groundWallTopMisses`):
            // this wall's base is right, so the wall-below check gives way, as `groundOwns` does for the base.
            const lowerOwns = floors !== undefined && wallsBelow(element, allElements).some((lower) => topMissesOf(floors, allElements)?.height(lower) !== undefined);
            const below = hasBaseHeight && isVerticalLineWall(element) && !lowerOwns ? wallBelowIssue(element, allElements) : undefined;
            if (below !== undefined) {
              warnings.push({ ...geo(wallBelowMessage(below), 'base_height'), fix: 'wall_below' as const });
            } else if (floorZIndex !== 0 && hasBaseHeight && !aboveWalls) {
              // A roof above the walls under it is judged by those walls ("sits above its walls"), not by the slab.
              // A wall that stands on the wall below it (a lower extension's upper storey), or an
              // opening in one, is judged by that wall, not by the slab.
              const wall = isVerticalLineWall(element) ? element
                : typeof element.parent_element === 'string'
                  ? allElements.find((e) => e.name === element.parent_element && e.zoneId === element.zoneId && isVerticalLineWall(e))
                  : undefined;
              const storeyPlate = calculateDerivedBaseHeight(restsOnStoreyBelow() ? z - 1 : z, effFloors);
              const plate = wall && standsOnWallBelow(wall, allElements) ? Math.min(storeyPlate, (wall as { base_height: number }).base_height) : storeyPlate;
              const TOL = 0.05;
              if ((bh as number) + TOL < plate) {
                warnings.push(
                  geo(
                    `The base height, ${bh} m, is below the floor of its storey, about ${plate} m. Enter the base height as the height above ground.`,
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
                  // A wall's own base is what is judged here; anything else in the storey sits
                  // under the ceiling of the walls it is in, which stand on the storey's wall base
                  // (over a suspended floor, its upper surface). An opening sits under the top of
                  // its own wall, which can be taller than most of the storey's.
                  const plate = calculateDerivedBaseHeight(z, isVerticalLineWall(element) ? effFloors : storeyFloors);
                  // A shaped wall (a lean-to side, a step for the floor zone) is judged by its lowest top along
                  // the opening; an opening with no span on it, by its highest.
                  const host = typeof element.parent_element === 'string'
                    ? allElements.find((e) => e.name === element.parent_element && e.zoneId === element.zoneId && isVerticalLineWall(e))
                    : undefined;
                  const hostBase = (host as { base_height?: unknown } | undefined)?.base_height;
                  const span = host ? openingSpanOn(host, element) : null;
                  const wallTop = host && typeof hostBase === 'number' ? hostBase + (span ? lineFaceTopRange(host, ...span).low : lineFaceEnvelope(host).top) : undefined;
                  const ceiling = wallTop ?? plate + storey;
                  const limit = wallTop === undefined ? 'ceiling of its storey' : 'top of its wall';
                  const TOL = 0.05;
                  // A rooflight and a half-hip start part way up their roof: neither stands under the ceiling.
                  const inRoof = typeof element.parent_element === 'string'
                    && allElements.some((e) => e.name === element.parent_element && e.zoneId === element.zoneId && isRoofLikeOpaqueElement(e));
                  if ((bh as number) > ceiling + TOL && !inRoof && !standsInItsRoof(element, allElements, effFloors)) {
                    warnings.push(
                      geo(
                        wallTop === undefined
                          ? `The base height, ${bh} m, is above the ceiling of its storey, about ${roundToTwoDecimals(ceiling)} m. Lower the base height below ${roundToTwoDecimals(ceiling)} m, or move the element to the storey above.`
                          : `The base height, ${bh} m, is above the top of its wall, about ${roundToTwoDecimals(ceiling)} m. Lower the base height below ${roundToTwoDecimals(ceiling)} m${wallAbove(host!, allElements) ? ', or put the opening in the wall above' : ''}.`,
                        'base_height',
                      ),
                    );
                  }
                  const elementHeight = (element as { height?: unknown }).height;
                  // Only what stands in a wall is held under a ceiling. A roof rises above its storey, heated or not, and a
                  // rooflight rises with its roof.
                  if (
                    (host !== undefined || isVerticalPitch((element as { pitch?: number }).pitch ?? 90)) &&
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
                          `The top of this element, about ${roundToTwoDecimals(top)} m, is above the ${limit}, about ${roundToTwoDecimals(ceiling)} m. Lower the top of ${element.name} to ${roundToTwoDecimals(ceiling)} m or below.`,
                          'height',
                        ),
                      );
                    }
                  }
                }
              }
            }
            if (element.type === 'BuildingElementOpaque' && isExternalLineWall(element) && allElements.length > 0) {
              // A wall on its storey's base: the ground floor asks for the storey's base once.
              const miss = groundFloorMiss(element, allElements, floors, effectiveFloors());
              // On HEM:EPC a basement under part of the storey is drawn on the floor below: its floor says so, once.
              if (miss && !(takesHemieForm(context) && miss.base < 0)) {
                warnings.push(geo(`The base height is not ${groundFloorBaseWords(miss.ground)}, about ${miss.base} m. ${groundFloorBaseFix(element, allElements, floors, miss.base)}`, 'base_height'));
              }
              // A wall on its ground floor that kept its storey's height (`groundWallTopMisses`). With a storey above, a top
              // over its base is the storey above's message (into the storey above); this one names a top under it.
              const misses = topMissesOf(floors, allElements);
              const height = misses?.shown(element);
              // On HEM:EPC a wall on a basement floor is the basement floor's one message (`partBasementOnEpc`).
              const onBasement = takesHemieForm(context) && (element as { base_height: number }).base_height < 0;
              if (height !== undefined && !onBasement) {
                const top = misses!.fromOthers ? 'the top of the other walls of its storey' : `the base of ${fhsFloorCodeForCanvasFloor(1)}`;
                warnings.push(geo(`The top of the wall is not at ${top}. Enter a height of ${height} m.`, 'height'));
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

  // A field's problems from its first source only: another source on the same field says the same problem again. Each
  // problem that source names shows (two strips of floor under no roof are two warnings), once.
  const deduplicateByFieldKey = (items: ValidationIssue[]): ValidationIssue[] => {
    const sourcePriority: Record<ValidationSource, number> = { geometry: 0, schema: 1, fhs: 2, sizing: 3 };
    const byFieldKey = new Map<string, ValidationIssue[]>();
    const noFieldKey: ValidationIssue[] = [];
    for (const item of items) {
      if (!item.fieldKey) {
        noFieldKey.push(item);
        continue;
      }
      const existing = byFieldKey.get(item.fieldKey);
      if (!existing || sourcePriority[item.source] < sourcePriority[existing[0]!.source]) byFieldKey.set(item.fieldKey, [item]);
      else if (item.source === existing[0]!.source && !existing.some((e) => e.message === item.message)) existing.push(item);
    }
    return [...[...byFieldKey.values()].flat(), ...noFieldKey];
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


/** The root systems HEM:EPC takes only when the assessor adds them (`requires_authored_heating_systems`). */
const AUTHORED_ROOT_SYSTEMS = ['HotWaterSource', 'SpaceHeatSystem'] as const;

/** One finding of `modelChecks`: what it is on (an element, zone, the space labels or the settings) and its message. */
export type ModelCheck = {
  subject: 'element' | 'zone' | 'spaceLabel' | 'global';
  /** The element's or zone's id; a space label finding names its labels in `spaceLabelIds`. */
  id?: string;
  name: string;
  type?: string;
  source: ValidationSource;
  fieldKey?: string;
  message: string;
  spaceLabelIds?: string[];
  /** Its fix button (`issueAction`). */
  fix?: IssueFix;
};

/** What the target asks the model for, as the model check reads it: the Elements panel's steps (`targetSteps`). */
export type StepAsks = Readonly<{
  fhsRules: boolean;
  requiresZoneLighting?: boolean;
  /** The target takes vents, mechanical ventilation or lights (its schema has them and it does not refuse them). */
  takesVentilation?: boolean;
  requiredApplianceKeys?: readonly string[];
  requiredMetadataRows: readonly string[];
}>;

export type ModelChecks = {
  /** The errors: each stops the run. */
  issues: ModelCheck[];
  /** The advice. */
  warnings: ModelCheck[];
  /** The To add rows (`MissingElement.blocksRun` marks the ones the run needs). */
  missingElements: MissingElement[];
  /** What the target asks the model for: the Elements panel's steps (`targetSteps`). */
  asks: StepAsks;
};

/** The model `modelChecks` reads, as the store holds it or as a saved file parses. */
export type ModelCheckModel = {
  zones: Zone[];
  elementsById: Record<string, Element>;
  /** The load order (the Systems row base the settings warnings name). */
  elementIds: readonly string[];
  floors: Floor[];
  globalOrientationOffset: number;
  spaceLabelsById: Record<string, SpaceLabel>;
  spaceLabelIds: string[];
  complianceSettings: GlobalSettingsShape;
};

/** The selected target and the element checks in the store's context. */
export type ModelCheckTarget = {
  schemaPort: GeometrySchemaPort;
  /** The element checks; a caller that lists the elements' errors itself (the run control) passes none. */
  checkElement?: (element: Element) => ValidationResult;
  partOActiveCoolingRequired?: boolean;
  /** The element types the target refuses (`placementChoices`): a refused Lighting is not asked for. */
  refusedChoices?: readonly UnsupportedChoice[];
  /** The live check's conversion items: a hot water or heating link to a heat source the model lacks, a house with no roof. */
  conversionItems?: readonly { code?: string; message: string }[];
  partFContext?: PartFDetectionContext;
};

/**
 * The model's one full check: every element, zone and space label finding, the To add rows and the settings advice,
 * on the selected target. The store holds it (`modelChecks()`): the run control reads it, and Save's verdict, Lodge,
 * the support bot and the Community CLI's check read it from a store that opened the file (`openedModelChecks`). An issue stops the run; a warning does not.
 */
export const modelChecks = (model: ModelCheckModel, target: ModelCheckTarget): ModelChecks => {
  const { schemaPort } = target;
  const flags = targetValidationFlags(schemaPort, model.complianceSettings);
  const { complianceValidationEnabled } = flags;
  const rules = targetRules(schemaPort, model.complianceSettings);
  const bridgingOffered = simplifiedThermalBridgingOffered(schemaPort, 'fhs');
  const { constructionBands } = rules;
  const issues: ModelCheck[] = [];
  const warnings: ModelCheck[] = [];
  const push = (base: Omit<ModelCheck, 'source' | 'fieldKey' | 'message' | 'spaceLabelIds'>, result: Pick<ValidationResult, 'issues' | 'warnings'>) => {
    const row = (issue: ValidationIssue): ModelCheck => ({ ...base, source: issue.source, fieldKey: issue.fieldKey, message: issue.message, ...(issue.fix ? { fix: issue.fix } : {}),
      ...(issue.spaceLabelIds ? { spaceLabelIds: issue.spaceLabelIds } : issue.spaceLabelId ? { spaceLabelIds: [issue.spaceLabelId] } : {}) });
    issues.push(...result.issues.map(row));
    warnings.push(...result.warnings.map(row));
  };
  // A finding on a Global Settings field, named by what it is about.
  const setting = (name: string, fieldKey: string, message: string): ModelCheck => ({ subject: 'global', name, source: 'geometry', fieldKey, message });
  const elements = model.elementIds.flatMap((id) => model.elementsById[id] ?? []);

  const { checkElement } = target;
  if (checkElement) {
    for (const element of elements) {
      if (element.isPlaceholder) continue;
      push({ subject: 'element', id: element.id, name: element.name || element.id, type: element.type }, checkElement(element));
    }
  }

  const primaryFhsZoneId = model.zones.find((zone) => !zone.isPlaceholder)?.id;
  for (const zone of model.zones) {
    if (zone.isPlaceholder) continue;
    push({ subject: 'zone', id: zone.id, name: zone.name, type: 'Zone' }, validateZone(zone, {
      elementsById: model.elementsById,
      floors: model.floors,
      globalOrientationOffset: model.globalOrientationOffset,
      complianceValidationEnabled,
      primaryFhsZoneId,
      simplifiedThermalBridgingOffered: bridgingOffered,
      constructionBands,
    }));
  }

  push({ subject: 'spaceLabel', name: 'Space labels', type: 'SpaceLabel' }, validateSpaceLabels(model.spaceLabelsById, model.spaceLabelIds, {
    zones: model.zones,
    elementsById: model.elementsById,
    floors: model.floors,
  }));

  const root = schemaPort.availability === 'available' ? schemaPort.getRootSchema(targetSchemaMode(schemaPort)) : undefined;
  const asks: MissingElementChecks = {
      ...flags,
      partOActiveCoolingRequired: target.partOActiveCoolingRequired,
      requiredApplianceKeys: root ? requiredSuppliedApplianceKeys(root) : [],
      // HEM:EPC drops the template's hot water source and space heating (`requires_authored_heating_systems`;
      // Core keeps them, and FHS writes an empty space heating section).
      requiredRootSystems: root && usesEpcGlobalValues(rules.requiredMetadataRows)
        ? AUTHORED_ROOT_SYSTEMS.filter((key) => schemaRequiresRootInput(root, key))
        : [],
      requiresHotWaterTap: !!root && schemaRequiresHotWaterTap(root),
      targetLabel: rules.targetLabel,
      requiresZoneLighting: !!root && !excludedElementTypes(target.refusedChoices ?? []).Lighting
        && schemaRequiresZoneInput(root, 'Lighting'),
      linkNeedsHeatSource: !!target.conversionItems?.some(isNoHeatSourceLinkError),
      roofAsks: target.conversionItems?.filter((item) => item.code === NO_ROOF_CODE),
  };
  const missingElements = detectMissingElements(
    model.zones,
    model.elementsById,
    asks,
    target.partFContext,
    model.floors,
    bridgingOffered,
  );

  const dwellingMismatch = getDwellingCountSpaceLabelMismatchState(model.zones, model.spaceLabelIds, model.spaceLabelsById, model.complianceSettings);
  warnings.push(...dwellingMismatch.mismatches.map((mismatch) => setting('Space labels', mismatch.field, dwellingCountMismatchWarning(mismatch))));
  warnings.push(...collectGlobalSettingsWarnings({
    elements,
    floors: model.floors,
    complianceSettings: model.complianceSettings,
    storeysFromConversion: constructionBands,
    targetRoot: root,
  }).map(({ key, message }) => setting('Global Settings', key, message)));

  // The target takes vents, fans or lights as the Elements toolbar offers them: their step shows.
  const takesVentilation = !!root && ['Vents', 'MechanicalVentilation', 'Lighting']
    .some((type) => elementTypeAvailability(schemaPort, type, target.refusedChoices ?? []).available);
  return { issues, warnings, missingElements, asks: { fhsRules: complianceValidationEnabled, requiresZoneLighting: asks.requiresZoneLighting, takesVentilation,
    requiredApplianceKeys: asks.requiredApplianceKeys, requiredMetadataRows: rules.requiredMetadataRows } };
};

/** What the element checks read about the model, as the editor holds it or as a saved file gives it. */
export type ElementContextInput = {
  schemaPort: GeometrySchemaPort;
  elementsById: Record<string, Element>;
  elementIds: string[];
  zones: Zone[];
  floors: Floor[];
  globalOrientationOffset?: number;
  complianceSettings: GlobalSettingsShape;
  spaceLabelsById: Record<string, SpaceLabel>;
  spaceLabelIds: string[];
  sourceCsvVersion?: number;
  csvUpgradeRequested?: boolean;
  unusedContextShading?: ValidationContext['unusedContextShading'];
  /** The target's refused choices (`targetChoicesNow`): a refused element type is checked as refused. */
  unsupportedChoices?: readonly UnsupportedChoice[];
  defaultsLoading?: boolean;
  /** The model's defaults; undefined reads the loaded defaults (`defaultsCache`). */
  defaultsJson?: unknown | null;
  defaultsLookup?: DefaultsLookup;
  fabricPreset: FabricPreset | null;
  /** The model's junction psi file's values, when it names one. */
  junctionPsiWorkspaceByType?: Record<string, number>;
  hostFindings?: HostValidationFindings | null;
};

/**
 * The one owner of the element checks' context: the editor store (`createElementValidation`) and a check of a saved
 * file (`openedModelChecks`, which opens the file in a store) read it the same way.
 * The model-wide inputs (thermal bridge geometry, Part F, the floor stack) are worked out once for every element.
 */
export function elementValidationContext(input: ElementContextInput): ValidationContext {
  const cs = input.complianceSettings;
  const elements = Object.values(input.elementsById);
  return {
    schemaPort: input.schemaPort,
    sourceCsvVersion: input.sourceCsvVersion,
    csvUpgradeRequested: input.csvUpgradeRequested,
    elementsById: input.elementsById,
    elementIds: input.elementIds,
    zones: input.zones,
    floors: input.floors,
    globalOrientationOffset: input.globalOrientationOffset,
    // Blocking checks follow the selected target's rules.
    ...targetValidationFlags(input.schemaPort, cs),
    complianceSettings: cs,
    unusedContextShading: input.unusedContextShading,
    unsupportedChoices: input.unsupportedChoices,
    defaultsLoading: input.defaultsLoading,
    defaultsLookup: input.defaultsLookup,
    fabricPreset: input.fabricPreset,
    junctionPsiWorkspaceByType: input.junctionPsiWorkspaceByType,
    // An existing building takes its thermal bridging from the age band: its junction rows are not read or checked.
    linearThermalBridgeIssues: targetRules(input.schemaPort, cs).constructionBands ? [] : findLinearThermalBridgeIssues(elements, input.floors),
    repeatedNameIds: repeatedNameIds(elements),
    floorStackWarnings: getFloorStackWarnings(elements, floorsAtDwellingLevel(input.floors, elements, cs)),
    partFFindings: selectPartFData({
      zones: input.zones,
      elementsById: input.elementsById,
      spaceLabelsById: input.spaceLabelsById,
      spaceLabelIds: input.spaceLabelIds,
      complianceSettings: cs,
      elements,
      ...(input.defaultsJson !== undefined ? { defaults: input.defaultsJson } : {}),
      defaultsLookup: input.defaultsLookup,
    }).findings,
    hostFindings: input.hostFindings,
  };
}
