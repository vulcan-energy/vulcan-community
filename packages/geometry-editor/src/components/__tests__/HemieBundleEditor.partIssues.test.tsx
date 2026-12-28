// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { bayWindowsAtPlacement, drawHemieBundle, getHemieBundle, getHostSplit, hemieBundleHostProblem, getHemieBundleMembers, isHemieBundleAnchor, partRoofMembers, type BayParameters, type ConservatoryParameters, type HemieBundleKind } from '../../lib/hemieBundles';
import { currentUndoToast, undoOfferedChange } from '../../lib/undoToast';
import { drawRoofPart, partRoofParameters, roofParameters } from '../../lib/roofPart';
import { bayWithRoof, fitted, moveBayFront, moveEastWall } from '../../lib/__tests__/fittedRoofFixtures';
import type { BuildingElementOpaque, BuildingElementTransparent, Element } from '../../geometry/types';
import type { BuildErrorItem } from '../../types/buildErrors';
import { createGeometryStore, GeometryStoreProvider, useGeometryStore } from '../../stores/geometryStore';
import { HemieBundleEditor } from '../HemieBundleEditor';

const CONSERVATORY: ConservatoryParameters = {
  centre: 3, width: 3, depth: 3, conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5,
};

/**
 * A part on a south wall of an existing building, its panel open, and the live check's errors set on it. `marked`: the
 * member the editor opened on (as a click on it, or a row's go-to, opens it), by its role.
 */
function panel(kind: Exclude<HemieBundleKind, 'roof'>, { roof = false, editRoof = false, bay = {} as Partial<BayParameters>, conservatory = {} as Partial<ConservatoryParameters>, marked = '' } = {}) {
  const schemaPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort });
  store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([{
    name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId, parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }], width: 6, height: 2.4, area: 14.4, pitch: 90, orientation360: 180, base_height: 0,
  }] as never);
  const wall = Object.values(store.getState().elementsById)[0] as BuildingElementOpaque;
  const done = drawHemieBundle(store.getState(), kind, wall, kind === 'bay'
    ? { centre: 3, openingWidth: 2.4, depth: 0.6, frontWidth: 1.2, ...bayWindowsAtPlacement('canted'), ...bay }
    : { ...CONSERVATORY, ...conservatory });
  if ('problem' in done) throw new Error(done.problem);
  const all = () => Object.values(store.getState().elementsById);
  const bundleId = getHemieBundle(store.getState().elementsById[done.anchorId])!.bundle_id;
  if (roof) {
    const drawn = drawRoofPart(store.getState(), partRoofParameters(Object.values(store.getState().elementsById), bundleId)!);
    if ('problem' in drawn) throw new Error(drawn.problem);
  }
  const member = (role: string) => getHemieBundleMembers(all(), bundleId).find((m) => getHemieBundle(m)!.role === role) as BuildingElementOpaque | BuildingElementTransparent;
  const byName = (name: string) => all().find((e) => e.name === name);
  const drawByHand = (name: string, on: Element, door = false) => act(() => {
    store.getState().addElements([{
      name, type: door ? 'BuildingElementOpaque' : 'BuildingElementTransparent', zoneId, parent_element: on.name,
      coordinates: on.coordinates, width: 0.4, height: 1, base_height: 0.5, pitch: 90, ...(door ? { is_external_door: true } : {}),
    }] as never);
  });
  /** The live check's error on `element`, as the converter writes it. */
  const check = (element: Element, message: string, fix?: BuildErrorItem['fix']) => act(() => {
    store.setState({ targetValidation: { hemVersion: 'epc', items: [{ source: 'build', code: 'E_EPC_HEMIE_BAY', path: `/Zone/Dwelling/BuildingElement/${element.name}`, message, ...(fix ? { fix } : {}) }] } });
  });
  const noop = () => {};
  const redrawn = vi.fn();
  // `editRoof`: the part's own roof's editor is open, as a click on a roof plane opens it.
  // The editor on the part as the store holds it now, as the app passes it.
  // A part detached or deleted closes its editor.
  const Live = () => {
    const anchor = useGeometryStore((st) => st.elementsById[edited.id]);
    return anchor && getHemieBundle(anchor) ? <HemieBundleEditor anchor={anchor} markedId={marked ? member(marked).id : ''} onEditMembers={noop} onRedrawn={redrawn} onDone={noop} onDelete={noop} onOpenPart={noop} /> : null;
  };
  const edited = editRoof ? partRoofMembers(all(), bundleId).find((m) => getHemieBundle(m)!.kind === 'roof' && isHemieBundleAnchor(getHemieBundle(m)))! : store.getState().elementsById[done.anchorId]!;
  render(
    <GeometryEditorServicePortsProvider schemaPort={schemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <Live />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return { store, all, member, byName, drawByHand, check, bundleId, zoneId, redrawn };
}

describe('the part panel lists the live check\'s errors on its members, each with its fix', () => {
  it('places an asymmetric bay again from its values: its walls go back, their fabric and the windows\' opening type stay', () => {
    const { store, member, check } = panel('bay');
    const left = member('left-wall');
    const window = member('front-window');
    const drawn = left.coordinates;
    act(() => store.getState().updateElementsBulk({
      [left.id]: { coordinates: [left.coordinates[0]!, { ...left.coordinates[1]!, x: left.coordinates[1]!.x + 0.3 }], base_height: 0.4, extra_json: { ...left.extra_json, u_value: 1.7 } },
      [window.id]: { extra_json: { ...window.extra_json, window_sections: [{ window_type: 'top third opening' }] } },
    }));
    check(member('front-wall'), "The bay walls 'Bay 1 left' are not symmetric. Give the bay two equal sides.", 'place_again');
    expect(screen.getByText(/are not symmetric/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Place again' }));
    const now = member('left-wall');
    expect(now.coordinates).toEqual(drawn);
    expect(now.base_height).toBe(0);
    expect(now.extra_json?.u_value).toBe(1.7);
    expect((member('front-window').extra_json as { window_sections: unknown }).window_sections).toEqual([{ window_type: 'top third opening' }]);
    // One undo step, with the undo notice.
    expect(currentUndoToast()?.message).toMatch(/^Placed '.+' again on 'Wall \(S\)'\.$/);
    act(() => { undoOfferedChange(); });
    expect(member('left-wall').base_height).toBe(0.4);
  });

  it('places a bay again with no front window: its window comes back in one undo step, and the vent and shading on its walls stay', () => {
    const { store, member, byName, check, zoneId } = panel('bay');
    const left = member('left-wall');
    const front = member('front-window');
    act(() => store.getState().addElements([
      { type: 'Vents', name: 'Vent', zoneId, mid_height_air_flow_path: 1.5, area_cm2: 25, parent_element: left.name, coordinates: [left.coordinates[0]] },
      { type: 'WindowShading', name: 'Sill', zoneId, shading_type: 'overhang', depth: 0.3, distance: 0.1, parent_element: member('left-window').name, coordinates: member('left-window').coordinates },
    ] as never));
    act(() => store.getState().removeElements([front.id]));
    act(() => store.getState().saveToHistory('removed'));
    check(member('front-wall'), "Bay front 'Bay 1 front' has no window. Give the bay front a window.", 'place_again');
    fireEvent.click(screen.getByRole('button', { name: 'Place again' }));
    expect(member('front-window')).toBeTruthy();
    expect(byName('Vent')?.parent_element).toBe(left.name);
    expect(byName('Sill')?.parent_element).toBe(member('left-window').name);
    act(() => { undoOfferedChange(); });
    expect(member('front-window')).toBeUndefined();
    expect(byName('Vent')).toBeTruthy();
  });

  it("places a conservatory again from its roof's own editor: the roof editor's redraw is not called for the conservatory", () => {
    const { store, all, check, bundleId, redrawn } = panel('conservatory', { roof: true, editRoof: true });
    const roof = () => partRoofMembers(all(), bundleId);
    const lights = roof().filter((m) => m.type === 'BuildingElementTransparent');
    act(() => store.getState().removeElements(lights.map((m) => m.id)));
    const plane = roof().find((m) => m.type === 'BuildingElementOpaque')!;
    act(() => { store.getState().setSelectedElementIds([plane.id]); store.getState().setSelection({ type: 'element', id: plane.id }); });
    check(plane, "The roof of conservatory 'Conservatory 1' has no glazing to take the glazing construction from. Place 'Conservatory 1' again.", 'place_again');
    fireEvent.click(screen.getByRole('button', { name: 'Place again' }));
    expect(roof().filter((m) => m.type === 'BuildingElementTransparent').length).toBe(lights.length);
    // The roof editor's redraw callback is for its own roof part, not the conservatory: the draw keeps the plane, so
    // the selection stays on it (a draw that removed it would select the conservatory).
    expect(redrawn).not.toHaveBeenCalled();
    expect(store.getState().selectedElementIds).toEqual([plane.id]);
    expect(store.getState().elementsById[plane.id]).toBeTruthy();
  });

  it('places a conservatory again from an error on its roof: the roof glazing comes back', () => {
    const { store, all, check, bundleId } = panel('conservatory', { roof: true });
    const roof = () => partRoofMembers(all(), bundleId);
    const lights = roof().filter((m) => m.type === 'BuildingElementTransparent');
    expect(lights.length).toBeGreaterThan(0);
    act(() => store.getState().removeElements(lights.map((m) => m.id)));
    const plane = roof().find((m) => m.type === 'BuildingElementOpaque')!;
    check(plane, "The roof of conservatory 'Conservatory 1' has no glazing to take the glazing construction from. Place 'Conservatory 1' again.", 'place_again');
    fireEvent.click(screen.getByRole('button', { name: 'Place again' }));
    expect(roof().filter((m) => m.type === 'BuildingElementTransparent').length).toBe(lights.length);
  });

  it('deletes a window drawn on a conservatory wall', () => {
    const { member, byName, drawByHand, check } = panel('conservatory');
    drawByHand('Hand', member('front-wall'));
    check(byName('Hand')!, "'Hand' is a window drawn on conservatory wall 'Conservatory 1 front'. Delete the window.", 'delete');
    fireEvent.click(screen.getByRole('button', { name: 'Delete window' }));
    expect(byName('Hand')).toBeUndefined();
    expect(currentUndoToast()?.message).toBe("Deleted 'Hand'.");
    act(() => { undoOfferedChange(); });
    expect(byName('Hand')).toBeTruthy();
  });

  it('deletes the second window drawn in a bay side wall, and keeps the bay\'s own', () => {
    const { member, byName, drawByHand, check } = panel('bay');
    const left = member('left-wall');
    drawByHand('Hand', left);
    check(left, `Bay wall '${left.name}' has 2 windows. Give each bay side wall one window, or none.`, 'delete');
    fireEvent.click(screen.getByRole('button', { name: 'Delete window' }));
    expect(byName('Hand')).toBeUndefined();
    expect(member('left-window')).toBeTruthy();
  });

  it('deletes a door drawn in a bay wall', () => {
    const { member, byName, drawByHand, check } = panel('bay');
    drawByHand('Door', member('left-wall'), true);
    check(byName('Door')!, "Door 'Door' is in a bay wall, which holds windows only.", 'delete');
    fireEvent.click(screen.getByRole('button', { name: 'Delete door' }));
    expect(byName('Door')).toBeUndefined();
  });

  it('detaches a conservatory with a storey drawn over it', () => {
    const { member, check, bundleId, all } = panel('conservatory');
    check(member('floor'), "Conservatory 'Conservatory 1' has 2 storeys. A conservatory is a single storey. Remove what is drawn over the conservatory, or detach the conservatory: its walls and floor then become part of the dwelling.", 'detach');
    const row = screen.getByText(/Remove what is drawn over the conservatory/).closest('.part-editor__issue') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Detach' }));
    expect(getHemieBundleMembers(all(), bundleId)).toEqual([]);
    expect(currentUndoToast()?.message).toMatch(/^Detached /);
  });

  it('shows an error with no fix without a button, and none from a check of an older model', () => {
    const { store, member, check } = panel('bay');
    check(member('front-wall'), 'The glazing of the bay differs in close shading.');
    expect(screen.getByText(/differs in close shading/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(Place again|Delete (window|door)s?)$/ })).toBeNull();
    // The check names the elements it read: one changed since is not described by it.
    act(() => store.setState({ targetValidation: { ...store.getState().targetValidation!, elementsById: {} } }));
    expect(screen.queryByText(/differs in close shading/)).toBeNull();
  });
});

describe('Place again for a part its host wall no longer holds', () => {
  /** The pieces of the wall the part split, as the assessor edits them. */
  const editHost = (store: ReturnType<typeof panel>['store'], bundleId: string, change: (piece: Element) => Partial<Element>) => act(() => {
    store.getState().updateElementsBulk(Object.fromEntries(Object.values(store.getState().elementsById)
      .filter((e) => getHostSplit(e)?.bundle_id === bundleId).map((e) => [e.id, change(e)])) as never);
  });

  it('a piece of the wall moved off its line: the message says to delete the bay, and nothing offers Place again', () => {
    const { store, all, member, bundleId } = panel('bay');
    const piece = all().find((e) => getHostSplit(e)?.bundle_id === bundleId && getHostSplit(e)!.piece === 'start')!;
    act(() => store.getState().updateElement(piece.id, { coordinates: piece.coordinates.map((p) => ({ ...p, y: p.y - 1 })) } as never));
    expect(screen.getByText(/moved off the line the bay was drawn on\. Delete the bay and place it again\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Place again' })).toBeNull();
    expect(store.getState().validateElement(member('front-wall')).issues.some((issue) => issue.fix)).toBe(false);
  });

  it('a wall lowered under its bay: the message names the field, no Place again, and a new value placed on Enter places the bay', () => {
    const { store, all, member, bundleId } = panel('bay', { bay: { wallHeight: 2.3 } });
    editHost(store, bundleId, () => ({ height: 2 }));
    expect(screen.getByText("Give the bay height above 0 m and no more than the height of 'Wall (S)' (2 m), or leave it blank.")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Place again' })).toBeNull();
    // The row goes to the field the message names, with no fix button of its own.
    const issue = store.getState().validateElement(member('front-wall')).issues.find((i) => /Give the bay height/.test(i.message))!;
    expect([issue.fieldKey, issue.fix]).toEqual(['wallHeight', undefined]);
    // As the assessor does: a new Bay height, then Enter (a blur does the same).
    const field = screen.getByLabelText('Bay height');
    fireEvent.change(field, { target: { value: '1.8' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect((member('left-wall') as BuildingElementOpaque).height).toBe(1.8);
    expect(hemieBundleHostProblem(member('front-wall'), all())).toBeNull();
    expect(screen.queryByText(/Give the bay height/)).toBeNull();
  });
  // A row's go-to (`requestGoTo` with the issue's field) lands on the field the message names.
  it('a wall lowered under its bay: the row goes to Bay height', () => {
    const { store, member, bundleId } = panel('bay', { bay: { wallHeight: 2.3 }, marked: 'front-wall' });
    editHost(store, bundleId, () => ({ height: 2 }));
    const front = member('front-wall');
    const issue = store.getState().validateElement(front).issues.find((i) => /Give the bay height/.test(i.message))!;
    act(() => store.getState().requestGoTo(front.id, issue.fieldKey!));
    expect(document.activeElement).toBe(screen.getByLabelText('Bay height'));
  });

  it('a wall shortened under its bay: the message names the opening, and the row goes to Opening width', () => {
    const { store, all, member, bundleId } = panel('bay', { marked: 'front-wall' });
    // A bay saved before parts split their wall, on a wall 4 m long: its opening (1.8 m to 4.2 m) runs past the end.
    const pieces = all().filter((e) => getHostSplit(e)?.bundle_id === bundleId);
    const zoneId = pieces[0]!.zoneId;
    act(() => {
      store.getState().removeElements(pieces.map((e) => e.id));
      store.getState().addElements([{
        name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId, parent_element: null,
        coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }], width: 4, height: 2.4, area: 9.6, pitch: 90, orientation360: 180, base_height: 0,
      }] as never);
    });
    const front = member('front-wall');
    const issue = store.getState().validateElement(front).issues.find((i) => /The opening runs past the ends of/.test(i.message))!;
    expect(issue.fieldKey).toBe('openingWidth');
    act(() => store.getState().requestGoTo(front.id, issue.fieldKey!));
    expect(document.activeElement).toBe(screen.getByLabelText('Opening width'));
  });

  it('a wall lowered under its conservatory\'s dwarf wall: the message names Dwarf wall, and the row goes there', () => {
    const { store, member, bundleId } = panel('conservatory', { conservatory: { wallHeight: undefined }, marked: 'front-wall' });
    editHost(store, bundleId, () => ({ height: 0.5 }));
    const front = member('front-wall');
    const issue = store.getState().validateElement(front).issues.find((i) => /Give the dwarf wall/.test(i.message))!;
    expect(issue.message).toMatch(/: Give the dwarf wall from 0 m to below the eaves height \(0\.5 m\)\.$/);
    expect([issue.fieldKey, issue.fix]).toEqual(['dwarfWallHeight', undefined]);
    act(() => store.getState().requestGoTo(front.id, issue.fieldKey!));
    expect(document.activeElement).toBe(screen.getByLabelText('Dwarf wall'));
  });
});

describe('the roof editor of a roof its walls have left', () => {
  const show = (store: ReturnType<typeof createGeometryStore>, anchorId: string, schemaPort: typeof canonicalGeometrySchemaPort) => {
    const noop = () => {};
    // The anchor as the store holds it now, as the canvas passes it.
    const Live = () => <HemieBundleEditor anchor={useGeometryStore((st) => st.elementsById[anchorId]!)} markedId="" onEditMembers={noop} onRedrawn={noop} onDone={noop} onDelete={noop} onOpenPart={noop} />;
    render(
      <GeometryEditorServicePortsProvider schemaPort={schemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <Live />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
  };
  const schemaPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) };

  it('says the issue in place of "it no longer fits", and its Refit fits the roof to the moved wall', () => {
    const store = fitted({ defaultDefaultsPath: null, schemaPort });
    const anchorId = Object.values(store.getState().elementsById).find((e) => roofParameters(e))!.id;
    const eastmost = () => Math.max(...Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof').flatMap((e) => e.coordinates.map((p) => p.x)));
    show(store, anchorId, schemaPort);
    const message = "'Roof 1' does not fit its walls now. Refit the roof to its walls.";
    expect(screen.queryByText(message)).toBeNull();
    act(() => moveEastWall(store));
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(screen.queryByText('Refit the roof: it no longer fits')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Refit' }));
    expect(eastmost()).toBeCloseTo(9, 3);
    expect(screen.queryByText(message)).toBeNull();
  });

  it('a bay\'s roof: its Refit draws the bay from its measurements and fits the roof to it', () => {
    const { store, roofAnchorId, bayWall, southmost } = bayWithRoof({ defaultDefaultsPath: null, schemaPort });
    const start = southmost();
    show(store, roofAnchorId, schemaPort);
    act(() => moveBayFront(store, bayWall));
    expect(screen.getByRole('alert').textContent).toBe("'Bay 1 roof' does not fit its walls now. Refit the roof to its walls.");
    fireEvent.click(screen.getByRole('button', { name: 'Refit' }));
    expect(southmost()).toBeCloseTo(start, 3);
    expect(bayWall('front-wall').coordinates[0]!.y).toBeCloseTo(start, 3);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
