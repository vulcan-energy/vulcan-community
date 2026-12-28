// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { answerQuestion, currentQuestion, mountQuestionHost } from '../question';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Element } from '../../geometry/types';
import { buildHostedLinearParentPatch, compassPoint, openingTooWide } from '../parentOrientation';
import { createGeometryStore } from '../../stores/geometryStore';
import { applyCompassOrientationToLineCoords } from '../openingSegmentOutward';
import { unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { deleteWithUndo, deletionMessage, deletionSet, moveSet, plotsLeftOutChange } from '../deletionSet';
import { issueAction } from '../elementIssueActions';
import { currentUndoToast, dismissUndoToast, undoOfferedChange } from '../undoToast';
import { setConverterFloorZoneSource } from '../converterFloorZone';
import { isVerticalLineWall } from '../zoneDerivation';

afterEach(dismissUndoToast);

const wall = (name: string, coords: Array<[number, number]>, z = 0, over: Record<string, unknown> = {}) => ({
  id: name, name, type: 'BuildingElementOpaque', zoneId: 'z', pitch: 90,
  coordinates: coords.map(([x, y]) => ({ x, y, z })), ...over,
}) as unknown as Element;
const win = (coords: Array<[number, number]>, width: number, z = 0) => ({
  id: 'w', name: 'Window', type: 'BuildingElementTransparent', zoneId: 'z', width, height: 1.2, pitch: 90, parent_element: null,
  coordinates: coords.map(([x, y]) => ({ x, y, z })),
}) as unknown as Element;

describe('moving a window to another wall', () => {
  it('keeps its place along the line, slid inside the new wall', () => {
    const north = wall('Wall (N)', [[0, 5], [3, 5]]);
    const patch = buildHostedLinearParentPatch(win([[2.5, 0], [3.5, 0]], 1), north, 'Wall (N)', '');
    expect(patch.coordinates).toEqual([{ x: 2, y: 5, z: 0 }, { x: 3, y: 5, z: 0 }]);
  });

  it('a window wider than the wall is not resized, and says so', () => {
    const short = wall('Wall (E)', [[0, 0], [1.5, 0]]);
    const wide = win([[0, 0], [2, 0]], 2);
    expect(buildHostedLinearParentPatch(wide, short, 'Wall (E)', '').coordinates).toHaveLength(2);
    expect(openingTooWide(wide, short)).toBe('2.00 m window on a 1.50 m wall');
    expect(openingTooWide(win([[0, 0], [1, 0]], 1), short)).toBeUndefined();
  });
});

it('names the compass point a window faces', () => {
  expect([0, 44, 90, 180, 225, 359].map(compassPoint)).toEqual(['N', 'NE', 'E', 'S', 'SW', 'N']);
});

it('deleting a wall detaches its window, which keeps the facing it had as its own', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
  const south = wall('Wall (S)', [[0, 0], [4, 0]], 0, { orientation360: 180, pitch: 85 });
  const hosted = { ...win([[1, 0], [2, 0]], 1), parent_element: 'Wall (S)', pitch: undefined } as Element;
  store.setState({ elementsById: { [south.id]: south, w: hosted }, elementIds: [south.id, 'w'] });
  store.getState().removeElement(south.id);
  expect(store.getState().elementsById.w).toMatchObject({ parent_element: null, orientation360: 180, pitch: 85 });
});

it('a user delete of a wall takes its windows and their vents; a ventilation unit on it stays, detached', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
  const south = wall('Wall (S)', [[0, 0], [4, 0]], 0, { orientation360: 180, pitch: 85 });
  const hosted = { ...win([[1, 0], [2, 0]], 1), parent_element: 'Wall (S)', pitch: undefined } as Element;
  const vent = { id: 'v', name: 'Vent', type: 'Vents', parent_element: 'Window', coordinates: [{ x: 1.5, y: 0, z: 0 }] } as unknown as Element;
  const piv = { id: 'piv', name: 'PIV', type: 'MechanicalVentilation', vent_type: 'Positive input ventilation', parent_element: 'Wall (S)', coordinates: [{ x: 3, y: 0, z: 0 }] } as unknown as Element;
  const other = { ...win([[5, 0], [6, 0]], 1), id: 'w2', name: 'Window 2' } as Element;
  store.setState({ elementsById: { [south.id]: south, w: hosted, v: vent, piv, w2: other }, elementIds: [south.id, 'w', 'v', 'piv', 'w2'] });
  const { ids } = deletionSet(store.getState().elementsById, [south.id]);
  expect(ids.sort()).toEqual([south.id, 'v', 'w'].sort());
  store.getState().removeElements(ids);
  expect(store.getState().elementIds).toEqual(['piv', 'w2']);
  expect(store.getState().elementsById.piv).toMatchObject({ parent_element: null });
});

it('a user delete of a window takes its background vent; one Undo brings both back', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/example_semi_detached.csv'), 'utf8'));
  store.getState().seedHistory('load');
  const named = (name: string) => Object.values(store.getState().elementsById).find((element) => element.name === name);
  expect(named('Background Vent 2')?.parent_element).toBe('Window 1');
  // As the canvas deletes one element.
  deleteWithUndo(store, [named('Window 1')!.id]);
  // Its three reveal shadings, its vent, and the four bridges round it that join it.
  expect(currentUndoToast()?.message).toBe("Deleted 'Window 1' and 8 elements with it.");
  expect(named('Window 1')).toBeUndefined();
  expect(named('Background Vent 2')).toBeUndefined();
  expect(named('Auto_TB_13')).toBeUndefined();
  expect(named('Background Vent 1')?.parent_element).toBe('Window');
  undoOfferedChange();
  expect(named('Window 1')).toBeDefined();
  expect(named('Background Vent 2')?.parent_element).toBe('Window 1');
});

it('the Delete window fix takes what the window hosts and the bridges round it, as Delete does; one Undo brings them back', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/example_semi_detached.csv'), 'utf8'));
  store.getState().seedHistory('load');
  const names = () => Object.values(store.getState().elementsById).map((element) => element.name);
  const before = names();
  const windowId = Object.values(store.getState().elementsById).find((element) => element.name === 'Window 1')!.id;
  issueAction(store, { elementId: windowId, fix: 'delete' }, { epc: true })!.run();
  expect(before.filter((name) => !names().includes(name)).sort()).toEqual([
    'Auto_TB_13', 'Auto_TB_14', 'Auto_TB_15', 'Auto_TB_16', 'Background Vent 2',
    'Window 1', 'Window 1 Reveal Left Fin', 'Window 1 Reveal Overhang', 'Window 1 Reveal Right Fin',
  ]);
  expect(currentUndoToast()?.message).toBe("Deleted 'Window 1' and 8 elements with it.");
  undoOfferedChange();
  expect(names().sort()).toEqual(before.sort());
});

it('a user delete the floor zone refuses changes nothing and offers no Undo', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/example_semi_detached.csv'), 'utf8'));
  store.getState().seedHistory('load');
  const all = Object.values(store.getState().elementsById);
  // The upper storey's walls, one with a window in it: the delete detaches or takes what they host,
  // and the storey below loses the storey over it.
  const walls = all.filter((e) => isVerticalLineWall(e) && Math.floor(e.coordinates[0]!.z) === 1);
  expect(walls.some((wall) => wall.type === 'BuildingElementOpaque' && all.some((child) => child.parent_element === wall.name))).toBe(true);
  const before = store.getState().elementsById;
  const history = store.getState().history;
  dismissUndoToast();
  setConverterFloorZoneSource(null);
  try {
    // With a change made in the same step (a plot left out of the shading).
    deleteWithUndo(store, walls.map((wall) => wall.id), { also: plotsLeftOutChange(store, ['plot-2'], true) });
  } finally {
    setConverterFloorZoneSource(() => 0.25);
  }
  expect(store.getState().elementsById).toBe(before);
  expect(store.getState().developmentLeftOutStems).toEqual([]);
  expect(store.getState().history).toEqual(history);
  expect(currentUndoToast()?.message).toMatch(/cannot read the floor zone/);
});

it('a wall turned into a Non-Exposed type leaves its window the facing it had, as its own', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
  const south = wall('Wall (S)', [[0, 0], [4, 0]], 0, { orientation360: 180, pitch: 85 });
  const hosted = { ...win([[1, 0], [2, 0]], 1), parent_element: 'Wall (S)', pitch: undefined } as Element;
  store.setState({ elementsById: { [south.id]: south, w: hosted }, elementIds: [south.id, 'w'] });
  store.getState().updateElement(south.id, { type: 'BuildingElementAdjacentUnconditionedSpace_Simple' } as Partial<Element>);
  // The converter keeps a window's own values in a Non-Exposed wall, so it gets the wall's last ones.
  expect(store.getState().elementsById.w).toMatchObject({ parent_element: 'Wall (S)', orientation360: 180, pitch: 85 });
});

it('a window in a Non-Exposed wall takes a typed orientation as an unhosted window does', () => {
  const typed = (parent: string | null) => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
    const garage = wall('Garage wall', [[0, 0], [4, 0]], 0, { type: 'BuildingElementAdjacentUnconditionedSpace_Simple', orientation360: 0 });
    const window = { ...win([[1, 0], [2, 0]], 1), parent_element: parent, orientation360: 0 } as Element;
    store.setState({ elementsById: { [garage.id]: garage, w: window }, elementIds: [garage.id, 'w'] });
    // The form's orientation field (wallShared.applyOrientationToGeometry).
    const coordinates = applyCompassOrientationToLineCoords(window.coordinates as never, 90, 0)!;
    store.getState().updateElement('w', { coordinates });
    return store.getState().elementsById.w as Element & { orientation360?: number };
  };
  const inGarageWall = typed('Garage wall');
  const unhosted = typed(null);
  expect(inGarageWall.orientation360).toBe(90);
  expect(inGarageWall.coordinates).toEqual(unhosted.coordinates);
  expect(unhosted.orientation360).toBe(90);
});

it('the read-only Area line shows only when the outline is not a plain rectangle', async () => {
  const { areaRepeatsSize } = await import('../profileLineFace');
  const plain = win([[0, 0], [1, 0]], 1);
  expect(areaRepeatsSize(plain, 'line')).toBe(true);
  expect(areaRepeatsSize(plain, 'polygon')).toBe(false);
  expect(areaRepeatsSize(plain, 'sloped-polygon')).toBe(false);
  const shaped = { ...plain, extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 1 }, { t: 1, h: 2 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } } } as Element;
  expect(areaRepeatsSize(shaped, 'line')).toBe(false);
});

describe('deletionMessage', () => {
  const south = wall('Wall (S)', [[0, 0], [4, 0]]);
  const north = wall('Wall (N)', [[0, 5], [4, 5]]);
  const opening = (id: string, parent: string) => ({ ...win([[1, 0], [2, 0]], 1), id, name: id, parent_element: parent }) as Element;
  const elements = Object.fromEntries([
    south, north, opening('w1', 'Wall (S)'), opening('w2', 'Wall (S)'), opening('w3', 'Wall (N)'), opening('w4', 'Wall (N)'), opening('w5', 'Wall (N)'),
  ].map((e) => [e.id, e]));

  it('names one element and counts what goes with it', () => {
    expect(deletionMessage(elements, ['w1'])).toBe("Deleted 'w1'.");
    expect(deletionMessage(elements, [south.id])).toBe("Deleted 'Wall (S)' and 2 elements with it.");
  });

  it('counts the whole set for several elements, not only the selected ones', () => {
    expect(deletionMessage(elements, [south.id, north.id])).toBe('Deleted 7 elements: the 2 you selected and 5 that go with them.');
    expect(deletionMessage(elements, ['w1', 'w2'])).toBe('Deleted 2 elements.');
  });

  it('a multi-select delete goes at once, says how many went, and one Undo brings them all back', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
    // History entries are the saved CSV, so the elements need their zone.
    store.setState({ elementsById: elements, elementIds: Object.keys(elements), zones: [{ id: 'z', name: 'Zone', floorArea: 20, height: 2.5 }] });
    store.getState().seedHistory('load');
    deleteWithUndo(store, [south.id, north.id]);
    expect(store.getState().elementIds).toEqual([]);
    expect(currentUndoToast()).toMatchObject({ message: 'Deleted 7 elements: the 2 you selected and 5 that go with them.', at: 'canvas' });
    undoOfferedChange();
    expect(Object.keys(store.getState().elementsById)).toHaveLength(7);
  });

  it('asks first when the model cannot be saved as it stands, as then no Undo is recorded', async () => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
    store.setState({ elementsById: elements, elementIds: Object.keys(elements), getDocumentCsv: () => { throw new Error('no zone'); } });
    const unmountHost = mountQuestionHost();
    deleteWithUndo(store, ['w1', 'w2']);
    expect(currentQuestion()).toMatchObject({
      title: 'Delete without Undo',
      message: 'Vulcan cannot record this delete for Undo, because the model cannot be saved as it is. Save shows why. Delete 2 elements anyway?',
      answer: 'Delete',
    });
    answerQuestion(null);
    await Promise.resolve();
    expect(store.getState().elementIds).toHaveLength(7);
    deleteWithUndo(store, ['w1', 'w2']);
    answerQuestion('');
    await vi.waitFor(() => expect(store.getState().elementIds).toHaveLength(5));
    unmountHost();
  });

  it('deletes what is there when the answer comes, and says so when no question can be asked', async () => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
    store.setState({ elementsById: elements, elementIds: Object.keys(elements), getDocumentCsv: () => { throw new Error('no zone'); } });
    const unmountHost = mountQuestionHost();
    deleteWithUndo(store, [south.id]);
    // A window added to the wall while the question is open is not in a set read before the answer.
    store.setState((state) => ({ elementIds: [...state.elementIds, 'late'], elementsById: { ...state.elementsById, late: opening('late', 'Wall (S)') } }));
    answerQuestion('');
    await vi.waitFor(() => expect(store.getState().elementsById.late).toBeUndefined());
    unmountHost();
    deleteWithUndo(store, ['w3']);
    await vi.waitFor(() => expect(currentUndoToast()).toMatchObject({ message: "Vulcan did not delete 'w3'. Try again.", error: true }));
    expect(store.getState().elementsById.w3).toBeDefined();
    dismissUndoToast();
  });
});

it('deleting a wall takes the thermal bridges that join it as their second element, and Undo brings them back', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
  store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/example_semi_detached.csv'), 'utf8'));
  store.getState().seedHistory('load');
  const named = (name: string) => Object.values(store.getState().elementsById).find((element) => element.name === name);
  const westId = named('Wall (W)')!.id;
  // Auto_TB_45 is on Wall (N) and joins Wall (W); Auto_TB_46 is on Wall (W).
  expect(named('Auto_TB_45')?.extra_json?.thermal_bridge_source).toMatchObject({ host_wall_b_id: westId });
  // A move does not take the corner on the other wall: that wall still holds it.
  expect(moveSet(store.getState().elementsById, [westId])).not.toContain(named('Auto_TB_45')!.id);
  deleteWithUndo(store, [westId]);
  // The Undo notice counts the corner too: Auto_TB_41 and Auto_TB_46 on the wall, and Auto_TB_45.
  expect(currentUndoToast()?.message).toBe("Deleted 'Wall (W)' and 3 elements with it.");
  expect(named('Auto_TB_46')).toBeUndefined();
  expect(named('Auto_TB_45')).toBeUndefined();
  undoOfferedChange();
  expect(named('Auto_TB_45')?.extra_json?.thermal_bridge_source).toMatchObject({ host_wall_b_id: named('Wall (W)')!.id });
});

const semiDetached = () => readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/example_semi_detached.csv'), 'utf8');
type Store = ReturnType<typeof createGeometryStore>;
const newStore = () => createGeometryStore({ defaultDefaultsPath: null, schemaPort: unavailableGeometrySchemaPort });
const byName = (store: Store, name: string) => Object.values(store.getState().elementsById).find((element) => element.name === name);
/** The file a build before deletes took the bridges that join an element saved: its delete took only `taken`. */
const savedAfterOldDelete = (taken: string[]) => {
  const before = newStore();
  before.getState().loadFromCSV(semiDetached());
  before.getState().removeElements(taken.map((name) => byName(before, name)!.id));
  return before.getState().getDocumentCsv();
};

it('opening a model saved with a bridge whose second wall was deleted leaves the bridge out and says so', () => {
  const saved = savedAfterOldDelete(['Wall (W)', 'Auto_TB_41', 'Auto_TB_46']);
  expect(saved).toMatch(/Auto_TB_45,.*""host_wall_b_id"":""\w+""/);
  const store = newStore();
  const result = store.getState().loadFromCSV(saved);
  // As a delete of Wall (W) now takes it, and not paired with the corner of the storey above.
  expect(byName(store, 'Auto_TB_45')).toBeUndefined();
  expect(result.warnings).toEqual([
    "Saving the model will delete 1 value this file holds. Check it before you save.\nThermal bridge 'Auto_TB_45' on 'Wall (N)' is left out, because the other wall it joins is not in the model.",
  ]);
});

it('opening a model saved with the bridges round a deleted window leaves them out and says so', () => {
  const saved = savedAfterOldDelete(['Window 1', 'Background Vent 2', 'Window 1 Reveal Overhang', 'Window 1 Reveal Left Fin', 'Window 1 Reveal Right Fin']);
  expect(saved).toMatch(/Auto_TB_13,.*""host_wall_id"":""\w+""/);
  const store = newStore();
  const result = store.getState().loadFromCSV(saved);
  for (const name of ['Auto_TB_13', 'Auto_TB_14', 'Auto_TB_15', 'Auto_TB_16']) expect(byName(store, name), name).toBeUndefined();
  expect(result.warnings).toEqual([
    'Saving the model will delete 4 values this file holds. Check them before you save.\n'
      + ['13', '14', '15', '16'].map((n) => `Thermal bridge 'Auto_TB_${n}' is left out, because the window it joins is not in the model`).join('; ') + '.',
  ]);
});

it('deleting a floor to draw it again keeps a bridge that names it as its floor, also after a save and open', () => {
  const store = newStore();
  store.getState().loadFromCSV(semiDetached());
  store.getState().seedHistory('load');
  const bridge = byName(store, 'Auto_TB_45')!;
  const source = bridge.extra_json!.thermal_bridge_source as Record<string, unknown>;
  // As an adopted detailed junction records the floor.
  store.getState().updateElement(bridge.id, { extra_json: { ...bridge.extra_json, thermal_bridge_source: { ...source, host_floor_id: byName(store, 'Floor')!.id } } } as Partial<Element>);
  deleteWithUndo(store, [byName(store, 'Floor')!.id]);
  expect(byName(store, 'Auto_TB_45')).toBeDefined();
  const reopened = newStore();
  const result = reopened.getState().loadFromCSV(store.getState().getDocumentCsv());
  expect(byName(reopened, 'Auto_TB_45')).toBeDefined();
  expect(result.warnings.join('\n')).not.toContain('Auto_TB_45');
});

it('a corner whose second wall is gone does not pair with the corner of the storey above on open', () => {
  // A file that saves hosts by id: open matches each bridge to the junction at its place.
  const saved = savedAfterOldDelete(['Wall (W)', 'Auto_TB_41', 'Auto_TB_46'])
    .replace(/""host_wall(_b)?_name"":""[^"]*""/g, '""host_wall$1_id"":""old-id""');
  const store = newStore();
  store.getState().loadFromCSV(saved);
  const source = byName(store, 'Auto_TB_45')!.extra_json!.thermal_bridge_source as Record<string, unknown>;
  // Its hosts stay unresolved, for validation to show.
  expect([source.host_wall_id, source.host_wall_b_id].map((id) => store.getState().elementsById[id as string])).toEqual([undefined, undefined]);
  // The corner above still pairs with its own walls.
  const above = byName(store, 'Auto_TB_47')!.extra_json!.thermal_bridge_source as Record<string, unknown>;
  expect(new Set([above.host_wall_id, above.host_wall_b_id])).toEqual(new Set([byName(store, 'Wall (N) 1')!.id, byName(store, 'Wall (W) 1')!.id]));
});
