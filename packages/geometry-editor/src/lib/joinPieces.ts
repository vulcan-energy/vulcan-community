// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Joins plan pieces that share edges into one ring. Pieces cut from one line by different planes
// share it only to a millimetre or so: a polygon union then leaves them apart, or leaves slivers
// between them. Here corners and edges that close are one. Lines further apart than that (walls and
// slopes stored to the centimetre) are made one before the cut (`onHouseLines`).

type P = { x: number; y: number };

/** Corners and edges this close (m) are one. */
const SHARED_M = 0.003;

interface Mesh { nodes: P[]; paths: number[][] }

/** Corners are stored to the centimetre or finer: a loop of a ring no wider than this (m) is rounding. */
const CORNER_M = 0.01;

/** A ring without the loops no wider than `CORNER_M` that it makes where it comes back to a node: a spike, or a crumb past a corner. */
function unlooped(nodes: P[], path: number[]): number[] {
  const measured = (loop: number[]) => {
    const ring = loop.map((k) => nodes[k]!);
    const [x, y] = [ring.map((q) => q.x), ring.map((q) => q.y)];
    const area = Math.abs(ring.reduce((sum, p, i) => sum + p.x * ring[(i + 1) % ring.length]!.y - ring[(i + 1) % ring.length]!.x * p.y, 0)) / 2;
    return { loop, area, thin: area <= CORNER_M * Math.hypot(Math.max(...x) - Math.min(...x), Math.max(...y) - Math.min(...y)) };
  };
  for (const [i, a] of path.entries()) {
    const j = path.indexOf(a, i + 1);
    if (j < 0) continue;
    const [less, more] = [path.slice(i, j), [...path.slice(0, i), ...path.slice(j)]].map(measured).sort((p, q) => p.area - q.area) as [ReturnType<typeof measured>, ReturnType<typeof measured>];
    if (less.thin) return unlooped(nodes, more.loop);
  }
  return path;
}

/** The pieces' corners as shared nodes, and each piece's ring through every node on its edges. */
function meshOf(rings: ReadonlyArray<ReadonlyArray<P>>): Mesh {
  const nodes: P[] = [];
  const nodeAt = (q: P) => {
    const k = nodes.findIndex((n) => Math.hypot(n.x - q.x, n.y - q.y) <= SHARED_M);
    return k >= 0 ? k : nodes.push({ x: q.x, y: q.y }) - 1;
  };
  const corners = rings.map((ring) => {
    const turn = ring.reduce((sum, p, i) => sum + p.x * ring[(i + 1) % ring.length]!.y - ring[(i + 1) % ring.length]!.x * p.y, 0);
    return (turn < 0 ? [...ring].reverse() : [...ring]).map(nodeAt);
  });
  /** The nodes on a→b between its ends, from a. */
  const between = (a: number, b: number) => {
    const [p, q] = [nodes[a]!, nodes[b]!];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    return nodes.flatMap((n, k) => {
      if (k === a || k === b) return [];
      const along = ((n.x - p.x) * (q.x - p.x) + (n.y - p.y) * (q.y - p.y)) / len;
      const off = Math.abs((q.x - p.x) * (n.y - p.y) - (q.y - p.y) * (n.x - p.x)) / len;
      return along > 0 && along < len && off <= SHARED_M ? [{ k, along }] : [];
    }).sort((x, y) => x.along - y.along).map(({ k }) => k);
  };
  return {
    nodes,
    paths: corners.map((ring) => unlooped(nodes, ring.flatMap((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      return a === b ? [] : [a, ...between(a, b)];
    }))),
  };
}

const edgesOf = (path: number[]) => path.map((a, i) => [a, path[(i + 1) % path.length]!] as const);

/**
 * The pieces in the groups that share an edge, piece to piece (a piece that only touches another at
 * a corner is in another group): each group the indices of its pieces, in order.
 */
export function touchingPieces(rings: ReadonlyArray<ReadonlyArray<P>>): number[][] {
  const { paths } = meshOf(rings);
  const owner = new Map<string, number[]>();
  paths.forEach((path, i) => edgesOf(path).forEach(([a, b]) => owner.set(`${a},${b}`, [...(owner.get(`${a},${b}`) ?? []), i])));
  const group = rings.map((_, i) => i);
  const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i]!)));
  paths.forEach((path, i) => edgesOf(path).forEach(([a, b]) => owner.get(`${b},${a}`)?.forEach((j) => {
    const [x, y] = [root(i), root(j)];
    group[Math.max(x, y)] = Math.min(x, y);
  })));
  return [...new Set(rings.map((_, i) => root(i)))].map((r) => rings.flatMap((_, i) => (root(i) === r ? [i] : [])));
}

/** One ring, counter-clockwise, round pieces that share edges and do not overlap; null when they do not make one ring (apart, over one another, or round a hole). */
export function joinPieces(rings: ReadonlyArray<ReadonlyArray<P>>): P[] | null {
  const { nodes, paths } = meshOf(rings);
  const left = new Map<string, readonly [number, number]>();
  for (const [a, b] of paths.flatMap(edgesOf)) {
    if (left.delete(`${b},${a}`)) continue;
    if (left.has(`${a},${b}`)) return null;
    left.set(`${a},${b}`, [a, b]);
  }
  const from = new Map<number, number>();
  for (const [a, b] of left.values()) {
    // Two ways on from one node: the outline touches itself there.
    if (from.has(a)) return null;
    from.set(a, b);
  }
  const start = [...from.keys()][0];
  if (start === undefined) return null;
  const ring: number[] = [];
  let at = start;
  do {
    ring.push(at);
    at = from.get(at)!;
  } while (at !== start && ring.length <= left.size);
  return ring.length === left.size ? ring.map((k) => nodes[k]!) : null;
}
