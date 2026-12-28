// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { openFixDue, runOpenFix } from '../geometry/io/openFixes';
import type { ParsedCsvGeometry } from '../geometry/io/parseCsvToGeometry';
import { roundToTwoDecimals } from '../geometry/constants';
import type { Element, Floor, SpaceLabel, Zone } from '../geometry/types';
import { heatedSpace, type HeatedSpace } from './heatedSpace';
import { isOverrideDescriptorAuthoritative, ZONE_FLOOR_AREA_OVERRIDE_DESCRIPTOR, ZONE_HEIGHT_OVERRIDE_DESCRIPTOR } from './overrideProvenance';
import { applySpaceLabelsToZonesAndCompliance, FLOOR_AREA_MATCH_EPSILON_M2, isLabelsFloorArea, isLegacyLabelLivingArea } from './spaceLabelDerivation';
import { analyzeZoneSpaceLabels } from './spaceLabelGeometry';
import {
  calculateDerivedFloorArea, calculateDerivedHeight, calculateLegacyDerivedFloorArea, calculateLegacyMeanZoneHeight, calculateLegacyStoreyWeightedHeight,
  deriveZoneProperties, LABEL_AREA_SOURCE, measureZoneDrawing, zoneVolume, type ZoneDrawing, ZONE_OVERRIDE_EPSILON,
} from './zoneDerivation';

const sameValues = (a: object, b: object): boolean => [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => {
  const [x, y] = [(a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]];
  return x === y || (Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((value, i) => value === y[i]));
});

/**
 * Every value a zone takes from the drawing and its space labels, for all zones: the one owner, which the store runs on
 * each change of the elements, the storeys, the labels or the zones, the save on the points it writes, and the command
 * line on the file it reads. What the assessor typed stays. A zone made for a drawn element is real once the element is
 * in it. A zone that does not change is the same object, and so is the list when none does. `offset`: the drawing's turn
 * from north, which places a slope drawn by its orientation. `settled`: the zones that
 * hold what this gave for this same drawing (`sameDrawing`), storeys and labels. They are not derived again.
 * The zone's floor area reaches HEM, so its rule belongs in Rust: that needs polygon union and difference there, and the
 * editor's derivation on each edit through WASM.
 */
export function zonesFromDrawing(zones: Zone[], elements: Element[], floors: Floor[], labels: SpaceLabel[], offset: number, settled?: readonly Zone[]): Zone[] {
  const primaryId = zones.find((zone) => !zone.isPlaceholder)?.id;
  // The first zone takes the labels' areas, so a new first zone is a change for both.
  const done = new Set(settled?.find((zone) => !zone.isPlaceholder)?.id === primaryId ? settled : []);
  if (zones.every((zone) => done.has(zone))) return zones;
  const space = heatedSpace(elements, floors, offset);
  const drawings = zones.map((zone) => (done.has(zone) ? undefined : measureZoneDrawing(zone.id, elements, floors, space)));
  let next: Zone[] = zones.map((zone, i) => (done.has(zone) ? zone : {
    ...zone,
    ...(zone.isPlaceholder && elements.some((element) => element.zoneId === zone.id && !element.isPlaceholder) ? { isPlaceholder: false } : {}),
    ...deriveZoneProperties(zone, elements, floors, drawings[i]),
  }));
  const primary = labels.length ? next.find((zone) => !zone.isPlaceholder) : undefined;
  if (primary && !done.has(primary)) {
    next = applySpaceLabelsToZonesAndCompliance(next, labels, analyzeZoneSpaceLabels(primary.id, labels, elements)).zones
      // The volume follows the area the labels gave, by the zone's own rule.
      .map((zone, i) => (zone.id === primary.id && zone !== primary ? { ...zone, volume: zoneVolume(zone, drawings[i]!) ?? zone.volume } : zone));
  }
  next = next.map((zone, i) => (sameValues(zones[i]!, zone) ? zones[i]! : zone));
  return next.every((zone, i) => zone === zones[i]) ? zones : next;
}

/** Values of an element that no zone value reads: `geometryStore.zonesFollowDrawing.test.ts` holds the list to what the derivation reads. */
export const NOT_DRAWN: ReadonlySet<string> = new Set([
  '_v', '_nameAutoSync', 'preferredLabelPosition', 'frame_area_fraction', 'free_area_height', 'mid_height', 'max_window_open_area', 'perimeter',
  'u_value', 'thermal_resistance_construction', 'areal_heat_capacity', 'mass_distribution_class', 'solar_absorption_coeff', 'g_value',
]);
const isWindow = (element: Element) => element.type === 'BuildingElementTransparent' && element.coordinates?.length === 2;
const sameExcept = (a: object, b: object, same: (key: string, x: unknown, y: unknown) => boolean): boolean =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => {
    const [x, y] = [a, b].map((of) => (of as Record<string, unknown>)[key]);
    return x === y || NOT_DRAWN.has(key) || same(key, x, y);
  });

/** Whether two element maps draw the same zones: only a window drawn on a wall, or a value no zone value reads, differs. */
export function sameDrawing(before: Record<string, Element>, after: Record<string, Element>): boolean {
  if (before === after) return true;
  const ids = Object.keys(after);
  return ids.length === Object.keys(before).length && ids.every((id) => {
    const [a, b] = [before[id], after[id]!];
    if (a === b) return true;
    if (!a) return false;
    if (isWindow(a) && isWindow(b)) return a.zoneId === b.zoneId && a.isPlaceholder === b.isPlaceholder;
    return sameExcept(a, b, (key, x, y) => key === 'extra_json' && sameExcept(x ?? {}, y ?? {}, () => false));
  });
}

/**
 * The zone's mean height for a typed height that an earlier Vulcan saved as the height of its storeys, beside the space under a
 * fitted roof: the volume that Vulcan sent to HEM over the floor area. None where the file's volume is of the height as it is.
 */
function typedStoreyHeightOnOpen({ floorArea, height, volume }: Zone, { floorArea: drawn, roof }: ZoneDrawing): number | undefined {
  if (!roof || !(drawn > 0)) return undefined;
  if (volume !== undefined && Math.abs(volume - floorArea * height) <= 0.005 * floorArea + 0.01) return undefined;
  return roundToTwoDecimals(((drawn - roof.floorArea) * height + roof.volume) / drawn);
}

/**
 * The zones of a saved file with what the assessor typed marked (a file with markers says so; in another, a value that
 * no Vulcan worked out), before `zonesFromDrawing`.
 */
export function savedZones({ zones, metadata }: Pick<ParsedCsvGeometry, 'zones' | 'metadata'>, elements: Element[], floors: Floor[], labels: SpaceLabel[]): Zone[] {
  const markersVersion = metadata.provenanceMarkersVersion;
  let space: HeatedSpace | null | undefined;
  const sameArea = (a: number, b: number) => Math.abs(a - b) <= FLOOR_AREA_MATCH_EPSILON_M2;
  const primaryId = labels.length ? zones[0]?.id : undefined;
  return zones.map((zone) => {
    const flags: Partial<Zone> = {};
    const { floorArea: saved, height, livingroom_area: living, restofdwelling_area: rest } = zone;
    if (saved > 0) {
      const { floorArea: derived } = calculateDerivedFloorArea(zone.id, elements);
      // A file saved before a room in the roof counted holds the area without it: derived, not typed.
      const legacy = calculateLegacyDerivedFloorArea(zone.id, elements);
      // This Vulcan marks every typed area, whatever the file's CSV version: with no marker the labels or the floors gave it.
      if (!isOverrideDescriptorAuthoritative(ZONE_FLOOR_AREA_OVERRIDE_DESCRIPTOR, markersVersion) && openFixDue('isLabelsFloorArea', metadata.vulcanWriter)
        && derived > 0 && !sameArea(saved, derived) && !sameArea(saved, legacy)) flags._floorAreaUserOverride = true;
      // The room in the roof now counts: a split that summed to the area without it gives the room
      // to the rest of the dwelling, so living + rest still sum to the floor area.
      if (!flags._floorAreaUserOverride && !zone._floorAreaUserOverride && typeof living === 'number' && typeof rest === 'number'
        && sameArea(saved, legacy) && derived - legacy > FLOOR_AREA_MATCH_EPSILON_M2 && sameArea(living + rest, legacy)) {
        flags.restofdwelling_area = roundToTwoDecimals(rest + derived - legacy);
      }
    }
    if (height > 0 && !isOverrideDescriptorAuthoritative(ZONE_HEIGHT_OVERRIDE_DESCRIPTOR, markersVersion)) {
      const derived = calculateDerivedHeight(zone.id, elements, floors);
      const ours = [derived, calculateLegacyMeanZoneHeight(zone.id, elements),
        // Saved while a part of a storey took the storey's height, not its own walls'.
        calculateLegacyStoreyWeightedHeight(zone.id, elements, floors)];
      const isOurs = (value: number) => Math.abs(height - value) <= ZONE_OVERRIDE_EPSILON;
      if (!ours.some(isOurs)) {
        // This Vulcan saves the mean height of the drawing.
        if (space === undefined) space = heatedSpace(elements, floors, metadata.globalOrientationOffset);
        const { height: mean } = measureZoneDrawing(zone.id, elements, floors, space);
        if (mean > 0 && !isOurs(mean)) flags._heightUserOverride = true;
      }
    }
    // A typed height was the storeys' before the released volume, with the space under a fitted roof apart, became the zone's: its mean height keeps that volume.
    if (height > 0 && (flags._heightUserOverride ?? zone._heightUserOverride)) {
      const mean = runOpenFix('typedStoreyHeightOnOpen', metadata.vulcanWriter, () => typedStoreyHeightOnOpen(zone, measureZoneDrawing(zone.id, elements, floors, null)), undefined);
      if (mean !== undefined) flags.height = mean;
    }
    // An area the labels gave, which an earlier editor marked as typed: they give it again.
    if (zone.id === primaryId && (flags._floorAreaUserOverride ?? zone._floorAreaUserOverride) && runOpenFix('isLabelsFloorArea', metadata.vulcanWriter,
      () => isLabelsFloorArea(saved, labels, zone.id, analyzeZoneSpaceLabels(zone.id, labels, elements)), false)) flags._floorAreaUserOverride = false;
    // A 0 saved by labels with no living room is not an area, so the zone asks for one.
    if (zone.id === primaryId && living === 0 && runOpenFix('isLegacyLabelLivingArea', metadata.vulcanWriter,
      () => isLegacyLabelLivingArea(zone, labels, analyzeZoneSpaceLabels(zone.id, labels, elements)), false)) {
      Object.assign(flags, { livingroom_area: undefined, restofdwelling_area: undefined });
    }
    return { ...zone, ...flags };
  });
}

/**
 * Why a zone's living room area (and its rest of dwelling area) is left out: labels with no living room wrote it on the
 * first zone, or it is on another zone. The converter joins the zones into the first, and takes a living room area only
 * where the first has one.
 */
export const noLivingAreaReason = (firstZone: boolean): string => (firstZone
  ? 'no space is labelled living room, so enter the living room area on the zone'
  : 'the first zone holds the living room area of the whole dwelling, so add it there');

/** The Zone columns the drawing and its labels give: the words of each, and why open changed it. */
export const ZONE_COLUMNS = {
  volume: { words: 'volume', why: 'its floor area and the mean height of its drawing give it' },
  floor_area: { words: 'floor area', why: 'the floors of its drawing give it' },
  height: { words: 'height', why: 'the floors and storey heights of its drawing give it' },
  livingroom_area: { words: 'living room area', why: 'the rooms labelled in its drawing give it' },
  restofdwelling_area: { words: 'rest of dwelling area', why: 'its floor area less its living room area gives it' },
} as const;
export type ZoneColumn = keyof typeof ZONE_COLUMNS;
/** The Zone columns that an existing building's converter and zone panel do not read: it works out its own storeys. */
export const UNREAD_FOR_EXISTING: ReadonlySet<ZoneColumn> = new Set(['height', 'volume'] as const);

/** What gives a zone's value in a column: the drawing, or the zone's own area and height where nothing is drawn. */
export function zoneValueReason(column: ZoneColumn, zone: Zone, first: boolean): string {
  if (column === 'floor_area' && zone._areaSource === LABEL_AREA_SOURCE) return ZONE_COLUMNS.livingroom_area.why;
  if (column === 'volume' && zone._heightUserOverride) return 'its floor area and its typed mean height give it';
  if (column === 'volume' && zone._derivedHeight === undefined) return 'its floor area and its height give it';
  if (column === 'volume' && zone._roofSlopes?.length) {
    const names = zone._roofSlopes.map((name) => `'${name}'`);
    return `it counts the space up to ${names.length > 3 ? `${names.length} roof slopes` : `roof slope${names.length > 1 ? 's' : ''} ${names.join(' and ')}`}`;
  }
  if (column === 'height' && zone._heightUserOverride) return 'it is now the mean height of the zone, with the space under the roof';
  if (column === 'height' && zone._storeyHeight !== undefined) return 'the volume and the floor area of its drawing give it';
  // Only the first zone holds a living room area (`zoneCells`).
  if (column === 'restofdwelling_area' && !first) return 'its floor area gives it';
  return ZONE_COLUMNS[column].why;
}

/**
 * Whether a saved height is the storeys' own, which the file held before the height was the zone's mean height: the volume
 * is worked out as before, so open lists no change of it.
 */
export const isSavedStoreyHeight = (column: string, before: string, zone: Zone | undefined): boolean =>
  column === 'height' && !zone?._heightUserOverride && zone?._storeyHeight !== undefined && Math.abs(Number(before) - zone._storeyHeight) < 0.015;

/** What a zone's row holds in those columns. The converter reads the living room split from the first zone. */
export function zoneCells(zone: Zone, first: boolean): Record<ZoneColumn, number | undefined> {
  const cell = (value: number | undefined) => (typeof value === 'number' && Number.isFinite(value) ? roundToTwoDecimals(value) : undefined);
  return {
    volume: cell(zone.volume) ?? cell(zone.floorArea * zone.height),
    floor_area: cell(zone.floorArea),
    height: cell(zone.height),
    livingroom_area: first ? cell(zone.livingroom_area) : undefined,
    restofdwelling_area: cell(first ? zone.restofdwelling_area : zone.floorArea),
  };
}
