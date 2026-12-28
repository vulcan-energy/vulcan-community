// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { BuildingElementOpaque, Element } from '../geometry/types';
import { HOST_WALL_TOLERANCE_M, isOnHostWall } from '../geometry/validation/validateElement';
import { isVerticalPitch } from '../geometry/constants';
import { getHemieBundle, getHemieBundleMembers, getHostSplit, isHemieBundleAnchor } from './hemieBundles';
import { hemieConstructionType, hemieConstructionTypeLabel } from './hemieFabric';
import { openNoticeLine } from './openNoticeLine';
import { DOOR_HOST_TYPES } from './snapUtils';

/** The least of an opening an open keeps on a wall piece: with less, it goes to the piece it overlaps most. */
const MIN_KEPT_M = 0.1;

const round3 = (value: number) => Math.round(value * 1000) / 1000;
const metres = (value: number) => `${value.toFixed(2)} m`;
type P = { x: number; y: number; z: number };

const isLineOpening = (element: Element) => (element.type === 'BuildingElementTransparent'
  || (element.type === 'BuildingElementOpaque' && (element as BuildingElementOpaque).is_external_door === true))
  && element.coordinates?.length === 2;
const isLineWall = (element: Element) => element.type === 'BuildingElementOpaque'
  && (element as BuildingElementOpaque).is_external_door !== true && element.coordinates?.length === 2;

/** Where the opening's ends fall along the wall (m from its first point), and how far the opening lies off its line. */
function alongWall(opening: P[], wall: P[]) {
  const [a, b] = wall as [P, P];
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const t = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  const along = opening.map((p) => (p.x - a.x) * t.x + (p.y - a.y) * t.y);
  const across = Math.max(...opening.map((p) => Math.abs(-(p.x - a.x) * t.y + (p.y - a.y) * t.x)));
  return { a, t, length, along, across };
}

/**
 * Opening a model: a window or door that an earlier build left reaching into the span a bay or
 * conservatory took out of its wall goes back onto its wall piece. Placing the part refused an opening
 * only when its middle was in the span, so one that reached in from beside it moved to the piece beside
 * the span, with an end off it. The opening is cut back to the piece's end at the span, where it lies;
 * its area is width x height again, and its other values stay. When less than 0.1 m of it is left
 * there, it goes to the other piece of the same wall that holds most of it, cut back to that piece. One
 * open-notice line per value changed. An opening past a wall's other end stays as saved: a wall made
 * shorter now leaves the same state, which is the user's, and the run stops on it with its fix.
 */
export function openingsOnHostWallOnOpen(elements: readonly Element[]): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  for (const opening of elements.filter(isLineOpening)) {
    const hosts = elements.filter((e) => e.name === opening.parent_element && e.zoneId === opening.zoneId && e.id !== opening.id);
    const host = hosts.length === 1 ? hosts[0]! : undefined;
    const split = getHostSplit(host);
    if (!host || !split || split.piece === 'strip' || !isLineWall(host) || isOnHostWall(opening.coordinates, host.coordinates)) continue;
    const onHost = alongWall(opening.coordinates as P[], host.coordinates as P[]);
    if (onHost.length === 0 || onHost.across > HOST_WALL_TOLERANCE_M) continue;
    // The span is after a start piece and before an end piece: only an end there is moved.
    const intoSpan = split.piece === 'start'
      ? Math.max(...onHost.along) > onHost.length + HOST_WALL_TOLERANCE_M
      : Math.min(...onHost.along) < -HOST_WALL_TOLERANCE_M;
    if (!intoSpan) continue;
    const cut = (wall: Element, piece: 'start' | 'end' | null) => {
      const { a, t, length, along } = alongWall(opening.coordinates as P[], wall.coordinates as P[]);
      const lo = piece === 'start' ? Math.min(...along) : Math.max(0, Math.min(...along));
      const hi = piece === 'end' ? Math.max(...along) : Math.min(length, Math.max(...along));
      return { wall, a, t, lo, hi, overlap: hi - lo };
    };
    const onPiece = cut(host, split.piece);
    // The other pieces of the same wall: a part's own wall, or the strip over a low bay, takes no opening.
    const others = elements.filter((e) => e !== host && isLineWall(e) && e.zoneId === host.zoneId
      && getHostSplit(e)?.bundle_id === split.bundle_id && getHostSplit(e)?.piece !== 'strip' && !getHemieBundle(e)).map((e) => cut(e, null));
    const target = onPiece.overlap >= MIN_KEPT_M ? onPiece : others.reduce((best, k) => (k.overlap > best.overlap ? k : best), onPiece);
    if (target.overlap < MIN_KEPT_M) continue;
    // The ends keep the order they were drawn in, so the opening faces as before.
    const forward = (opening.coordinates[1]!.x - opening.coordinates[0]!.x) * target.t.x + (opening.coordinates[1]!.y - opening.coordinates[0]!.y) * target.t.y >= 0;
    const at = (d: number, p: P) => ({ ...p, x: round3(target.a.x + target.t.x * d), y: round3(target.a.y + target.t.y * d) });
    const [p0, p1] = opening.coordinates as [P, P];
    const coordinates = forward ? [at(target.lo, p0), at(target.hi, p1)] : [at(target.hi, p0), at(target.lo, p1)];
    const width = round3(target.overlap);
    const height = (opening as { height?: unknown }).height;
    const was = (opening as { width?: unknown }).width;
    changed[opening.id] = {
      ...opening,
      coordinates,
      width,
      ...(typeof height === 'number' ? { area: round3(width * height) } : {}),
      ...(target.wall !== host ? { parent_element: target.wall.name } : {}),
    } as Element;
    const anchor = getHemieBundleMembers(elements, split.bundle_id).map(getHemieBundle).find(isHemieBundleAnchor);
    const part = anchor ? `${anchor.kind} '${anchor.bundle_name ?? anchor.kind}'` : 'a bay or conservatory';
    const why = `an earlier version let it reach into ${part} beside wall '${host.name}'`;
    if (target.wall !== host) lines.push(openNoticeLine({ what: `${opening.name} wall`, before: `'${host.name}'`, after: `'${target.wall.name}'`, why }));
    lines.push(openNoticeLine({ what: `${opening.name} width`, before: typeof was === 'number' ? metres(was) : undefined, after: metres(width), why }));
  }
  return { lines, changed };
}

/**
 * Opening a model: a door in a wall that an earlier editor let the user set to Door: No was saved as
 * a line in its wall, which no target takes (the converter's E_WALL_IN_WALL, `hemie.rs` `wall_in_wall`).
 * Door: No meant a door that is not external, so the line is a door again, and its wall gives its
 * kind, as the editor's door in a wall does now (`canChooseDoor`): Door is Yes. The test is the
 * converter's: a vertical opaque line, not a door and not a part's, whose parent is a wall line of
 * its zone. One open-notice line per door.
 */
export function doorsSetToNoOnOpen(elements: readonly Element[]): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  // The converter's `wall_kind`: a wall line, not a door and not a dormer's.
  const wallLine = (e: Element) => DOOR_HOST_TYPES.has(e.type) && e.coordinates?.length === 2
    && !e.extra_json?.dormer_bundle && (e as BuildingElementOpaque).is_external_door !== true;
  for (const line of elements) {
    if (line.type !== 'BuildingElementOpaque' || !line.parent_element || !wallLine(line) || getHemieBundle(line)) continue;
    if (typeof line.pitch === 'number' && Number.isFinite(line.pitch) && !isVerticalPitch(line.pitch)) continue;
    const host = elements.find((e) => e.name === line.parent_element && e.zoneId === line.zoneId && e.id !== line.id);
    if (!host || !wallLine(host)) continue;
    const door = { ...line, is_external_door: true } as Element;
    changed[line.id] = door;
    const kind = hemieConstructionTypeLabel(hemieConstructionType(door, elements.map((e) => (e.id === line.id ? door : e)))!).toLowerCase();
    // "D2 is now a party or sheltered door, because it is in wall 'Party', and a door gets its kind from its wall".
    lines.push(openNoticeLine({ what: line.name, after: `${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}`, why: `it is in wall '${host.name}', and a door gets its kind from its wall` }));
  }
  return { lines, changed };
}

/**
 * Opening a model: an earlier editor saved a Trickle vent Yes/No on a window (`has_trickle_vent`), which
 * no engine reads: HEM takes a vent drawn in the window, with its area, and the converter derives the
 * window's trickle vent from it. The mark is cleared. The windows with no vent in them get one open-notice
 * line, so the assessor adds the vents; one with a vent changes nothing the run takes, so it goes with none.
 */
export function trickleVentFlagsOnOpen(elements: readonly Element[]): { lines: string[]; changed: Record<string, Element> } {
  const changed: Record<string, Element> = {};
  const unvented: string[] = [];
  for (const window of elements) {
    if (window.type !== 'BuildingElementTransparent' || window.extra_json?.has_trickle_vent === undefined) continue;
    const { has_trickle_vent: marked, ...rest } = window.extra_json;
    changed[window.id] = { ...window, extra_json: rest } as Element;
    if (marked === true && !elements.some((e) => e.type === 'Vents' && e.parent_element === window.name)) unvented.push(window.name);
  }
  if (!unvented.length) return { lines: [], changed };
  const names = unvented.length < 2 ? unvented[0]! : `${unvented.slice(0, -1).join(', ')} and ${unvented[unvented.length - 1]}`;
  const line = unvented.length < 2
    ? `${names} was marked as having a trickle vent. Add a trickle vent to ${names}, with its area.`
    : `${names} were marked as having a trickle vent. Add a trickle vent to each, with its area.`;
  return { lines: [line], changed };
}
