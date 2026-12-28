// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { createGeometryStore } from '../../stores/geometryStore';
import { buildGeometry3DPrimitives } from '../geometry3dMapper';

type State = ReturnType<ReturnType<typeof createGeometryStore>['getState']>;
type V = [number, number, number];
/** `rings`: the outline, then the holes in it. */
type Face = { name: string; between: boolean; ground: boolean; rings: V[][] };

const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const size = (a: V) => Math.sqrt(dot(a, a));

/** The faces the 3D view draws of the building (x, up, y), without the thickness it gives them; its openings and shading left out. */
export function drawnFaces(state: Pick<State, 'elementsById' | 'floorsForZones' | 'globalOrientationOffset'>): Face[] {
  const { elementsById } = state;
  return buildGeometry3DPrimitives({ elementsById, elementIds: Object.keys(elementsById), floors: state.floorsForZones(), currentFloorZ: 0, globalOrientationOffset: state.globalOrientationOffset }).flatMap((p): Face[] => {
    const name = elementsById[p.elementId]!.name;
    if (!p.elementType.startsWith('BuildingElement') || ('isOpening' in p && p.isOpening)) return [];
    if (p.kind === 'wall-segment') {
      const [lo, hi] = [p.baseElevationM, p.baseElevationM + p.heightM];
      return [{ name, between: p.elementType === 'BuildingElementAdjacentConditionedSpace', ground: false, rings: [[[p.start[0], lo, p.start[1]], [p.end[0], lo, p.end[1]], [p.end[0], hi, p.end[1]], [p.start[0], hi, p.start[1]]]] }];
    }
    if (p.kind === 'planar-face') return [{ name, between: p.elementType === 'BuildingElementAdjacentConditionedSpace', ground: false, rings: [p.points] }];
    if (p.kind !== 'polygon-prism' && p.kind !== 'polygon-sloped') return [];
    const top = ([x, y]: [number, number]): V => p.kind === 'polygon-prism'
      ? [x, p.baseElevationM + (p.elementType === 'BuildingElementOpaque' ? 0 : p.heightM), y]
      : [x, p.baseElevationM + Math.max(0, (x - p.hingeAnchorXY[0]) * p.inwardNormal2D[0] + (y - p.hingeAnchorXY[1]) * p.inwardNormal2D[1]) * Math.tan((p.pitchDeg * Math.PI) / 180), y];
    return (p.surface ?? [[p.points]])
      .map((polygon) => ({ name, between: p.elementType.startsWith('BuildingElementAdjacent'), ground: p.elementType === 'BuildingElementGround', rings: polygon.map((ring) => ring.map(top)) }));
  });
}

/** How far a point is from a face (m): from its nearest edge, a hole's too, or straight off its surface. */
function away(q: V, { rings }: Face): number {
  let best = Infinity;
  const edges = rings.flatMap((ring) => ring.map((a, i): [V, V] => [a, ring[(i + 1) % ring.length]!]));
  for (const [a, b] of edges) {
    const ab = sub(b, a);
    const t = Math.max(0, Math.min(1, dot(sub(q, a), ab) / (dot(ab, ab) || 1)));
    best = Math.min(best, size(sub(q, a.map((v, k) => v + ab[k]! * t) as V)));
  }
  const outline = rings[0]!;
  const normal = outline.reduce((sum, a, i) => sum.map((v, k) => v + cross(a, outline[(i + 1) % outline.length]!)[k]!) as V, [0, 0, 0] as V);
  const n = normal.map((v) => v / (size(normal) || 1)) as V;
  // Over the face: inside its outline and in none of its holes, seen along its normal.
  const drop = n.map(Math.abs).indexOf(Math.max(...n.map(Math.abs)));
  const [u, v] = [0, 1, 2].filter((k) => k !== drop) as [number, number];
  const off = dot(sub(q, outline[0]!), n);
  const foot = q.map((c, k) => c - n[k]! * off) as V;
  let inside = false;
  for (const [a, b] of edges) {
    if ((a[v] > foot[v]) !== (b[v] > foot[v]) && foot[u] < ((b[u] - a[u]) * (foot[v] - a[v])) / (b[v] - a[v]) + a[u]) inside = !inside;
  }
  return inside ? Math.min(best, Math.abs(off)) : best;
}

/**
 * The parts of the drawn envelope's edges that no other face meets, within `near` (m): a slot or a missing piece. The
 * edges of the holes in a roof count; a ground floor's do not (the ground closes them, and floors stand at two levels).
 */
export function openEdges(faces: Face[], near = 0.03): string[] {
  return faces.flatMap((face) => face.between || face.ground ? [] : face.rings.flatMap((ring) => ring.flatMap((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    const length = size(sub(b, a));
    // The ground closes its own edge.
    if (length < 0.1 || (a[1] < 0.05 && b[1] < 0.05)) return [];
    const steps = Math.ceil(length / 0.1);
    let open = 0;
    for (let s = 0; s < steps; s += 1) {
      const q = a.map((c, k) => c + (b[k]! - c) * ((s + 0.5) / steps)) as V;
      if (!faces.some((other) => other !== face && away(q, other) <= near)) open += 1;
    }
    const at = (p: V) => `(${p[0].toFixed(2)}, ${p[2].toFixed(2)}) ${p[1].toFixed(2)} m`;
    return open > 1 ? [`${face.name}: ${((open / steps) * length).toFixed(1)} m open, from ${at(a)} to ${at(b)}`] : [];
  })));
}
