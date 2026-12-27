// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

type Point3D = { x: number; y: number; z: number };

/**
 * The vector area of a closed polygon in 3D (Newell): half the sum of its edges' cross products.
 * Its length is the polygon's area, convex or not; its direction is the normal, with the vertices
 * counterclockwise seen from its tip. The converter's `physical_face_area` uses the same sum.
 */
export function polygonAreaVector3D(points: ReadonlyArray<Point3D>): Point3D {
  let x = 0;
  let y = 0;
  let z = 0;
  points.forEach((a, index) => {
    const b = points[(index + 1) % points.length]!;
    x += (a.y - b.y) * (a.z + b.z);
    y += (a.z - b.z) * (a.x + b.x);
    z += (a.x - b.x) * (a.y + b.y);
  });
  return { x: x / 2, y: y / 2, z: z / 2 };
}

/**
 * The area of a planar polygon in 3D, convex or not. The save writes it as each sloped element's `area`, which the
 * converter does not derive: move it to Rust with the zone floor area (`zonesFromDrawing`).
 */
export function planarPolygonArea3D(points: ReadonlyArray<Point3D>): number {
  if (points.length < 3) return 0;
  const { x, y, z } = polygonAreaVector3D(points);
  return Math.hypot(x, y, z);
}
