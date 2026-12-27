// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Random work on one wall through the store: a bay or conservatory placed, changed and deleted, bridges suggested, drawn, changed and
// deleted by hand, undo, save and open, turn and mirror. A model of 10 cm cells, with the rule and none of the code's
// geometry, says after each step which line runs where. Longer: `WALL_CUT_RUNS=5000`, or one run: `WALL_CUT_SEED=17`.
import { describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, Element, ThermalBridgeLinear } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { proposeAutoThermalBridges } from '../../geometry/thermalBridge/autoThermalBridgePipeline';
import { createThermalBridgeLinearFromAutoProposal, enrichAutoThermalBridgeCandidates } from '../../geometry/thermalBridge/autoThermalBridgeCandidates';
import { deletionSet } from '../deletionSet';
import { drawHemieBundle, getHemieBundle, getHostSplit, hemieBundleHost, hemieBundleParameters } from '../hemieBundles';

type Store = ReturnType<typeof createGeometryStore>;
const L = 8;
const CELLS = 80;
const TOP = 2.8;
const all = (store: Store) => Object.values(store.getState().elementsById);

const random = (seed: number) => {
  let s = seed;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)), pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]! };
};

/** What a cell of the whole wall has at one height: the line's type and ψ, and which line it is a piece of. `own`: in an opening, and no piece in view had its values then. */
interface Cell { key: string; line: number; own?: boolean }
type Row = Array<Cell | null>;

function run(seed: number, steps: number): string[] {
  const { next, int, pick } = random(seed);
  /** The front wall, drawn from its other end. */
  const reversed = seed % 5 === 0;
  const log: string[] = [];
  const angle = (pick([0, 0, 17, 45, 133, 201.3]) * Math.PI) / 180;
  const at = (x: number, y: number) => ({ x: Math.round((1 + x * Math.cos(angle) - y * Math.sin(angle)) * 1e6) / 1e6, y: Math.round((2 + x * Math.sin(angle) + y * Math.cos(angle)) * 1e6) / 1e6 });
  let store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Zone 1', floorArea: 48, height: TOP, volume: 48 * TOP });
  const zoneId = store.getState().zones[0]!.id;
  const corners = [[0, 0], [L, 0], [L, 6], [0, 6]].map(([x, y]) => at(x!, y!));
  const ring = (z: number) => corners.map((p) => ({ ...p, z }));
  store.getState().addElements([
    ...['S', 'E', 'N', 'W'].map((name, i) => {
      const width = i % 2 ? 6 : L;
      return {
        zoneId, name, type: 'BuildingElementOpaque', parent_element: null, coordinates: (reversed && !i ? [corners[1]!, corners[0]!] : [corners[i]!, corners[(i + 1) % 4]!]).map((p) => ({ ...p, z: 0 })), width, height: TOP, area: width * TOP, pitch: 90,
        orientation360: (((180 - i * 90 - (angle * 180) / Math.PI) % 360) + 360) % 360, base_height: 0,
      };
    }),
    { zoneId, name: 'Floor', type: 'BuildingElementGround', parent_element: null, coordinates: ring(0) },
    { zoneId, name: 'Roof', type: 'BuildingElementOpaque', parent_element: null, pitch: 0, base_height: TOP, coordinates: ring(1) },
  ] as never);
  store.getState().seedHistory('load');

  let lineNumber = 0;
  let model: Record<number, Row> = { 0: Array(CELLS).fill(null), [TOP]: Array(CELLS).fill(null) };
  const pieces = () => all(store).filter((e): e is BuildingElementOpaque => e.type === 'BuildingElementOpaque' && !getHemieBundle(e) && /^S( |$)/.test(e.name));
  /** The wall's own line, from its pieces: the frame that the check reads in. */
  const frame = () => {
    const [a, b] = getHostSplit(pieces()[0]!)?.line ?? pieces()[0]!.coordinates;
    const length = Math.hypot(b!.x - a!.x, b!.y - a!.y);
    const [tx, ty] = [(b!.x - a!.x) / length, (b!.y - a!.y) / length];
    // A line end at the wall's end is read there: turns and saves round it to 1 mm each.
    const along = (d: number) => (Math.abs(d - L) < 0.005 ? L : Math.abs(d) < 0.005 ? 0 : d);
    return { read: (p: { x: number; y: number }) => ({ d: along((p.x - a!.x) * tx + (p.y - a!.y) * ty), out: (p.x - a!.x) * ty - (p.y - a!.y) * tx }), point: (d: number) => ({ x: a!.x + tx * d, y: a!.y + ty * d }) };
  };
  const standing = (z: number): boolean[] => {
    const { read } = frame();
    const out = Array<boolean>(CELLS).fill(false);
    for (const wall of pieces()) {
      if (z < wall.base_height! - 1e-6 || z > wall.base_height! + wall.height + 1e-6) continue;
      const [lo, hi] = wall.coordinates.map((p) => read(p).d).sort((p, q) => p - q) as [number, number];
      for (let i = 0; i < CELLS; i += 1) if ((i + 0.5) / 10 > lo && (i + 0.5) / 10 < hi) out[i] = true;
    }
    return out;
  };
  interface Seen { element: ThermalBridgeLinear; z: number; lo: number; hi: number; key: string }
  const keyOf = (e: Element) => `${String(e.extra_json?.junction_type)} ${(e as ThermalBridgeLinear).linear_thermal_transmittance}${/^Mine \d+/.exec(e.name)?.[0] ?? ''}`;
  /** The lines along the wall. */
  const seen = (elements = all(store)): Seen[] => {
    const { read } = frame();
    return elements.flatMap((element) => {
      if (element.type !== 'ThermalBridgeLinear') return [];
      const [a, b] = element.coordinates.map(read) as [{ d: number; out: number }, { d: number; out: number }];
      const z = element.coordinates[0].z;
      if (Math.abs(a.d - b.d) < 0.05 || Math.abs(a.out) > 0.05 || Math.abs(b.out) > 0.05 || (z !== 0 && z !== TOP)) return [];
      // A file holds the wall and its lines to the millimetre, each: 1.4 mm apart.
      if (Math.max(Math.abs(a.out), Math.abs(b.out)) > 0.0015) throw new Error(`${element.name} is ${a.out} m, ${b.out} m off the wall`);
      return [{ element, z, lo: Math.min(a.d, b.d), hi: Math.max(a.d, b.d), key: keyOf(element) }];
    });
  };
  const cellsOf = ({ lo, hi }: { lo: number; hi: number }) => Array.from({ length: Math.round(hi * 10) - Math.round(lo * 10) }, (_, i) => Math.round(lo * 10) + i);

  const nowStanding = (): Record<number, boolean[]> => ({ 0: standing(0), [TOP]: standing(TOP) });
  interface Stretch { from: number; to: number; line: number; key: string; shows: boolean }
  /** The cells side by side that are one piece of line, all in view or all held. */
  const stretches = (row: Row, walls: boolean[]) => row.reduce<Stretch[]>((out, cell, i) => {
    const last = out[out.length - 1];
    if (cell && last && last.to === i && last.line === cell.line && last.key === cell.key && last.shows === walls[i]) last.to = i + 1;
    else if (cell) out.push({ from: i, to: i + 1, line: cell.line, key: cell.key, shows: walls[i]! });
    return out;
  }, []);
  /** A cut or a join: what is held goes with the last piece of its line. */
  const stand = (before: Record<number, boolean[]>, held: Record<number, Set<number>>) => {
    for (const z of [0, TOP]) {
      const row = model[z]!;
      const alive = new Set(row.flatMap((cell, i) => (cell && before[z]![i] ? [cell.line] : [])));
      const left = row.map((cell, i) => (cell && (before[z]![i] || alive.has(cell.line) || held[z]!.has(cell.line)) ? { ...cell } : null));
      // A held stretch has the values of the pieces of its line in view: its own while one has them, else those of the nearest, then the longest.
      const parts = stretches(left, before[z]!);
      for (const part of parts) {
        const inView = parts.filter((other) => other.shows && other.line === part.line);
        if (part.shows || left[part.from]!.own || !inView.length || inView.some((other) => other.key === part.key)) continue;
        const gap = (other: Stretch) => Math.max(other.from - part.to, part.from - other.to);
        const [best] = inView.sort((p, q) => gap(p) - gap(q) || (q.to - q.from) - (p.to - p.from) || p.from - q.from);
        for (let i = part.from; i < part.to; i += 1) left[i]!.key = best!.key;
      }
      model[z] = left;
    }
  };
  /** The stretches of these lines are lines of their own. */
  const apart = (which: (z: number, line: number) => boolean) => {
    for (const z of [0, TOP]) {
      const row = model[z]!;
      model[z] = row.map((cell, i) => {
        if (!cell || !which(z, cell.line)) return cell;
        const last = i ? row[i - 1] : null;
        if (!last || last.line !== cell.line || last.key !== cell.key) lineNumber += 1;
        return { ...cell, line: lineNumber };
      });
    }
  };
  /** Lines with no wall at all: they stay held whatever is deleted, each stretch for itself. */
  const alone = (): Record<number, Set<number>> => {
    const walls = nowStanding();
    const visible = Object.fromEntries([0, TOP].map((z) => [z, new Set(model[z]!.flatMap((cell, i) => (cell && walls[z]![i] ? [cell.line] : [])))]));
    apart((z, line) => !visible[z]!.has(line));
    for (const z of [0, TOP]) {
      const parts = stretches(model[z]!, walls[z]!);
      for (const part of parts) for (let i = part.from; i < part.to; i += 1) {
        model[z]![i]!.own = !part.shows && visible[z]!.has(part.line) && !parts.some((other) => other.shows && other.line === part.line && other.key === part.key);
      }
    }
    return Object.fromEntries([0, TOP].map((z) => [z, new Set(model[z]!.flatMap((cell) => (cell && !visible[z]!.has(cell.line) ? [cell.line] : [])))]));
  };

  let held = alone();

  /** New lines beside an opening run on into it. */
  const added = (fresh: Seen[]) => {
    const walls = nowStanding();
    for (const { z, key, ...at } of fresh) { lineNumber += 1; for (const i of cellsOf(at)) model[z]![i] = { key, line: lineNumber }; }
    for (const from of ['before', 'after'] as const) {
      for (const { z, lo, hi, key } of fresh) {
        const row = model[z]!;
        const own = row[from === 'before' ? Math.round(hi * 10) - 1 : Math.round(lo * 10)]!;
        const step = from === 'before' ? 1 : -1;
        const first = from === 'before' ? Math.round(hi * 10) : Math.round(lo * 10) - 1;
        const inOpening = (i: number) => i >= 0 && i < CELLS && !walls[z]![i];
        if (!inOpening(first)) continue;
        const there = row[first];
        const same = (cell: Cell) => cell.key.split(' ')[0] === key.split(' ')[0];
        if (there) {
          // The stretch that is held there is this line's too, if it has no other piece on this side.
          if (same(there)) model[z] = row.map((cell) => (cell && cell.line === own.line ? { ...cell, line: there.line } : cell));
          continue;
        }
        for (let i = first; inOpening(i) && !row[i]; i += step) row[i] = { key, line: own.line };
      }
    }
  };

  const check = (step: string) => {
    const lines = seen();
    const walls = nowStanding();
    for (const z of [0, TOP]) {
      const now: Array<string | null> = Array(CELLS).fill(null);
      for (const line of lines.filter((l) => l.z === z)) {
        if (Math.abs(line.lo * 10 - Math.round(line.lo * 10)) > 0.02 || Math.abs(line.hi * 10 - Math.round(line.hi * 10)) > 0.02) throw new Error(`${step}: ${line.element.name} runs ${line.lo} to ${line.hi}`);
        if (Math.abs(line.element.length - (line.hi - line.lo)) > 0.0051) throw new Error(`${step}: ${line.element.name} is ${line.element.length} m long, drawn ${line.hi - line.lo}`);
        const host = line.element.parent_element;
        if (host && /^S( |$)/.test(host)) {
          const wall = pieces().find((p) => p.name === host)!;
          const [lo, hi] = wall.coordinates.map((p) => frame().read(p).d).sort((p, q) => p - q) as [number, number];
          if (line.lo < lo - 0.001 || line.hi > hi + 0.001) throw new Error(`${step}: ${line.element.name} runs past ${host}`);
        }
        for (const i of cellsOf(line)) {
          if (now[i]) throw new Error(`${step}: two lines at ${i / 10} m, height ${z}`);
          now[i] = line.key;
        }
      }
      const due = model[z]!.map((cell, i) => (cell && walls[z]![i] ? cell.key : null));
      const spans = (row: Array<string | null>) => row.flatMap((key, i) => (i && row[i - 1] === key ? [] : [`${i / 10}:${key ?? '-'}`])).join(' ');
      if (spans(now) !== spans(due)) throw new Error(`${step}: height ${z}\n  is  ${spans(now)}\n  due ${spans(due)}`);
    }
  };

  const suggest = () => {
    const { elementsById, floors } = store.getState();
    const drafts = enrichAutoThermalBridgeCandidates(proposeAutoThermalBridges(all(store), floors, 0), { elements: all(store), floors }).filter((c) => c.status === 'new' && !c.addabilityError)
      .map((c) => createThermalBridgeLinearFromAutoProposal(c, elementsById, floors)) as unknown as ThermalBridgeLinear[];
    // Suggested to the centimetre; put on the wall, so that the check can be to the millimetre.
    const { read, point } = frame();
    for (const draft of drafts) {
      if (draft.coordinates.every((p) => Math.abs(read(p).out) < 0.02)) draft.coordinates = draft.coordinates.map((p) => ({ ...p, ...point(Math.round(read(p).d * 10) / 10) })) as typeof draft.coordinates;
    }
    // Suggest offers a whole line also where a shorter one stands: the assessor leaves that one out.
    const wanted = drafts.filter((draft) => {
      const [a, b] = draft.coordinates.map(read).sort((p, q) => p.d - q.d) as [{ d: number; out: number }, { d: number; out: number }];
      const row = model[draft.coordinates[0].z];
      return !row || Math.max(Math.abs(a.out), Math.abs(b.out)) > 0.02 || b.d - a.d < 0.05 || !cellsOf({ lo: Math.max(a.d, 0), hi: Math.min(b.d, L) }).some((i) => row[i] && standing(draft.coordinates[0].z)[i]);
    });
    const lines = seen(wanted);
    if (wanted.length) store.getState().addElements(wanted as never);
    return { lines, some: wanted.length > 0 };
  };
  const anchor = () => all(store).find((e) => getHemieBundle(e)?.role === 'front-wall');
  const size = () => {
    const a = int(0, CELLS - 12);
    const b = next() < 0.1 ? CELLS : int(a + 10, Math.min(CELLS, a + 45));
    return [a / 10, b / 10] as const;
  };
  const tall = () => pick([undefined, undefined, 2.4, 2.1]);
  const place = (kind: 'bay' | 'conservatory') => {
    const [a, b] = size();
    const wallHeight = tall();
    const was = anchor();
    const parameters = kind === 'bay'
      ? { ...(was ? hemieBundleParameters(was, all(store)) : { depth: 0.4 }), centre: Math.round((a + b) * 50) / 100, openingWidth: Math.round((b - a) * 100) / 100, frontWidth: undefined, wallHeight }
      : { ...(was ? hemieBundleParameters(was, all(store)) : { conservatoryType: 'non-separated', dwarfWallHeight: 0.5, roofGlazingFraction: 0.5 }), footprint: [{ along: a, out: 0 }, { along: a, out: 2 }, { along: b, out: 2 }, { along: b, out: 0 }], wallHeight };
    const host = was ? hemieBundleHost(was, all(store))! : pieces()[0]!;
    const result = drawHemieBundle(store.getState(), kind, host, parameters as never, was);
    return `${was ? 'change' : 'place'} ${kind} ${a}-${b} ${wallHeight ?? 'full'}: ${'problem' in result ? result.problem : 'ok'}`;
  };

  const past: Array<{ model: typeof model; held: typeof held }> = [];
  for (let n = 0; n < steps; n += 1) {
    const before = nowStanding();
    const [wasModel, wasHeld] = [structuredClone(model), held];
    const count = store.getState().historyIndex;
    const part = anchor();
    const op = pick(['place', 'place', 'place', 'place', 'delete part', 'suggest', 'suggest', 'psi', 'type', 'name', 'length', 'delete line', 'draw line', 'undo', 'open', 'turn', 'mirror']);
    let said: string = op;
    try {
      if (op === 'place') {
        said = place(part ? getHemieBundle(part)!.kind as 'bay' : pick(['bay', 'conservatory']));
        if (!said.endsWith(': ok')) { log.push(said); check(said); continue; }
        stand(before, held);
        held = alone();
      } else if (op === 'delete part') {
        if (!part) continue;
        store.getState().removeElements(deletionSet(store.getState().elementsById, [part.id]).ids);
        stand(before, held);
        // With the wall whole, each line on it is a line of its own.
        apart(() => true);
        held = alone();
      } else if (op === 'suggest' || op === 'draw line') {
        let fresh: Seen[];
        // Any new line of the house has the wall's lines cut again.
        let some = true;
        if (op === 'draw line') {
          const z = pick([0, TOP]);
          const free = standing(z).map((ok, i) => ok && !model[z]![i]);
          const starts = free.flatMap((ok, i) => (ok && (i === 0 || !free[i - 1] || next() < 0.05) ? [i] : []));
          if (!starts.length) continue;
          const a = pick(starts);
          let b = a;
          while (b < CELLS && free[b]) b += 1;
          if (next() < 0.4) b = int(a + 1, b);
          if (b - a < 2) continue;
          // A piece of wall for each line: one drawn across two pieces is cut.
          const { point } = frame();
          const ends = [a, b].map((i) => ({ ...point(i / 10), z }));
          if (next() < 0.5) ends.reverse();
          const wall = pieces().find((p) => {
            const [lo, hi] = p.coordinates.map((q) => frame().read(q).d).sort((q, r) => q - r) as [number, number];
            return lo <= a / 10 + 0.01 && hi >= a / 10 + 0.09 && z >= p.base_height! - 1e-6 && z <= p.base_height! + p.height + 1e-6;
          })!;
          said = `draw ${a / 10}-${b / 10} at ${z}`;
          const line = {
            zoneId: wall.zoneId, name: '', type: 'ThermalBridgeLinear', parent_element: wall.name, linear_thermal_transmittance: Math.round(next() * 1000) / 1000, length: (b - a) / 10, coordinates: ends,
            extra_json: { junction_type: z ? 'E14' : 'E5', thermal_bridge_source: { host_wall_id: wall.id } },
          };
          fresh = seen([line] as never);
          store.getState().addElements([line] as never);
        } else ({ lines: fresh, some } = suggest());
        // A line deleted beside the opening is gone from it too before the new one runs in.
        if (some) {
          stand(nowStanding(), held);
          added(fresh);
          held = alone();
        }
      } else if (op === 'psi' || op === 'type' || op === 'name' || op === 'length' || op === 'delete line') {
        const lines = seen();
        if (!lines.length) continue;
        const line = pick(lines);
        if (op === 'length') {
          // The line's second point, drawn nearer the first.
          const { read, point } = frame();
          const [cells, second] = [cellsOf(line), read(line.element.coordinates[1]!).d];
          const less = int(1, 8);
          if (cells.length < less + 2) continue;
          const last = second > line.lo + 0.05;
          store.getState().updateElement(line.element.id, { coordinates: [line.element.coordinates[0], { ...point(last ? line.hi - less / 10 : line.lo + less / 10), z: line.z }] } as Partial<Element>);
          for (const i of last ? cells.slice(-less) : cells.slice(0, less)) model[line.z]![i] = null;
        } else if (op === 'psi') store.getState().updateElement(line.element.id, { linear_thermal_transmittance: Math.round(next() * 1000) / 1000 } as Partial<Element>);
        if (op === 'delete line') store.getState().removeElement(line.element.id);
        else if (op === 'type') store.getState().updateElement(line.element.id, { extra_json: { ...line.element.extra_json, junction_type: line.z ? 'E10' : 'E21' } } as Partial<Element>);
        else if (op === 'name') store.getState().updateElement(line.element.id, { name: `Mine ${lineNumber += 1}`, _nameAutoSync: false } as Partial<Element>);
        const now = store.getState().elementsById[line.element.id];
        const to = now ? keyOf(now) : null;
        if (op !== 'length') for (const i of cellsOf(line)) model[line.z]![i] = to ? { ...model[line.z]![i]!, key: to } : null;
        said = `${op} ${line.lo.toFixed(1)}-${line.hi.toFixed(1)} at ${line.z}`;
      } else if (op === 'undo') {
        const last = past.pop();
        if (!last) continue;
        store.getState().undo();
        model = last.model;
        held = last.held;
        check(said);
        if (next() < 0.5) {
          store.getState().redo();
          store.getState().undo();
          check('redo and undo');
        }
        log.push(said);
        continue;
      } else if (op === 'open') {
        const csv = store.getState().generateCSV();
        store = createGeometryStore({ defaultDefaultsPath: null });
        store.getState().loadFromCSV(csv);
        past.length = 0;
        check(said);
        log.push(said);
        continue;
      } else if (op === 'turn') {
        store.getState().rotateSelectedElements(all(store).map((e) => e.id), pick([90, 180, 13.7]));
      } else {
        store.getState().mirrorSelectedElements(all(store).map((e) => e.id), pick(['left-right', 'top-bottom']));
        // The wall runs on from its other end.
        for (const z of [0, TOP]) model[z]!.reverse();
      }
      log.push(said);
      store.getState().saveToHistory(op);
      const recorded = store.getState().historyIndex - count;
      if (recorded > 1) throw new Error(`${said}: ${recorded} undo steps`);
      if (recorded) past.push({ model: wasModel, held: wasHeld });
      check(said);
    } catch (error) {
      throw new Error(`run ${seed}: ${error instanceof Error ? error.message : String(error)}\n  after ${log.join(' | ')}${log[log.length - 1] === said ? '' : ` | ${said}`}`);
    }
  }
  return log;
}

describe('thermal bridge lines on a wall with a bay or conservatory', () => {
  const only = process.env.WALL_CUT_SEED;
  const [first, runs] = only ? [Number(only), 1] : [1, Number(process.env.WALL_CUT_RUNS ?? 40)];
  it(`${runs} random runs: each line runs where its wall does`, () => {
    const problems: string[] = [];
    let steps = 0;
    for (let seed = first; seed < first + runs; seed += 1) {
      try { steps += run(seed, 14).length; } catch (error) { problems.push((error as Error).message); }
    }
    if (process.env.WALL_CUT_RUNS || only) console.log(`${runs} runs, ${steps} steps, ${problems.length} problems\n${problems.sort((a, b) => a.length - b.length).slice(0, 6).join('\n')}`);
    expect(problems.slice(0, 3)).toEqual([]);
  }, 3_600_000);
});
