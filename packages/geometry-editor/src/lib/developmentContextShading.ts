// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StackFloor } from './elementCanvasFloor';
import type { ComplianceSettings, ParsedCsvMetadata } from '../geometry/io/parseCsvToGeometry';
import type { ContextShading, Element, Floor, Zone } from '../geometry/types';
import { roundToTwoDecimals } from '../geometry/constants';
import type { Polygon } from 'polygon-clipping';
import { clipOr, robustClipping } from './fitRoof';
import { calculatePolygonArea } from './polygonSync';
import {
  CONTEXT_SHADING_DEFAULT_CENTRE,
  deriveContextShadingInModel,
  generatedNeighbourStoredFields,
  floorPlates,
  lowestOccupiedPlates,
  SAME_FLOOR_TOLERANCE_M,
  type FloorPlate,
  contextShadingLeftOut,
} from './contextShadingGeometry';
import { deriveFloorsFromElements } from './floorDerivation';
import { elementBaseElevationMForTb, slabElevationMForFloorZ } from './geometry3dMapper';
import { fhsStoreyToCanvasFloor } from './storeySemantics';
import { ventilationZoneBaseDrawingZ } from './effectiveDwellingDetails';
import { withEffectiveStoreyHeights } from './zoneDerivation';
import { openNoticeLeftOut, openNoticeLine } from './openNoticeLine';
import { stableStringify } from './jsonTypes';

export const DEVELOPMENT_CONTEXT_SHADING_META_KEY = 'development_context_shading';

const FOOTPRINT_OVERLAP_TOLERANCE_M2 = 0.01;

type Coord = { x: number; y: number; z: number };
type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

export type DevelopmentContextVerticalRelation = 'same' | 'above' | 'below';
type DevelopmentContextShadingSourceKind = 'model_footprint' | 'explicit_context_shading';

interface DevelopmentContextShadingModel {
  stem: string;
  elements: Element[];
  zones?: Zone[];
  floors?: Floor[];
  metadata?: ParsedCsvMetadata;
}

export interface DevelopmentModelVerticalContext {
  baseM: number;
  topM: number;
  heightM: number;
  heightKnown: boolean;
  source: 'element_base_height' | 'ventilation_zone_base_height' | 'storey_of_dwelling' | 'local_model';
}

export interface SyncDevelopmentContextShadingArgs {
  projectId: string;
  activeStem: string;
  elementsById: Record<string, Element>;
  elementIds: string[];
  zones: Zone[];
  floors: Floor[];
  complianceSettings?: ComplianceSettings;
  contextModels: DevelopmentContextShadingModel[];
  globalOrientationOffset?: number;
  /** Plots of the project this model leaves out of its shading (the Metadata rows DevelopmentLeftOut). */
  leftOutStems?: readonly string[];
  /** Plots that could not be read: the objects they gave stay as saved. */
  unreadStems?: readonly string[];
  /**
   * The schema's typing of a stored element (whole degrees where the schema takes integers), as the
   * open and the editor apply it to every Context Shading object: a copy is written as it would be
   * read back, so the next open finds it unchanged.
   */
  typed?: (element: Element) => Element;
}

export interface SyncDevelopmentContextShadingResult {
  elementsById: Record<string, Element>;
  elementIds: string[];
  changed: boolean;
  generatedCount: number;
  skippedSameFloorOverlapCount: number;
  skippedUnknownHeightCount: number;
  /** Sibling ContextShading not copied because its outline overlaps this dwelling's footprint. */
  skippedContextOverlapCount: number;
  /** Sibling ContextShading whose overlap with this dwelling Vulcan could not work out (polygon-clipping failed): copied, and the copy blocks the run. */
  uncheckedContexts: Array<{ stem: string; name: string; copy: string }>;
}

type FootprintCandidate = {
  element: Element;
  areaM2: number;
  baseM: number;
  bounds: Bounds;
};

type GeneratedMeta = {
  version: 1;
  projectId: string;
  activeStem: string;
  sourceStem: string;
  sourceKind?: 'model_footprint';
  sourceElementId: string;
  sourceKey: string;
  sourceFingerprint: string;
  generatedSignature: string;
  verticalRelation: DevelopmentContextVerticalRelation;
  sharedId?: string;
  sourceName?: string;
  /** Vulcan could not check whether its source overlaps this dwelling (polygon-clipping failed): the copy blocks the run (`uncheckedOverlapProblem`). */
  uncheckedOverlap?: true;
};

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function roundCoord(coord: Coord): Coord {
  return {
    x: roundToTwoDecimals(coord.x),
    y: roundToTwoDecimals(coord.y),
    z: roundToTwoDecimals(coord.z),
  };
}

function roundPlanCoord(coord: Coord): { x: number; y: number } {
  return {
    x: roundToTwoDecimals(coord.x),
    y: roundToTwoDecimals(coord.y),
  };
}

function simpleHash(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function generatedElementId(sourceKey: string): string {
  return `dev-context-shading-${simpleHash(sourceKey)}`;
}

function polygonBounds(coords: Coord[]): Bounds | null {
  if (coords.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const coord of coords) {
    minX = Math.min(minX, coord.x);
    minY = Math.min(minY, coord.y);
    maxX = Math.max(maxX, coord.x);
    maxY = Math.max(maxY, coord.y);
  }
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;
  return { minX, minY, maxX, maxY };
}

function boundsOverlapArea(a: Bounds, b: Bounds): number {
  const width = Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX));
  const height = Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
  return width * height;
}

/** Plan area (m²) where an outline overlaps any of the footprints: true polygon intersection. */
function overlapAreaM2(outline: Coord[], footprints: Coord[][]): number {
  if (outline.length < 3) return 0;
  const ring = (coords: Coord[]): Polygon => [coords.map((coord) => [coord.x, coord.y] as [number, number])];
  return footprints.reduce((sum, footprint) => robustClipping('intersection', ring(outline), ring(footprint))
    .reduce((total, polygon) => total + polygon.reduce((area, rings, index) =>
      area + (index ? -1 : 1) * Math.abs(calculatePolygonArea(rings.map(([x, y]) => ({ x, y, z: 0 })))), 0), sum), 0);
}

/** A Context Shading object the Development sync wrote from a neighbouring model. */
export function isContextGeneratedElement(element: Element): element is ContextShading {
  return element.type === 'ContextShading' && !!readGeneratedMeta(element);
}

/**
 * Why a Context Shading object cannot be split into lines, or null when it can. A copy is its
 * plot's to change. An object of an older file that also stands in other plots (its shared id)
 * would give lines that all carry that id, and the other plots copy one object per id.
 */
export function contextShadingSplitRefusal(element: Element): string | null {
  const points = element.coordinates?.length ?? 0;
  if (points === 0) return 'Draw the object on the plan to split it.';
  if (points < 3) return 'A line is already one direction.';
  if (isContextGeneratedElement(element)) return contextGeneratedNote(element);
  if (getDevelopmentContextSharedContextShadingId(element)) {
    return 'This object is also in other plots of the Development, so it cannot be split into lines.';
  }
  return null;
}

/** The plot a generated object comes from, or null for any other element. */
export function contextGeneratedSourceStem(element: Element): string | null {
  return element.type === 'ContextShading' ? readGeneratedMeta(element)?.sourceStem ?? null : null;
}

/** The project a generated object comes from, or null for any other element. */
export function contextGeneratedProjectId(element: Element): string | null {
  return element.type === 'ContextShading' ? readGeneratedMeta(element)?.projectId ?? null : null;
}

/** The read-only note of a generated object: the plot that owns it. */
export function contextGeneratedNote(element: Element): string {
  return `From ${contextGeneratedSourceStem(element) ?? 'another plot'}. Change it there.`;
}

function getDevelopmentContextShadingSourceKind(
  meta: Pick<GeneratedMeta, 'sourceKind'> | null | undefined,
): DevelopmentContextShadingSourceKind {
  return meta?.sourceKind === 'model_footprint' ? 'model_footprint' : 'explicit_context_shading';
}

const withBounds = (plate: FloorPlate): FootprintCandidate => ({ ...plate, bounds: polygonBounds(plate.element.coordinates)! });

function getFootprintCandidates(elements: Element[], floors: StackFloor[]): FootprintCandidate[] {
  return floorPlates(elements, floors).map(withBounds);
}

function selectLowestOccupiedFootprint(elements: Element[], floors: StackFloor[]): FootprintCandidate | null {
  const largest = lowestOccupiedPlates(elements, floors)[0];
  return largest ? withBounds(largest) : null;
}

function normalizePitch180(raw: unknown): number | null {
  const pitch = parseFiniteNumber(raw);
  if (pitch === null) return null;
  const normalized = ((pitch % 360) + 360) % 360;
  return normalized > 180 ? 360 - normalized : normalized;
}

function elementVerticalHeightM(element: Element): number {
  if (element.type === 'BuildingElementGround') return 0;
  const rawHeight = parseFiniteNumber((element as { height?: unknown }).height);
  if (rawHeight === null || rawHeight <= 0) return 0;
  const pitch = normalizePitch180((element as { pitch?: unknown }).pitch);
  if (pitch === null) return rawHeight;
  if (Math.abs(pitch) < 0.001 || Math.abs(pitch - 180) < 0.001) return 0;
  return rawHeight * Math.sin(pitch * Math.PI / 180);
}

function maxZoneHeight(zones: Zone[] | undefined): number {
  return Math.max(
    0,
    ...(zones ?? []).map((zone) => parseFiniteNumber((zone as { height?: unknown }).height)).filter(isFiniteNumber),
  );
}

function maxEffectiveStoreyHeight(floors: StackFloor[]): number {
  return Math.max(0, ...floors.map((floor) => floor.height).filter(isFiniteNumber));
}

function positiveOrUndefined(value: number): number | undefined {
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function metadataBaseHeightM(
  complianceSettings: ComplianceSettings | undefined,
  floors: StackFloor[],
  localModelHeightM: number | undefined,
): { baseM: number; source: DevelopmentModelVerticalContext['source'] } {
  const ventilationBase = parseFiniteNumber(complianceSettings?.Ventilation_ventilation_zone_base_height);
  if (ventilationBase !== null) {
    return { baseM: ventilationBase, source: 'ventilation_zone_base_height' };
  }

  const storeyOfDwelling = parseFiniteNumber(complianceSettings?.storey_of_dwelling);
  if (storeyOfDwelling !== null) {
    const floorZ = fhsStoreyToCanvasFloor(storeyOfDwelling);
    if (floorZ === 0) return { baseM: 0, source: 'storey_of_dwelling' };
    const slab = floorZ > 0 ? slabElevationMForFloorZ(floorZ, floors) : 0;
    if (slab > 0) return { baseM: slab, source: 'storey_of_dwelling' };
    if (localModelHeightM !== undefined) {
      return {
        baseM: floorZ * localModelHeightM,
        source: 'storey_of_dwelling',
      };
    }
  }

  return { baseM: 0, source: 'local_model' };
}

export function resolveDevelopmentModelVerticalContext(args: {
  elements: Element[];
  zones?: Zone[];
  floors?: Floor[];
  complianceSettings?: ComplianceSettings;
}): DevelopmentModelVerticalContext {
  const floors = withEffectiveStoreyHeights(args.floors ?? deriveFloorsFromElements(args.elements), args.elements) ?? [];
  const footprint = selectLowestOccupiedFootprint(args.elements, floors);
  const localBaseM = footprint?.baseM ?? 0;
  const elementTops = args.elements
    .filter((element) => element.type !== 'ContextShading')
    .map((element) => elementBaseElevationMForTb(element, floors) + elementVerticalHeightM(element))
    .filter(isFiniteNumber);
  const localTopM = Math.max(localBaseM, ...elementTops);
  const heightCandidates = [
    positiveOrUndefined(localTopM - localBaseM),
    positiveOrUndefined(maxZoneHeight(args.zones)),
    positiveOrUndefined(maxEffectiveStoreyHeight(floors)),
    positiveOrUndefined(parseFiniteNumber(args.complianceSettings?.AirPermeability_ventilation_zone_height) ?? 0),
  ];
  const knownHeightM = heightCandidates.find((height): height is number => height !== undefined);
  const metadataBase = metadataBaseHeightM(args.complianceSettings, floors, knownHeightM);
  // The ground where the ventilation zone base frame (the converter's rule) puts it.
  const groundZ = ventilationZoneBaseDrawingZ(args.elements, metadataBase.baseM) - metadataBase.baseM;
  const usesElementBase = groundZ === 0 && localBaseM > SAME_FLOOR_TOLERANCE_M;
  const baseM = localBaseM - groundZ;
  const heightM = knownHeightM ?? 0;

  return {
    baseM: roundToTwoDecimals(baseM),
    topM: roundToTwoDecimals(baseM + heightM),
    heightM: roundToTwoDecimals(heightM),
    heightKnown: knownHeightM !== undefined,
    source: usesElementBase ? 'element_base_height' : metadataBase.source,
  };
}

export function classifyDevelopmentContextVerticalRelation(
  active: DevelopmentModelVerticalContext,
  context: DevelopmentModelVerticalContext,
): DevelopmentContextVerticalRelation {
  if (context.baseM > active.baseM + SAME_FLOOR_TOLERANCE_M) return 'above';
  if (context.baseM < active.baseM - SAME_FLOOR_TOLERANCE_M) return 'below';
  return 'same';
}

function getModelComplianceSettings(model: DevelopmentContextShadingModel): ComplianceSettings | undefined {
  return model.metadata?.complianceSettings;
}

function sourceKeyFor(
  projectId: string,
  activeStem: string,
  sourceStem: string,
  sourceKind: DevelopmentContextShadingSourceKind = 'model_footprint',
  sourceElementId = '',
): string {
  if (sourceKind === 'model_footprint') {
    return `${projectId}\u0000${activeStem}\u0000${sourceStem}`;
  }
  return `${projectId}\u0000${activeStem}\u0000${sourceStem}\u0000${sourceKind}\u0000${sourceElementId}`;
}

function modelFootprintSourceFingerprint(model: DevelopmentContextShadingModel, footprint: FootprintCandidate, vertical: DevelopmentModelVerticalContext): string {
  return simpleHash(stableStringify({
    stem: model.stem,
    sourceKind: 'model_footprint',
    // Its name, not its id: an id is new each time a file is read, and the fingerprint is compared across reads.
    footprintName: footprint.element.name,
    footprintCoords: footprint.element.coordinates.map(roundCoord),
    vertical,
  }));
}

function explicitContextShadingSourceFingerprint(model: DevelopmentContextShadingModel, source: ContextShading): string {
  return simpleHash(stableStringify({
    stem: model.stem,
    sourceKind: 'explicit_context_shading',
    sourceName: source.name,
    shading_type: source.shading_type,
    height: roundToTwoDecimals(source.height),
    coordinates: (source.coordinates ?? []).map(roundCoord),
  }));
}

function explicitContextShadingDedupeKey(source: ContextShading): string {
  return simpleHash(stableStringify({
    sourceKind: 'explicit_context_shading',
    shading_type: source.shading_type,
    height: roundToTwoDecimals(source.height),
    coordinates: (source.coordinates ?? []).map(roundPlanCoord),
  }));
}

function readDevelopmentContextShadingExtraRecord(element: Element): Record<string, unknown> | null {
  const raw = element.extra_json?.[DEVELOPMENT_CONTEXT_SHADING_META_KEY];
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : null;
}

export function getDevelopmentContextSharedContextShadingId(
  element: Element | null | undefined,
): string | null {
  if (!element || element.type !== 'ContextShading') return null;
  const record = readDevelopmentContextShadingExtraRecord(element);
  const sharedId = record?.sharedId;
  return typeof sharedId === 'string' && sharedId.trim() ? sharedId.trim() : null;
}

export function getExplicitContextShadingSharedId(
  projectId: string,
  source: ContextShading,
): string {
  return getDevelopmentContextSharedContextShadingId(source)
    ?? `ctx-${simpleHash(stableStringify({
      projectId,
      sourceKind: 'explicit_context_shading',
      dedupeKey: explicitContextShadingDedupeKey(source),
    }))}`;
}

function explicitContextShadingIdentityKey(projectId: string, source: ContextShading): string {
  return getExplicitContextShadingSharedId(projectId, source);
}

function generatedElementSignature(element: ContextShading): string {
  return stableStringify({
    name: element.name,
    shading_type: element.shading_type,
    start_angle: roundToTwoDecimals(element.start_angle),
    end_angle: roundToTwoDecimals(element.end_angle),
    distance: roundToTwoDecimals(element.distance),
    height: roundToTwoDecimals(element.height),
    parent_element: element.parent_element,
    parts: element.parts,
    coordinates: (element.coordinates ?? []).map(roundCoord),
  });
}

function readGeneratedMeta(element: Element): GeneratedMeta | null {
  const record = readDevelopmentContextShadingExtraRecord(element) as Partial<GeneratedMeta> | null;
  if (!record) return null;
  if (
    record.version !== 1 ||
    typeof record.projectId !== 'string' ||
    typeof record.activeStem !== 'string' ||
    typeof record.sourceStem !== 'string'
  ) {
    return null;
  }
  return record as GeneratedMeta;
}

/**
 * What tells a copy's source apart in its plot: its name, or its name and shared id when two of the
 * plot's objects share the name. A file saved before kept the source's id (new at each read), so
 * its name is used.
 */
function explicitCopyIdentity(meta: GeneratedMeta): string {
  const name = meta.sourceName ?? meta.sourceElementId ?? '';
  const held = meta.sourceElementId ?? '';
  return held === name || held.startsWith(`${name}#`) ? held : name;
}

function generatedSourceKeyForActiveStem(meta: GeneratedMeta, activeStem: string): string {
  const sourceKind = getDevelopmentContextShadingSourceKind(meta);
  return sourceKeyFor(
    meta.projectId,
    activeStem,
    meta.sourceStem,
    sourceKind,
    sourceKind === 'explicit_context_shading' ? explicitCopyIdentity(meta) : '',
  );
}

function makeUniqueName(baseName: string, usedNames: Set<string>): string {
  if (!usedNames.has(baseName)) {
    usedNames.add(baseName);
    return baseName;
  }
  for (let suffix = 2; suffix < 1000; suffix++) {
    const candidate = `${baseName} ${suffix}`;
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
  }
  const fallback = `${baseName} ${simpleHash(`${baseName}:${usedNames.size}`)}`;
  usedNames.add(fallback);
  return fallback;
}

function withoutGeneratedMeta(extraJson: Record<string, unknown> | undefined): Record<string, unknown> {
  const next = { ...(extraJson ?? {}) };
  delete next[DEVELOPMENT_CONTEXT_SHADING_META_KEY];
  return next;
}

function buildGeneratedContextShadingFromCoordinates(args: {
  id: string;
  name: string;
  parent: Element;
  /** The active model's elements, for its wall types. */
  activeElements: readonly Element[];
  /** The active model's storeys and shading centre (a floor name, or the default centre). */
  activeFloors: Floor[];
  centreParent: string;
  sourceModel: DevelopmentContextShadingModel;
  sourceElementId: string;
  sourceKind: DevelopmentContextShadingSourceKind;
  sourceKey: string;
  sourceFingerprint: string;
  sourceCoordinates: Coord[];
  shadingType: ContextShading['shading_type'];
  heightM: number;
  verticalRelation: DevelopmentContextVerticalRelation;
  projectId: string;
  activeStem: string;
  globalOrientationOffset: number;
  sharedId?: string;
  sourceName?: string;
  uncheckedOverlap?: boolean;
  typed?: (element: Element) => Element;
}): ContextShading {
  const parentZ = args.parent.coordinates[0]?.z ?? 0;
  const coordinates = args.sourceCoordinates.map((coord) => ({
    x: coord.x,
    y: coord.y,
    z: parentZ,
  }));
  const draft: ContextShading = {
    id: args.id,
    name: args.name,
    type: 'ContextShading',
    shading_type: args.shadingType,
    start_angle: 0,
    end_angle: 0,
    distance: 0,
    height: roundToTwoDecimals(args.heightM),
    parent_element: args.centreParent,
    coordinates,
  };
  // method-note: fhs-shading-beside-dwelling
  // HEM takes only a distance above 0: a part beside the dwelling is left out, the rest kept. With
  // none left, or a drawing that cannot be split, the distance stays 0 and the object is left out.
  const derived = deriveContextShadingInModel(draft, [...args.activeElements], args.activeFloors, args.globalOrientationOffset);
  const fields = derived && !('issue' in derived) ? generatedNeighbourStoredFields(derived) : null;
  if (fields) Object.assign(draft, fields);
  if (!draft.parts) delete draft.parts;
  const stored = (args.typed ? args.typed(draft) : draft) as ContextShading;

  const metaWithoutSignature = {
    version: 1 as const,
    projectId: args.projectId,
    activeStem: args.activeStem,
    sourceStem: args.sourceModel.stem,
    ...(args.sourceKind === 'model_footprint' ? { sourceKind: 'model_footprint' as const } : {}),
    sourceElementId: args.sourceElementId,
    sourceKey: args.sourceKey,
    sourceFingerprint: args.sourceFingerprint,
    generatedSignature: '',
    verticalRelation: args.verticalRelation,
    ...(args.sharedId ? { sharedId: args.sharedId } : {}),
    ...(args.sourceName ? { sourceName: args.sourceName } : {}),
    ...(args.uncheckedOverlap ? { uncheckedOverlap: true as const } : {}),
  };
  const withMeta: ContextShading = {
    ...stored,
    extra_json: {
      [DEVELOPMENT_CONTEXT_SHADING_META_KEY]: {
        ...metaWithoutSignature,
        generatedSignature: generatedElementSignature(stored),
      },
    },
  };
  return withMeta;
}

function buildGeneratedContextShading(args: {
  id: string;
  name: string;
  parent: Element;
  /** The active model's elements, for its wall types. */
  activeElements: readonly Element[];
  activeFloors: Floor[];
  centreParent: string;
  sourceModel: DevelopmentContextShadingModel;
  sourceFootprint: FootprintCandidate;
  sourceVertical: DevelopmentModelVerticalContext;
  activeVertical: DevelopmentModelVerticalContext;
  projectId: string;
  activeStem: string;
  globalOrientationOffset: number;
  typed?: (element: Element) => Element;
}): ContextShading {
  const key = sourceKeyFor(args.projectId, args.activeStem, args.sourceModel.stem);
  return buildGeneratedContextShadingFromCoordinates({
    id: args.id,
    name: args.name,
    parent: args.parent,
    activeElements: args.activeElements,
    activeFloors: args.activeFloors,
    centreParent: args.centreParent,
    sourceModel: args.sourceModel,
    sourceElementId: args.sourceFootprint.element.name,
    sourceKind: 'model_footprint',
    sourceKey: key,
    sourceFingerprint: modelFootprintSourceFingerprint(args.sourceModel, args.sourceFootprint, args.sourceVertical),
    sourceCoordinates: args.sourceFootprint.element.coordinates,
    shadingType: 'obstacle',
    heightM: args.sourceVertical.topM,
    verticalRelation: classifyDevelopmentContextVerticalRelation(args.activeVertical, args.sourceVertical),
    projectId: args.projectId,
    activeStem: args.activeStem,
    globalOrientationOffset: args.globalOrientationOffset,
    typed: args.typed,
  });
}

/**
 * The one test of a change to a copy, for the open, the editor and the run's check. The sync finds
 * the copy the model holds by its source (plot and name); it is the same as the one its plot gives
 * now when it has the same name and values (its record's signature, which its values still match).
 * The rest of the record does not count, so a file written by an older version, or saved as a new
 * model, changes only when a value does.
 */
function sameGeneratedElement(a: Element | undefined, b: ContextShading): boolean {
  if (!a || a.type !== 'ContextShading' || a.name !== b.name) return false;
  const held = readGeneratedMeta(a);
  const given = readGeneratedMeta(b);
  if (!held || !given) return false;
  if (held.uncheckedOverlap !== given.uncheckedOverlap) return false;
  // A value changed since it was written (an edit) is written again.
  const asWritten = held.generatedSignature;
  const asHeld = generatedElementSignature(a);
  const asGiven = given.generatedSignature;
  return asWritten === asHeld && asWritten === asGiven;
}

export function syncDevelopmentContextShadingElements(
  args: SyncDevelopmentContextShadingArgs,
): SyncDevelopmentContextShadingResult {
  let changed = false;
  const nextById: Record<string, Element> = { ...args.elementsById };
  let nextIds = [...args.elementIds];
  const activeElements = Object.values(args.elementsById)
    .filter((element) => !isContextGeneratedElement(element));
  const leftOut = new Set(args.leftOutStems ?? []);
  const activeFloors = withEffectiveStoreyHeights(args.floors, activeElements) ?? [];
  const activeParent = selectLowestOccupiedFootprint(activeElements, activeFloors);
  // Generated objects measure from the model's centre, as its own objects do, else the default.
  const centreParent = (activeElements.find((element) => element.type === 'ContextShading') as ContextShading | undefined)?.parent_element
    || CONTEXT_SHADING_DEFAULT_CENTRE;
  const activeVertical = resolveDevelopmentModelVerticalContext({
    elements: activeElements,
    zones: args.zones,
    floors: activeFloors,
    complianceSettings: args.complianceSettings,
  });

  const existingGenerated = new Map<string, { id: string; element: ContextShading }>();
  const generatedToRemove: string[] = [];
  const unread = new Set(args.unreadStems ?? []);
  for (const id of args.elementIds) {
    const element = args.elementsById[id];
    if (!element || element.type !== 'ContextShading') continue;
    const meta = readGeneratedMeta(element);
    // A copy is found by its project, plot and source name, never by the model's name: a model
    // saved under a new name (Save As, or a new model named at its first save) keeps its copies.
    if (!meta || meta.projectId !== args.projectId) continue;
    if (unread.has(meta.sourceStem)) continue;
    generatedToRemove.push(id);
    existingGenerated.set(generatedSourceKeyForActiveStem(meta, args.activeStem), {
      id,
      element,
    });
  }

  // Every name but those of the copies this sync writes again: a copy it keeps as it is (from a
  // plot it could not read, or another project) keeps its name, and a new copy takes another.
  const rewritten = new Set(generatedToRemove);
  const usedNames = new Set(
    Object.values(args.elementsById)
      .filter((element) => !rewritten.has(element.id))
      .map((element) => element.name)
      .filter(Boolean),
  );

  const targets = new Map<string, ContextShading>();
  const seenExplicitContextShading = new Set(
    activeElements
      .filter((element): element is ContextShading => element.type === 'ContextShading')
      .map((element) => explicitContextShadingIdentityKey(args.projectId, element)),
  );
  let skippedSameFloorOverlapCount = 0;
  let skippedUnknownHeightCount = 0;
  let skippedContextOverlapCount = 0;
  const uncheckedContexts: SyncDevelopmentContextShadingResult['uncheckedContexts'] = [];
  const activeFootprints = getFootprintCandidates(activeElements, activeFloors).map((candidate) => candidate.element.coordinates);

  if (activeParent) {
    for (const model of args.contextModels) {
      if (!model.stem || model.stem === args.activeStem || leftOut.has(model.stem)) continue;
      const modelFloors = withEffectiveStoreyHeights(model.floors ?? deriveFloorsFromElements(model.elements), model.elements) ?? [];
      const sourceFootprint = selectLowestOccupiedFootprint(model.elements, modelFloors);
      const sourceVertical = resolveDevelopmentModelVerticalContext({
        elements: model.elements,
        zones: model.zones,
        floors: modelFloors,
        complianceSettings: getModelComplianceSettings(model),
      });
      if (sourceFootprint) {
        const sameFloor =
          Math.abs(sourceVertical.baseM - activeVertical.baseM) <= SAME_FLOOR_TOLERANCE_M;
        const overlappingFootprint =
          boundsOverlapArea(activeParent.bounds, sourceFootprint.bounds) > FOOTPRINT_OVERLAP_TOLERANCE_M2;
        if (overlappingFootprint) {
          if (sameFloor) skippedSameFloorOverlapCount++;
        } else if (!sourceVertical.heightKnown) {
          skippedUnknownHeightCount++;
        } else {
          const key = sourceKeyFor(args.projectId, args.activeStem, model.stem);
          const existing = existingGenerated.get(key);
          const name = makeUniqueName(`Project context - ${model.stem}`, usedNames);
          targets.set(key, buildGeneratedContextShading({
            id: existing?.id ?? generatedElementId(key),
            name,
            parent: activeParent.element,
            activeElements,
            activeFloors,
            centreParent,
            sourceModel: model,
            sourceFootprint,
            sourceVertical,
            activeVertical,
            projectId: args.projectId,
            activeStem: args.activeStem,
            globalOrientationOffset: args.globalOrientationOffset ?? 0,
            typed: args.typed,
          }));
        }
      }

      // A name two of the plot's objects share does not tell them apart: their shared id does.
      const nameCounts = new Map<string, number>();
      for (const one of model.elements) {
        if (one.type === 'ContextShading' && !readGeneratedMeta(one)) nameCounts.set(one.name, (nameCounts.get(one.name) ?? 0) + 1);
      }
      for (const sourceContext of model.elements) {
        // An object left out of its plot's run (a tree Vulcan found) shades no other plot either.
        if (sourceContext.type !== 'ContextShading' || readGeneratedMeta(sourceContext) || contextShadingLeftOut(sourceContext)) continue;
        const sharedId = getExplicitContextShadingSharedId(args.projectId, sourceContext);
        const dedupeKey = explicitContextShadingIdentityKey(args.projectId, sourceContext);
        if (seenExplicitContextShading.has(dedupeKey)) continue;
        seenExplicitContextShading.add(dedupeKey);
        // By its plot and name: a move in its plot updates the copy, not a new one. The shared id
        // (from its values) finds the same object in two plots, and tells apart two of one name.
        const identity = (nameCounts.get(sourceContext.name) ?? 0) > 1 ? `${sourceContext.name}#${sharedId}` : sourceContext.name;
        const key = sourceKeyFor(args.projectId, args.activeStem, model.stem, 'explicit_context_shading', identity);
        const existing = existingGenerated.get(key);

        // As a model footprint above: a copied obstacle on top of this dwelling would shade it, and
        // the user could not remove it because the next sync writes it again.
        const overlap = clipOr(() => overlapAreaM2(sourceContext.coordinates ?? [], activeFootprints), (failure) => {
          console.warn('[Development shading] polygon-clipping failed:', failure);
          return null;
        });
        // Not known to be clear of the dwelling: copied as it is now, and the copy blocks the run until it is.
        if (overlap !== null && overlap > FOOTPRINT_OVERLAP_TOLERANCE_M2) {
          skippedContextOverlapCount++;
          continue;
        }
        const name = makeUniqueName(`Project context - ${model.stem} - ${sourceContext.name}`, usedNames);
        if (overlap === null) uncheckedContexts.push({ stem: model.stem, name: sourceContext.name, copy: name });
        targets.set(key, buildGeneratedContextShadingFromCoordinates({
          id: existing?.id ?? generatedElementId(key),
          name,
          parent: activeParent.element,
          activeElements,
          activeFloors,
          centreParent,
          sourceModel: model,
          sourceElementId: identity,
          sourceKind: 'explicit_context_shading',
          sourceKey: key,
          sourceFingerprint: explicitContextShadingSourceFingerprint(model, sourceContext),
          sourceCoordinates: sourceContext.coordinates ?? [],
          shadingType: sourceContext.shading_type,
          heightM: sourceContext.height,
          verticalRelation: classifyDevelopmentContextVerticalRelation(activeVertical, sourceVertical),
          projectId: args.projectId,
          activeStem: args.activeStem,
          globalOrientationOffset: args.globalOrientationOffset ?? 0,
          sharedId,
          sourceName: sourceContext.name,
          uncheckedOverlap: overlap === null,
          typed: args.typed,
        }));
      }
    }
  }

  // HEM takes only a distance above 0 (an object beside the dwelling measures 0 or less), so a generated object without one is left out; every other one is kept.
  for (const [key, target] of targets) {
    if (!(target.distance > 0)) targets.delete(key);
  }
  for (const [key, target] of targets) {
    const existing = existingGenerated.get(key);
    const elementToWrite: ContextShading = {
      ...target,
      extra_json: {
        ...withoutGeneratedMeta(existing?.element.extra_json),
        ...target.extra_json,
      },
    };
    if (!sameGeneratedElement(existing?.element, elementToWrite)) {
      nextById[elementToWrite.id] = elementToWrite;
      changed = true;
    } else {
      targets.set(key, existing!.element);
    }
    if (!nextIds.includes(elementToWrite.id)) {
      nextIds.push(elementToWrite.id);
      changed = true;
    }
  }

  const targetIds = new Set([...targets.values()].map((element) => element.id));
  for (const id of generatedToRemove) {
    if (targetIds.has(id)) continue;
    delete nextById[id];
    nextIds = nextIds.filter((elementId) => elementId !== id);
    changed = true;
  }

  return {
    elementsById: changed ? nextById : args.elementsById,
    elementIds: changed ? nextIds : args.elementIds,
    changed,
    generatedCount: targets.size,
    skippedSameFloorOverlapCount,
    skippedUnknownHeightCount,
    skippedContextOverlapCount,
    uncheckedContexts,
  };
}

/** One change the other plots make to a model's copies: a copy added, updated or removed. */
type DevelopmentShadingChange =
  | { kind: 'added'; element: ContextShading }
  | { kind: 'updated'; element: ContextShading }
  | { kind: 'removed'; element: ContextShading };

/**
 * The changes a sync makes to the copies a model holds, by the one test (sameGeneratedElement):
 * the sync keeps a copy that passes it, so any other copy is a change.
 */
function developmentShadingChanges(
  before: Pick<SyncDevelopmentContextShadingArgs, 'elementsById' | 'elementIds'>,
  after: Pick<SyncDevelopmentContextShadingResult, 'elementsById' | 'elementIds'>,
): DevelopmentShadingChange[] {
  const changes: DevelopmentShadingChange[] = [];
  for (const id of after.elementIds) {
    const element = after.elementsById[id];
    if (!element || !isContextGeneratedElement(element)) continue;
    const held = before.elementsById[id];
    if (!held) changes.push({ kind: 'added', element });
    else if (held !== element) changes.push({ kind: 'updated', element });
  }
  const kept = new Set(after.elementIds);
  for (const id of before.elementIds) {
    const element = before.elementsById[id];
    if (element && !kept.has(id) && isContextGeneratedElement(element)) changes.push({ kind: 'removed', element });
  }
  return changes;
}

/**
 * Whether a saved plot's copies from the other plots are out of date: its open would list a
 * change. The plot's own drawing does not count.
 */
export function isDevelopmentContextShadingStale(args: SyncDevelopmentContextShadingArgs): boolean {
  return developmentShadingChanges(args, syncDevelopmentContextShadingElements(args)).length > 0;
}

/** The Development project a model is a plot of, with its other plots as an open read them. */
export interface OpenedDevelopment {
  projectId: string;
  activeStem: string;
  contextModels: DevelopmentContextShadingModel[];
  /** Plots that could not be read: the objects they gave stay as saved. */
  unreadStems?: readonly string[];
}

/** A project as the open knows it: its name for a notice line, and its plots (stems). */
export interface ProjectShadingProject {
  id: string;
  name: string;
  kind: 'collection' | 'development';
  plotStems: readonly string[];
}

/** What a model's open knows of its projects, from the host. */
export interface ProjectShadingOnOpen {
  /** The Development project the model is a plot of, with its other plots as saved. */
  development?: OpenedDevelopment;
  /**
   * Every project of the folder, when the open knows the plot's project for sure: then a copy from
   * a project that is a Collection now, or that no longer holds the plot, goes. Absent (a plot in
   * two Development projects, projects Vulcan could not read): the copies stay as saved.
   */
  projects?: readonly ProjectShadingProject[];
  /** The model's name as the projects list it, when it is in no Development project. */
  plotStem?: string;
  /** What the open says that changes nothing, such as a plot in two Development projects. */
  notes?: readonly string[];
}

/**
 * The copies a plot holds from a project other than its Development project (`projectId`, or null).
 * A plot of a Development project takes its shading from that project only, so every other copy is
 * `gone`, with why. A plot in no Development project loses the copies from a project of this folder
 * that is a Collection now or no longer holds it; those from a project this folder does not have
 * (deleted, or the plot came from another folder) are `unknown`, and stay as saved for the assessor
 * to delete.
 */
export function copiesOutOfTheirProject(
  elements: readonly Element[],
  plot: Readonly<{ stem: string; projectId: string | null; projects: readonly ProjectShadingProject[] }>,
): { gone: { copy: ContextShading; why: string }[]; unknown: ContextShading[] } {
  const projects = new Map(plot.projects.map((project) => [project.id, project]));
  const holding = new Set(plot.projects.filter((project) => project.plotStems.includes(plot.stem)).map((project) => project.id));
  const gone: { copy: ContextShading; why: string }[] = [];
  const unknown: ContextShading[] = [];
  for (const element of elements) {
    const meta = readGeneratedMeta(element);
    if (!meta || meta.projectId === plot.projectId) continue;
    const copy = element as ContextShading;
    const project = projects.get(meta.projectId);
    if (!project && plot.projectId) gone.push({ copy, why: 'its project is not in this folder' });
    else if (!project) unknown.push(copy);
    else if (project.kind === 'collection') gone.push({ copy, why: 'its project is a Collection now' });
    else if (!holding.has(project.id)) gone.push({ copy, why: `its plot is not in ${project.name} now` });
  }
  return { gone, unknown };
}

/** The open's one line for the copies from a project this folder does not have (from `plots` plots). */
const unknownProjectNote = (plots: number): string =>
  `Objects from ${plots} other ${plots === 1 ? 'plot' : 'plots'} come from a project this folder does not have. They stay as saved; delete them if they no longer apply.`;

/** The selected objects a move takes: a copy from another plot stays where its plot puts it. */
export function movableSelection(ids: readonly string[], elementsById: Readonly<Record<string, Element | undefined>>): Element[] {
  return ids.map((id) => elementsById[id]).filter((element): element is Element => !!element && !isContextGeneratedElement(element));
}

/**
 * The block on a copy whose source Vulcan could not check against this dwelling (`uncheckedContexts`),
 * and the sync's notice. The sync reads the plot only at an open, so its fixes are an open after the
 * move, or the copy's delete; both work with or without the Development project open.
 */
export const uncheckedContextNote = ({ stem, name, copy }: { stem: string; name: string; copy: string }): string =>
  `Vulcan could not check whether ${name} in ${stem} overlaps this dwelling. Move a corner of ${name} a little in ${stem}, then open this model from its Development project again, or delete ${copy}.`;

/** The run's block on a copy whose source Vulcan could not check against this dwelling, or null. */
export function uncheckedOverlapProblem(element: Element): string | null {
  const meta = readGeneratedMeta(element);
  return meta?.uncheckedOverlap ? uncheckedContextNote({ stem: meta.sourceStem, name: meta.sourceName ?? element.name, copy: element.name }) : null;
}

/** The open's line for a plot it could not read. */
export const unreadPlotNote = (stem: string): string =>
  `Vulcan could not read ${stem}. Its shading objects stay as saved.`;

/**
 * The open's one change to the objects the other plots give a model, with one notice line each:
 * objects from a project that is now a Collection, or that no longer holds the plot, go, and a plot
 * of a Development project takes its other plots as they are saved now.
 */
export function projectShadingOnOpen(
  model: Omit<SyncDevelopmentContextShadingArgs, 'projectId' | 'activeStem' | 'contextModels'>,
  open: ProjectShadingOnOpen,
): { elementsById: Record<string, Element>; elementIds: string[]; lines: string[]; notes: string[] } {
  const lines: string[] = [];
  // Said at open, but no change: a plot it could not read, or a plot in two Development projects.
  const notes = [...(open.notes ?? []), ...(open.development?.unreadStems ?? []).map(unreadPlotNote)];
  let elementsById = model.elementsById;
  let elementIds = model.elementIds;
  if (open.projects) {
    // The plot's project is known: a copy from a project that no longer gives it would shade it twice.
    const { gone, unknown } = copiesOutOfTheirProject(elementIds.map((id) => elementsById[id]!), {
      stem: open.development?.activeStem ?? open.plotStem ?? '',
      projectId: open.development?.projectId ?? null,
      projects: open.projects,
    });
    if (gone.length > 0) {
      const stale = new Set(gone.map(({ copy }) => copy.id));
      elementsById = { ...elementsById };
      for (const { copy, why } of gone) {
        lines.push(openNoticeLeftOut({ what: copy.name, why }));
        delete elementsById[copy.id];
      }
      elementIds = elementIds.filter((id) => !stale.has(id));
    }
    const unknownPlots = new Set(unknown.map((copy) => readGeneratedMeta(copy)!.sourceStem));
    if (unknownPlots.size > 0) notes.push(unknownProjectNote(unknownPlots.size));
  }
  if (!open.development) return { elementsById, elementIds, lines, notes };

  const { projectId, activeStem, contextModels, unreadStems } = open.development;
  const before = { elementsById, elementIds };
  const result = syncDevelopmentContextShadingElements({ ...model, ...before, projectId, activeStem, contextModels, unreadStems });
  if (!result.changed) return { elementsById, elementIds, lines, notes };
  const plots = new Set(contextModels.map((plot) => plot.stem));
  const leftOut = new Set(model.leftOutStems ?? []);
  for (const change of developmentShadingChanges(before, result)) {
    const { element } = change;
    const stem = readGeneratedMeta(element)?.sourceStem ?? '';
    if (change.kind === 'added') {
      lines.push(openNoticeLine({ what: element.name, after: 'in the shading', why: `${stem} is a plot in this Development project` }));
    } else if (change.kind === 'updated') {
      lines.push(openNoticeLine({ what: element.name, after: 'up to date', why: `${stem} changed after this model was saved` }));
    } else {
      lines.push(openNoticeLeftOut({
        what: element.name,
        why: stem === activeStem ? 'it comes from this model'
          : leftOut.has(stem) ? `the model leaves ${stem} out`
          : plots.has(stem) ? `${stem} changed after this model was saved` : `${stem} is not a plot in this Development project now`,
      }));
    }
  }
  return { elementsById: result.elementsById, elementIds: result.elementIds, lines, notes };
}
