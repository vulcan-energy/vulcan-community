// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Junction rules for bays and conservatories (members tagged `extra_json.hemie_bundle`). They run on
 * the raw proposals before the global dedupe. A bay, and a conservatory open to the dwelling
 * (non-separated), is part of the dwelling:
 *
 * - **The host wall's opening is inside.** Its floor junction (E5) and roof edge over the opening
 *   span are dropped; the part's own walls carry E5 and the roof edges round its perimeter.
 * - **E17 where the part's walls meet the host wall**, over their shared height (ψ 0 in Table 3.7,
 *   listed so the schedule is complete and a project ψ applies).
 * - **A part roof against the host wall** is a roof against a higher wall: E24 when insulated at
 *   ceiling level (or flat), R8 at rafter level. It replaces the eaves, verge or ridge there.
 * - **A curved (bow) front is one wall.** Walls tagged `hemie_bundle.curved` are facets of one
 *   curve: no corner junction between two of them, so the total does not depend on how many
 *   facets draw the curve. (Our assumption: no published rule covers curved walls.)
 *
 * Conservatory glazing (our assumption; SAP and RdSAP give no conservatory junctions). The glazing
 * counts as windows for area and U; junctions follow the opaque frame:
 * - the dwarf-wall top is a sill (E3) along the whole wall;
 * - a jamb (E4) only where glazing stops against the host wall; the corner posts are E16;
 * - no lintel (E1/E2): the glazing head is the eaves, whose eaves junction covers that line;
 * - roof-glazing edges on the roof's own eaves, verge or ridge add nothing; only edges inside
 *   the roof plane take R1–R3.
 *
 * A separated or unheated conservatory is outside the dwelling: its members take no junctions and
 * the host wall keeps its own.
 */
import type { StackFloor } from '../../lib/elementCanvasFloor';
import type { Floor } from '../../geometry/types';
import { elementBaseElevationMForTb } from '../../lib/geometry3dMapper';
import { getHemieBundle, type HemieBundleTag } from '../../lib/hemieBundles';
import { isColdRoofPlane } from '../../lib/roofElement';
import { lineFaceEdgesAtPoint } from '../../lib/profileLineFace';
import { psiTable37ForCode } from '../../lib/simplifiedFabricMap';
import { withEffectiveStoreyHeights } from '../../lib/zoneDerivation';
import { roundToTwoDecimals, isVerticalPitch } from '../constants';
import type { BuildingElementOpaque, Element } from '../types';
import type { FacadeOpeningTbProposal } from './proposeFacadeOpenings';
import { knownHostElementIdsForAutoTbProposal } from './resolveTbHostFloorId';

type P = FacadeOpeningTbProposal;
type XY = { x: number; y: number };
type XYZ = XY & { z: number };

export const ON_LINE_M = 0.05;
/** Main's conservatory glazing stops 0.1 m short of each wall end. */
const JAMB_AT_HOST_M = 0.15;
const MIN_LEN_M = 0.05;

const ROOF_EDGE_ROLES = new Set(['sloped_roof_eaves', 'sloped_roof_gable', 'sloped_roof_ridge', 'flat_roof_edge']);
const HOST_SPAN_ROLES = new Set(['wall_ground_continuous', 'wall_ground_foot', ...ROOF_EDGE_ROLES]);
const ROOF_GLAZING_ROLES = new Set([
  'roof_window_head', 'roof_window_sill', 'rooflight_kerb', 'roof_window_jamb_first', 'roof_window_jamb_second',
]);

interface Bundle {
  tag: HemieBundleTag;
  host: BuildingElementOpaque;
  memberIds: Set<string>;
  /** Run along the host wall the part opens onto (m from the host's first point). */
  span: [number, number] | null;
}

function lineFrame(a: XY, b: XY) {
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
  return {
    L,
    t: (p: XY) => (p.x - a.x) * u.x + (p.y - a.y) * u.y,
    perp: (p: XY) => Math.abs(-(p.x - a.x) * u.y + (p.y - a.y) * u.x),
    at: (t: number): XY => ({ x: a.x + u.x * t, y: a.y + u.y * t }),
  };
}

function isWallLine(el: Element): boolean {
  return el.type === 'BuildingElementOpaque' && el.coordinates?.length === 2 && (el.pitch === undefined || isVerticalPitch(el.pitch));
}

function collectBundles(elements: Element[]): Bundle[] {
  const byBundle = new Map<string, Element[]>();
  // The part's own tag (a roof part over it carries the roof's).
  const tags = new Map<string, HemieBundleTag>();
  for (const el of elements) {
    const tag = getHemieBundle(el);
    // A roof part over a part is that part's roof; a roof over a storey is the dwelling's.
    const id = tag?.kind === 'roof' ? tag.part : tag?.bundle_id;
    if (!id) continue;
    byBundle.set(id, [...(byBundle.get(id) ?? []), el]);
    if (tag!.kind !== 'roof') tags.set(id, tag!);
  }
  const out: Bundle[] = [];
  const hostCandidates = elements.filter((e) => isWallLine(e) && !getHemieBundle(e));
  for (const [id, members] of byBundle) {
    const tag = tags.get(id);
    if (!tag) continue;
    // By name; once the host is split at the opening, a remaining piece on the same line serves.
    const memberIds = new Set(members.map((m) => m.id));
    const ends: XY[] = [];
    for (const w of members) if (isWallLine(w)) ends.push(...w.coordinates);
    const onWall = (e: Element) => ends.some((p) => {
      const line = lineFrame(e.coordinates[0]!, e.coordinates[1]!);
      const t = line.t(p);
      return line.perp(p) <= ON_LINE_M && t >= -ON_LINE_M && t <= line.L + ON_LINE_M;
    });
    let host: Element | undefined;
    let pieceOnLine: Element | undefined;
    for (const e of hostCandidates) {
      if (e.name === tag.host_wall) host = e;
      else if (!pieceOnLine && !memberIds.has(e.id) && onWall(e)) pieceOnLine = e;
    }
    host ??= pieceOnLine;
    if (!host) continue;
    const f = lineFrame(host.coordinates[0]!, host.coordinates[1]!);
    const ts: number[] = [];
    for (const p of ends) if (f.perp(p) <= ON_LINE_M) ts.push(f.t(p));
    out.push({
      tag,
      host: host as BuildingElementOpaque,
      memberIds,
      span: ts.length >= 2 ? [Math.min(...ts), Math.max(...ts)] : null,
    });
  }
  return out;
}

/** Element ids a row belongs to: its known hosts, a continuous run's wall and its named parent. */
function ownerIds(p: P, byId: Record<string, Element>, elements: Element[]): Set<string> {
  const ids = knownHostElementIdsForAutoTbProposal(p, byId);
  const m = /^(?:wgcont|wicont):([^:]+)/.exec(p.openingId);
  if (m && byId[m[1]!]) ids.add(m[1]!);
  const parent = p.parentElementForTb?.trim();
  if (parent && ids.size === 0) {
    const named = elements.find((e) => e.name === parent && (!p.zoneId || e.zoneId === p.zoneId));
    if (named) ids.add(named.id);
  }
  return ids;
}

function isConservatoryGlazingWindow(el: Element | undefined, bundle: Bundle): boolean {
  return !!el && el.type === 'BuildingElementTransparent' && bundle.memberIds.has(el.id) &&
    (el.pitch === undefined || isVerticalPitch(el.pitch));
}

function isRoofGlazing(el: Element | undefined, bundle: Bundle): boolean {
  return !!el && el.type === 'BuildingElementTransparent' && bundle.memberIds.has(el.id) &&
    typeof el.pitch === 'number' && !isVerticalPitch(el.pitch);
}

function pointOnPolygonEdge(p: XY, poly: ReadonlyArray<XY>): boolean {
  return poly.some((a, i) => {
    const b = poly[(i + 1) % poly.length]!;
    const f = lineFrame(a, b);
    const t = f.t(p);
    return f.L > 1e-9 && t >= -ON_LINE_M && t <= f.L + ON_LINE_M && f.perp(p) <= ON_LINE_M;
  });
}

/** True when both plan ends of a row lie on one edge of the polygon (a line on its boundary). */
function rowOnPolygonBoundary(p: P, poly: ReadonlyArray<XY>): boolean {
  const [a, b] = p.coordinates;
  return poly.some((q0, i) => {
    const q1 = poly[(i + 1) % poly.length]!;
    return pointOnPolygonEdge(a!, [q0, q1]) && pointOnPolygonEdge(b!, [q0, q1]);
  });
}

function withCode(p: P, junctionCode: string, edgeRole: P['edgeRole'], reason: string): P {
  return { ...p, junctionCode, edgeRole, linearThermalTransmittance: psiTable37ForCode(junctionCode), reason };
}

/** The parts of a row on the host line outside the span, or the row unchanged when it is off the line. */
function cutHostSpan(p: P, bundle: Bundle): P[] {
  const [a, b] = p.coordinates as [XYZ, XYZ];
  const host = bundle.host;
  const f = lineFrame(host.coordinates[0]!, host.coordinates[1]!);
  if (!bundle.span || f.perp(a) > ON_LINE_M || f.perp(b) > ON_LINE_M) return [p];
  const ta = f.t(a);
  const tb = f.t(b);
  const [s0, s1] = bundle.span;
  const lo = Math.min(ta, tb);
  const hi = Math.max(ta, tb);
  if (s1 <= lo + MIN_LEN_M || s0 >= hi - MIN_LEN_M) return [p];
  const at = (t: number): XYZ => ({ ...f.at(t), z: a.z + ((b.z - a.z) * (t - ta)) / (tb - ta || 1) });
  const pieces: Array<[number, number]> = [[lo, Math.max(lo, s0)], [Math.min(hi, s1), hi]];
  return pieces.flatMap(([t0, t1], k): P[] => {
      if (t1 - t0 < MIN_LEN_M) return [];
      const [c0, c1] = ta <= tb ? [at(t0), at(t1)] : [at(t1), at(t0)];
      return [{
        ...p,
        proposalId: `${p.proposalId}:open${k}`,
        suggestedLengthM: roundToTwoDecimals(Math.hypot(c1.x - c0.x, c1.y - c0.y, c1.z - c0.z)),
        reason: `${p.reason}; less the span open to "${bundle.tag.bundle_id}"`,
        coordinates: [
          { x: roundToTwoDecimals(c0.x), y: roundToTwoDecimals(c0.y), z: roundToTwoDecimals(c0.z) },
          { x: roundToTwoDecimals(c1.x), y: roundToTwoDecimals(c1.y), z: roundToTwoDecimals(c1.z) },
        ],
      }];
    });
}

function hostJunctionE17(bundle: Bundle, elements: Element[], floors: StackFloor[]): P[] {
  const host = bundle.host;
  const f = lineFrame(host.coordinates[0]!, host.coordinates[1]!);
  const hostBase = elementBaseElevationMForTb(host, floors);
  const out: P[] = [];
  for (const w of elements) {
    if (!bundle.memberIds.has(w.id) || !isWallLine(w)) continue;
    for (const end of w.coordinates) {
      if (f.perp(end) > ON_LINE_M) continue;
      const base = elementBaseElevationMForTb(w, floors);
      const z0 = Math.max(base + lineFaceEdgesAtPoint(w as never, end).bottom, hostBase);
      const z1 = Math.min(base + lineFaceEdgesAtPoint(w as never, end).top, hostBase + lineFaceEdgesAtPoint(host, end).top);
      if (z1 - z0 < MIN_LEN_M) continue;
      const x = roundToTwoDecimals(end.x);
      const y = roundToTwoDecimals(end.y);
      out.push({
        proposalId: `corner:${w.zoneId ?? 'nz'}:${x},${y}:E17:host`,
        openingId: `corner:${x},${y}`,
        openingName: 'External corner (re-entrant)',
        zoneId: w.zoneId,
        edgeRole: 'external_corner_reentrant',
        junctionCode: 'E17',
        suggestedLengthM: roundToTwoDecimals(z1 - z0),
        linearThermalTransmittance: psiTable37ForCode('E17'),
        reason: `Re-entrant corner where "${w.name}" meets the host wall "${host.name}"`,
        coordinates: [{ x, y, z: roundToTwoDecimals(z0) }, { x, y, z: roundToTwoDecimals(z1) }],
        parentElementForTb: w.name,
        cornerHostWallIds: [host.id, w.id],
      });
    }
  }
  return out;
}

export function applyBundleJunctionRules(raw: P[], elements: Element[], floors: Floor[] | undefined): P[] {
  const bundles = collectBundles(elements);
  if (bundles.length === 0) return raw;
  const effectiveFloors = withEffectiveStoreyHeights(floors, elements) ?? [];
  const byId: Record<string, Element> = {};
  const byName = new Map<string, Element>();
  for (const e of elements) {
    byId[e.id] = e;
    if (e.name && !byName.has(e.name)) byName.set(e.name, e);
  }
  const curved = (id: string) => !!(byId[id]?.extra_json?.hemie_bundle as { curved?: boolean } | undefined)?.curved;

  let rows = raw;
  const added: P[] = [];
  for (const bundle of bundles) {
    const outside = bundle.tag.kind === 'conservatory' && bundle.tag.conservatory_type !== 'non-separated';
    const owned = (p: P) => {
      const ids = ownerIds(p, byId, elements);
      return ids.size > 0 && [...ids].every((id) => bundle.memberIds.has(id));
    };
    if (outside) {
      rows = rows.filter((p) => !owned(p));
      continue;
    }
    const hostTop = elementBaseElevationMForTb(bundle.host, effectiveFloors) + bundle.host.height;
    const hostBase = elementBaseElevationMForTb(bundle.host, effectiveFloors);
    const f = lineFrame(bundle.host.coordinates[0]!, bundle.host.coordinates[1]!);
    const onHostLine = (p: P) => p.coordinates.every((c) => f.perp(c) <= ON_LINE_M);
    // The part reaches the host's head only when its walls are at least as tall as the host (a
    // bay on a wall drawn over two storeys stops at the first).
    let partTop = -Infinity;
    for (const id of bundle.memberIds) {
      const w = byId[id];
      if (w && isWallLine(w)) partTop = Math.max(partTop, elementBaseElevationMForTb(w, effectiveFloors) + (w as BuildingElementOpaque).height);
    }
    const partReachesHostHead = partTop >= hostTop - 0.1;

    rows = rows.flatMap((p): P[] => {
      const opening = byId[p.openingId];
      // The host wall's run open to the part: no floor junction under it, no roof edge over it.
      if (HOST_SPAN_ROLES.has(p.edgeRole) && p.junctionCode !== 'E24' && !owned(p)) {
        const z = p.coordinates[0]!.z;
        const atFoot = !ROOF_EDGE_ROLES.has(p.edgeRole) && z <= hostBase + 0.1;
        // Only the roof edge at the host's own head: a higher storey's eaves on the same plan line stays.
        const atHead = ROOF_EDGE_ROLES.has(p.edgeRole) && partReachesHostHead && Math.abs(z - hostTop) <= 0.1;
        return atFoot || atHead ? cutHostSpan(p, bundle) : [p];
      }
      // A curved front: facets of one wall have no corner between them.
      if ((p.edgeRole === 'external_corner_convex' || p.edgeRole === 'external_corner_reentrant') &&
        p.cornerHostWallIds?.every((id) => bundle.memberIds.has(id) && curved(id))) {
        return [];
      }
      // The part's roof against the host wall.
      // (A row already E24 is a roof against the storey above the host: it stays.)
      if (ROOF_EDGE_ROLES.has(p.edgeRole) && p.junctionCode !== 'E24' && bundle.memberIds.has(p.openingId) && onHostLine(p)) {
        // Level with the host's own roof edge, the part's roof carries straight on: no junction.
        if (p.coordinates.every((c) => Math.abs(c.z - hostTop) <= 0.1)) return [];
        const flat = (opening as { pitch?: number } | undefined)?.pitch === 0;
        const cold = flat || (!!opening && isColdRoofPlane(opening, elements));
        const code = cold ? 'E24' : 'R8';
        return [{
          ...withCode(p, code, flat ? 'flat_roof_edge' : 'sloped_roof_to_adjacent_wall_r8_r9',
            `${code}: the roof of "${bundle.tag.bundle_id}" runs into the host wall "${bundle.host.name}"`),
          openingId: bundle.host.id,
          roofAdjacentPairIds: [p.openingId, bundle.host.id],
        }];
      }
      if (bundle.tag.kind !== 'conservatory') return [p];
      if (isConservatoryGlazingWindow(opening, bundle)) {
        if (p.edgeRole === 'lintel') return [];
        if (p.edgeRole === 'jamb_first' || p.edgeRole === 'jamb_second') {
          return p.coordinates.every((c) => f.perp(c) <= JAMB_AT_HOST_M) ? [p] : [];
        }
        if (p.edgeRole === 'sill') {
          const wall = byName.get(opening!.parent_element ?? '');
          if (wall && !bundle.memberIds.has(wall.id)) return [p];
          if (!wall) return [p];
          const [w0, w1] = wall.coordinates;
          const z = p.coordinates[0]!.z;
          return [{
            ...p,
            suggestedLengthM: roundToTwoDecimals(Math.hypot(w1!.x - w0!.x, w1!.y - w0!.y)),
            reason: `E3 along the dwarf-wall top of "${wall.name}"`,
            coordinates: [{ x: w0!.x, y: w0!.y, z }, { x: w1!.x, y: w1!.y, z }],
          }];
        }
        return [p];
      }
      if (isRoofGlazing(opening, bundle) && ROOF_GLAZING_ROLES.has(p.edgeRole)) {
        const roof = byName.get(opening!.parent_element ?? '');
        if (!roof || roof.coordinates.length < 3) return [p];
        if (p.edgeRole === 'roof_window_head' && opening!.coordinates.length === 2) {
          // The 2-point form draws its head above the sill; it reaches the roof's top edge only
          // when the glazing runs the whole slope.
          return (opening as { height?: number }).height! >= (roof as { height?: number }).height! - 0.02 ? [] : [p];
        }
        return rowOnPolygonBoundary(p, roof.coordinates) ? [] : [p];
      }
      return [p];
    });
    added.push(...hostJunctionE17(bundle, elements, effectiveFloors));
  }
  return [...rows, ...added];
}
