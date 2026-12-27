// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * **P4 / P5** (pitched deck only) — `BuildingElementPartyWall` (vertical 2-pt) **plan-coincident** with a **sloped**
 * roof opaque plan **edge** (polygon edge, including eaves). Cold vs warm from `is_unheated_pitched_roof` on the roof.
 *
 * **Flat** (`pitch` 0°) party wall × roof edges use {@link proposePartyWallToFlatRoofP4ThermalBridges} (**P4** only).
 */
import { isColdRoofPlane, isRoofPlane, isSlopedPitchedRoofElementForEavesGable } from '../../lib/roofElement';
import { isOrientationPitchAxis, slopedPolygonPlaneBasis } from '../../lib/slopePitchAxis';
import { computeThermalBridgeLinearRunLengthM } from '../../lib/thermalBridgeLinearGeometry';
import { withEffectiveStoreyHeights } from '../../lib/zoneDerivation';
import type { Floor } from '../../geometry/types';
import type { BuildingElementOpaque, Element } from '../types';
import { roundToTwoDecimals } from '../constants';
import { roofEdgeHeightAtM, wallPartsOfRoofEdge } from './partyWallRoofOverlap';
import type { FacadeOpeningTbProposal } from './proposeFacadeOpenings';
import { psiTable37ForCode } from '../../lib/simplifiedFabricMap';

function defaultP4P5CodeForRoof(o: BuildingElementOpaque, elements: readonly Element[]): 'P4' | 'P5' {
  const cold = isColdRoofPlane(o, elements);
  return cold ? 'P4' : 'P5';
}

export function proposePartyWallToSlopedRoofP4P5ThermalBridges(
  elements: Element[],
  rawFloors?: Floor[] | undefined,
  globalOrientationOffset?: number,
): FacadeOpeningTbProposal[] {
  const floors = withEffectiveStoreyHeights(rawFloors, elements);
  const out: FacadeOpeningTbProposal[] = [];

  for (const el of elements) {
    if (!isRoofPlane(el) || el.isPlaceholder) continue;
    const o = el as BuildingElementOpaque;
    if (!isSlopedPitchedRoofElementForEavesGable(o)) continue;
    const c = o.coordinates;
    if (!c || c.length < 3) continue;
    const planPts: Array<[number, number]> = c.map((p) => [p.x, p.y] as [number, number]);
    const orientationAxis = isOrientationPitchAxis(o);
    if (!slopedPolygonPlaneBasis(
      planPts,
      orientationAxis ? 'orientation' : 'bottom-edge',
      o.orientation360 ?? 0,
      globalOrientationOffset as number,
    )) continue;

    const junctionCode = defaultP4P5CodeForRoof(o, elements);
    const cold = isColdRoofPlane(o, elements);
    // P5 (insulation at rafters) runs along the roof plane, like E13 and R8; P4 stays on the flat ceiling line.
    const heightAtM = roofEdgeHeightAtM(o, elements, floors, globalOrientationOffset);
    for (let i = 0; i < c.length; i++) {
      for (const { a, b, lenM, tMid, wall: p } of wallPartsOfRoofEdge(o, c[i]!, c[(i + 1) % c.length]!, elements, floors, globalOrientationOffset)) {
        const za = heightAtM(a);
        const zb = heightAtM(b);
        if (p.type !== 'BuildingElementPartyWall' || za === null || zb === null) continue;
        const coordinates: FacadeOpeningTbProposal['coordinates'] = [
          { x: a.x, y: a.y, z: za },
          { x: b.x, y: b.y, z: zb },
        ];
        out.push({
          proposalId: `p45:${o.id}:${p.id}:e${i}:${roundToTwoDecimals(tMid)}`,
          openingId: p.id,
          openingName: `${p.name} ↔ ${o.name} (edge ${i})`,
          zoneId: o.zoneId ?? p.zoneId,
          edgeRole: 'party_wall_to_sloped_roof',
          junctionCode,
          suggestedLengthM: roundToTwoDecimals(cold ? lenM : computeThermalBridgeLinearRunLengthM(coordinates)),
          linearThermalTransmittance: psiTable37ForCode(junctionCode),
          reason: `${junctionCode} (P4 = ceiling, P5 = rafter) along party line "${p.name}" coincident with roof edge ${i} of "${
            o.name
          }"`,
          coordinates: cold
            ? coordinates
            : [
                { ...coordinates[0], z: roundToTwoDecimals(za) },
                { ...coordinates[1], z: roundToTwoDecimals(zb) },
              ],
          parentElementForTb: o.name,
          hostElementIds: [o.id, p.id],
        });
      }
    }
  }
  return out;
}
