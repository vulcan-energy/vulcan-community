// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The thermal bridge lines along a wall that a bay's or conservatory's opening, or Split wall, cuts in pieces.
// The rule: put the wall whole first, then cut it by the new opening; a bridge line runs where its wall does.
//
// - Cut: a line is one line for each piece of wall it runs along. Its stretches where no wall stands are held with the
//   host wall (`HostSplitTag.held`), so nothing of it is lost. All of them carry one mark (`CUT_MARK`).
// - Join: the lines with one mark, the held ones too, that meet and that nobody changed apart are one line again. No
//   other two lines join, so a line that the assessor changed keeps its own stretch.
// - A held stretch has the values of the pieces of its line that show. It keeps its own while one of them has them, or when
//   none had them as it was cut (`own`). Of two unlike pieces it takes the one that meets it, then the longer: that is most of the line.
// - A held stretch goes when every line with its mark was deleted. One of a line with no wall left has no mark, and stays.
// - A line drawn beside the opening runs on into it: its stretch there is held, as if the line was there first.
// All of it is in the elements, so undo, save, copy, turn and mirror keep it.

import type { BuildingElementOpaque, Element, ElementDraft, ThermalBridgeLinear } from '../geometry/types';
import { resolveHostNames, thermalBridgeExtraJsonForCsv, WINDOW_JUNCTIONS, withBridgeHostIds } from '../geometry/thermalBridge/normalizeThermalBridgeSourceLinks';
import { THERMAL_BRIDGE_SOURCE_HOST_ID_KEYS, thermalBridgeSourceHostIds } from '../geometry/thermalBridge/tbLinkage';
import { createElementNameLookup } from './elementNameRemap';
import { freeName, getHemieBundle, getHostSplit, hostFrame, ON_HOST_TOL } from './hemieBundles';
import { jsonValuesEqual } from './jsonTypes';
import { isWallLikeLineElement } from './openingSegmentOutward';
import { lineFaceEnvelope } from './profileLineFace';
import { syncThermalBridgeLinearLengthFromCoordinates } from './thermalBridgeLinearGeometry';

/** In a line's extra_json: for each part (bundle id) that cut its wall, the number that every piece of that one line has. */
export const CUT_MARK = '_wall_cut';

/**
 * A stretch of a line where no wall stands: what a save keeps of the line, its hosts by name. Its points are in the wall's
 * own frame (x along the wall, y out from it, z above its foot), so it goes where the wall goes. `mark`: that of the line's
 * other pieces; none when the line has no wall left. `own`: no piece that showed had its values when it was cut.
 */
export type HeldLine = Pick<ThermalBridgeLinear, 'name' | '_nameAutoSync' | 'linear_thermal_transmittance' | 'parent_element' | 'extra_json' | 'coordinates'> & { mark?: number; own?: true };

type P3 = { x: number; y: number; z: number };
/** A point of a line in the wall's frame. `at`: the point as drawn, where no cut made it. */
interface End { d: number; out: number; h: number; at?: P3 }
/** A line along the wall from `a` to `b`. `id`: its element (none: held). `turned`: drawn from b to a. */
interface Run { line: HeldLine; id?: string; a: End; b: End; turned: boolean; mark?: number; own?: true }

const near = (p: number, q: number) => Math.abs(p - q) <= ON_HOST_TOL;
const round = (n: number, digits: number) => Number(n.toFixed(digits));
const runOf = (run: Omit<Run, 'a' | 'b' | 'turned'>, [p, q]: End[]): Run => (p!.d <= q!.d ? { ...run, a: p!, b: q!, turned: false } : { ...run, a: q!, b: p!, turned: true });
const endAt = ({ a, b }: Run, d: number): End => {
  if (Math.abs(d - a.d) < 1e-6) return a;
  if (Math.abs(d - b.d) < 1e-6) return b;
  const t = (d - a.d) / (b.d - a.d);
  const out = a.out + t * (b.out - a.out);
  // On the wall's own line: a cut never follows the direction of the line's rounded points.
  return { d, out: near(out, 0) ? 0 : out, h: a.h + t * (b.h - a.h) };
};
/** What is left of `run` beside `others`. */
const without = (run: Run, others: readonly Run[]): Run[] => others.reduce<Run[]>((left, { a, b }) => left.flatMap((r) => (b.d < r.a.d + 1e-6 || a.d > r.b.d - 1e-6 ? [r] : [
  ...(a.d > r.a.d + 1e-6 ? [{ ...r, b: endAt(r, a.d) }] : []), ...(b.d < r.b.d - 1e-6 ? [{ ...r, a: endAt(r, b.d) }] : []),
])), [run]);
/** At one height where they meet or overlap. */
const level = (p: Run, q: Run) => {
  const d = (Math.max(p.a.d, q.a.d) + Math.min(p.b.d, q.b.d)) / 2;
  return near(endAt(p, d).h, endAt(q, d).h);
};
const typeOf = (run: Run) => run.line.extra_json?.junction_type;
const markIn = (line: Element, bundle: string | undefined) => (line.extra_json?.[CUT_MARK] as Record<string, number> | undefined)?.[bundle ?? ''];

export interface RelaidLines {
  updates: Record<string, Partial<Element>>;
  removed: string[];
  added: ElementDraft[];
  /** For each of `added`, the line it is a piece of; none for a held one. */
  addedTo: Array<string | undefined>;
  /** The lines to hold with the host wall now. */
  held: HeldLine[];
}

/**
 * Where the lines of a wall go when its pieces are `now`: `was` are its pieces in `elements`, where the lines are in their place.
 * `why`: the wall is cut or joined; a line was drawn on it (one drawn all in the opening is left there to see); or an earlier Vulcan
 * saved it, which cuts the lines that run through the opening and changes nothing else.
 */
export function relayBridgeLines(elements: readonly Element[], was: readonly Element[], now: readonly Element[], why: 'cut' | 'drawn' | 'saved' = 'cut'): RelaidLines {
  const saved = why === 'saved';
  const tag = [...was, ...now].map(getHostSplit).find(Boolean);
  const bundle = tag?.bundle_id;
  const hostOf = (walls: readonly Element[]) => (walls.find((wall) => getHostSplit(wall)?.host) ?? walls[0]!) as BuildingElementOpaque;
  const [wasHost, host] = [hostOf(was), hostOf(now)];
  const cutBefore = !!getHostSplit(wasHost);
  const { start: [x0, y0], t: [tx, ty], length, base } = hostFrame({ ...wasHost, coordinates: tag?.line ?? wasHost.coordinates });
  const read = (p: P3): End => ({ d: (p.x - x0) * tx + (p.y - y0) * ty, out: (p.x - x0) * ty - (p.y - y0) * tx, h: p.z - base, at: { ...p } });
  const corners = now.flatMap((wall) => wall.coordinates.map(read));
  const draw = ({ d, out, h, at }: End): P3 => {
    // A cut end is the corner of its piece of wall, as that piece has it.
    const corner = out === 0 ? corners.find((each) => Math.abs(each.d - d) < 1e-3)?.at : undefined;
    const { x, y } = at ?? corner ?? { x: round(x0 + tx * d + ty * out, 6), y: round(y0 + ty * d - tx * out, 6) };
    return { x, y, z: at?.z ?? round(h + base, 3) };
  };

  /** The pieces of wall and where each stands. A line can run on past the wall's ends (the outside of a corner), and over its top (a floor's thickness). */
  const standing = (walls: readonly Element[]) => walls.map((wall) => {
    const [p, q] = wall.coordinates.map((c) => read(c).d) as [number, number];
    return {
      wall, lo: near(Math.min(p, q), 0) ? -Infinity : Math.min(p, q), hi: near(Math.max(p, q), length) ? Infinity : Math.max(p, q),
      foot: getHostSplit(wall)?.piece === 'strip' ? hostFrame(wall as BuildingElementOpaque).base - base - ON_HOST_TOL : -Infinity,
    };
  });
  type Standing = ReturnType<typeof standing>;
  /** `run` in stretches along one piece of wall each, or along none. */
  const stretches = (run: Run, walls: Standing): Array<{ wall?: Element; a: number; b: number }> => {
    // A piece of line under a centimetre has no length to give HEM: it is held, or with no opening it stays with its line.
    const least = bundle ? 1e-6 : ON_HOST_TOL;
    const ends = [...new Set([run.a.d, ...walls.flatMap((w) => [w.lo, w.hi]).filter((d) => d > run.a.d + least && d < run.b.d - least).sort((p, q) => p - q), run.b.d])];
    const out: Array<{ wall?: Element; a: number; b: number }> = [];
    for (let i = 1; i < ends.length; i += 1) {
      const [a, b] = [ends[i - 1]!, ends[i]!];
      const d = (a + b) / 2;
      const at = walls.filter((w) => d >= w.lo && d <= w.hi && endAt(run, d).h >= w.foot).sort((p, q) => q.foot - p.foot)[0];
      const wall = ends.length > 2 && b - a < ON_HOST_TOL ? undefined : at?.wall;
      const last = out[out.length - 1];
      if (last && last.wall === wall) last.b = b; else out.push({ wall, a, b });
    }
    return out;
  };

  const byId: Record<string, Element> = Object.fromEntries(elements.map((element) => [element.id, element]));
  const byName = new Map<string, Element[]>();
  for (const element of elements) if (element.type !== 'ThermalBridgeLinear') byName.set(element.name, [...(byName.get(element.name) ?? []), element]);
  const parentsOf = (line: { parent_element: string | null; zoneId?: string }) => (byName.get(line.parent_element ?? '') ?? []).filter((host) => host.zoneId === (line.zoneId ?? wasHost.zoneId));
  const isWall = (id: string) => [...was, ...now].some((wall) => wall.id === id);
  /** The links of `line`, to `wall` where it links to a piece of the wall, and its mark. */
  const linked = (line: HeldLine & { zoneId?: string }, wall: Element, mark?: number) => {
    const extra = withBridgeHostIds(line.extra_json, (id) => (isWall(id) ? wall.id : id));
    // Each part has its own marks: a line can run along two walls, each with a part.
    const marks = { ...extra[CUT_MARK] as Record<string, number> | undefined };
    if (bundle) delete marks[bundle];
    if (bundle && mark !== undefined) marks[bundle] = mark;
    delete extra[CUT_MARK];
    return {
      parent_element: parentsOf(line).some((host) => was.includes(host)) ? wall.name : line.parent_element,
      extra_json: (Object.keys(marks).length ? { ...extra, [CUT_MARK]: marks } : extra) as Record<string, unknown>,
    };
  };

  // The lines along the wall. Another line of the wall (a corner, a lintel, one of the part) stays in its place.
  const updates: RelaidLines['updates'] = {};
  const lines: Run[] = [];
  const top = Math.max(...was.map((wall) => hostFrame(wall as BuildingElementOpaque).base - base + lineFaceEnvelope(wall as BuildingElementOpaque).top));
  const [wasStanding, nowStanding] = [standing(was), standing(now)];
  for (const line of elements) {
    if (line.type !== 'ThermalBridgeLinear' || line.coordinates?.length !== 2) continue;
    const hosts = [...parentsOf(line), ...thermalBridgeSourceHostIds(line).flatMap((id) => byId[id] ?? [])];
    const ofOpening = hosts.some((host) => host.parent_element && !getHemieBundle(host) && parentsOf(host).some((wall) => was.includes(wall)));
    const ofWall = ofOpening || hosts.some((host) => was.includes(host));
    const ends = line.coordinates.map(read);
    const run = runOf({ line, id: line.id, mark: cutBefore ? markIn(line, bundle) : undefined }, ends);
    // A suggested eaves line names only the roof: a roof's or floor's line at the wall is the wall's too.
    const atWall = hosts.length > 0 && !hosts.some(isWallLikeLineElement)
      && ends.every(({ out, h }) => near(out, 0) && h > -ON_HOST_TOL && h < top + ON_HOST_TOL);
    if ((ofWall || atWall) && !ofOpening && !WINDOW_JUNCTIONS.has(String(typeOf(run))) && !hosts.some(getHemieBundle) && near(run.a.out, run.b.out)
      && run.b.d - run.a.d > ON_HOST_TOL && run.b.d > ON_HOST_TOL && run.a.d < length - ON_HOST_TOL) {
      lines.push(run);
    } else if (ofWall && !saved) {
      const { d, h } = endAt(run, (run.a.d + run.b.d) / 2);
      const away = (w: Standing[number]) => Math.max(w.lo - d, d - w.hi, h < w.foot ? ON_HOST_TOL : 0);
      const { wall } = nowStanding.reduce((best, next) => (away(next) < away(best) - 1e-6 ? next : best));
      updates[line.id] = { coordinates: line.coordinates.map((p) => ({ ...p })), length: line.length, ...linked(line, wall) };
    }
  }

  // What is held comes back: not a stretch of a line that was deleted, or of one whose roof or floor was, nor where the line stands now.
  const stored = was.flatMap((wall) => getHostSplit(wall)?.held ?? []);
  const named = resolveHostNames([...elements, ...stored.map((line) => ({ ...line, type: 'ThermalBridgeLinear', zoneId: wasHost.zoneId }) as unknown as Element)]).slice(elements.length);
  const held = stored.flatMap((line, i) => {
    const { extra_json } = named[i]!;
    const source = extra_json?.thermal_bridge_source as Record<string, unknown> | undefined;
    if ((line.parent_element && !byName.has(line.parent_element)) || THERMAL_BRIDGE_SOURCE_HOST_ID_KEYS.some((key) => source?.[key.replace(/_id$/, '_name')])
      || (line.mark !== undefined && !lines.some((run) => run.mark === line.mark))) return [];
    const run = runOf({ line: { ...line, extra_json }, mark: line.mark, ...(line.own ? { own: true as const } : {}) }, line.coordinates.map((p) => ({ d: p.x, out: p.y, h: p.z })));
    return without(run, lines.filter((other) => level(run, other) && (typeOf(other) === typeOf(run) || (run.mark !== undefined && other.mark === run.mark))));
  });

  /** What the assessor or a calculation sets on a line. */
  const authored = ({ line }: Run) => {
    const { parent_element, extra_json } = linked(line, host);
    return [parent_element, line.linear_thermal_transmittance, line.name.replace(line._nameAutoSync ? / \d+$/ : /( \(\d+\))+$/, ''), Object.fromEntries(Object.entries(extra_json).filter(([key]) => !key.startsWith('_')))];
  };
  const alike = (p: Run, q: Run) => jsonValuesEqual(authored(p), authored(q));
  for (const run of held) {
    const shown = lines.filter((line) => line.mark !== undefined && line.mark === run.mark);
    if (run.own || !shown.length || shown.some((line) => alike(line, run))) continue;
    const gap = ({ a, b }: Run) => round(Math.max(a.d - run.b.d, run.a.d - b.d, 0), 2);
    run.line = shown.reduce((best, line) => (gap(line) - gap(best) || (best.b.d - best.a.d) - (line.b.d - line.a.d) + 1e-3) < 0 ? line : best).line;
  }

  let marks = Math.max(0, ...[...lines, ...held].map((run) => run.mark ?? 0));
  // A line drawn beside the opening runs on into it, once: the stretch there can be the other side's already.
  if (cutBefore && !saved) {
    const across = [['b', 'a'], ['a', 'b']] as const;
    const beside = across.flatMap(([end, from]) => lines.filter((run) => run.mark === undefined && near(run.a.h, run.b.h)).flatMap((run) => {
      const { h } = run.a;
      const gap = stretches({ ...run, a: { d: 0, out: 0, h }, b: { d: length, out: 0, h } }, wasStanding).find((s) => !s.wall && near(s[from], run[end].d));
      return gap ? [{ run, end, from, gap: { ...run, id: undefined, a: { d: gap.a, out: 0, h }, b: { d: gap.b, out: 0, h } } }] : [];
    }));
    const met = new Set<string>();
    for (const { run, end, from, gap } of beside) {
      const at = held.findIndex((other, i) => near(other[from].d, run[end].d) && level(other, run) && typeOf(other) === typeOf(run) && !met.has(`${i}${from}`)
        && !lines.some((line) => line !== run && line.mark !== undefined && line.mark === other.mark && near(line[end].d, other[from].d)));
      if (at >= 0) {
        met.add(`${at}${from}`);
        run.mark = held[at]!.mark ??= marks += 1;
        continue;
      }
      run.mark ??= marks += 1;
      // Up to the next line held there.
      held.push(...without({ ...gap, mark: run.mark }, held.filter((other) => level(gap, other))).filter((stretch) => near(stretch[from].d, run[end].d)));
    }
  }

  // The wall whole: the pieces of one line that meet, and are alike in all that the assessor or a calculation sets, are one.
  const whole: Array<Run & { of: Run[] }> = [];
  for (const run of [...lines, ...held].sort((p, q) => p.a.d - q.a.d || p.b.d - q.b.d)) {
    const one = run.mark === undefined ? undefined : whole.find((r) => r.mark === run.mark && run.a.d <= r.b.d + ON_HOST_TOL && level(r, run) && alike(r, run));
    if (!one) whole.push({ ...run, of: [run] });
    else {
      if (run.b.d > one.b.d) one.b = run.b;
      one.of.push(run);
    }
  }

  // Cut by the pieces of wall that stand now. The line itself is its first element.
  const resolveName = createElementNameLookup(elements);
  const [removed, added, addedTo, keep]: [string[], ElementDraft[], Array<string | undefined>, HeldLine[]] = [[], [], [], []];
  const cuts = whole.map((run) => ({ run, parts: stretches(run, nowStanding), mark: run.mark ?? (marks += 1) }));
  const drawn = new Set(cuts.flatMap(({ parts, mark }) => (parts.some((s) => s.wall) ? [mark] : [])));
  const cut = cuts.flatMap(({ run, parts, mark }) => {
    if (why !== 'cut' && run.of.length === 1 && run.id && !parts.some((s) => s.wall)) return [];
    if (saved && parts.every((s) => s.wall || s.b - s.a < ON_HOST_TOL)) return [];
    const mine = lines.filter((line) => run.of.includes(line));
    const { line } = mine[0] ?? run;
    const pieces = parts.flatMap(({ wall, a, b }) => (wall ? [{ wall, a, b, id: undefined as string | undefined }] : []));
    for (const { a, b } of parts.filter((s) => !s.wall)) {
      const { parent_element, extra_json: { [CUT_MARK]: _marks, ...extra_json } } = linked(line, host);
      const coordinates = [endAt(run, a), endAt(run, b)].map(({ d, out, h }) => ({ x: round(d, 6), y: round(out, 6), z: round(h, 6) }));
      keep.push({
        name: line.name, ...(line._nameAutoSync ? { _nameAutoSync: true } : {}), linear_thermal_transmittance: line.linear_thermal_transmittance, parent_element,
        extra_json: thermalBridgeExtraJsonForCsv(extra_json, host.zoneId, byId, resolveName), coordinates: run.turned ? coordinates.reverse() : coordinates,
        ...(drawn.has(mark) ? { mark } : {}), ...(drawn.has(mark) && !cuts.some((each) => each.mark === mark && each.parts.some((s) => s.wall) && alike(each.run, run)) ? { own: true as const } : {}),
      });
    }
    // Each element keeps the first piece it is on.
    const free = [...pieces];
    for (const { id, a, b } of mine) {
      const [piece] = free.splice(Math.max(0, free.findIndex((p) => p.a < b.d && a.d < p.b)), 1);
      if (piece) piece.id = id; else removed.push(id!);
    }
    return [{ run, line, pieces, mark: getHostSplit(host) ? mark : undefined }];
  });
  const taken = new Set(elements.flatMap((element) => (removed.includes(element.id) ? [] : [element.name])));
  for (const { run, line, pieces, mark } of cut) {
    for (const { wall, a, b, id } of pieces) {
      const coordinates = [endAt(run, a), endAt(run, b)].map(draw);
      if (run.turned) coordinates.reverse();
      const own = id ? byId[id] as ThermalBridgeLinear : line;
      const values = { coordinates, length: syncThermalBridgeLinearLengthFromCoordinates({ coordinates }), ...linked(own, wall, mark) };
      if (id) { updates[id] = values; continue; }
      const { id: _id, _v, mark: _mark, own: _own, ...fields } = line as HeldLine & { id?: string; _v?: number };
      // An automatic name is given anew: another line can have it by now.
      addedTo.push(pieces.find((piece) => piece.id)?.id);
      added.push({ zoneId: host.zoneId, isPlaceholder: false, ...fields, ...values, type: 'ThermalBridgeLinear', name: line._nameAutoSync && !saved ? '' : freeName(line.name, taken) } as unknown as ElementDraft);
    }
  }
  return { updates, removed, added, addedTo, held: keep };
}
