// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { BuildingElementOpaque, Element } from '../geometry/types';
import { pitchFacing } from '../geometry/constants';

/** The roles of a roof part's planes: its walls (gable, knee, cheek) and glazing are not planes of the roof. */
const ROOF_PART_PLANE_KINDS = ['slope', 'over', 'void', 'loft'];

/**
 * The one rule for which elements are roof planes: a roof part's plane by its role, whatever type the user
 * gave it (a slope made a window is still the roof); any other element by its type, opaque. Every rule that
 * looks for roof planes reads this, through `isRoofLikeOpaqueElement` or itself.
 * A plane it finds keeps the geometry fields of an opaque roof whatever its type, so a rule reads it as one.
 */
export function isRoofPlane(element: Element): boolean {
  const tag = roofPartTag(element);
  return tag ? ROOF_PART_PLANE_KINDS.includes(tag.role.split(':')[0]!) : element.type === 'BuildingElementOpaque';
}

/**
 * Of the planes over one point of the plan, those on the outside. A room in the roof runs on under the loft of the part of
 * the house beside it (`roofPieces`): where a loft of its roof part is over a slope, the slope is inside. `tagOf`: a plane's
 * roof part and its role there.
 */
export function outsidePlanes<T>(planes: T[], tagOf: (plane: T) => { bundle_id?: string; role?: string } | undefined | null): T[] {
  const kindOf = (role?: string) => role?.split(':')[0];
  const lofts = new Set(planes.flatMap((plane) => (kindOf(tagOf(plane)?.role) === 'loft' ? [tagOf(plane)!.bundle_id] : [])));
  return planes.filter((plane) => !lofts.has(tagOf(plane)?.bundle_id) || !['slope', 'over'].includes(kindOf(tagOf(plane)!.role)!));
}

type RoofPartTag = { bundle_id: string; role: string; parameters?: { use?: string; part?: unknown } };
const roofPartTag = (element: Element): RoofPartTag | undefined => {
  const tag = element.extra_json?.hemie_bundle as { kind?: unknown; role?: unknown } | undefined;
  return tag?.kind === 'roof' && typeof tag.role === 'string' ? tag as RoofPartTag : undefined;
};

/**
 * Whether a roof part's piece of `kind` is over heated space, as the draw sets it: a part's roof (a bay, an
 * extension) as the part is, a vaulted roof, and the slopes of a room in the roof; never its piece over the loft.
 * `use` is the roof's as drawn (a room that does not fit draws none).
 */
export const roofPieceHeated = (kind: string, p: { use?: string; part?: unknown }): boolean =>
  kind !== 'loft' && (!!p.part || p.use === 'vaulted' || (p.use === 'room' && kind === 'slope'));

/**
 * The one reader of whether a roof plane is over a cold loft: an opaque plane states it
 * (`is_unheated_pitched_roof`); a part's plane of another type (a slope made a window, whose row saves
 * no such flag) is as its roof draws it (`roofPieceHeated`).
 */
export function isColdRoofPlane(element: Element, elements: readonly Element[]): boolean {
  if (element.type === 'BuildingElementOpaque') return !!element.is_unheated_pitched_roof;
  const tag = roofPartTag(element);
  if (!tag) return false;
  const p = elements.map(roofPartTag).find((t) => t?.bundle_id === tag.bundle_id && t.parameters)?.parameters ?? {};
  return ((element as { pitch?: number }).pitch ?? 0) > 0 && !roofPieceHeated(tag.role.split(':')[0]!, p);
}

/**
 * The one rule for which elements are roofs, flat or pitched, never by name: a roof part's plane, a plane over a cold loft,
 * or any other opaque that faces up, as the converter reads it (`hemie_fabric_row.rs`). A ceiling under a heated or an
 * unheated space is another type. A door is not a roof, and a leaning wall, drawn as a line, is a wall.
 */
export function isRoofLikeOpaqueElement(element: Element): boolean {
  if (!isRoofPlane(element)) return false;
  const { pitch, is_unheated_pitched_roof: cold, is_external_door: door } = element as BuildingElementOpaque;
  if (roofPartTag(element) || cold) return true;
  return !door && typeof pitch === 'number' && pitchFacing(pitch) === 'up' && (pitch === 0 || element.coordinates?.length !== 2);
}

/** A pitched roof: its edges are eaves, gables and ridges. */
export const isSlopedPitchedRoofElementForEavesGable = (o: BuildingElementOpaque): boolean =>
  !o.isPlaceholder && o.pitch !== undefined && o.pitch > 0 && pitchFacing(o.pitch) === 'up' && isRoofLikeOpaqueElement(o);
