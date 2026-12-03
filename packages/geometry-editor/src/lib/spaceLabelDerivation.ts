// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { calculatePolygonArea } from './polygonSync';
import { roundToTwoDecimals } from '../geometry/constants';
import type { SpaceLabel, Zone } from '../geometry/types';
import { restOfDwellingArea } from './zoneDerivation';
import { analyzeSpaceLabelGeometry,
  isMaterialTreatedAreaDifference, type SpaceLabelGeometryAnalysis } from './spaceLabelGeometry';

export type LivingBucket = 'living' | 'rest' | 'none';

export const SPACE_LABEL_OPEN_TO_LIVING_ROOM_KEY = 'open_to_living_room';

/** How a room_type contributes to floor area, living/rest split, and dwelling counts. */
export interface SpaceLabelRoomRule {
  /** When true, polygon area is excluded from treated floor total (e.g. open-to-below void). */
  excludeFromFloorArea: boolean;
  /** Living vs rest-of-dwelling attribution for FHS split (`none` → excluded or neutral; see registry). */
  livingBucket: LivingBucket;
  /** Added per labelled polygon (typically 1 per room). */
  increments: Partial<{
    NumberOfBedrooms: number;
    NumberOfWetRooms: number;
    NumberOfHotTappedRooms: number;
    NumberOfUtilityRooms: number;
    NumberOfBathrooms: number;
    NumberOfSanitaryAccommodations: number;
    NumberOfHabitableRooms: number;
  }>;
}

/**
 * Default registry — extend over time. Keys are normalised to lower-case.
 * Unknown slugs fall back to {@link FALLBACK_UNKNOWN_ROOM_RULE} (still counted; flagged in validation).
 */
export const DEFAULT_SPACE_LABEL_ROOM_REGISTRY: Record<string, SpaceLabelRoomRule> = {
  // Voids count toward treated floor area and the rest-of-dwelling split, but contribute no
  // dwelling-count increments (they are not a habitable room).
  void: { excludeFromFloorArea: false, livingBucket: 'rest', increments: {} },
  bedroom: {
    excludeFromFloorArea: false,
    livingBucket: 'rest',
    increments: { NumberOfBedrooms: 1, NumberOfHabitableRooms: 1 },
  },
  living_room: {
    excludeFromFloorArea: false,
    livingBucket: 'living',
    increments: { NumberOfHabitableRooms: 1 },
  },
  kitchen: {
    excludeFromFloorArea: false,
    livingBucket: 'rest',
    increments: {
      NumberOfWetRooms: 1,
      NumberOfHotTappedRooms: 1,
    },
  },
  bathroom: {
    excludeFromFloorArea: false,
    livingBucket: 'rest',
    increments: {
      NumberOfBathrooms: 1,
      NumberOfWetRooms: 1,
      NumberOfHotTappedRooms: 1,
    },
  },
  wc: {
    excludeFromFloorArea: false,
    livingBucket: 'rest',
    increments: {
      NumberOfSanitaryAccommodations: 1,
      NumberOfWetRooms: 1,
    },
  },
  utility: {
    excludeFromFloorArea: false,
    livingBucket: 'rest',
    increments: { NumberOfUtilityRooms: 1, NumberOfWetRooms: 1 },
  },
  hall: {
    excludeFromFloorArea: false,
    livingBucket: 'rest',
    increments: {},
  },
  circulation: {
    excludeFromFloorArea: false,
    livingBucket: 'rest',
    increments: {},
  },
  other: {
    excludeFromFloorArea: false,
    livingBucket: 'rest',
    increments: {},
  },
  other_habitable: {
    excludeFromFloorArea: false,
    livingBucket: 'rest',
    increments: { NumberOfHabitableRooms: 1 },
  },
  // TM59:2026 §3.7.1: "Studio apartments are assumed to have two people living in one space – a combined bedroom,
  // small kitchen and working and living area" (TM59:2017 Table 2: "2 people at all times"). It is the dwelling's
  // living room and its kitchen. NumberOfBedrooms counts "the
  // rooms that contain a permanent bed" (schemaDescriptionOverrides 'Global:NumberOfBedrooms'); the studio holds the
  // bed, so it is one bedroom. HEM FHS has no zero-bedroom case: calc_n_occupants fails on 0.
  studio: {
    excludeFromFloorArea: false,
    livingBucket: 'living',
    increments: { NumberOfBedrooms: 1, NumberOfHabitableRooms: 1, NumberOfWetRooms: 1, NumberOfHotTappedRooms: 1 },
  },
  // TM59:2026 Table E.1 note 3: "rooms that are smaller than the minimum required size for a bedroom but can
  // accommodate a 60 × 100 cm desk and chair for home working". Not a bedroom; a habitable room (AD F).
  home_office: {
    excludeFromFloorArea: false,
    livingBucket: 'rest',
    increments: { NumberOfHabitableRooms: 1 },
  },
  // Communal corridors, stairs and lobbies outside the dwellings (TM59:2017 §3.9; TM59:2026 §2.4.4; AD O 0.4, 0.7).
  // Not part of the dwelling, so no floor area or room counts (AD O Appendix A: floor area is the residential unit's).
  communal: {
    excludeFromFloorArea: true,
    livingBucket: 'none',
    increments: {},
  },
};

/** Unknown non-empty slugs: area counts; no automatic dwelling increments (validation warns). */
export const FALLBACK_UNKNOWN_ROOM_RULE: SpaceLabelRoomRule = {
  excludeFromFloorArea: false,
  livingBucket: 'rest',
  increments: {},
};

export function normaliseRoomTypeSlug(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, '_');
}

export function resolveRoomTypeRule(rawRoomType: string): { rule: SpaceLabelRoomRule; known: boolean } {
  const trimmed = rawRoomType.trim();
  if (!trimmed) return { rule: FALLBACK_UNKNOWN_ROOM_RULE, known: false };
  const key = normaliseRoomTypeSlug(trimmed);
  const rule = DEFAULT_SPACE_LABEL_ROOM_REGISTRY[key];
  return rule ? { rule, known: true } : { rule: FALLBACK_UNKNOWN_ROOM_RULE, known: false };
}

export function isLivingRoomSpaceLabel(label: SpaceLabel): boolean {
  return normaliseRoomTypeSlug(label.room_type ?? '') === 'living_room';
}

export function canSpaceLabelBeMarkedOpenToLivingRoom(label: SpaceLabel): boolean {
  const roomType = normaliseRoomTypeSlug(label.room_type ?? '');
  const { rule } = resolveRoomTypeRule(roomType);
  return roomType !== '' && roomType !== 'void' && rule.livingBucket === 'rest' && !rule.excludeFromFloorArea;
}

export function isSpaceLabelOpenToLivingRoom(label: SpaceLabel): boolean {
  return (
    canSpaceLabelBeMarkedOpenToLivingRoom(label) &&
    label.extra_json?.[SPACE_LABEL_OPEN_TO_LIVING_ROOM_KEY] === true
  );
}

export function spaceLabelPlanAreaM2(label: SpaceLabel): number {
  const coords = label.coordinates;
  if (!coords || coords.length < 3) return 0;
  return roundToTwoDecimals(calculatePolygonArea(coords));
}

/** How a model gets rooms: walls enclose them and labels type them. Shown where a check finds the rooms missing. */
export const MAKE_ROOMS_HINT = 'draw the internal walls to make rooms, then label them in the Space Labeller.';

export type DwellingCountField =
  | 'NumberOfBedrooms'
  | 'NumberOfWetRooms'
  | 'NumberOfHotTappedRooms'
  | 'NumberOfUtilityRooms'
  | 'NumberOfBathrooms'
  | 'NumberOfSanitaryAccommodations'
  | 'NumberOfHabitableRooms';

/** Stable iteration order for dwelling count fields (CSV / compliance). */
export const DWELLING_COUNT_FIELDS: DwellingCountField[] = [
  'NumberOfBedrooms',
  'NumberOfWetRooms',
  'NumberOfHabitableRooms',
  'NumberOfHotTappedRooms',
  'NumberOfUtilityRooms',
  'NumberOfBathrooms',
  'NumberOfSanitaryAccommodations',
];

export const DWELLING_COUNT_FIELD_LABELS: Record<DwellingCountField, string> = {
  NumberOfBedrooms: 'Bedrooms',
  NumberOfWetRooms: 'Wet rooms',
  NumberOfHabitableRooms: 'Habitable rooms',
  NumberOfHotTappedRooms: 'Hot-tapped rooms',
  NumberOfUtilityRooms: 'Utility rooms',
  NumberOfBathrooms: 'Bathrooms',
  NumberOfSanitaryAccommodations: 'Sanitary accommodations',
};

export type DwellingCountMismatch = { field: DwellingCountField; derived: number; stored: number };

function emptyDwellingCounts(): Record<DwellingCountField, number> {
  return {
    NumberOfBedrooms: 0,
    NumberOfWetRooms: 0,
    NumberOfHotTappedRooms: 0,
    NumberOfUtilityRooms: 0,
    NumberOfBathrooms: 0,
    NumberOfSanitaryAccommodations: 0,
    NumberOfHabitableRooms: 0,
  };
}

/** Zone ids whose space labels contribute to dwelling-level room counts. */
export function dwellingCountZoneIds(zones: Zone[]): string[] {
  return zones.filter((z) => !z.isPlaceholder).map((z) => z.id);
}

/**
 * Room counts for the whole dwelling.
 *
 * Counts describe the *dwelling*, not a zone. A two-zone FHS model
 * ("Living" downstairs, "Rest of Dwelling" upstairs) keeps its bedrooms in the
 * second zone, and the exporter merges both into a single HEM `Zone` anyway —
 * so aggregating only the primary zone silently dropped every upstairs room and
 * exported `NumberOfBedrooms: 0`, which the FHS wrapper rejects outright.
 *
 * Floor area and the living/rest split stay per-zone: each zone carries its own
 * `livingroom_area` / `restofdwelling_area`. See {@link aggregateSpaceLabelsForZone}.
 *
 * `hasLabelledFootprints` is false when no counted footprint carries a room type.
 * Callers must not write derived counts in that case — the zeros would be
 * indistinguishable from "this dwelling has no bedrooms" and would overwrite
 * values the user entered by hand.
 */
export function aggregateDwellingCounts(
  labels: SpaceLabel[],
  zoneIds: readonly string[],
): { dwellingCounts: Record<DwellingCountField, number>; hasLabelledFootprints: boolean } {
  const counted = new Set(zoneIds);
  const dwellingCounts = emptyDwellingCounts();
  let hasLabelledFootprints = false;

  for (const label of labels) {
    if (!counted.has(label.zoneId)) continue;
    const rawType = label.room_type?.trim() ?? '';
    if (!rawType) continue;
    hasLabelledFootprints = true;
    const { rule } = resolveRoomTypeRule(rawType);
    for (const [k, v] of Object.entries(rule.increments)) {
      const key = k as DwellingCountField;
      dwellingCounts[key] += typeof v === 'number' && Number.isFinite(v) ? v : 0;
    }
  }

  return { dwellingCounts, hasLabelledFootprints };
}

/**
 * When the dwelling has at least one labelled footprint, compare stored dwelling counts
 * to {@link aggregateDwellingCounts} increments. Undefined stored fields are skipped.
 */
export function getDwellingCountSpaceLabelMismatchState(
  zones: Zone[],
  spaceLabelIds: string[],
  spaceLabelsById: Record<string, SpaceLabel | undefined>,
  complianceSettings: ComplianceSettingsShape,
): { hasLabelledFootprintsInPrimary: boolean; mismatches: DwellingCountMismatch[] } {
  const labels = spaceLabelIds
    .map((id) => spaceLabelsById[id])
    .filter((sl): sl is SpaceLabel => !!sl);
  const { dwellingCounts, hasLabelledFootprints } = aggregateDwellingCounts(
    labels,
    dwellingCountZoneIds(zones),
  );
  if (!hasLabelledFootprints) {
    return { hasLabelledFootprintsInPrimary: false, mismatches: [] };
  }
  const mismatches: DwellingCountMismatch[] = [];
  for (const field of DWELLING_COUNT_FIELDS) {
    const derived = Math.max(0, Math.round(dwellingCounts[field]));
    const raw = complianceSettings[field];
    if (raw === undefined || raw === null) continue;
    const stored = Math.max(0, Math.floor(Number(raw)));
    if (!Number.isFinite(stored)) continue;
    if (stored !== derived) mismatches.push({ field, derived, stored });
  }
  return { hasLabelledFootprintsInPrimary: hasLabelledFootprints, mismatches };
}

export function formatDwellingCountMismatchWarnings(mismatches: DwellingCountMismatch[]): string[] {
  return mismatches.map((m) => {
    const short = DWELLING_COUNT_FIELD_LABELS[m.field];
    return `${short}: entered ${m.stored}, space labels ${m.derived} — use “Use space labels” to sync.`;
  });
}

export type SpaceLabelAggregate = {
  totalFloorAreaM2: number;
  livingAreaM2: number;
  restAreaM2: number;
  /** The part of the total from labels with no room type, from the same rounded areas. */
  untypedAreaM2: number;
  /** The labels with no room type that the total counts. */
  countedUntypedLabelIds: string[];
  /** A counted label is a living room (or a studio): only then do the labels give the living room area. */
  livingLabelled: boolean;
  dwellingCounts: Record<DwellingCountField, number>;
  geometryAnalysis?: SpaceLabelGeometryAnalysis;
};

// Store labels are immutable, so the same label objects give the same analysis. Dwelling
// details are resolved several times per edit (CSV export, Part F, settings) while the
// labels rarely change; the face analysis is the expensive part.
let lastZoneAnalysis: { labels: SpaceLabel[]; ids: string[]; analysis: SpaceLabelGeometryAnalysis } | null = null;
function analyzeZoneLabelsOnce(labels: SpaceLabel[]): SpaceLabelGeometryAnalysis {
  const last = lastZoneAnalysis;
  if (last && last.labels.length === labels.length && last.labels.every((label, index) => label === labels[index] && label.id === last.ids[index])) {
    return last.analysis;
  }
  const analysis = analyzeSpaceLabelGeometry(labels);
  lastZoneAnalysis = { labels, ids: labels.map((label) => label.id), analysis };
  return analysis;
}

export function aggregateSpaceLabelsForZone(
  labels: SpaceLabel[],
  primaryZoneId: string,
  registry: Record<string, SpaceLabelRoomRule> = DEFAULT_SPACE_LABEL_ROOM_REGISTRY,
  geometryAnalysis?: SpaceLabelGeometryAnalysis,
): SpaceLabelAggregate {
  void registry;
  const dwellingCounts: Record<DwellingCountField, number> = emptyDwellingCounts();

  let totalFloorAreaM2 = 0;
  let livingAreaM2 = 0;
  let untypedAreaM2 = 0;
  let livingLabelled = false;
  const countedUntypedLabelIds: string[] = [];

  const analysis = geometryAnalysis ?? analyzeZoneLabelsOnce(labels.filter((label) => label.zoneId === primaryZoneId));
  // The labels give the zone's areas once one has a room type. Then a label with none is a room
  // of the dwelling as well: its area counts as rest of the dwelling, as an unknown type's does.
  const zoneLabels = labels.filter((label) => label.zoneId === primaryZoneId);
  const typed = zoneLabels.some((label) => (label.room_type?.trim() ?? '') !== '');

  for (const label of typed ? zoneLabels : []) {
    const roomType = label.room_type?.trim() ?? '';
    const { rule } = resolveRoomTypeRule(roomType);
    const area = roundToTwoDecimals(analysis.effectiveAreasByLabelId[label.id] ?? spaceLabelPlanAreaM2(label));
    if (!rule.excludeFromFloorArea && area > 0) {
      totalFloorAreaM2 += area;
      if (roomType === '') {
        untypedAreaM2 += area;
        countedUntypedLabelIds.push(label.id);
      }
      if (rule.livingBucket === 'living') livingLabelled = true;
      // A space with no door to the living room counts in its area (method-note: epc-living-room-area).
      if (rule.livingBucket === 'living' || isSpaceLabelOpenToLivingRoom(label)) livingAreaM2 += area;
    }

    for (const [k, v] of Object.entries(rule.increments)) {
      const key = k as DwellingCountField;
      const inc = typeof v === 'number' && Number.isFinite(v) ? v : 0;
      dwellingCounts[key] += inc;
    }
  }

  totalFloorAreaM2 = roundToTwoDecimals(totalFloorAreaM2);
  livingAreaM2 = roundToTwoDecimals(Math.min(livingAreaM2, totalFloorAreaM2));
  const restAreaM2 = roundToTwoDecimals(totalFloorAreaM2 - livingAreaM2);

  return { totalFloorAreaM2, livingAreaM2, restAreaM2, untypedAreaM2: roundToTwoDecimals(untypedAreaM2), countedUntypedLabelIds, livingLabelled, dwellingCounts, geometryAnalysis: analysis };
}

/** Stored FHS area vs the area the zone's labels give, when they differ materially. */
export function getTreatedFloorAreaLabelMismatch(
  zone: Zone,
  labels: SpaceLabel[],
  geometryAnalysis: SpaceLabelGeometryAnalysis,
): { storedM2: number; labelsM2: number } | null {
  const labelsM2 = aggregateSpaceLabelsForZone(labels, zone.id, DEFAULT_SPACE_LABEL_ROOM_REGISTRY, geometryAnalysis).totalFloorAreaM2;
  if (labelsM2 <= 0) return null;
  const difference = Math.abs((zone.floorArea || 0) - labelsM2);
  return isMaterialTreatedAreaDifference(difference, labelsM2) ? { storedM2: zone.floorArea || 0, labelsM2 } : null;
}

export function formatTreatedFloorAreaMismatch(mismatch: { storedM2: number; labelsM2: number }): string {
  return `The model uses a treated floor area of ${mismatch.storedM2.toFixed(1)} m², but the space labels give ${mismatch.labelsM2.toFixed(1)} m². Select "Use space labels" on the zone to update it.`;
}

export type ComplianceSettingsShape = Partial<{
  NumberOfBedrooms: number;
  NumberOfWetRooms: number;
  NumberOfHotTappedRooms: number;
  NumberOfUtilityRooms: number;
  NumberOfBathrooms: number;
  NumberOfSanitaryAccommodations: number;
  NumberOfHabitableRooms: number;
}>;

/** Dwelling count fields including zeros — used when UI edits drive compliance from Space labels. */
export function fullDwellingCountsCompliancePatch(counts: SpaceLabelAggregate['dwellingCounts']): ComplianceSettingsShape {
  const patch: ComplianceSettingsShape = {};
  (Object.entries(counts) as [DwellingCountField, number][]).forEach(([key, value]) => {
    patch[key] = Math.max(0, Math.round(value));
  });
  return patch;
}

/**
 * The room counts a label edit may write: a typed count wins over the labels. A count follows the
 * labels while it is blank, still a new model's initial value, or equal to what the labels gave
 * before the edit (`before`, null when no label had a room type); any other value was typed.
 */
export function followingDwellingCountsPatch(
  settings: ComplianceSettingsShape & { initialValueRows?: readonly string[] },
  derived: SpaceLabelAggregate['dwellingCounts'],
  before: SpaceLabelAggregate['dwellingCounts'] | null,
): ComplianceSettingsShape {
  const full = fullDwellingCountsCompliancePatch(derived);
  const initial = new Set(settings.initialValueRows);
  const patch: ComplianceSettingsShape = {};
  for (const field of DWELLING_COUNT_FIELDS) {
    const stored = settings[field];
    const follows = stored === undefined || stored === null
      || initial.has(field)
      || (before !== null && stored === Math.max(0, Math.round(before[field])));
    if (follows) patch[field] = full[field];
  }
  return patch;
}

/** Shared with ioSlice.ts's CSV-vs-geometry override reconstruction so the two stay aligned. */
export const FLOOR_AREA_MATCH_EPSILON_M2 = 0.005;

/**
 * Apply Space label metrics to the primary (first non-placeholder) zone and its living-room split.
 * Sets floor area driven by labels so geometry derivation does not overwrite until user clears override behaviour.
 *
 * `preserveManualFloorAreaOverride`: import-only escape hatch (see stores/geometryStore/slices/ioSlice.ts
 * `loadFromCSV`). CSV-vs-geometry reconstruction (which runs before this) can mark the primary zone's
 * floor area as a genuine user override; without this flag, a hand-typed floor area that happens to
 * differ from the label aggregate would be silently replaced by that aggregate on every import even
 * though the user never touched a label. When set, and the primary zone is already flagged as a user
 * override with a floor area that does not match the label aggregate, the floor area / volume are left
 * alone (the aggregate is still recorded in `_derivedFloorArea` / `_areaSource` for the reset button).
 * In-session label edits (stores/geometryStore.ts `syncDerivedValuesFromSpaceLabels`) never pass this —
 * there, editing a label IS the user's intent, so the aggregate should always win, matching prior
 * behaviour exactly.
 */
export function applySpaceLabelsToZonesAndCompliance(
  zones: Zone[],
  labels: SpaceLabel[],
  geometryAnalysis?: SpaceLabelGeometryAnalysis,
  options?: { preserveManualFloorAreaOverride?: boolean },
): { zones: Zone[]; compliancePatch: ComplianceSettingsShape } {
  const primary = zones.find((z) => !z.isPlaceholder);
  const compliancePatch: ComplianceSettingsShape = {};
  if (!primary || labels.length === 0) {
    return { zones, compliancePatch };
  }

  const agg = aggregateSpaceLabelsForZone(labels, primary.id, DEFAULT_SPACE_LABEL_ROOM_REGISTRY, geometryAnalysis);
  const counts = aggregateDwellingCounts(labels, dwellingCountZoneIds(zones));
  const hasFloor = agg.totalFloorAreaM2 > 0;
  if (!hasFloor && !counts.hasLabelledFootprints) {
    return { zones, compliancePatch };
  }

  // Write zeros (not just positive counts) so strict-mode required-field validation does not
  // leave fields like NumberOfUtilityRooms blank when labels are present but imply none.
  // Gated on hasLabelledFootprints: with no room types assigned anywhere, the zeros carry no
  // information and would overwrite counts the user entered by hand.
  if (counts.hasLabelledFootprints) {
    Object.assign(compliancePatch, fullDwellingCountsCompliancePatch(counts.dwellingCounts));
  }

  const height = primary.height || 0;

  // Before 2 Dec 2026 the labels left out a label with no room type, and saved the area they gave
  // as the zone's own: an area equal to that is the labels', not typed, and open corrects it.
  const legacyLabelsM2 = roundToTwoDecimals(agg.totalFloorAreaM2 - agg.untypedAreaM2);
  const keepManualFloorAreaOverride =
    options?.preserveManualFloorAreaOverride === true &&
    hasFloor &&
    primary._floorAreaUserOverride === true &&
    Math.abs((primary.floorArea || 0) - agg.totalFloorAreaM2) > FLOOR_AREA_MATCH_EPSILON_M2 &&
    !(agg.untypedAreaM2 > 0 && Math.abs((primary.floorArea || 0) - legacyLabelsM2) <= FLOOR_AREA_MATCH_EPSILON_M2);

  const volume =
    hasFloor && height > 0 && !keepManualFloorAreaOverride
      ? roundToTwoDecimals(agg.totalFloorAreaM2 * height)
      : primary.volume;

  // The labels give the living room area only when a label is a living room. Otherwise the stored area stays:
  // the assessor's (the zone asks for it while the labels do not give it). A label edit that stops the labels
  // giving it clears it (`livingAreaAfterLabelEdit`).
  const livingArea = agg.livingLabelled ? agg.livingAreaM2 : primary.livingroom_area;
  const updatedPrimary: Zone = {
    ...primary,
    ...(hasFloor
      ? {
          ...(keepManualFloorAreaOverride
            ? {}
            : {
                floorArea: agg.totalFloorAreaM2,
                volume: volume && volume > 0 ? volume : primary.volume,
              }),
          _derivedFloorArea: agg.totalFloorAreaM2,
          _areaSource: 'Space labels',
          _floorAreaUserOverride: true,
        }
      : {}),
    // The FHS split areas follow the same keep decision as the floor area: validateZone requires
    // living + rest to sum to floorArea, so rewriting the splits from the aggregate while
    // preserving a hand-typed floor area would manufacture a hard FHS issue at import and
    // discard CSV-carried split corrections.
    ...(hasFloor && !keepManualFloorAreaOverride
      ? {
          livingroom_area: livingArea,
          restofdwelling_area: restOfDwellingArea(agg.totalFloorAreaM2, livingArea),
        }
      : {}),
  };

  return {
    zones: zones.map((z) => (z.id === primary.id ? updatedPrimary : z)),
    compliancePatch,
  };
}

/**
 * Whether a label edit stops the labels giving the zone's living room area. While they give it, the zone shows it
 * read-only, so the stored area is theirs: it goes with them, and the zone asks for the area. Both sides are
 * measured on the same drawn floors.
 */
export function labelsStopGivingLivingArea(
  before: SpaceLabel[],
  after: SpaceLabel[],
  zoneId: string,
  analyze: (labels: SpaceLabel[]) => SpaceLabelGeometryAnalysis,
): boolean {
  const gives = (labels: SpaceLabel[]) => labels.some((label) => label.zoneId === zoneId)
    && aggregateSpaceLabelsForZone(labels, zoneId, DEFAULT_SPACE_LABEL_ROOM_REGISTRY, analyze(labels)).livingLabelled;
  return gives(before) && !gives(after);
}

/**
 * Labels with no living room saved a living room area of 0 before 3 Dec 2026. It is not an area, so open clears it
 * and the zone asks for one. Open never clears another value: an assessor cannot enter 0 (validateZone refuses it).
 * When spaces were marked open to living, the labels saved their area. Open keeps it, and the assessor can edit it.
 */
export function isLegacyLabelLivingArea(zone: Zone, labels: SpaceLabel[], geometryAnalysis?: SpaceLabelGeometryAnalysis): boolean {
  if (zone.livingroom_area !== 0) return false;
  const agg = aggregateSpaceLabelsForZone(labels, zone.id, DEFAULT_SPACE_LABEL_ROOM_REGISTRY, geometryAnalysis);
  return agg.totalFloorAreaM2 > 0 && !agg.livingLabelled;
}
