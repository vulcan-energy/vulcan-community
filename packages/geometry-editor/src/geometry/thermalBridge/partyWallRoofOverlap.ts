// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** Which wall meets a roof or ceiling, part by part along its edge (P4, P5, and E10 to E14). */
import type { BuildingElementOpaque, BuildingElementPartyWall, Element } from '../types';
import type { StackFloor } from '../../lib/elementCanvasFloor';
import { flatRoofDeckElevationMForTb, isFlatRoofDeckLineForTb } from '../../lib/roofCutouts';
import { isColdRoofPlane } from '../../lib/roofElement';
import { roofTopElevationAtPlanM } from '../../lib/roofTopElevationAtPlanM';
import { getUnheatedPitchedRoofCeilingElevationM } from '../../lib/unheatedPitchedRoofCeiling';
import { dist2XY, heatLossWallVerticalExtentM, opaqueEnvelopeVerticalExtentM, planOverlapAdjacentOnWall, pointOnWallAtT, projectOnWallLine, zonesCompatible } from './proposeAdjacentWallJunction';
import { isHeatLossLineWall, type HeatLossLineWall } from './proposeExternalCorners';
import { isPartyWallVerticalEnvelopeLine, verticalExtentAtPointM } from './proposePartyWallToExternalE18';
import { ADJACENT_WALL_COINCIDENT_PERP_TOL_M } from './thermalBridgeTolerances';

type PlanPoint = { x: number; y: number };

/** A shorter part, or a smaller difference between two walls in place and height (m), is drawing noise. */
const DRAWING_NOISE_M = 0.05;
/** The depth of a floor: a wall this much further from the roof than another is of another storey, and one that ends this much below the whole roof does not go up to it. */
const STOREY_GAP_M = 0.5;
/** A wall this far (m) below or above a flat deck does not meet it. */
const DECK_BAND_M = 0.04;

/** A part of a roof edge with the same walls along it. The first wall meets the roof; another one is there only if it is in the same place. */
export interface WallPartOfRoofEdge<W> {
  a: PlanPoint;
  b: PlanPoint;
  lenM: number;
  tMid: number;
  walls: W[];
}

/**
 * The walls of all storeys are on one line in plan. Each part of the edge goes to the wall that goes up to the roof
 * there, so that the length does not depend on how the walls are split. Null height: the roof has none there.
 */
export function partsOfRoofEdge<W extends HeatLossLineWall | BuildingElementPartyWall>(
  from: PlanPoint,
  to: PlanPoint,
  candidates: readonly W[],
  roofHeightAtM: (at: PlanPoint) => number | null,
  wallExtentAtM: (wall: W, at: PlanPoint) => { zLo: number; zHi: number },
  distanceTolM: number = ADJACENT_WALL_COINCIDENT_PERP_TOL_M,
): WallPartOfRoofEdge<W>[] {
  const lenM = dist2XY(from, to);
  const along = candidates.flatMap((wall) => {
    const overlap = planOverlapAdjacentOnWall(from, to, wall.coordinates[0]!, wall.coordinates[1]!, distanceTolM);
    return overlap ? [{ wall, ...overlap }] : [];
  });
  const stops = along.flatMap(({ tLo, tHi }) => [tLo, tHi]).sort((a, b) => a - b)
    .reduce<number[]>((kept, t) => (kept.length === 0 || t - kept[kept.length - 1]! >= DRAWING_NOISE_M ? [...kept, t] : kept), []);
  return stops.slice(1).flatMap((hi, i) => {
    const lo = stops[i]!;
    const tMid = (lo + hi) / 2;
    const at = pointOnWallAtT(from, to, tMid, lenM);
    const roofM = roofHeightAtM(at);
    if (roofM === null) return [];
    const ranked = along
      .filter(({ tLo, tHi }) => tLo < tMid && tMid < tHi)
      .map(({ wall }) => {
        const { zLo, zHi } = wallExtentAtM(wall, at);
        // Of a wall that ends at a ceiling and one that starts there, the one in the room.
        const startsAtRoofM = roofM - zLo > 0.01 ? 0 : STOREY_GAP_M;
        return { wall, farM: Math.max(0, roofM - zHi, zLo - roofM) + startsAtRoofM + projectOnWallLine(wall.coordinates[0]!, wall.coordinates[1]!, at).perp };
      })
      .sort((a, b) => a.farM - b.farM);
    const walls = ranked.filter(({ farM }) => farM < ranked[0]!.farM + DRAWING_NOISE_M).map(({ wall }) => wall);
    return walls.length ? [{ a: pointOnWallAtT(from, to, lo, lenM), b: pointOnWallAtT(from, to, hi, lenM), lenM: hi - lo, tMid, walls }] : [];
  });
}

/** The height of a roof edge in the model: its deck, its flat ceiling under a cold loft, or its slope. */
export function roofEdgeHeightAtM(roof: BuildingElementOpaque, elements: Element[], floors: StackFloor[] | undefined, globalOrientationOffset?: number) {
  const levelM = isFlatRoofDeckLineForTb(roof) ? flatRoofDeckElevationMForTb(roof, floors)
    : isColdRoofPlane(roof, elements) ? getUnheatedPitchedRoofCeilingElevationM(roof, elements, floors).value : null;
  return ({ x, y }: PlanPoint) => levelM ?? roofTopElevationAtPlanM(roof, x, y, floors, globalOrientationOffset);
}

/** Each part of a roof edge with the one wall, party or external, that goes up to the roof there. */
export function wallPartsOfRoofEdge(
  roof: BuildingElementOpaque,
  from: PlanPoint,
  to: PlanPoint,
  elements: Element[],
  floors: StackFloor[] | undefined,
  globalOrientationOffset?: number,
) {
  const heightAtM = roofEdgeHeightAtM(roof, elements, floors, globalOrientationOffset);
  const extentM = (wall: HeatLossLineWall | BuildingElementPartyWall) =>
    wall.type === 'BuildingElementPartyWall' ? opaqueEnvelopeVerticalExtentM(wall, floors) : heatLossWallVerticalExtentM(wall, floors);
  const flat = isFlatRoofDeckLineForTb(roof);
  const lowestM = Math.min(...roof.coordinates.flatMap((at) => heightAtM(at) ?? []));
  const walls = elements.filter((e) => isPartyWallVerticalEnvelopeLine(e) || isHeatLossLineWall(e)).filter((wall) => {
    const { zLo, zHi } = extentM(wall);
    // With no floors (a file that opens) and no base height, the height of a wall is not known.
    const goesUp = flat ? lowestM >= zLo - DECK_BAND_M && lowestM <= zHi + DECK_BAND_M
      : lowestM <= zHi + STOREY_GAP_M || (!floors?.length && !('base_height' in wall && typeof wall.base_height === 'number'));
    return goesUp && zonesCompatible(roof.zoneId, wall.zoneId);
  });
  const joined: Array<{ a: PlanPoint; b: PlanPoint; lenM: number; tMid: number; wall: HeatLossLineWall | BuildingElementPartyWall }> = [];
  for (const { a, b, lenM, tMid, walls: inPlace } of partsOfRoofEdge(from, to, walls, heightAtM, (w, at) => verticalExtentAtPointM(w, extentM(w), at))) {
    // Of a party and an external wall in one place, the party wall.
    const wall = inPlace.find(isPartyWallVerticalEnvelopeLine) ?? inPlace[0]!;
    const last = joined[joined.length - 1];
    if (last && last.wall === wall && dist2XY(last.b, a) < 1e-6) Object.assign(last, { b, lenM: last.lenM + lenM, tMid: tMid - last.lenM / 2 });
    else joined.push({ a, b, lenM, tMid, wall });
  }
  return joined;
}
