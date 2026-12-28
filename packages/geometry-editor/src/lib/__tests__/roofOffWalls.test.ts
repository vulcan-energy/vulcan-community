// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { getHemieBundle, refitRoof } from '../hemieBundles';
import { issueAction } from '../elementIssueActions';
import { roofParameters } from '../roofPart';
import { bayWithRoof, byName, fitted, moveBayFront, moveEastWall, semi, wall } from './fittedRoofFixtures';
import { createGeometryStore } from '../../stores/geometryStore';
import { energyEditorIssue, shortFix } from '../../components/canvas/elementsZonesPanelModel';
import { currentUndoToast, dismissUndoToast, undoOfferedChange } from '../undoToast';
import { registerFakeFabricPresets } from './fakeFabricPresets';
import { compactElementMessage } from '../../geometry/validation/types';

registerFakeFabricPresets();

type Store = ReturnType<typeof createGeometryStore>;
const MESSAGE = "'Roof 1' does not fit its walls now. Refit the roof to its walls.";

const all = (store: Store) => Object.values(store.getState().elementsById);
const anchorOf = (store: Store) => all(store).find((e) => roofParameters(e))!;
const slopes = (store: Store) => all(store).filter((e) => getHemieBundle(e)?.kind === 'roof' && (e.coordinates?.length ?? 0) >= 3);
const slopeBases = (store: Store) => slopes(store).map((e) => (e as { base_height: number }).base_height).sort();
/**
 * The roof's red rows in the Elements panel and the Run blockers list (`energyEditorIssue`, as `useStepRows` reads it),
 * each message as the row shows it. The test's walls lack a floor and a cavity type: their rows are not the roof's.
 */
const redRows = (store: Store) => slopes(store).flatMap((e) => {
  const issue = energyEditorIssue(e, (x) => store.getState().validateElement(x), null, (x) => store.getState().validateElementOwn(x));
  return issue ? [{ name: e.name, message: compactElementMessage(issue.message, e), fix: issue.fix, row: shortFix(issue.message, e) }] : [];
});
/** The assessor raises every wall of the semi to `height`, in one edit. */
const raiseWalls = (store: Store, height: number) => store.getState().updateElementsBulk(Object.fromEntries(
  ['Front', 'East', 'Rear', 'Party'].map((name) => [byName(store, name).id, { height }])) as never);
const eastmost = (store: Store) => Math.max(...slopes(store).flatMap((e) => e.coordinates.map((p) => p.x)));
/** The row's Refit (`issueAction`), on the row's element. */
const clickFix = (store: Store) => {
  const row = redRows(store).find((r) => r.fix === 'refit')!;
  issueAction(store, { elementId: byName(store, row.name).id, fix: 'refit' }, { epc: false })!.run();
};

describe('a roof Vulcan fitted that its walls have left stops the run, and its fix is Refit', () => {
  beforeEach(() => dismissUndoToast());

  it('an untouched fitted roof has no issue', () => {
    expect(redRows(fitted())).toEqual([]);
  });

  it('walls raised under it carry it: the roof stays on its walls, with no issue', () => {
    const store = fitted();
    raiseWalls(store, 2.7);
    expect(roofParameters(anchorOf(store))!.eaves).toBe(2.7);
    expect(slopeBases(store)).toEqual([2.7, 2.7, 2.7]);
    expect(redRows(store)).toEqual([]);
  });

  it('a wall moved under it: one red row on the roof; Refit fits it, the row goes, and one Undo puts it back', () => {
    const store = fitted();
    const before = { outline: roofParameters(anchorOf(store))!.outline, bases: slopeBases(store) };
    moveEastWall(store);
    store.getState().saveToHistory();
    // The roof stays as fitted: Vulcan does not fit it again by itself.
    expect(roofParameters(anchorOf(store))!.outline).toEqual(before.outline);
    expect(eastmost(store)).toBeCloseTo(8, 3);
    expect(redRows(store)).toEqual([{ name: anchorOf(store).name, message: MESSAGE, fix: 'refit', row: 'Refit the roof to its walls' }]);

    clickFix(store);
    expect(redRows(store)).toEqual([]);
    expect(eastmost(store)).toBeCloseTo(9, 3);
    expect(roofParameters(anchorOf(store))!.eaves).toBe(2.5);
    expect(slopeBases(store)).toEqual(before.bases);
    expect(currentUndoToast()?.message).toBe("Fitted 'Roof 1' to its walls again.");

    // One Undo: the roof as it was, the walls where the assessor moved them, and the row back.
    expect(undoOfferedChange()).toBe(true);
    expect(roofParameters(anchorOf(store))!.outline).toEqual(before.outline);
    expect(eastmost(store)).toBeCloseTo(8, 3);
    expect(byName(store, 'East').coordinates[0]!.x).toBe(9);
    expect(redRows(store).map((row) => row.message)).toEqual([MESSAGE]);
  });

  it('walls that close no outline now stop the run with what is wrong, and offer no Refit', () => {
    // The east wall alone moved 1 m east: the front and rear walls no longer meet it.
    const moved = fitted();
    const east = byName(moved, 'East');
    moved.getState().updateElement(east.id, { coordinates: east.coordinates.map((p) => ({ ...p, x: 9 })) } as never);
    // The front wall deleted: the other walls stand, and their ends meet no wall at the front.
    const gone = fitted();
    gone.getState().removeElement(byName(gone, 'Front').id);
    // Every wall deleted: the storey has no walls.
    const bare = fitted();
    for (const name of ['Front', 'East', 'Rear', 'Party']) bare.getState().removeElement(byName(bare, name).id);
    const cases: Array<[Store, string]> = [
      [moved, "The walls under 'Roof 1' do not meet now. Snap the wall ends to the walls they join, then refit the roof."],
      [gone, "The walls under 'Roof 1' do not meet now. Snap the wall ends to the walls they join, then refit the roof."],
      [bare, 'The storey outline under this roof is gone: draw its walls again, or delete the roof.'],
    ];
    for (const [store, message] of cases) {
      const rows = redRows(store);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.fix).toBeUndefined();
      expect(rows[0]!.message).toBe(message);
      expect(eastmost(store)).toBeCloseTo(8, 3);
    }
  });

  it('a storey added over the whole of the roof\'s storey, or a flat roof over it all: the issue says so and to delete the roof', () => {
    const store = fitted();
    const zoneId = byName(store, 'Front').zoneId;
    const up = (e: Element) => ({ ...e, id: undefined, zoneId, name: `Upper ${e.name}`, coordinates: e.coordinates.map((p) => ({ ...p, z: 1 })) });
    store.getState().addElements(semi().map(up) as never);
    expect(redRows(store).map(({ message, fix }) => [message, fix])).toEqual([["The storey above now covers all of 'Roof 1'. Delete the roof.", undefined]]);

    const flat = fitted();
    flat.getState().addElements([{
      name: 'Flat roof', type: 'BuildingElementOpaque', parent_element: null, pitch: 0, area: 40, base_height: 2.5, zoneId,
      coordinates: [{ x: 0, y: 0, z: 1 }, { x: 8, y: 0, z: 1 }, { x: 8, y: 5, z: 1 }, { x: 0, y: 5, z: 1 }],
    }] as never);
    expect(redRows(flat).map(({ message, fix }) => [message, fix])).toEqual([["The flat roofs now cover all of 'Roof 1'. Delete the roof or the flat roof over it.", undefined]]);
  });

  it('a storey added over part of the roof, its point included: Refit fits the roof to the strip the storey leaves', () => {
    const store = fitted();
    const zoneId = byName(store, 'Front').zoneId;
    // An upper storey over x 0 to 6 of the 8 m semi: the roof's point (4, 2.5) is under it, a 2 m strip is open.
    store.getState().addElements([wall('Up Front', [0, 0], [6, 0]), wall('Up East', [6, 0], [6, 5]), wall('Up Rear', [6, 5], [0, 5]), wall('Up Party', [0, 5], [0, 0], 'BuildingElementPartyWall')]
      .map((e) => ({ ...e, id: undefined, zoneId, coordinates: e.coordinates.map((p) => ({ ...p, z: 1 })) })) as never);
    expect(redRows(store).map(({ message, fix }) => [message, fix])).toEqual([[MESSAGE, 'refit']]);
    clickFix(store);
    expect(redRows(store)).toEqual([]);
    expect(Math.min(...slopes(store).flatMap((e) => e.coordinates.map((p) => p.x)))).toBeCloseTo(6, 3);
    expect(eastmost(store)).toBeCloseTo(8, 3);
  });

  it('a roof the assessor drew by hand, or a fitted roof whose planes they edited, gets no issue', () => {
    const drawn = createGeometryStore();
    drawn.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
    const zoneId = drawn.getState().zones[0]!.id;
    drawn.getState().addElements([...semi(), {
      id: 'flat', name: 'Flat roof', type: 'BuildingElementOpaque', parent_element: null, pitch: 0, area: 40, base_height: 2.5,
      coordinates: [{ x: 0, y: 0, z: 1 }, { x: 8, y: 0, z: 1 }, { x: 8, y: 5, z: 1 }, { x: 0, y: 5, z: 1 }],
    } as unknown as Element].map((e) => ({ ...e, id: undefined, zoneId })) as never);
    moveEastWall(drawn);
    expect(all(drawn).flatMap((e) => drawn.getState().validateElement(e).issues).filter((i) => i.fix === 'refit')).toEqual([]);

    // A corner of a fitted slope moved by hand: the roof is kept as drawn (`markHandEditedRoofs`).
    const store = fitted();
    const slope = slopes(store)[0]!;
    store.getState().updateElement(slope.id, { coordinates: slope.coordinates.map((p, i) => (i === 0 ? { ...p, x: p.x + 0.1 } : p)) } as never);
    expect(roofParameters(anchorOf(store))!.drawn).toBe(true);
    moveEastWall(store);
    expect(redRows(store).filter((row) => row.fix === 'refit')).toEqual([]);
  });

  it('Refit keeps the draw\'s notes: an L roof whose new slopes take the fabric of the others', () => {
    const store = fitted();
    // The slopes' insulation, set by the assessor.
    store.getState().updateElementsBulk(Object.fromEntries(slopes(store).map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 100 } }])) as never);
    const count = slopes(store).length;
    // The house made an L: a 3 × 2.5 m wing east of the front half.
    const [front, east] = ['Front', 'East'].map((name) => byName(store, name));
    const zoneId = front!.zoneId;
    store.getState().updateElementsBulk({
      [front!.id]: { coordinates: [front!.coordinates[0]!, { x: 11, y: 0, z: 0 }] },
      [east!.id]: { coordinates: [{ x: 8, y: 2.5, z: 0 }, { x: 8, y: 5, z: 0 }] },
    } as never);
    store.getState().addElements([wall('Wing E', [11, 0], [11, 2.5]), wall('Wing N', [11, 2.5], [8, 2.5])].map((e) => ({ ...e, id: undefined, zoneId })) as never);
    expect(redRows(store).map((row) => row.message)).toEqual([MESSAGE]);
    clickFix(store);
    expect(redRows(store)).toEqual([]);
    expect(slopes(store).length).toBeGreaterThan(count);
    expect(slopes(store).map((m) => m.extra_json?.insulation_thickness)).toEqual(slopes(store).map(() => 100));
    expect(currentUndoToast()?.message).toBe("Fitted 'Roof 1' to its walls again. Roof 1: the new slopes take the fabric of the other slopes.");
  });

  it('a bay\'s roof: walls moved under it stop the run on its roof; Refit draws the bay from its measurements and fits the roof to it', () => {
    const { store, roofAnchorId, bayWall, southmost } = bayWithRoof();
    const start = { south: southmost(), wall: bayWall('front-wall').coordinates[0]!.y };
    moveBayFront(store, bayWall);
    const issues = () => store.getState().validateElement(store.getState().elementsById[roofAnchorId]!).issues.filter((i) => i.fix === 'refit');
    expect(issues().map((i) => compactElementMessage(i.message, store.getState().elementsById[roofAnchorId]!))).toEqual(["'Bay 1 roof' does not fit its walls now. Refit the roof to its walls."]);
    issueAction(store, { elementId: roofAnchorId, fix: 'refit' }, { epc: false })!.run();
    expect(currentUndoToast()?.message).toBe("Fitted 'Bay 1 roof' to its walls again. Vulcan drew 'Bay 1' again from its measurements.");
    // The bay's walls are its measurements' (its editor sets its depth), and the roof stands on them.
    expect(bayWall('front-wall').coordinates[0]!.y).toBeCloseTo(start.wall, 3);
    expect(southmost()).toBeCloseTo(start.south, 3);
    expect(issues()).toEqual([]);
  });

  it('a bay\'s roof Refit with the bay unchanged does not say the bay was drawn again', () => {
    const { store, roofAnchorId } = bayWithRoof();
    refitRoof(store, roofAnchorId, false);
    expect(currentUndoToast()?.message).toBe("Fitted 'Bay 1 roof' to its walls again.");
  });

  it('the roof editor\'s Refit takes the values typed on screen', () => {
    const store = fitted();
    moveEastWall(store);
    const drawn = refitRoof(store, anchorOf(store).id, false, { pitchChoice: 30 });
    expect('problem' in drawn).toBe(false);
    expect(roofParameters(anchorOf(store))!.pitchChoice).toBe(30);
    expect(slopes(store).every((m) => Math.abs((m as { pitch: number }).pitch - 30) < 0.5)).toBe(true);
    expect(redRows(store)).toEqual([]);
  });

  it('a model saved with its roof off its walls opens as saved, with the issue; Refit clears it, and the saved model opens with none', () => {
    const left = fitted();
    moveEastWall(left);
    const opened = createGeometryStore();
    expect(opened.getState().loadFromCSV(left.getState().generateCSV()).notices).toEqual([]);
    // Opened as saved: the roof is not fitted again.
    expect(roofParameters(anchorOf(opened))!.outline).toEqual(roofParameters(anchorOf(left))!.outline);
    expect(eastmost(opened)).toBeCloseTo(8, 3);
    expect(redRows(opened).map((row) => row.message)).toEqual([MESSAGE]);

    clickFix(opened);
    expect(redRows(opened)).toEqual([]);
    expect(eastmost(opened)).toBeCloseTo(9, 3);
    const again = createGeometryStore();
    expect(again.getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
    expect(redRows(again)).toEqual([]);
  });
});
