// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * **P4** — `BuildingElementPartyWall` (vertical 2-point) **plan-coincident** with an edge of a **flat**
 * external roof `BuildingElementOpaque` (`pitch === 0°`): 2-point deck line or polygon boundary (same
 * geometry pass as {@link proposeFlatRoofEdgeThermalBridges}). Cold deck / insulation above the line is
 * the usual SAP reading; the preview fixes junction **P4** (no **P5** on horizontal decks — that remains
 * pitched-roof only in {@link proposePartyWallToSlopedRoofP4P5ThermalBridges}).
 */
import { isRoofPlane } from '../../lib/roofElement';
import { withEffectiveStoreyHeights } from '../../lib/zoneDerivation';
import type { Floor } from '../../geometry/types';
import type { BuildingElementOpaque, Element } from '../types';
import { roundToTwoDecimals } from '../constants';
import {
  flatRoofDeckEffectivePolygonVertexCount,
  flatRoofDeckElevationMForTb,
  isFlatRoofDeckLineForTb,
} from './proposeFlatRoofEdge';
import { wallPartsOfRoofEdge } from './partyWallRoofOverlap';
import type { FacadeOpeningTbProposal } from './proposeFacadeOpenings';
import { psiTable37ForCode } from '../../lib/simplifiedFabricMap';

/** Same roof predicate as flat deck edges, plus positive slab depth (matches {@link proposeFlatRoofEdgeThermalBridges}). */
export function isFlatRoofOpaqueForPartyWallToFlatRoofP4(o: BuildingElementOpaque): boolean {
  if (!isFlatRoofDeckLineForTb(o)) return false;
  return typeof o.height === 'number' && o.height > 0;
}

export function proposePartyWallToFlatRoofP4ThermalBridges(
  elements: Element[],
  rawFloors?: Floor[] | undefined,
): FacadeOpeningTbProposal[] {
  const floors = withEffectiveStoreyHeights(rawFloors, elements);
  const out: FacadeOpeningTbProposal[] = [];

  for (const el of elements) {
    if (!isRoofPlane(el) || el.isPlaceholder) continue;
    const o = el as BuildingElementOpaque;
    if (!isFlatRoofOpaqueForPartyWallToFlatRoofP4(o)) continue;
    const c = o.coordinates;
    if (!c || c.length < 2) continue;

    const deckZ = flatRoofDeckElevationMForTb(o, floors);
    const junctionCode = 'P4';

    const emitEdge = (Ra: { x: number; y: number }, Rb: { x: number; y: number }, edgeIdx: number) => {
      for (const { a, b, lenM, tMid, wall: p } of wallPartsOfRoofEdge(o, Ra, Rb, elements, floors)) {
        if (p.type !== 'BuildingElementPartyWall') continue;
        out.push({
          proposalId: `p4flat:${o.id}:${p.id}:e${edgeIdx}:${roundToTwoDecimals(tMid)}`,
          openingId: p.id,
          openingName: `${p.name} ↔ ${o.name} (flat roof edge ${edgeIdx})`,
          zoneId: o.zoneId ?? p.zoneId,
          edgeRole: 'party_wall_to_flat_roof',
          junctionCode,
          suggestedLengthM: roundToTwoDecimals(lenM),
          linearThermalTransmittance: psiTable37ForCode(junctionCode),
          reason: `P4 along party line "${p.name}" coincident with flat roof edge ${edgeIdx} of "${o.name}" (pitch 0°).`,
          coordinates: [
            { x: a.x, y: a.y, z: deckZ },
            { x: b.x, y: b.y, z: deckZ },
	          ],
	          parentElementForTb: o.name,
	          hostElementIds: [o.id, p.id],
	        });
      }
    };

    if (c.length === 2) {
      emitEdge(c[0]!, c[1]!, 0);
      continue;
    }

    const nv = flatRoofDeckEffectivePolygonVertexCount(c);
    for (let i = 0; i < nv; i++) {
      emitEdge(c[i]!, c[(i + 1) % nv]!, i);
    }
  }

  return out;
}
