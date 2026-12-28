// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// One bound for a fitted roof's faces, in plan: the plan's stored precision (`PLAN_MM`).
import { PLAN_MM } from '../../../geometry/constants';
import { facePlane, type FitRoofInput, type RoofFitFace } from '../../fitRoof';

/** How far (m) in plan a wall's end can be off the line its plane rises from: walls in line share one (fitRoof `ON_LINE_M`). */
const IN_LINE_M = 0.02;

/**
 * What is wrong with a fitted face, in plan, against the plane of its own wall (`face.edge` of `input`): a corner off one
 * flat plane, the plane not at its wall's pitch or not through its wall (each end within `IN_LINE_M` of the line it
 * starts on), or a corner below the height the slope starts at (its eaves; a half-hip's height; a mansard's break), by
 * more than `PLAN_MM`; else null.
 */
export function faceOffPlane(face: Pick<RoofFitFace, 'ring' | 'pitch' | 'edge' | 'upper'>, input: FitRoofInput): string | null {
  const tan = Math.tan((face.pitch * Math.PI) / 180);
  if (tan === 0) return null;
  const plane = facePlane(face.ring);
  const off = Math.max(...face.ring.map((q) => Math.abs(q.z - plane(q)))) / tan;
  if (off > PLAN_MM) return `a corner ${(off * 1000).toFixed(1)} mm off its plane`;
  const o = face.ring[0]!;
  const rise = Math.hypot(plane({ x: o.x + 1, y: o.y }) - plane(o), plane({ x: o.x, y: o.y + 1 }) - plane(o));
  if (Math.abs(rise - tan) > 1e-6) return `a plane at ${((Math.atan(rise) * 180) / Math.PI).toFixed(2)}° for ${face.pitch}°`;
  // A gabled part's side slope, named for its gable or half-hip wall (fitRoof `sideSlopes`), rises along that wall from
  // the eaves at one of its ends.
  const [a, b] = [input.ring[face.edge]!, input.ring[(face.edge + 1) % input.ring.length]!];
  const along = Math.abs((plane(b) - plane(a)) / Math.hypot(b.x - a.x, b.y - a.y)) / tan;
  if (input.edges[face.edge] !== 'eaves' && along > 0.999) {
    const foot = Math.min(...[a, b].map((q) => Math.abs(plane(q)))) / tan;
    if (foot > IN_LINE_M) return `a side slope ${(foot * 1000).toFixed(1)} mm off its foot`;
    const under = -Math.min(...face.ring.map((q) => q.z)) / tan;
    return under > PLAN_MM ? `a corner ${(under * 1000).toFixed(1)} mm below the eaves` : null;
  }
  // The height the slope starts at, and the plane's height along its wall.
  const lowerTan = Math.tan((((input.edgePitch?.[face.edge] ?? input.pitch)) * Math.PI) / 180);
  const halfHip = input.edges[face.edge] === 'half-hip' ? input.halfHipHeight ?? 0 : 0;
  const start = face.upper && input.mansard ? input.mansard.breakHeight : halfHip;
  const atWall = face.upper && input.mansard ? input.mansard.breakHeight - (input.mansard.breakHeight / lowerTan) * tan : halfHip;
  const away = Math.max(...[a, b].map((q) => Math.abs(plane(q) - atWall))) / tan;
  if (away > IN_LINE_M) return `a plane ${(away * 1000).toFixed(1)} mm off its wall`;
  const below = (start - Math.min(...face.ring.map((q) => q.z))) / tan;
  return below > PLAN_MM ? `a corner ${(below * 1000).toFixed(1)} mm below where its slope starts` : null;
}
