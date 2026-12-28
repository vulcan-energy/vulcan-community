// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Junction rules that need more than one roof plane or a roof and a wall together. They run on
 * the raw proposals before the global dedupe:
 *
 * - **A cold plane's low edge on another plane is not an eaves.** The plane over a room-in-roof's
 *   flat ceiling and a mansard's upper slope start on another plane's edge; that line is the flat
 *   ceiling (R6) or a break inside the cold roof, not an eaves.
 * - **R6 flat ceiling.** A heated slope's top edge on a cold plane is where the slope meets the
 *   flat ceiling, not a vaulted ridge (R4).
 * - **Hips and valleys between heated planes are R10** ("all other roof junctions"). Table 3.7 has
 *   no hip row; a project ψ overlay can set a modelled value.
 * - **A bay roof that runs on into a warm house roof** (a bay as tall as its wall, `roofPart.ts`)
 *   meets each house slope along a valley: R10 on each edge the roof owner tags as a valley
 *   (`hemie_bundle.valleys`), in place of the eaves, verge or ridge the bay's slope would show
 *   there. Over a cold loft the run-on is loft (`run_on` 'loft'): it has no junctions of its own.
 *   The heated slopes stop at the wall line on the bay roof's wall to the loft, a wall to an
 *   unheated space as a set-in knee wall is, and take the knee wall's rows (below): R8 at its head,
 *   E6 at its foot where the cold house slope meets it.
 * - **A knee wall to the eaves void.** The heated slope's line over it is R8 (roof to wall,
 *   rafter), not an eaves; the cold void plane meeting it is the knee wall's foot on the room's
 *   floor (E6).
 * - **A cold loft's ceiling at an external wall that stops at the roof** is the gable detail (E12):
 *   the wall carries on above the ceiling insulation (the high wall of a mono-pitch). A heated
 *   roof's raked edge over such a wall is a verge (E13).
 * - **Two flat roofs at one level meeting along an edge** are one deck: no roof edge there.
 * - **The part of a roof edge that a party wall goes up to is P4 or P5** (BR 497 §4.1.3, §4.1.6), and the other roof rows
 *   give way there. The rest of the edge is as it is with no party wall.
 * - **A roof against a higher wall** (the wall carries on above the roof edge, the roof on the
 *   wall's outer side) is E24 when the roof is insulated at ceiling level or flat, and R8 when it
 *   is insulated at rafter level. That row replaces the roof's own eaves, verge or ridge there.
 */
import { isColdRoofPlane, isRoofPlane } from '../../lib/roofElement';
import type { StackFloor } from '../../lib/elementCanvasFloor';
import type { Floor } from '../../geometry/types';
import { elementBaseElevationMForTb } from '../../lib/geometry3dMapper';
import { lineFaceEdgesAtPoint } from '../../lib/profileLineFace';
import { flatRoofDeckElevationMForTb, isFlatRoofDeckLineForTb, partRoofRunOn, partRoofValleyHouses } from '../../lib/roofCutouts';
import { roofTopElevationAtPlanM } from '../../lib/roofTopElevationAtPlanM';
import { psiTable37ForCode } from '../../lib/simplifiedFabricMap';
import { computeThermalBridgeLinearRunLengthM } from '../../lib/thermalBridgeLinearGeometry';
import { withEffectiveStoreyHeights } from '../../lib/zoneDerivation';
import { roundToTwoDecimals } from '../constants';
import type { BuildingElementOpaque, Element } from '../types';
import { isExternalLineWall } from './proposeExternalCorners';
import {
  ADJACENT_WALL_COINCIDENT_PERP_TOL_M,
  isAdjacentVerticalEnvelopeLine,
  planOverlapAdjacentOnWall,
  polygonOnWallOuterSide,
  zonesCompatible,
} from './proposeAdjacentWallJunction';
import type { FacadeOpeningTbProposal } from './proposeFacadeOpenings';
import { wallPartsOfRoofEdge } from './partyWallRoofOverlap';
import { isSlopedPitchedRoofElementForEavesGable } from './proposeSlopedRoofEavesGable';

type P = FacadeOpeningTbProposal;
type XY = { x: number; y: number };
type XYZ = XY & { z: number };

const MIN_LEN_M = 0.05;
/** A wall that rises this far above a roof edge is a higher wall the roof runs into. */
const WALL_ABOVE_ROOF_M = 0.1;
/** Share of a row's plan length that must lie on the other line for the two to be one line. */
const SAME_LINE_FRAC = 0.5;

const ROOF_EDGE_ROLES = new Set(['sloped_roof_eaves', 'sloped_roof_gable', 'sloped_roof_ridge', 'flat_roof_edge']);

function isCold(roof: Element | undefined, elements: readonly Element[]): boolean {
  return !!roof && isColdRoofPlane(roof, elements);
}

function isDormerMember(el: Element): boolean {
  return !!el.extra_json?.dormer_bundle;
}

function polygonEdges(el: Element): Array<[XY, XY]> {
  const c = el.coordinates;
  if (!c || c.length < 3) return [];
  return c.map((p, i) => [p, c[(i + 1) % c.length]!] as [XY, XY]);
}

/** Plan run of segment q along segment a→b, or null when they are not on one line. */
function overlapOnLine(a: XY, b: XY, q0: XY, q1: XY) {
  return planOverlapAdjacentOnWall(a, b, q0, q1);
}

function planLength(p: P): number {
  const [a, b] = p.coordinates;
  return Math.hypot(b!.x - a!.x, b!.y - a!.y);
}

/** True when most of row p's plan line lies on segment q0→q1. */
function rowLiesOn(p: P, q0: XY, q1: XY): boolean {
  const L = planLength(p);
  if (L < MIN_LEN_M) return false;
  const [a, b] = p.coordinates;
  const ov = overlapOnLine(a!, b!, q0, q1);
  return !!ov && ov.overlapLen >= SAME_LINE_FRAC * L;
}

function withCode(p: P, junctionCode: string, edgeRole: P['edgeRole'], reason: string): P {
  return {
    ...p,
    junctionCode,
    edgeRole,
    linearThermalTransmittance: psiTable37ForCode(junctionCode),
    reason,
  };
}

/** Top of a vertical line element above plan point p, in metres. */
function wallTopAt(wall: Element, p: XY, floors: StackFloor[]): number {
  return elementBaseElevationMForTb(wall, floors) + lineFaceEdgesAtPoint(wall as never, p).top;
}

/** Roof surface height over a plan point: the sloped plane, or the flat roof's own level. */
function roofSurfaceAt(roof: BuildingElementOpaque, p: XY, floors: StackFloor[], offset: number | undefined): number {
  if (isSlopedPitchedRoofElementForEavesGable(roof)) {
    const z = roofTopElevationAtPlanM(roof, p.x, p.y, floors, offset);
    if (z !== null) return z;
  }
  return elementBaseElevationMForTb(roof, floors);
}

function hipProposals(roofs: BuildingElementOpaque[], elements: readonly Element[], floors: StackFloor[], offset: number | undefined): P[] {
  const out: P[] = [];
  const warm = roofs.filter((r) => isSlopedPitchedRoofElementForEavesGable(r) && !isCold(r, elements) && !isDormerMember(r));
  for (let i = 0; i < warm.length; i++) {
    for (let j = i + 1; j < warm.length; j++) {
      const a = warm[i]!;
      const b = warm[j]!;
      if (!zonesCompatible(a.zoneId, b.zoneId)) continue;
      for (const [e0, e1] of polygonEdges(a)) {
        for (const [f0, f1] of polygonEdges(b)) {
          const ov = overlapOnLine(e0, e1, f0, f1);
          if (!ov || ov.overlapLen < MIN_LEN_M) continue;
          const at = (t: number): XY => ({
            x: e0.x + ((e1.x - e0.x) * t) / ov.wallLen,
            y: e0.y + ((e1.y - e0.y) * t) / ov.wallLen,
          });
          const p0 = at(ov.tLo);
          const p1 = at(ov.tHi);
          const z0 = roofTopElevationAtPlanM(a, p0.x, p0.y, floors, offset);
          const z1 = roofTopElevationAtPlanM(a, p1.x, p1.y, floors, offset);
          if (z0 === null || z1 === null) continue;
          // A level shared edge is a ridge (R4), which the eaves/gable/ridge pass already gives.
          if (Math.abs(z1 - z0) < 0.05) continue;
          const coordinates: [XYZ, XYZ] = [
            { x: roundToTwoDecimals(p0.x), y: roundToTwoDecimals(p0.y), z: roundToTwoDecimals(z0) },
            { x: roundToTwoDecimals(p1.x), y: roundToTwoDecimals(p1.y), z: roundToTwoDecimals(z1) },
          ];
          out.push({
            proposalId: `hip:${a.id}:${b.id}:${roundToTwoDecimals(ov.tLo)}`,
            openingId: a.id,
            openingName: `${a.name} ↔ ${b.name}`,
            zoneId: a.zoneId ?? b.zoneId,
            edgeRole: 'sloped_roof_hip',
            junctionCode: 'R10',
            suggestedLengthM: roundToTwoDecimals(computeThermalBridgeLinearRunLengthM(coordinates)),
            linearThermalTransmittance: psiTable37ForCode('R10'),
            reason: `R10 hip or valley between heated roof planes "${a.name}" and "${b.name}" (Table 3.7 has no hip row; R4 if your detail is ridge-like)`,
            coordinates,
            parentElementForTb: a.name,
            hostElementIds: [a.id, b.id],
          });
        }
      }
    }
  }
  return out;
}

/**
 * R10 on each edge the roof owner tags as a valley of a bay roof slope, into the warm house slope it
 * lies on (`partRoofValleyHouses`). An edge on none is skipped: the bay roof shows its outline changed.
 */
function partRoofValleys(sloped: BuildingElementOpaque[], elements: Element[], floors: StackFloor[], offset: number | undefined): P[] {
  const out: P[] = [];
  for (const f of sloped) {
    const c = f.coordinates;
    for (const { edge: i, house: h } of partRoofValleyHouses(f, elements, floors, offset)) {
      const [p0, p1] = [c[i], c[(i + 1) % c.length]];
      if (!h || !p0 || !p1 || Math.hypot(p1.x - p0.x, p1.y - p0.y) < MIN_LEN_M) continue;
      const coordinates: [XYZ, XYZ] = [p0, p1].map((q) => ({
        x: roundToTwoDecimals(q.x), y: roundToTwoDecimals(q.y), z: roundToTwoDecimals(roofTopElevationAtPlanM(f, q.x, q.y, floors, offset) ?? 0),
      })) as [XYZ, XYZ];
      out.push({
        proposalId: `valley:${f.id}:${i}`,
        openingId: f.id,
        openingName: `${f.name} ↔ ${h.name}`,
        zoneId: f.zoneId ?? h.zoneId,
        edgeRole: 'sloped_roof_hip',
        junctionCode: 'R10',
        suggestedLengthM: roundToTwoDecimals(computeThermalBridgeLinearRunLengthM(coordinates)),
        linearThermalTransmittance: psiTable37ForCode('R10'),
        reason: `R10 valley where "${f.name}" runs into the house roof "${h.name}"`,
        coordinates,
        parentElementForTb: f.name,
        hostElementIds: [f.id, h.id],
      });
    }
  }
  return out;
}

export function applyRoofJunctionRules(
  raw: P[],
  elements: Element[],
  floors: Floor[] | undefined,
  globalOrientationOffset?: number,
): P[] {
  const effectiveFloors = withEffectiveStoreyHeights(floors, elements) ?? [];
  const byId = new Map(elements.map((e) => [e.id, e]));
  // A bay roof's piece over a cold loft is loft, not the dwelling's envelope: no junctions.
  const loftPieces = elements.filter((e): e is BuildingElementOpaque => e.type === 'BuildingElementOpaque' && partRoofRunOn(e)?.runOn === 'loft');
  const loft = new Set(loftPieces.map((e) => e.id));
  if (loft.size) raw = raw.filter((p) => ![p.openingId, ...(p.hostElementIds ?? []), ...(p.roofAdjacentPairIds ?? [])].some((id) => loft.has(id)));
  const roofs = elements.filter((e): e is BuildingElementOpaque =>
    isRoofPlane(e) && !e.isPlaceholder && (e.coordinates?.length ?? 0) >= 3 && !loft.has(e.id) &&
    (isSlopedPitchedRoofElementForEavesGable(e as BuildingElementOpaque) || (e as BuildingElementOpaque).pitch === 0));
  const sloped = roofs.filter((r) => isSlopedPitchedRoofElementForEavesGable(r));
  const coldSloped = sloped.filter((r) => isCold(r, elements));

  const otherPlaneHasEdge = (roofId: string, p: P, among: BuildingElementOpaque[]) =>
    among.some((r) => r.id !== roofId && zonesCompatible(r.zoneId, p.zoneId) &&
      polygonEdges(r).some(([q0, q1]) => rowLiesOn(p, q0, q1)));

  const drop = new Set<string>();
  const replaced = new Map<string, P>();
  const kneeWalls = elements.filter((e) =>
    e.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' && isAdjacentVerticalEnvelopeLine(e));

  const flatRoofs = roofs.filter((r) => isFlatRoofDeckLineForTb(r));
  const kneeWallUnder = (p: P, mid: XY, z: number): Element | undefined => {
    for (const w of kneeWalls) {
      if (zonesCompatible(w.zoneId, p.zoneId) && rowLiesOn(p, w.coordinates[0]!, w.coordinates[1]!) &&
        Math.abs(wallTopAt(w, mid, effectiveFloors) - z) <= WALL_ABOVE_ROOF_M) return w;
    }
    return undefined;
  };
  for (const p of raw) {
    const roof = byId.get(p.openingId);
    // Two flat roofs at one level meeting along an edge are one deck: that edge is inside.
    if (p.edgeRole === 'flat_roof_edge' && roof && flatRoofs.some((r) => r.id !== roof.id &&
      zonesCompatible(r.zoneId, p.zoneId) &&
      Math.abs(flatRoofDeckElevationMForTb(r, effectiveFloors) - p.coordinates[0]!.z) <= 0.05 &&
      polygonEdges(r).some(([q0, q1]) => rowLiesOn(p, q0, q1)))) {
      drop.add(p.proposalId);
      continue;
    }
    if (p.edgeRole === 'sloped_roof_eaves' && roof && !isCold(roof, elements)) {
      // A heated slope that starts on top of a knee wall to the eaves void: roof to wall (R8).
      const [a, b] = p.coordinates as [XYZ, XYZ];
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const knee = kneeWallUnder(p, mid, a.z);
      if (knee) {
        replaced.set(p.proposalId, {
          ...withCode(p, 'R8', 'sloped_roof_to_adjacent_wall_r8_r9',
            `R8: the heated slope "${roof.name}" starts on top of the knee wall "${knee.name}"`),
          openingId: knee.id,
          roofAdjacentPairIds: [roof.id, knee.id],
        });
        continue;
      }
    }
    // A cold plane's low edge on another plane: the flat-ceiling line or a mansard break.
    if (p.edgeRole === 'sloped_roof_eaves' && isCold(roof, elements) && otherPlaneHasEdge(p.openingId, p, sloped)) {
      drop.add(p.proposalId);
      continue;
    }
    if (p.edgeRole === 'sloped_roof_ridge' && roof && !isCold(roof, elements) && otherPlaneHasEdge(p.openingId, p, coldSloped)) {
      replaced.set(p.proposalId, withCode(p, 'R6', p.edgeRole,
        `R6 flat ceiling: the heated slope "${roof.name}" meets the flat ceiling under a cold roof plane`));
    }
  }

  const roofWallRows = raw.filter((p) => p.edgeRole === 'sloped_roof_to_adjacent_wall_r8_r9');
  for (const p of roofWallRows) {
    const [roofId, wallId] = p.roofAdjacentPairIds ?? [];
    const roof = roofId ? byId.get(roofId) as BuildingElementOpaque | undefined : undefined;
    const wall = wallId ? byId.get(wallId) : undefined;
    if (!roof || !wall) continue;
    const [a, b] = p.coordinates as [XYZ, XYZ];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const sameRoofEdgeRows = () => raw.filter((q) => q.openingId === roof.id && ROOF_EDGE_ROLES.has(q.edgeRole) &&
      rowLiesOn(q, a, b));

    if (wall.type === 'BuildingElementAdjacentUnconditionedSpace_Simple' && isAdjacentVerticalEnvelopeLine(wall)) {
      if (!isCold(roof, elements)) {
        // Knee wall top under a heated slope: R8, not an eaves.
        for (const q of sameRoofEdgeRows()) if (q.edgeRole === 'sloped_roof_eaves') drop.add(q.proposalId);
        continue;
      }
      // The cold void plane meets the knee wall at its foot, on the room's floor.
      const z = roundToTwoDecimals(elementBaseElevationMForTb(wall, effectiveFloors));
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      replaced.set(p.proposalId, {
        ...withCode(p, 'E6', 'wall_intermediate_continuous',
          `E6 knee-wall foot: "${wall.name}" stands on the room-in-roof floor where the eaves void "${roof.name}" meets it`),
        coordinates: [{ x: a.x, y: a.y, z }, { x: b.x, y: b.y, z }],
        suggestedLengthM: roundToTwoDecimals(L),
        parentElementForTb: wall.name,
        hostElementIds: [wall.id, roof.id],
      });
      continue;
    }

    if (!isExternalLineWall(wall) || isDormerMember(wall)) continue;
    // A wall whose shaped foot stands on a heated roof along this line (a bay roof's wall beside
    // its run-on, a wall "On roof") is roof to wall (R8/R9) whichever side the roof is on: it is no
    // gable under the roof's edge. On a cold roof the rules below stay as they were.
    const foot = lineFaceEdgesAtPoint(wall as never, mid).bottom;
    if (!isCold(roof, elements) && foot > WALL_ABOVE_ROOF_M
      && Math.abs(elementBaseElevationMForTb(wall, effectiveFloors) + foot - roofSurfaceAt(roof, mid, effectiveFloors, globalOrientationOffset)) <= WALL_ABOVE_ROOF_M) continue;
    const wallAbove = wallTopAt(wall, mid, effectiveFloors) >
      roofSurfaceAt(roof, mid, effectiveFloors, globalOrientationOffset) + WALL_ABOVE_ROOF_M;
    if (wallAbove && polygonOnWallOuterSide(roof, wall)) {
      // A lower roof against a higher wall.
      for (const q of sameRoofEdgeRows()) drop.add(q.proposalId);
      if (isCold(roof, elements)) {
        replaced.set(p.proposalId, withCode(p, 'E24', p.edgeRole,
          `E24: "${roof.name}" (insulated at ceiling level) runs into the higher wall "${wall.name}"`));
      }
      continue;
    }
    if (isCold(roof, elements)) {
      // The external wall carries on above the ceiling insulation: the gable detail.
      replaced.set(p.proposalId, withCode(p, 'E12', 'sloped_roof_gable',
        `E12: the cold loft ceiling under "${roof.name}" meets "${wall.name}", which carries on above the insulation`));
    } else if (Math.abs(b.z - a.z) > 0.05) {
      // A raked edge over a wall that stops at the roof is a verge over a gable wall.
      replaced.set(p.proposalId, withCode(p, 'E13', 'sloped_roof_gable',
        `E13: the raked edge of "${roof.name}" over the gable wall "${wall.name}"`));
    }
  }

  // A flat roof against a higher wall of the dwelling. The roof-edge pass leaves no row where a
  // wall stands on the edge, and the wall's floor junction (E6) runs over it: both give way.
  const walls = elements.filter((e) => isExternalLineWall(e) && !isDormerMember(e));
  const against: Array<{ roof: BuildingElementOpaque; wall: Element; a: XYZ; b: XYZ }> = [];
  for (const roof of roofs) {
    if (!isFlatRoofDeckLineForTb(roof)) continue;
    const z = flatRoofDeckElevationMForTb(roof, effectiveFloors);
    for (const [e0, e1] of polygonEdges(roof)) {
      for (const wall of walls) {
        if (!zonesCompatible(wall.zoneId, roof.zoneId)) continue;
        const ov = overlapOnLine(e0, e1, wall.coordinates[0]!, wall.coordinates[1]!);
        if (!ov) continue;
        const at = (t: number): XYZ => ({
          x: roundToTwoDecimals(e0.x + ((e1.x - e0.x) * t) / ov.wallLen),
          y: roundToTwoDecimals(e0.y + ((e1.y - e0.y) * t) / ov.wallLen),
          z: roundToTwoDecimals(z),
        });
        const mid = at((ov.tLo + ov.tHi) / 2);
        if (elementBaseElevationMForTb(wall, effectiveFloors) > z + WALL_ABOVE_ROOF_M) continue;
        if (wallTopAt(wall, mid, effectiveFloors) <= z + WALL_ABOVE_ROOF_M) continue;
        if (!polygonOnWallOuterSide(roof, wall)) continue;
        against.push({ roof, wall, a: at(ov.tLo), b: at(ov.tHi) });
      }
    }
  }
  // A part roof's own eaves, verge or ridge row along a valley gives way to it.
  const valleys = partRoofValleys(sloped, elements, effectiveFloors, globalOrientationOffset);
  for (const p of raw) {
    if (ROOF_EDGE_ROLES.has(p.edgeRole) && valleys.some((v) => v.openingId === p.openingId && rowLiesOn(p, v.coordinates[0]!, v.coordinates[1]!))) drop.add(p.proposalId);
  }
  let rows = [
    ...raw.flatMap((p) => (drop.has(p.proposalId) ? [] : [replaced.get(p.proposalId) ?? p])),
    ...hipProposals(roofs, elements, effectiveFloors, globalOrientationOffset),
    ...valleys,
  ];
  for (const { roof, wall, a, b } of against) {
    rows = rows.flatMap((q) => {
      const level = Math.abs(q.coordinates[0]!.z - a.z) <= 0.05 && Math.abs(q.coordinates[1]!.z - a.z) <= 0.05;
      // A bay's or conservatory's roof sits against the host wall above an intermediate floor that
      // carries on behind it: that wall keeps its E6.
      const gives = (q.edgeRole === 'flat_roof_edge' && q.openingId === roof.id) ||
        (q.edgeRole === 'wall_intermediate_continuous' && level && !roof.extra_json?.hemie_bundle);
      return gives ? cutSpan(q, a, b) : [q];
    });
    rows.push({
      proposalId: `e24:${roof.id}:${wall.id}:${a.x},${a.y}`,
      openingId: roof.id,
      openingName: `${roof.name} ↔ ${wall.name}`,
      zoneId: roof.zoneId ?? wall.zoneId,
      edgeRole: 'flat_roof_edge',
      junctionCode: 'E24',
      suggestedLengthM: roundToTwoDecimals(Math.hypot(b.x - a.x, b.y - a.y)),
      linearThermalTransmittance: psiTable37ForCode('E24'),
      reason: `E24: the flat roof "${roof.name}" runs into the higher wall "${wall.name}"`,
      coordinates: [a, b],
      parentElementForTb: roof.name,
      hostElementIds: [roof.id, wall.id],
    });
  }
  return rows.flatMap((p) => {
    const roof = byId.get(p.roofAdjacentPairIds?.[0] ?? p.openingId);
    if (!roof || !ROOF_EDGE_ROLES.has(p.edgeRole)) return [p];
    // A party wall that is drawn this much short of the corner goes to it.
    return wallPartsOfRoofEdge(roof as BuildingElementOpaque, p.coordinates[0]!, p.coordinates[1]!, elements, effectiveFloors, globalOrientationOffset)
      .filter(({ wall }) => wall.type === 'BuildingElementPartyWall')
      .reduce((rest, { a, b }) => rest.flatMap((q) => cutSpan(q, a, b, ADJACENT_WALL_COINCIDENT_PERP_TOL_M)), [p]);
  });
}

/** Row p less the plan span a→b where it runs along it; p unchanged when it does not. A shorter rest than `minLenM` goes too. */
function cutSpan(p: P, a: XY, b: XY, minLenM = MIN_LEN_M): P[] {
  const [p0, p1] = p.coordinates as [XYZ, XYZ];
  const L = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  if (L < MIN_LEN_M) return [p];
  const ov = overlapOnLine(p0, p1, a, b);
  if (!ov) return [p];
  const at = (t: number): XYZ => ({
    x: roundToTwoDecimals(p0.x + ((p1.x - p0.x) * t) / L),
    y: roundToTwoDecimals(p0.y + ((p1.y - p0.y) * t) / L),
    z: roundToTwoDecimals(p0.z + ((p1.z - p0.z) * t) / L),
  });
  return ([[0, ov.tLo], [ov.tHi, L]] as Array<[number, number]>)
    .flatMap(([t0, t1], k): P[] => (t1 - t0 < minLenM ? [] : [{
      ...p,
      proposalId: `${p.proposalId}:part${k}`,
      suggestedLengthM: roundToTwoDecimals((p.suggestedLengthM * (t1 - t0)) / L),
      coordinates: [at(t0), at(t1)],
    }]));
}
