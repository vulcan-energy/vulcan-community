// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { fitRoof, roofFaults, stepInside, type FitRoofInput, type RoofEdgeType } from '../fitRoof';
import { getHemieBundle, getHemieBundleMembers } from '../hemieBundles';
import { abutsNeverValid, drawRoofPart, edgeChoices, roofOutline, roofParameters, type RoofParameters } from '../roofPart';
import { nextEdgeType } from '../../components/canvas/RoofPartChips';
import { detachHemieBundle } from '../hemieBundles';
import { CURRENT_VULCAN_WRITER, OPEN_FIXES, withWriterRow } from '../../geometry/io/openFixes';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { wall } from './fittedRoofFixtures';
import { createGeometryStore } from '../../stores/geometryStore';
import { energyEditorIssue } from '../../components/canvas/elementsZonesPanelModel';
import { dismissUndoToast } from '../undoToast';
import { registerFakeFabricPresets } from './fakeFabricPresets';
import { storeyOf } from './support/roofRoomSweep';
import { compactElementMessage } from '../../geometry/validation/types';
import { validateElementCore } from '../../geometry/validation/validateElement';
import { canonicalGeometrySchemaPort } from '../geometrySchemaPort';
import { elementIssueActions } from '../elementIssueActions';
import { buildDormerBundleDraft } from '../dormerGeometry';
import { isRoofPlane } from '../roofElement';
import { getElementEffectiveArea } from '../elementArea';
import { fitWallEdgeToRoofs, wallShapeCommit, wallShapePatch } from '../wallShapePatch';
import type { BuildingElementOpaque } from '../../geometry/types';

registerFakeFabricPresets();

type Store = ReturnType<typeof createGeometryStore>;
type Plan = Array<[string, [number, number]]>;

// A Z of two 8 × 6 wings that overlap by 2 m, every wall eaves at 45°: the fit drops a slope to its eaves inside the
// house. Gable 'B' gives a roof with no fault but an open step: no one wall gives a sound roof.
const Z: Plan = [['A', [0, 0]], ['B', [8, 0]], ['C', [8, 5]], ['D', [14, 5]], ['E', [14, 11]], ['F', [6, 11]], ['G', [6, 6]], ['H', [0, 6]]];
// A hexagon with a step, its first three walls eaves at 35°: the slope from A rises past the ridge; eaves E clears it.
const PAST: Plan = [['A', [3.3, 1.1]], ['B', [6.55, -6.21]], ['C', [13.68, -3.04]], ['D', [12.38, -0.11]], ['E', [12.93, 0.13]], ['F', [10.97, 4.52]]];
// A house with a turned bay on its east end at 35°, its gables C and D: the slope from E runs on over the house and stands
// 2 m above its front slope, past the main ridge; eaves C clears it.
const RAISED: Plan = [['A', [4.8, -1.6]], ['B', [14.7, -1.6]], ['C', [14.7, -0.1]], ['D', [15.8, 0]], ['E', [15.46, 3.78]], ['F', [14.53, 3.7]], ['G', [4.8, 3.7]]];
// An L whose second cut drops a slope to its eaves inside the house; the fit draws the first.
const L: Plan = [['A', [0, 0]], ['B', [8, 0]], ['C', [8, 8]], ['D', [5, 8]], ['E', [5, 5]], ['F', [0, 5]]];
// A 10 × 8 house.
const BOX: Plan = [['A', [0, 0]], ['B', [10, 0]], ['C', [10, 8]], ['D', [0, 8]]];
// A canted bay on the east end, every wall eaves at 45°: the bay's two slopes meet at a ridge carried on into the main roof.
const BAY: Plan = [['A', [0, 0]], ['B', [8, 0]], ['C', [9.73, 1]], ['D', [8, 3.999]], ['E', [8, 6.6]], ['F', [0, 6.6]]];
// A house with gables front and rear and a triangular bay on its east wall, both bay walls gables, at 45°: no slope
// covers the bay, and no one wall changed draws it sound.
const TRI: Plan = [['A', [0, 0]], ['B', [8, 0]], ['C', [8, 2]], ['D', [9.5, 3.5]], ['E', [8, 5]], ['F', [8, 6.6]], ['G', [0, 6.6]]];

// A house with a turned part on its west side at 45°, from the fit inputs recorded in the editor: the fit refuses it, as no
// slope covers the part beside D.
const BARE_REFUSED: Plan = [['A', [4.3, -0.9]], ['B', [6.28, 8.39]], ['C', [-1.35, 10.01]], ['D', [-1.94, 7.28]], ['E', [-5.46, 4.99]], ['F', [-3.33, 1.72]], ['G', [-3.08, 1.88]], ['H', [-3.33, 0.72]]];

const input = (plan: Plan, edges: RoofEdgeType[]): FitRoofInput => ({ ring: plan.map(([, [x, y]]) => ({ x, y })), edges, pitch: 45 });
const all = (store: Store) => Object.values(store.getState().elementsById);
const anchorOf = (store: Store) => all(store).find((e) => roofParameters(e))!;
/** The roof saved as drawn: as the assessor's plane edits save it. */
const asDrawn = (store: Store, a = anchorOf(store)) => store.getState().updateElement(a.id, { extra_json: { ...a.extra_json, hemie_bundle: { ...getHemieBundle(a)!, parameters: { ...roofParameters(a)!, drawn: true } } } } as never);
const planes = (store: Store) => all(store).filter((e) => getHemieBundle(e)?.kind === 'roof' && (e.coordinates?.length ?? 0) >= 3);

/** The house on `plan` with a roof part over it, as the Roof tool draws it: every wall eaves, or as `edges` says. */
function housed(plan: Plan, more: Omit<Partial<RoofParameters>, 'edges'> & { edges?: RoofEdgeType[] } = {}): Store {
  const { store, problem } = drawnOn(plan, more);
  if (problem) throw new Error(problem);
  return store;
}

/** `housed`, with the draw's refusal, if any. */
function drawnOn(plan: Plan, { edges, at = { x: 4, y: 3 }, ...more }: Omit<Partial<RoofParameters>, 'edges'> & { edges?: RoofEdgeType[] } = {}): { store: Store; problem?: string } {
  const store = createGeometryStore();
  store.getState().addZone({ name: 'Zone 1', floorArea: 80, height: 2.5, volume: 200 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements(plan.map(([name, a], i) => ({ ...wall(name, a, plan[(i + 1) % plan.length]![1]), id: undefined, zoneId })) as never);
  const placed = drawRoofPart(store.getState(), { level: 0, at, edges: Object.fromEntries(plan.map(([name], i) => [name, edges?.[i] ?? 'eaves'])), ...more } as RoofParameters);
  if ('problem' in placed) return { store, problem: placed.problem };
  store.getState().saveToHistory();
  dismissUndoToast();
  return { store };
}

/** The roof's red rows in the Elements panel and the Run blockers list (`energyEditorIssue`), each as the row shows it. */
const redRows = (store: Store) => planes(store).flatMap((e) => {
  const issue = energyEditorIssue(e, (x) => store.getState().validateElement(x), null, (x) => store.getState().validateElementOwn(x));
  return issue && getHemieBundle(e) ? [compactElementMessage(issue.message, e)] : [];
});

/**
 * The wall type a row names set as the assessor sets it: a click on the wall's chip on the plan, as the canvas commits it
 * (`RoofPartChips`), until the chip reads the type. A click Vulcan refuses changes nothing, so the test fails on it.
 */
function clickTo(store: Store, name: string, to: RoofEdgeType): void {
  for (let k = 0; k < 4; k += 1) {
    // The roof part with the wall: its chip is on the plan when the part is selected.
    const anchor = all(store).find((e) => {
      const q = roofParameters(e);
      const o = q && roofOutline(all(store), q);
      return o && !('problem' in o) && o.edges.some((x) => x.wall === name);
    });
    const p = anchor && roofParameters(anchor)!;
    const outline = p && roofOutline(all(store), p);
    if (!anchor || !p || !outline || 'problem' in outline) throw new Error(`No roof part is on ${name}`);
    const chip = edgeChoices(all(store), outline, p, (type, e) => nextEdgeType(type, !abutsNeverValid(p, e))).find((c) => c.walls.includes(name));
    if (!chip) throw new Error(`No chip names ${name}`);
    if (chip.type === to) return;
    const drawn = drawRoofPart(store.getState(), { ...p, edges: chip.edges }, anchor);
    if ('problem' in drawn) throw new Error(drawn.problem);
  }
  throw new Error(`The chip of ${name} does not come to ${to}`);
}

/**
 * The fix a row names, done as the assessor does it (`clickTo`): walls named together are one chip on the plan, so a click on
 * the first sets them all; each then reads the type.
 */
function doFix(store: Store, row: string): void {
  const [, names, to] = row.match(/Set (.+) to (eaves|gable|half-hip|abuts), or /) ?? [];
  if (!names) throw new Error(`No wall to set in: ${row}`);
  const walls = names.split(' and ');
  clickTo(store, walls[0]!, to as RoofEdgeType);
  const p = roofParameters(anchorOf(store))!;
  const outline = roofOutline(all(store), p);
  if (!outline || 'problem' in outline) throw new Error('No roof outline');
  const types = Object.fromEntries(edgeChoices(all(store), outline, p, (t) => t).flatMap((c) => c.walls.map((w) => [w, c.type])));
  expect(walls.map((w) => [w, types[w]])).toEqual(walls.map((w) => [w, to]));
}

describe('roofFaults: what is wrong with a roof, the check the fit chooses by and the issue names', () => {
  beforeEach(() => dismissUndoToast());

  it('reads the faults of the roof the fit draws, and none once one wall is a gable', () => {
    const faulty = fitRoof(input(Z, Array(8).fill('eaves')));
    const sound = fitRoof(input(Z, ['eaves', 'gable', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves']));
    if ('problem' in faulty || 'problem' in sound) throw new Error('refused');
    // The check reads the whole roof: the slope from C also runs past the ridge, and stands over the roof beside it.
    expect(roofFaults(input(Z, Array(8).fill('eaves')), faulty)).toEqual([{ kind: 'inside', edge: 1 }, { kind: 'past', edge: 2 }, { kind: 'step', edge: 2 }]);
    expect(roofFaults(input(Z, ['eaves', 'gable', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves']), sound)).toEqual([]);
  });

  it('eaves inside the house are read along the whole eaves line, where the fit leaves a corner on it: the fit draws the sound cut', () => {
    // A hipped part turned 45° on an eaves wall at 12.8°. The first cut runs the main slope across the part's mouth, its eaves
    // in corners where the part's hips meet it, and the part's slopes stand 0.23 m above it at the middle corner only.
    const ring = [[-2.58, 6.08], [0, 0], [7.36, 3.13], [4.79, 9.2], [2.48, 8.22], [0.63, 8.97], [-0.12, 7.12]].map(([x, y]) => ({ x: x!, y: y! }));
    const part: FitRoofInput = { ring, edges: Array(7).fill('eaves'), pitch: 12.8 };
    // The roof an earlier fit drew on that cut (to the millimetre): each slope's wall and corners.
    const first = {
      faces: ([
        [0, [[-2.58, 6.08, 0], [0, 0, 0], [1.748, 4.329, 0.75]]],
        [1, [[0, 0, 0], [7.36, 3.13, 0], [3.038, 4.876, 0.749], [1.748, 4.329, 0.75]]],
        [2, [[7.36, 3.13, 0], [4.79, 9.2, 0], [3.038, 4.876, 0.749]]],
        [6, [[-0.119, 7.122, 0], [-2.58, 6.08, 0], [1.748, 4.329, 0.75], [3.038, 4.876, 0.749], [4.79, 9.2, 0], [2.477, 8.221, 0], [2.371, 8.176, 0], [1.179, 7.672, 0], [0.554, 7.407, 0]]],
        [4, [[2.477, 8.221, 0], [0.63, 8.97, 0], [1.179, 7.672, 0.226]]],
        [5, [[0.63, 8.97, 0], [-0.119, 7.122, 0], [1.179, 7.672, 0.226]]],
      ] as Array<[number, number[][]]>).map(([edge, corners]) => ({ edge, upper: false, pitch: 12.8, ring: corners.map(([x, y, z]) => ({ x: x!, y: y!, z: z! })) })),
      drawnCut: [[[-2.58, 6.08], [0, 0], [7.36, 3.13], [4.79, 9.2]], [[2.477, 8.221], [0.63, 8.97], [-0.119, 7.122]]].map((w) => w.map(([x, y]) => ({ x: x!, y: y! }))),
    };
    const fit = fitRoof(part);
    if ('problem' in fit) throw new Error(fit.problem);
    expect(roofFaults(part, first)).toEqual([{ kind: 'inside', edge: 6 }]);
    expect(roofFaults(part, fit)).toEqual([]);
  });

  it('a room floor in two pieces, or with pieces that overlap, is a fault', () => {
    const square = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
    const box = input([['A', [0, 0]], ['B', [4, 0]], ['C', [4, 4]], ['D', [0, 4]]], ['eaves', 'gable', 'eaves', 'gable']);
    const fit = fitRoof(box);
    if ('problem' in fit) throw new Error(fit.problem);
    expect(roofFaults(box, fit, { floor: [square(0, 0, 2), square(2, 0, 2)] })).toEqual([]);
    expect(roofFaults(box, fit, { floor: [square(0, 0, 1), square(3, 3, 1)] })).toEqual([{ kind: 'floor' }]);
    expect(roofFaults(box, fit, { floor: [square(0, 0, 2), square(1, 0, 2)] })).toEqual([{ kind: 'floor' }]);
  });

  it('a roof with a fault stops the run; a wall is named where setting it gives a roof the check passes', () => {
    const store = housed(Z);
    expect(redRows(store)).toEqual(['The slope from B drops to its eaves inside the house. Set B to gable, or change the roof planes.']);
    // B set to gable has no fault: its slopes stand 1 m and 2 m above the roof beside them on B's line, a gable wall.
    const gableB = input(Z, ['eaves', 'gable', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves']);
    const fit = fitRoof(gableB);
    if ('problem' in fit) throw new Error(fit.problem);
    expect([roofFaults(gableB, fit), stepInside(gableB, fit)]).toEqual([[], true]);
    // As the assessor does it: B's chip clicked to gable.
    doFix(store, redRows(store)[0]!);
    expect(redRows(store)).toEqual([]);
  });

  // A part turned 45° on the middle of an eaves wall, its end a gable or half-hip: the triangle of it past the main part
  // takes two slopes that meet at a ridge, with its gable on Part End. Part End set to eaves is sound too.
  it.each([[[8, 6.6], [2, 3]], [[10, 6.6], [3, 4]]] as Array<[[number, number], [number, number]]>)('a %s house with a %s part turned 45°, its end a gable or half-hip: sound, and sound with Part End set to eaves, at each bearing and pitch', (main, part) => {
    for (const roof of ['gabled', 'half-hip'] as const) for (const deg of [0, 23, 137]) for (const pitchChoice of [30, 45]) {
      const { walls, edges } = storeyOf({ main, part, on: 'eaves wall', at: 'centre', th: 45, deg, roof });
      const plan: Plan = walls.map(({ name, a }) => [name, a]);
      // A point in the main part, a metre in from its end, turned with the plan.
      const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
      const store = housed(plan, { edges: walls.map(({ name }) => (edges[name] ?? 'eaves') as RoofEdgeType), at: { x: c - (s * main[1]) / 2, y: s + (c * main[1]) / 2 }, pitchChoice, ...(roof === 'half-hip' ? { halfHipHeight: 1.2 } : {}) });
      const at = `${roof} at ${deg}°, ${pitchChoice}°`;
      expect([at, redRows(store)]).toEqual([at, []]);
      const p = roofParameters(anchorOf(store))!;
      const drawn = drawRoofPart(store.getState(), { ...p, edges: { ...p.edges, 'Part End': 'eaves' }, outline: undefined }, anchorOf(store));
      expect([at, 'problem' in drawn ? drawn.problem : null, redRows(store)]).toEqual([at, null, []]);
    }
  });

  it('a canted bay\'s two slopes meet at a ridge carried on into the main roof: sound, its eaves on its walls', () => {
    const store = housed(BAY);
    expect(redRows(store)).toEqual([]);
  });

  it('a wall in line with the next is set with it: the row names both, and one click on their chip clears it', () => {
    // Z with its D wall in two pieces in line with C: the fit draws C, D1 and D2 as one eaves line.
    const plan: Plan = [['A', [0, 0]], ['B', [8, 0]], ['C', [8, 5]], ['D1', [11, 5]], ['D2', [14, 5]], ['E', [14, 11]], ['F', [6, 11]], ['G', [6, 6]], ['H', [0, 6]]];
    const store = housed(plan, { edges: ['gable', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves'] });
    expect(redRows(store)).toEqual(['The slope from B drops to its eaves inside the house. Set C and D1 to gable, or change the roof planes.']);
    doFix(store, redRows(store)[0]!);
    expect(redRows(store)).toEqual([]);
  });

  it('a slope past its ridge names the wall to set; a plane drawn in the roof part\'s place clears the row', () => {
    const store = housed(TRI, { edges: ['gable', 'eaves', 'gable', 'gable', 'eaves', 'gable', 'eaves'], pitchChoice: 45 });
    expect(redRows(store)).toEqual(['The slope from G rises past the ridge. Set C to eaves, or change the roof planes.']);
    const fixed = housed(TRI, { edges: ['gable', 'eaves', 'gable', 'gable', 'eaves', 'gable', 'eaves'], pitchChoice: 45 });
    doFix(fixed, redRows(fixed)[0]!);
    expect(redRows(fixed)).toEqual([]);
    // Or the roof part goes, and a heated plane drawn by hand takes its place.
    for (const e of getHemieBundleMembers(all(store), getHemieBundle(anchorOf(store))!.bundle_id)) store.getState().removeElement(e.id);
    store.getState().addElements([{ name: 'Pitched Roof', type: 'BuildingElementOpaque', zoneId: store.getState().zones[0]!.id, pitch: 30, orientation360: 180, base_height: 2.5, is_unheated_pitched_roof: false,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }, { x: 8, y: 6.6, z: 0 }, { x: 0, y: 6.6, z: 0 }] }] as never);
    expect(all(store).some((e) => roofParameters(e))).toBe(false);
    expect(Object.values(store.getState().elementsById).flatMap((e) => store.getState().validateElement(e).issues.map((i) => i.message))
      .filter((m) => /inside the house|roof planes/.test(m))).toEqual([]);
  });

  it('a saved model opens with its faulty roof as it was saved, and the row names it', () => {
    const store = housed(Z);
    const before = planes(store).map((e) => [e.name, e.coordinates]);
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(store.getState().generateCSV());
    expect(notices.join('\n')).not.toMatch(/drew 'Roof 1' again|Roof 1.*again/);
    expect(planes(opened).map((e) => [e.name, e.coordinates])).toEqual(before);
    expect(redRows(opened)).toEqual(['The slope from B drops to its eaves inside the house. Set B to gable, or change the roof planes.']);
    doFix(opened, redRows(opened)[0]!);
    expect(redRows(opened)).toEqual([]);
  });

  it('a slope past its ridge stops the run and names the wall to set; set so, the row goes', () => {
    const store = housed(PAST, { edges: ['eaves', 'eaves', 'eaves', 'gable', 'gable', 'gable'], at: { x: 9, y: -1 }, pitchChoice: 35 });
    expect(redRows(store)).toEqual(['The slope from A rises past the ridge. Set E to eaves, or change the roof planes.']);
    // F set to eaves, which an earlier search named, is no fix: its slope runs past the ridge and stands over the roof beside it.
    const eavesF = { ...input(PAST, ['eaves', 'eaves', 'eaves', 'gable', 'gable', 'eaves']), pitch: 35 };
    const fitF = fitRoof(eavesF);
    if ('problem' in fitF) throw new Error(fitF.problem);
    expect(roofFaults(eavesF, fitF).map((f) => f.kind)).toEqual(['past', 'step']);
    doFix(store, redRows(store)[0]!);
    expect(redRows(store)).toEqual([]);
  });

  it('a part with no slope is refused with the wall that, set to eaves, draws a roof the check passes', () => {
    // A slope past its ridge is refused the same way (roofPart.test, monoRoofOneWing.test).
    const edges: RoofEdgeType[] = ['gable', 'gable', 'eaves', 'gable', 'gable', 'gable', 'gable', 'eaves'];
    const eaves = (wall?: string) => drawnOn(BARE_REFUSED, { edges: BARE_REFUSED.map(([name], i) => (name === wall ? 'eaves' : edges[i]!)), at: { x: -0.99, y: 4.26 }, pitchChoice: 45 });
    expect(eaves().problem).toBe('No slope covers the part of the roof beside D. Set E to eaves, or draw the roof planes.');
    // D, which an earlier refusal named: the roof is drawn with a fault.
    const was = eaves('D');
    expect([was.problem, redRows(was.store)]).toEqual([undefined, ['The slope from C drops to its eaves on a gable wall. Set G to eaves, or change the roof planes.']]);
    const fixed = eaves('E');
    expect([fixed.problem, redRows(fixed.store)]).toEqual([undefined, []]);
  });

  it('a slope carried over another part of the house above the slope across from it is raised, whatever the cut; set so, the row goes', () => {
    // The slope from E runs on over the house and stands 2 m above the front slope, past the main ridge (1.86 m). Main's
    // cut read it at A's eaves; this cut is read across the house.
    const store = housed(RAISED, { edges: ['eaves', 'eaves', 'gable', 'gable', 'eaves', 'eaves', 'eaves'], at: { x: 8, y: 1 }, pitchChoice: 35 });
    expect(redRows(store)).toEqual(['The slope from E rises past the ridge. Set D to eaves, or change the roof planes.']);
    // G set to gable, which an earlier search named, is no fix: the slope from E still runs past the ridge.
    const gableG = { ...input(RAISED, ['eaves', 'eaves', 'gable', 'gable', 'eaves', 'eaves', 'gable']), pitch: 35 };
    const fitG = fitRoof(gableG);
    if ('problem' in fitG) throw new Error(fitG.problem);
    expect(roofFaults(gableG, fitG).map((f) => f.kind)).toContain('past');
    doFix(store, redRows(store)[0]!);
    expect(redRows(store)).toEqual([]);
    const eavesC = { ...input(RAISED, ['eaves', 'eaves', 'eaves', 'gable', 'eaves', 'eaves', 'eaves']), pitch: 35 };
    const fitC = fitRoof(eavesC);
    if ('problem' in fitC) throw new Error(fitC.problem);
    expect([roofFaults(eavesC, fitC), stepInside(eavesC, fitC)]).toEqual([[], false]);
  });

  it('a roof over an eaves wall above its eaves is raised: another wall\'s slope over it', () => {
    // The slope from C carried on over A, eaves both: at A the roof is C's slope, 4 m above A's own.
    const box = input([['A', [0, 0]], ['B', [4, 0]], ['C', [4, 4]], ['D', [0, 4]]], ['eaves', 'gable', 'eaves', 'gable']);
    const fromC = { edge: 2, upper: false, pitch: 45, ring: [{ x: 0, y: 0, z: 4 }, { x: 4, y: 0, z: 4 }, { x: 4, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }] };
    expect(roofFaults(box, { faces: [fromC] }).map((f) => [f.kind, f.edge])).toContainEqual(['raised', 0]);
  });

  it('a part on the gable end that opens into the house, with no wall there, leaves an open step at each bearing', () => {
    // An 8 × 5 house with a 4.5 × 2 part turned 10° at the start of its east gable, gabled at 35°: the part's roof stands above
    // the main roof where the part opens into the house. No wall runs there, so nothing exempts the step.
    const plan: Plan = [['Front', [0, 0]], ['Part A', [8, 0]], ['Part End', [12.43, 0.78]], ['Part B', [12.08, 2.75]], ['East', [8, 2.03]], ['Rear', [8, 5]], ['West', [0, 5]]];
    for (const bearing of [0, 23]) {
      const t = (bearing * Math.PI) / 180;
      const turnedPlan = plan.map(([n, [x, y]]): Plan[number] => [n, [Math.round((x * Math.cos(t) - y * Math.sin(t)) * 100) / 100, Math.round((x * Math.sin(t) + y * Math.cos(t)) * 100) / 100]]);
      const box = { ...input(turnedPlan, ['eaves', 'eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable']), pitch: 35 };
      const fit = fitRoof(box);
      if ('problem' in fit) throw new Error(fit.problem);
      expect([bearing, stepInside(box, fit)]).toEqual([bearing, true]);
    }
  });

  it('a gap balanced by an overlap is both: the areas alone add up', () => {
    const box = input([['A', [0, 0]], ['B', [4, 0]], ['C', [4, 4]], ['D', [0, 4]]], ['eaves', 'gable', 'gable', 'gable']);
    const face = (y0: number, y1: number) => ({ edge: 0, upper: false, pitch: 45, ring: [{ x: 0, y: y0, z: y0 }, { x: 4, y: y0, z: y0 }, { x: 4, y: y1, z: y1 }, { x: 0, y: y1, z: y1 }] });
    expect(roofFaults(box, { faces: [face(0, 3), face(2, 3)] }).map((f) => f.kind)).toEqual(['gap', 'overlap']);
    expect(roofFaults(box, { faces: [face(0, 2), face(2, 4)] })).toEqual([]);
  });

  // One test per fixture file: together they open some 180 models, more than the gate's 20 s budget for one test.
  const fixtureRoot = join(import.meta.dirname, '../../../../..');
  const fixtureCsvs = ['apps/cli/src/__tests__/fixtures', 'crates/vulcan-model-transform/tests/fixtures', 'packages/geometry-editor/src/geometry/__fixtures__']
    .flatMap((d) => readdirSync(join(fixtureRoot, d), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.csv')).map((f) => join(d, f)));
  // Converter inputs with no plan, and a file the open refuses with its fix, have no roof to read.
  const notOpened = ['apps/cli/src/__tests__/fixtures/bungalow_conservatory_kept_wall.csv', ...['battery', 'combi_boiler', 'elec_boiler', 'lpg_combi_boiler', 'secondary_heating']
    .map((f) => `crates/vulcan-model-transform/tests/fixtures/epc_full_input/new_build/${f}.csv`)];
  // Each the same roof main draws, with an open step or a slope past the ridge (the roof-picture.mjs pictures): no
  // candidate of the fit passes the check, and the row names a wall to set where one gives a roof it passes.
  const fixtureRows: Record<string, string[]> = {
    'apps/cli/src/__tests__/fixtures/estimated-stepped-flush-party-converts.csv': ['Roof 1 (BuildingElementOpaque): The slope from Wall 0-1 drops to its eaves on a gable wall. Set Wall 0-5 to gable, or change the roof planes.'],
    'crates/vulcan-model-transform/tests/fixtures/conservatory_roofs/bow_lean_to.csv': ['Conservatory 1 roof (BuildingElementOpaque): The slope from Conservatory 1 front drops to its eaves on a gable wall. Change the roof planes.'],
    'crates/vulcan-model-transform/tests/fixtures/conservatory_roofs/t_shape_lean_to.csv': ['Conservatory 1 roof wall 4 slope (BuildingElementOpaque): The slope from Conservatory 1 wall 4 rises past the ridge. Change the roof planes.'],
    'crates/vulcan-model-transform/tests/fixtures/conservatory_roofs/t_shape_lean_to_step_walls.csv': ['Conservatory 1 roof wall 3 slope (BuildingElementOpaque): The slope from Conservatory 1 wall 4 rises past the ridge. Change the roof planes.'],
    'crates/vulcan-model-transform/tests/fixtures/rooms_per_part/lower_slope_beside_room.csv': ['Roof 1 Ext 7 slope (BuildingElementOpaque): The slope from Ext 7 rises past the ridge. Set Ext 7 to gable, or change the roof planes.'],
    'crates/vulcan-model-transform/tests/fixtures/rooms_per_part/lower_slope_beside_vaulted.csv': ['Roof 1 Ext 7 slope (BuildingElementOpaque): The slope from Ext 7 rises past the ridge. Set Ext 7 to gable, or change the roof planes.'],
  };
  it('the fixture lists name files there are, and no file is in both', () => {
    expect([...notOpened, ...Object.keys(fixtureRows)].filter((f) => !fixtureCsvs.includes(f))).toEqual([]);
    // A file that does not open has no rows to check.
    expect(notOpened.filter((f) => f in fixtureRows)).toEqual([]);
  });
  it.each(fixtureCsvs)('the Community fixture %s, as it opens, has a roof-plane row only where the check faults its fitted roof, as it faults main\'s', (f) => {
    const store = createGeometryStore();
    let opened = true;
    try { store.getState().loadFromCSV(readFileSync(join(fixtureRoot, f), 'utf8')); } catch { opened = false; }
    expect(opened).toBe(!notOpened.includes(f));
    if (!opened) return;
    // A field with two messages from one check source: one fault said twice (a bay whose wall went, also told to add its roof).
    // Each strip of floor under no roof is its own fault, with its own walls to move: those may be several.
    const twice: string[] = [];
    // Roof-plane rows land on walls and roofs alone: the other elements are not checked.
    const rows = all(store).filter((e) => e.type === 'BuildingElementOpaque' || isRoofPlane(e)).flatMap((e) => {
      const { issues, warnings } = store.getState().validateElement(e);
      for (const said of [issues, warnings]) {
        const keys = said.filter((i) => i.fieldKey && !/ does not cover [\d.]+ m² of floor /.test(i.message)).map((i) => `${e.name} ${i.fieldKey} ${i.source ?? i.message}`);
        twice.push(...keys.filter((k, i) => keys.indexOf(k) !== i));
      }
      return issues.map((i) => i.message).filter((m) => /roof planes\.$| are over the same area\./.test(m));
    });
    expect(twice).toEqual([]);
    expect(rows).toEqual(fixtureRows[f] ?? []);
    // A row that names a wall, clicked to its type as the assessor does it: the row goes.
    if (rows.some((r) => / Set .+ to /.test(r))) {
      doFix(store, redRows(store)[0]!);
      expect(redRows(store)).toEqual([]);
    }
  });

  it.each([
    ['a room in the roof', { use: 'room', kneeWallHeight: 1, maxCeilingHeight: 2.4 }],
    ['a shorter room in the roof', { use: 'room', kneeWallHeight: 1, maxCeilingHeight: 2.4, roomLength: 5 }],
    ['a vaulted ceiling', { use: 'vaulted' }],
    ['a mansard', { mansard: true, breakHeight: 1.5, upperPitch: 20 }],
  ] as const)('%s, fitted or saved as drawn, is read at its own heights: no row', (_, more) => {
    const store = housed(BOX, { edges: ['eaves', 'gable', 'eaves', 'gable'], at: { x: 5, y: 4 }, ...(more as Omit<Partial<RoofParameters>, 'edges'>) });
    expect(redRows(store)).toEqual([]);
    asDrawn(store);
    expect(redRows(store)).toEqual([]);
  });

  // A half-hip's height is fixed and a room takes no edge pitch, so the fix is sound with the room and has a fault as a loft.
  it.each([
    ['a half-hip', [[0, 0], [10.5, 0], [10.5, 8.5], [6.5, 8.5], [6.5, 10.5], [3, 10.5], [3, 8.5], [0, 8.5]],
      ['gable', 'gable', 'gable', 'eaves', 'half-hip', 'gable', 'eaves', 'eaves'], { pitchChoice: 45, maxCeilingHeight: 2.4, kneeWallHeight: 1.2, halfHipHeight: 1.2 },
      'The slope from G drops to its eaves on a gable wall. Set C to eaves, or change the roof planes.'],
    ['an edge pitch', [[0, 0], [9.5, 0], [9.5, 6.5], [7.5, 6.5], [7.5, 8], [5.5, 8], [5.5, 6.5], [0, 6.5]],
      ['gable', 'eaves', 'eaves', 'gable', 'eaves', 'gable', 'eaves', 'gable'], { pitchChoice: 50, maxCeilingHeight: 2.4, kneeWallHeight: 0.6, edgePitch: { E: 30 } },
      'The slope from G drops to its eaves inside the house. Set F to eaves, or change the roof planes.'],
  ] as Array<[string, Array<[number, number]>, RoofEdgeType[], Partial<RoofParameters>, string]>)('a room in the roof with %s: the row names a wall that clears the fault with the room', (_, plan, edges, more, row) => {
    const store = housed(plan.map((q, i) => ['ABCDEFGH'[i]!, q]), { edges, at: { x: 1, y: 1 }, use: 'room', ...(more as Omit<Partial<RoofParameters>, 'edges'>) });
    expect(redRows(store)).toEqual([row]);
    doFix(store, row);
    expect(redRows(store)).toEqual([]);
    expect(roofParameters(anchorOf(store))).toMatchObject({ use: 'room', ...more });
  });

  it('planes the assessor drew are read as drawn: a fault stops the run, on the part and once detached; the planes changed to a sound roof\'s, the row goes', () => {
    const store = housed(Z);
    asDrawn(store);
    const own = (e: Element) => store.getState().validateElement(e).issues.map((i) => i.message).filter((m) => /roof planes\.$/.test(m));
    const faulty = planes(store).flatMap(own);
    expect(faulty).toEqual(["Roof 1 B slope (BuildingElementOpaque): 'Roof 1 B slope' drops to its eaves inside the house. Change the roof planes."]);
    // Detach alone keeps it: the planes are as they were.
    const loose = planes(store);
    detachHemieBundle(store.getState(), getHemieBundle(anchorOf(store))!.bundle_id);
    const rows = () => loose.flatMap((e) => (store.getState().elementsById[e.id] ? own(store.getState().elementsById[e.id]!) : []));
    expect(rows()).toEqual(faulty);
    // As the assessor does it: each plane moved to where a sound roof (B a gable) has it, and the plane it has none for deleted.
    const sound = housed(Z, { edges: ['eaves', 'gable', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves'] });
    const byName = new Map(planes(sound).map((e) => [e.name, e]));
    for (const e of loose) {
      const to = byName.get(e.name);
      if (!to) store.getState().removeElement(e.id);
      else store.getState().updateElement(e.id, { coordinates: to.coordinates, pitch: (to as { pitch: number }).pitch, base_height: (to as { base_height: number }).base_height, orientation360: (to as { orientation360: number }).orientation360 } as never);
    }
    expect(rows()).toEqual([]);
  });

  it('drawn planes that leave part of the roof open, overlap, or rise past another say so; moved back, the row goes', () => {
    const store = housed(Z, { edges: ['eaves', 'gable', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves', 'eaves'] });
    asDrawn(store);
    expect(redRows(store)).toEqual([]);
    const slope = planes(store).find((e) => getHemieBundle(e)!.role === 'slope:A')!;
    const was = slope.coordinates;
    const base = (slope as { base_height: number }).base_height;
    // A corner off the foot pulled 1 m in: a gap; pushed 1 m out over the next slope: an overlap.
    const moved = (by: number) => was.map((q, i) => (i === 2 ? { ...q, y: q.y + by } : q));
    store.getState().updateElement(slope.id, { coordinates: moved(-1) } as never);
    expect(redRows(store).join('\n')).toContain("Part of the area inside the walls of 'Roof 1' has no roof plane over it. Change the roof planes.");
    store.getState().updateElement(slope.id, { coordinates: moved(1) } as never);
    expect(redRows(store).join('\n')).toContain("Two planes of 'Roof 1' are over the same area. Change the roof planes.");
    store.getState().updateElement(slope.id, { coordinates: was } as never);
    expect(redRows(store)).toEqual([]);
    // Its base raised 1 m: it rises past the planes it meets.
    store.getState().updateElement(slope.id, { base_height: base + 1 } as never);
    expect(redRows(store).join('\n')).toMatch(new RegExp(`'${slope.name}' rises past '.+' where they meet\\. Change the roof planes\\.`));
    store.getState().updateElement(slope.id, { base_height: base } as never);
    expect(redRows(store)).toEqual([]);
  });

  it('loose planes that overlap say so once, on one of the two', () => {
    const store = housed(BOX, { edges: ['eaves', 'gable', 'eaves', 'gable'] });
    const [south, north] = planes(store).sort((a, b) => a.coordinates[0]!.y - b.coordinates[0]!.y);
    detachHemieBundle(store.getState(), getHemieBundle(anchorOf(store))!.bundle_id);
    const rows = () => all(store).flatMap((e) => store.getState().validateElement(e).issues.map((i) => i.message).filter((m) => / are over the same area\./.test(m)));
    expect(rows()).toEqual([]);
    // One corner of the south slope's ridge 2 cm over the north slope: a sliver, within the rounding a roof's cover allows.
    const corner = south!.coordinates.reduce((k, q, i, ring) => (q.y > ring[k]!.y ? i : k), 0);
    store.getState().updateElement(south!.id, { coordinates: south!.coordinates.map((q, i) => (i === corner ? { ...q, y: q.y + 0.02 } : q)) } as never);
    expect(rows()).toEqual([]);
    // The south slope's ridge then pushed 1 m north, over the north slope.
    const now = store.getState().elementsById[south!.id]!;
    const ridge = Math.max(...now.coordinates.map((q) => q.y));
    store.getState().updateElement(now.id, { coordinates: now.coordinates.map((q) => (q.y === ridge ? { ...q, y: q.y + 1 } : q)) } as never);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatch(new RegExp(`'(${south!.name}|${north!.name})' and '(${south!.name}|${north!.name})' are over the same area\\. Draw each roof only up to the other, delete a roof drawn twice, or draw a dormer's walls with their bottom On roof\\.`));
  });

  // Hand-drawn planes over the front slope of a roof Vulcan fitted on a 10 x 8 house: heights are over the slope at y = 0, where
  // it rises `k` a metre. A dormer from x 4 to 6 and y 1 to 2 (its roof `k` x 2 up) covers 2 x 1 of the plan, and a pitched one,
  // its ridge back to y = 2.5, also the triangle 2 x 0.5 / 2.
  type Drawn = { name: string; pts: Array<[number, number]>; up: number; pitch: number; more?: object };
  const degrees = (rise: number) => (Math.atan(rise) * 180) / Math.PI;
  const flat = (fall = 0) => (k: number): Drawn[] => [{ name: 'Flat', pts: [[4, 1], [6, 1], [6, 2], [4, 2]], up: 2 * k - Math.tan((fall * Math.PI) / 180), pitch: fall }];
  const pair = (k: number): Drawn[] => [{ name: 'West', pts: [[4, 2], [4, 1], [5, 1], [5, 2.5]], up: 2 * k, pitch: degrees(k / 2) }, { name: 'East', pts: [[6, 1], [6, 2], [5, 2.5], [5, 1]], up: 2 * k, pitch: degrees(k / 2) }];
  const second = (k: number): Drawn[] => [{ name: 'Second', pts: [[4, 1], [6, 1], [6, 2], [4, 2]], up: k, pitch: degrees(k) }];
  const storey = (z: number, more?: object) => (k: number): Drawn[] => [{ name: 'Floor', pts: [[4, 0], [6, 0], [6, 1], [4, 1]], up: z * k, pitch: 180, more }, { name: 'Upper', pts: [[4, 0], [6, 0], [6, 1], [4, 1]], up: 3 * k, pitch: 30 }];
  const said = /'(\w+)' (?:and '.+' are over the same area\. Draw each roof only up to|is over '.+', with no walls on)/;
  const GABLES: RoofEdgeType[] = ['eaves', 'gable', 'eaves', 'gable'];
  const HEATED: Array<[string, Parameters<typeof housed>[1]]> = [['gable', { edges: GABLES, use: 'vaulted' }], ['hip', { use: 'vaulted' }],
    ['room in the roof', { edges: GABLES, use: 'room', kneeWallHeight: 0.5, maxCeilingHeight: 2.4 }]];
  it.each<[string, (k: number) => Drawn[], 'on' | 'floor' | 'none', number, string[]]>([
    ['a pitched dormer, its walls on the slope', pair, 'on', 2.5, []],
    ['a pitched dormer, its walls from the floor', pair, 'floor', 0, ['East', 'West']],
    ['a pitched dormer with no walls', pair, 'none', 0, ['East', 'West']],
    ...[0, 1, 3, 5].flatMap((fall): Array<[string, (k: number) => Drawn[], 'on' | 'floor' | 'none', number, string[]]> => [
      [`a flat dormer with a fall of ${fall} degrees, its walls on the slope`, flat(fall), 'on', 2, []],
      [`a flat dormer with a fall of ${fall} degrees, its walls from the floor`, flat(fall), 'floor', 0, ['Flat']],
      [`a flat dormer with a fall of ${fall} degrees and no walls`, flat(fall), 'none', 0, ['Flat']]]),
    ['a wing at valleys, the slope not drawn round it', (k) => pair(k).map((e) => ({ ...e, up: 0, pts: e.pts.map(([x, y]) => [x, y === 1 ? -2 : y - 2]) })), 'none', 0, ['East', 'West']],
    ['a second slope on top', second, 'none', 0, ['Second']],
    ['a lean-to that ends at the slope', () => [{ name: 'Lean', pts: [[4, -2], [6, -2], [6, 0], [4, 0]], up: -1, pitch: 20 }], 'none', 0, []],
    ['a storey that stands out over the slope on its own floor', storey(2), 'none', 0, []],
    ['a roof over the slope, the floor over both', storey(9), 'none', 0, ['Upper']],
    ['a roof over the slope, a floor between two heated rooms there', storey(2, { type: 'BuildingElementAdjacentConditionedSpace' }), 'none', 0, ['Upper']],
    ['a dormer of the dormer tool', (k) => pair(k).map((e) => ({ ...e, more: { extra_json: { dormer_bundle: { kind: 'dormer' } } } })), 'none', 0, []],
  ])('over a slope Vulcan fitted, %s', (_, draw, walls, plan, names) => {
    for (const [kind, how] of [...HEATED, ['cold loft', { edges: GABLES }] as const]) {
      const store = housed(BOX, { at: { x: 5, y: 4 }, pitchChoice: 45, ...how });
      const slope = planes(store).find((e) => getHemieBundle(e)!.role === 'slope:A') as BuildingElementOpaque;
      const k = Math.tan((slope.pitch! * Math.PI) / 180);
      const zoneId = slope.zoneId;
      const put = (elements: object[]) => store.getState().addElements(elements.map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const drawn = draw(k);
      put(drawn.map(({ name, pts, up, pitch, more }) => ({ name, type: 'BuildingElementOpaque', parent_element: null, pitch, base_height: slope.base_height! + up,
        is_unheated_pitched_roof: false, coordinates: pts.map(([x, y]) => ({ x, y, z: 0 })), ...more })));
      // Drawn as high as the low end of their roof, then set On roof as the wall's Shape does it.
      if (walls !== 'none') put([wall('Dormer front', [4, 1], [6, 1]), wall('Cheek W', [4, 2], [4, 1]), wall('Cheek E', [6, 1], [6, 2])].map((e) => ({ ...e, base_height: slope.base_height, height: drawn[0]!.up })));
      for (const { id } of walls === 'on' ? all(store).filter((e) => /Dormer front|Cheek/.test(e.name)) : []) {
        const { elementsById, floors, globalOrientationOffset: offset } = store.getState();
        const line = elementsById[id]!;
        const level = [0, 1].map((t) => ({ t, h: drawn[0]!.up }));
        const bottom = fitWallEdgeToRoofs(line, all(store), floors, offset, 'bottom', level)!.profile;
        store.getState().updateElement(id, wallShapePatch(line, wallShapeCommit({ top: level, bottom }, { top: 'flat', bottom: 'roof' }), offset) as never);
      }
      const { elementsById, floors, globalOrientationOffset: offset } = store.getState();
      const rows = all(store).flatMap((e) => store.getState().validateElement(e).issues.flatMap(({ message }) => said.exec(message)?.[1] ?? []));
      expect([kind, [...new Set(rows)].sort()]).toEqual([kind, kind === 'cold loft' ? [] : names]);
      const whole = getElementEffectiveArea(slope, { [slope.id]: slope }, floors, offset);
      if (kind !== 'cold loft') expect(whole - getElementEffectiveArea(slope, elementsById, floors, offset)).toBeCloseTo(plan * Math.hypot(1, k), 1);
    }
  });

  it('eaves over an opening in the walls, with a higher plane beyond: draw the wall under them, or change the planes', () => {
    const store = housed(BOX, { edges: ['eaves', 'gable', 'eaves', 'gable'] });
    const south = planes(store).find((e) => Math.min(...e.coordinates.map((q) => q.y)) === 0 && getHemieBundle(e)!.role === 'slope:A')!;
    detachHemieBundle(store.getState(), getHemieBundle(anchorOf(store))!.bundle_id);
    const zoneId = store.getState().zones[0]!.id;
    // The south wall with a 2 m opening, and a lean-to beyond it that meets the house 0.18 m above its eaves.
    store.getState().removeElement(all(store).find((e) => e.name === 'A')!.id);
    store.getState().addElements([{ ...wall('A1', [0, 0], [4, 0]), id: undefined, zoneId }, { ...wall('A2', [6, 0], [10, 0]), id: undefined, zoneId },
      { name: 'Lean-to roof', type: 'BuildingElementOpaque', zoneId, parent_element: null, pitch: 10, orientation360: 180, base_height: 2.5, width: 2, height: 1, area: 2,
        coordinates: [{ x: 4, y: -1, z: 1 }, { x: 6, y: -1, z: 1 }, { x: 6, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }] }] as never);
    const rows = () => all(store).flatMap((e) => store.getState().validateElement(e).issues.map((i) => i.message).filter((m) => /roof planes\.$/.test(m)));
    expect(rows()).toEqual([`${south.name} (BuildingElementOpaque): '${south.name}' drops to its eaves over an opening in the walls. Draw a wall under its eaves, or change the roof planes.`]);
    // Drawn: the wall under the eaves.
    store.getState().addElements([{ ...wall('A3', [4, 0], [6, 0]), id: undefined, zoneId }] as never);
    expect(rows()).toEqual([]);
    store.getState().removeElement(all(store).find((e) => e.name === 'A3')!.id);
    expect(rows()).toHaveLength(1);
    // Or the planes changed: the lean-to lowered to meet the eaves.
    const leanTo = all(store).find((e) => e.name === 'Lean-to roof')!;
    store.getState().updateElement(leanTo.id, { base_height: 2.5 - Math.tan((10 * Math.PI) / 180) } as never);
    expect(rows()).toEqual([]);
  });

  it('a drawn duo-pitch whose two slopes rise from eaves 0.2 m apart: the higher one rises past the other along the ridge, between the gables', () => {
    const store = housed(BOX, { edges: ['eaves', 'gable', 'eaves', 'gable'], pitchChoice: 40 });
    asDrawn(store);
    expect(redRows(store)).toEqual([]);
    const north = planes(store).find((e) => getHemieBundle(e)!.role === 'slope:C')!;
    const base = (north as { base_height: number }).base_height;
    store.getState().updateElement(north.id, { base_height: base + 0.2 } as never);
    expect(redRows(store).join('\n')).toMatch(new RegExp(`'${north.name}' rises past '.+' where they meet\\. Change the roof planes\\.`));
    store.getState().updateElement(north.id, { base_height: base } as never);
    expect(redRows(store)).toEqual([]);
  });

  it('a house roof an earlier fit drew faulty, where the fit is sound now, is drawn again on open: no row', () => {
    // As a release before this fit saved it: the cut it drew then, which the fit now passes over.
    const store = housed(L, { edges: ['eaves', 'eaves', 'gable', 'eaves', 'eaves', 'eaves'], at: { x: 2, y: 2 }, pitchChoice: 45, junction: 1 });
    const anchor = anchorOf(store);
    const { junction: _, ...p } = roofParameters(anchor)!;
    store.getState().updateElement(anchor.id, { extra_json: { ...anchor.extra_json, hemie_bundle: { ...getHemieBundle(anchor)!, parameters: p } } } as never);
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV(), OPEN_FIXES.faultyRoofsOnOpen.fixedInWriter - 1));
    expect(notices.join('\n')).toContain('Vulcan drew Roof 1 again: an earlier version fitted it another way');
    expect(redRows(opened)).toEqual([]);
  });

  it('a conservatory roof an earlier fit drew faulty, where the fit is sound now, is drawn again on open with a line; this writer\'s save opens unchanged', () => {
    const store = createGeometryStore();
    store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/conservatory_footprints/p_shape.csv'), 'utf8'));
    const anchor = all(store).find((e) => roofParameters(e)?.part)!;
    const { drawn: _d, outline: _o, ...q } = roofParameters(anchor)!;
    const drawn = drawRoofPart(store.getState(), { ...q, edges: { ...q.edges, 'Conservatory 1 wall 5': 'gable' } } as RoofParameters, anchor);
    if ('problem' in drawn) throw new Error(drawn.problem);
    const now = store.getState().elementsById[drawn.anchorId]!;
    // The planes an earlier ranking drew (another cut, to the millimetre): the slope from wall 6 drops to its eaves at
    // y = -6.66 m, inside the conservatory, where a hipped bay over the front, wall 3 and wall 4 stops at a step.
    const earlier: Record<string, [Array<[number, number]>, number, number, number]> = {
      'slope:Conservatory 1 wall 6': [[[1.4, -6.66], [4.6, -6.66], [4.6, -4.66], [1.4, -4.66]], 20, 180, 6.81],
      'slope:Conservatory 1 front': [[[1.4, -8.16], [1.9, -8.66], [2.25, -7.815], [2.25, -6.66], [1.4, -6.66]], 20, 225, 1.52],
      'slope:Conservatory 1 wall 3': [[[1.9, -8.66], [2.6, -8.66], [2.25, -7.815]], 20, 180, 0.31],
      'slope:Conservatory 1 wall 4': [[[2.6, -8.66], [3.1, -8.16], [3.1, -6.66], [2.25, -6.66], [2.25, -7.815]], 20, 135, 1.52],
    };
    // The fit now draws the same slopes on a sound cut: each takes the plane it had then.
    const members = getHemieBundleMembers(all(store), getHemieBundle(now)!.bundle_id);
    store.getState().writeAs('derived', () => {
      for (const [role, [ring, pitch, orientation360, area]] of Object.entries(earlier)) {
        const had = members.find((m) => getHemieBundle(m)!.role === role)!;
        store.getState().updateElement(had.id, { coordinates: ring.map(([x, y]) => ({ x, y, z: had.coordinates[0]!.z })), pitch, orientation360, area } as never);
      }
    });
    const { junction: _j, ...saved } = roofParameters(now)!;
    store.getState().updateElement(now.id, { extra_json: { ...now.extra_json, hemie_bundle: { ...getHemieBundle(now)!, parameters: saved } } } as never);
    const csv = store.getState().generateCSV();
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(withWriterRow(csv, OPEN_FIXES.faultyRoofsOnOpen.fixedInWriter - 1));
    expect(notices.join('\n')).toContain(`Vulcan drew '${getHemieBundle(now)!.bundle_name ?? now.name}' again: an earlier version dropped a slope to its eaves inside the house.`);
    expect(redRows(opened)).toEqual([]);
    // Saved after the open: it opens with no line.
    const reopened = createGeometryStore();
    expect(reopened.getState().loadFromCSV(opened.getState().generateCSV()).notices.join('\n')).not.toContain('again: an earlier version');
    const fresh = createGeometryStore();
    expect(fresh.getState().loadFromCSV(withWriterRow(csv, CURRENT_VULCAN_WRITER)).notices.join('\n')).not.toContain('again: an earlier version');
  });

  it('a roof the released fit drew with eaves inside the house, which its check read at the middle of each edge only, is drawn again on open: no eaves row', () => {
    // Lean-tos stepped down from the house wall: the released ranking took the cut that runs the slope from Ext 3 across
    // the extension and drops the slope from Ext 1 to its eaves 0.36 m under it, at the end of the step, not at the middle.
    const store = createGeometryStore();
    store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/rooms_per_part/lean_to_stepped_eaves.csv'), 'utf8'));
    const anchor = all(store).find((e) => roofParameters(e) && getHemieBundle(e)!.bundle_id === 'roof-2')!;
    const { drawn: _d, outline: _o, ...q } = roofParameters(anchor)!;
    const drawn = drawRoofPart(store.getState(), { ...q, junction: 0 } as RoofParameters, anchor);
    if ('problem' in drawn) throw new Error(drawn.problem);
    const now = store.getState().elementsById[drawn.anchorId]!;
    const { junction: _j, ...saved } = roofParameters(now)!;
    store.getState().updateElement(now.id, { extra_json: { ...now.extra_json, hemie_bundle: { ...getHemieBundle(now)!, parameters: saved } } } as never);
    const before = planes(store).map((e) => e.coordinates);
    // A house roof an older fit drew is drawn again on every open (`olderFitRoof`), whichever writer saved it.
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(withWriterRow(store.getState().generateCSV(), CURRENT_VULCAN_WRITER));
    expect(notices.join('\n')).toMatch(/Opening the model drew Roof 2 again[^:]*: an earlier version fitted it another way/);
    expect(redRows(opened).filter((r) => /inside the house/.test(r))).toEqual([]);
    expect(planes(opened).map((e) => e.coordinates)).not.toEqual(before);
  });

  it('a fitted roof that leaves part of its walls open says so and names the wall to set; set so, the row goes', () => {
    // A seven-sided house, one wall eaves at 30°: the fit leaves part of the outline under no plane.
    const plan: Plan = [['A', [-1.56, 6.41]], ['B', [-0.72, 4.75]], ['C', [1.4, -0.5]], ['D', [7.98, 2.16]], ['E', [5.81, 7.54]], ['F', [2.19, 6.08]], ['G', [1.29, 7.86]]];
    const store = housed(plan, { edges: ['gable', 'eaves', 'gable', 'gable', 'gable', 'gable', 'gable'], at: { x: 4, y: 3 }, pitchChoice: 30 });
    const [row] = redRows(store);
    const fix = /^Part of the area inside the walls of 'Roof 1' has no roof plane over it\. Set (\S+) to (gable|eaves), or change the roof planes\.$/.exec(row ?? '');
    expect(fix, row).not.toBeNull();
    const p = roofParameters(anchorOf(store))!;
    drawRoofPart(store.getState(), { ...p, edges: { ...p.edges, [fix![1]!]: fix![2] as RoofEdgeType }, outline: undefined }, anchorOf(store));
    expect(redRows(store)).toEqual([]);
  });

  it('a drawn roof is read at its eaves as drawn: a wall above them stops the run with Use, one below warns, a dormer\'s walls take no row', () => {
    // A vaulted ceiling, so its slopes take a dormer (a loft's do not).
    const store = housed(BOX, { edges: ['eaves', 'gable', 'eaves', 'gable'], at: { x: 5, y: 4 }, use: 'vaulted' });
    asDrawn(store);
    const byName = (n: string) => all(store).find((e) => e.name === n)!;
    const shown = (n: string) => {
      const element = byName(n);
      const { issues, warnings } = validateElementCore(element, { schemaPort: canonicalGeometrySchemaPort, elementsById: store.getState().elementsById });
      return { element, issues, warnings };
    };
    const rows = (n: string) => (({ element, issues, warnings }) => [...issues.map((i) => ['error', i]), ...warnings.map((w) => ['warning', w])]
      .filter(([, i]) => /eaves of/.test((i as { message: string }).message))
      .map(([kind, i]) => [kind, (i as { fix?: string }).fix, compactElementMessage((i as { message: string }).message, element)]))(shown(n));
    // Wall A raised to 3.2 m under its drawn slope, whose base is 2.5 m: 3.2 - 2.5 = 0.7 m above.
    store.getState().updateElement(byName('A').id, { height: 3.2 } as never);
    expect(rows('A')).toEqual([['error', 'eaves_height', 'This wall stands 0.7 m above the eaves of Roof 1. Set the wall height to 2.5 m.']]);
    const { element, issues, warnings } = shown('A');
    const use = elementIssueActions(store, element, { issues, warnings }, false).get(compactElementMessage(issues.find((i) => i.fix === 'eaves_height')!.message, element))!;
    expect(use.label).toBe('Use 2.5 m');
    use.run();
    dismissUndoToast();
    expect((byName('A') as { height: number }).height).toBe(2.5);
    expect(rows('A')).toEqual([]);
    // Wall A lowered to 2.3 m: 2.5 - 2.3 = 0.2 m below, a warning; the run goes on.
    store.getState().updateElement(byName('A').id, { height: 2.3 } as never);
    expect(rows('A')).toEqual([['warning', undefined, 'This wall stands 0.2 m below the eaves of Roof 1. Set the wall height to 2.5 m.']]);
    store.getState().updateElement(byName('A').id, { height: 2.5 } as never);
    // A dormer on slope A, its front on the eaves line: its front and cheeks are the dormer's, not walls the roof stands on.
    const host = planes(store).find((e) => getHemieBundle(e)!.role === 'slope:A')! as BuildingElementOpaque;
    const draft = buildDormerBundleDraft({ host, dormerType: 'mono-pitch', windowCenterPlanPoint: { x: 5, y: 0 }, existingNames: all(store).map((e) => e.name), globalOrientationOffset: 0, elements: all(store) });
    if (!draft) throw new Error('no dormer');
    store.getState().addElements(draft.members.map((m) => ({ ...m.updates, name: m.name, type: m.type, parent_element: m.parent, zoneId: host.zoneId })) as never);
    const walls = draft.members.filter((m) => m.type === 'BuildingElementOpaque' && (m.updates.coordinates?.length ?? 0) === 2).map((m) => m.name);
    expect(walls.length).toBeGreaterThan(0);
    for (const n of [...walls, 'A', 'C']) expect(rows(n)).toEqual([]);
  });

  it('a wall moved out under a drawn roof leaves part of the house under no plane: the row says so; moved back, it goes', () => {
    const store = housed(BOX, { edges: ['eaves', 'gable', 'eaves', 'gable'], at: { x: 5, y: 4 } });
    asDrawn(store);
    const byName = (n: string) => all(store).find((e) => e.name === n)!;
    const move = (y: number) => {
      for (const [n, k] of [['B', 1], ['C', 0], ['C', 1], ['D', 0]] as const) {
        const w = byName(n);
        store.getState().updateElement(w.id, { coordinates: w.coordinates.map((q, j) => (j === k ? { ...q, y } : q)) } as never);
      }
    };
    move(9);
    expect(redRows(store).join('\n')).toContain("Part of the area inside the walls of 'Roof 1' has no roof plane over it. Change the roof planes.");
    move(8);
    expect(redRows(store)).toEqual([]);
  });
});
