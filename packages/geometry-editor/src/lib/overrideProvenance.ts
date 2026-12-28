// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

export type OverrideDescriptor = {
  /** In-memory flag, for example `_widthUserOverride`. */
  flag: string;
  /** Persisted marker key, for example `_width_user_override`. */
  key: string;
  /** The flag/marker value that means the field is overridden rather than automatic. */
  positiveSense: boolean;
  /** Authority level: frozen legacy marker version 0–3; new markers use their introducing CSV format version (4+). */
  since: number;
  /** Whether an authoritative document version makes a missing marker mean automatic. */
  absentIsAuthoritative?: boolean;
};

export type OverrideRecordKind = 'element' | 'zone' | 'floor' | 'spaceLabel';

export const SLOPED_WIDTH_OVERRIDE_DESCRIPTOR = {
  flag: '_widthUserOverride',
  key: '_width_user_override',
  positiveSense: true,
  since: 1,
} as const satisfies OverrideDescriptor;

/** A height the user typed: on a sloped polygon, and on a roof part's knee wall (`roofPart.ts`, `kneeHeightTyped`). */
export const SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR = {
  flag: '_heightUserOverride',
  key: '_height_user_override',
  positiveSense: true,
  since: 1,
} as const satisfies OverrideDescriptor;

const PV_BASE_HEIGHT_OVERRIDE_DESCRIPTOR = {
  flag: '_baseHeightUserOverride',
  key: '_pv_base_height_user_override',
  positiveSense: true,
  since: 1,
} as const satisfies OverrideDescriptor;

const PV_PITCH_OVERRIDE_DESCRIPTOR = {
  flag: '_pitchUserOverride',
  key: '_pv_pitch_user_override',
  positiveSense: true,
  since: 1,
} as const satisfies OverrideDescriptor;

const PV_ORIENTATION_OVERRIDE_DESCRIPTOR = {
  flag: '_orientationUserOverride',
  key: '_pv_orientation_user_override',
  positiveSense: true,
  since: 1,
} as const satisfies OverrideDescriptor;

export const ELEMENT_NAME_AUTO_SYNC_DESCRIPTOR = {
  flag: '_nameAutoSync',
  key: '_name_auto_sync',
  positiveSense: false,
  since: 1,
  absentIsAuthoritative: false,
} as const satisfies OverrideDescriptor;

export const GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR = {
  flag: '_totalAreaUserOverride',
  key: '_ground_total_area_manual',
  positiveSense: true,
  since: 2,
} as const satisfies OverrideDescriptor;

/** A window's security risk that the assessor picked: in a form, Edit multiple, a batch edit or a dormer's window field. */
export const WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR = {
  flag: '_windowSecurityRiskUserOverride',
  key: '_security_risk_chosen',
  positiveSense: true,
  since: 7,
} as const satisfies OverrideDescriptor;

/**
 * A type the user gave a roof part's member (`typeChangePatch`): the next draw keeps it (`typeIsTheUsers`). A missing
 * marker is never read as automatic here: a file an older writer saved takes its marker on open (`typedPartMembersOnOpen`).
 */
export const PART_MEMBER_TYPE_OVERRIDE_DESCRIPTOR = {
  flag: '_typeUserOverride',
  key: '_type_user_override',
  positiveSense: true,
  since: 6,
  absentIsAuthoritative: false,
} as const satisfies OverrideDescriptor;

/**
 * A roof's wall over a storey wall (a gable, a knee wall) with a construction of its own: the user's, or the address
 * estimate's. Without it the wall holds what its storey wall states (`roofWallConstruction.ts`). A missing marker is
 * never read as automatic here: a wall saved with other values than its storey wall's takes it on open (`roofWallConstructionsOnOpen`).
 */
export const ROOF_WALL_CONSTRUCTION_OVERRIDE_DESCRIPTOR = {
  flag: '_constructionUserOverride',
  key: '_construction_user_override',
  positiveSense: true,
  since: 6,
  absentIsAuthoritative: false,
} as const satisfies OverrideDescriptor;

export const ZONE_FLOOR_AREA_OVERRIDE_DESCRIPTOR = {
  flag: '_floorAreaUserOverride',
  key: '_floor_area_user_override',
  positiveSense: true,
  since: 1,
} as const satisfies OverrideDescriptor;

export const ZONE_HEIGHT_OVERRIDE_DESCRIPTOR = {
  flag: '_heightUserOverride',
  key: '_height_user_override',
  positiveSense: true,
  since: 1,
} as const satisfies OverrideDescriptor;

/** Existing metadata transport; `since: 0` preserves its pre-version authoritative semantics. */
export const FLOOR_HEIGHT_OVERRIDE_DESCRIPTOR = {
  flag: 'heightUserOverride',
  key: 'FloorHeightOverride',
  positiveSense: true,
  since: 0,
} as const satisfies OverrideDescriptor;

/** Existing metadata transport for an explicitly edited floor slab/base elevation. */
export const FLOOR_BASE_HEIGHT_OVERRIDE_DESCRIPTOR = {
  flag: 'baseHeightUserOverride',
  key: 'FloorBaseHeightOverride',
  positiveSense: true,
  since: 0,
} as const satisfies OverrideDescriptor;

export const SPACE_LABEL_NAME_AUTO_SYNC_DESCRIPTOR = {
  flag: '_nameAutoSync',
  key: '_name_auto_sync',
  positiveSense: false,
  since: 1,
  absentIsAuthoritative: false,
} as const satisfies OverrideDescriptor;

/** PV authorship is only decidable once a panel has a host-derived counterpart. */
export const PV_HOST_OVERRIDE_DESCRIPTORS = [
  PV_BASE_HEIGHT_OVERRIDE_DESCRIPTOR,
  PV_PITCH_OVERRIDE_DESCRIPTOR,
  PV_ORIENTATION_OVERRIDE_DESCRIPTOR,
] as const satisfies readonly OverrideDescriptor[];

/** Element markers that can be promoted before host-aware reconstruction runs. */
export const PARSE_PROMOTED_ELEMENT_OVERRIDE_DESCRIPTORS = [
  SLOPED_WIDTH_OVERRIDE_DESCRIPTOR,
  SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR,
  ELEMENT_NAME_AUTO_SYNC_DESCRIPTOR,
  GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR,
  WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR,
  PART_MEMBER_TYPE_OVERRIDE_DESCRIPTOR,
  ROOF_WALL_CONSTRUCTION_OVERRIDE_DESCRIPTOR,
] as const satisfies readonly OverrideDescriptor[];

/**
 * Scoped registry: identical flag/key names on different record kinds do not share meaning or
 * transport. Element and Space Label markers live in `extra_json`; Zone and Floor markers are
 * Metadata rows.
 */
export const OVERRIDE_PROVENANCE_REGISTRY = {
  element: [
    SLOPED_WIDTH_OVERRIDE_DESCRIPTOR,
    SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR,
    PV_BASE_HEIGHT_OVERRIDE_DESCRIPTOR,
    PV_PITCH_OVERRIDE_DESCRIPTOR,
    PV_ORIENTATION_OVERRIDE_DESCRIPTOR,
    ELEMENT_NAME_AUTO_SYNC_DESCRIPTOR,
    GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR,
    WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR,
    PART_MEMBER_TYPE_OVERRIDE_DESCRIPTOR,
    ROOF_WALL_CONSTRUCTION_OVERRIDE_DESCRIPTOR,
  ],
  zone: [
    ZONE_FLOOR_AREA_OVERRIDE_DESCRIPTOR,
    ZONE_HEIGHT_OVERRIDE_DESCRIPTOR,
  ],
  floor: [FLOOR_HEIGHT_OVERRIDE_DESCRIPTOR, FLOOR_BASE_HEIGHT_OVERRIDE_DESCRIPTOR],
  spaceLabel: [SPACE_LABEL_NAME_AUTO_SYNC_DESCRIPTOR],
} as const satisfies Record<OverrideRecordKind, readonly OverrideDescriptor[]>;

export const PROVENANCE_MARKERS_METADATA_KEY = 'ProvenanceMarkers';

/** Frozen capability ceiling for the retired independent ProvenanceMarkers row. */
export const LEGACY_SUPPORTED_PROVENANCE_MARKERS_VERSION = 3;

/**
 * CSV v3 includes every existing override capability. New markers advance the CSV
 * format and their descriptor's `since` together; the legacy counter never grows.
 * Legacy format 1/2 remains governed by its own marker row, not its format number.
 */
export function overrideAuthorityVersion(
  csvFormatVersion: number,
  legacyMarkerVersion: number | undefined,
): number | undefined {
  if (csvFormatVersion >= 3) return csvFormatVersion;
  if (legacyMarkerVersion === undefined) return undefined;
  return Math.min(legacyMarkerVersion, LEGACY_SUPPORTED_PROVENANCE_MARKERS_VERSION);
}

export const EXTRA_JSON_OVERRIDE_MARKER_KEYS = [
  ...new Set([
    ...OVERRIDE_PROVENANCE_REGISTRY.element,
    ...OVERRIDE_PROVENANCE_REGISTRY.spaceLabel,
  ].map((descriptor) => descriptor.key)),
] as readonly string[];

type OverrideFlagRecord = Record<string, unknown>;
type ExtraJsonRecord = { extra_json?: Record<string, unknown> };

export function isOverrideDescriptorAuthoritative(
  descriptor: OverrideDescriptor,
  documentVersion: number | undefined,
): boolean {
  return (documentVersion ?? 0) >= descriptor.since;
}

export function isOverrideActive(
  record: OverrideFlagRecord,
  descriptor: OverrideDescriptor,
): boolean {
  return record[descriptor.flag] === descriptor.positiveSense;
}

/**
 * Copy-on-write projection of typed override flags into `extra_json`. Active overrides write their
 * descriptor's positive-sense value; automatic fields delete stale markers. The original mapping
 * and record references are returned when no marker changes.
 */
export function projectOverrideMarkersForExport<T extends ExtraJsonRecord>(
  recordsById: Readonly<Record<string, T>>,
  descriptors: readonly OverrideDescriptor[],
): Record<string, T> {
  let changed = false;
  const projected: Record<string, T> = { ...recordsById };

  for (const [id, record] of Object.entries(recordsById)) {
    const currentExtraJson = record.extra_json;
    let nextExtraJson = currentExtraJson;
    let recordChanged = false;

    for (const descriptor of descriptors) {
      const hasMarker = !!nextExtraJson
        && Object.prototype.hasOwnProperty.call(nextExtraJson, descriptor.key);
      const active = isOverrideActive(record as OverrideFlagRecord, descriptor);

      if (active) {
        if (!hasMarker || nextExtraJson![descriptor.key] !== descriptor.positiveSense) {
          nextExtraJson = {
            ...nextExtraJson,
            [descriptor.key]: descriptor.positiveSense,
          };
          recordChanged = true;
        }
      } else if (hasMarker) {
        const withoutMarker = { ...nextExtraJson };
        delete withoutMarker[descriptor.key];
        nextExtraJson = Object.keys(withoutMarker).length > 0 ? withoutMarker : undefined;
        recordChanged = true;
      }
    }

    if (recordChanged) {
      projected[id] = {
        ...record,
        extra_json: nextExtraJson,
      };
      changed = true;
    }
  }

  return changed ? projected : recordsById as Record<string, T>;
}

/**
 * Promote persisted markers onto typed in-memory flags. In versioned documents, absence writes the
 * descriptor's automatic value unless that descriptor explicitly degrades to its migration
 * heuristic. In legacy documents, absence leaves the flag untouched so the caller can run that
 * field's existing migration heuristic unchanged. `markers` defaults to the record's `extra_json`
 * but can be supplied from Metadata transports.
 */
export function promoteOverrideMarkersOnImport(
  record: OverrideFlagRecord,
  descriptors: readonly OverrideDescriptor[],
  documentVersion: number | undefined,
  markers: Readonly<Record<string, unknown>> | undefined =
    (record as ExtraJsonRecord).extra_json,
): void {
  for (const descriptor of descriptors) {
    const hasActiveMarker = markers?.[descriptor.key] === descriptor.positiveSense;
    if (hasActiveMarker) {
      record[descriptor.flag] = descriptor.positiveSense;
    } else if (
      descriptor.absentIsAuthoritative !== false
      && isOverrideDescriptorAuthoritative(descriptor, documentVersion)
    ) {
      record[descriptor.flag] = !descriptor.positiveSense;
    }
  }
}

/**
 * The coords the editor gave an element it added for the user (`_default_coords` in extra_json):
 * while the element keeps them, the converter (`at_default_coords`) reads its length and position
 * as not drawn. A move or resize changes the coords, and the drawing then states them.
 */
export const DEFAULT_COORDS_KEY = '_default_coords';
export const defaultCoordsMarker = (coordinates: ReadonlyArray<{ x: number; y: number; z?: number }>) => ({
  [DEFAULT_COORDS_KEY]: coordinates.map(({ x, y, z }) => [x, y, z ?? 0].map((v) => Number(v.toFixed(3)))),
});

/** Whether the element still has the coords the editor gave it (the converter's `at_default_coords`): not yet placed by the user. */
export const atEditorDefaultCoords = (element: { coordinates?: ReadonlyArray<{ x: number; y: number; z?: number }>; extra_json?: unknown }): boolean => {
  const extra = element.extra_json;
  const marker = extra && typeof extra === 'object' && !Array.isArray(extra) ? (extra as Record<string, unknown>)[DEFAULT_COORDS_KEY] : undefined;
  if (!Array.isArray(marker)) return false;
  const coordinates = element.coordinates ?? [];
  // The converter's tolerance (`at_default_coords`): the CSV writes coordinates to 3 decimals.
  return coordinates.length === marker.length && coordinates.every(({ x, y, z }, i) => {
    const stated = marker[i] as unknown;
    return Array.isArray(stated) && stated.length === 3 && [x, y, z ?? 0].every((v, k) => Math.abs(v - Number(stated[k])) < 0.0015);
  });
};
