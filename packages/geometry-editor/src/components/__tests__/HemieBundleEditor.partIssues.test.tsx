// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { bayWindowsAtPlacement, drawHemieBundle, getHemieBundle, getHemieBundleMembers, partRoofMembers, type ConservatoryParameters, type HemieBundleKind } from '../../lib/hemieBundles';
import { currentUndoToast, undoOfferedChange } from '../../lib/undoToast';
import { drawRoofPart, partRoofParameters } from '../../lib/roofPart';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import type { BuildErrorItem } from '../../types/buildErrors';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { HemieBundleEditor } from '../HemieBundleEditor';

const CONSERVATORY: ConservatoryParameters = {
  centre: 3, width: 3, depth: 3, conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6, roofGlazingFraction: 0.5,
};

/** A part on a south wall of an existing building, its panel open, and the live check's errors set on it. */
function panel(kind: Exclude<HemieBundleKind, 'roof'>, { roof = false } = {}) {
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
    ? { centre: 3, openingWidth: 2.4, depth: 0.6, frontWidth: 1.2, ...bayWindowsAtPlacement('canted') }
    : CONSERVATORY);
  if ('problem' in done) throw new Error(done.problem);
  const all = () => Object.values(store.getState().elementsById);
  const bundleId = getHemieBundle(store.getState().elementsById[done.anchorId])!.bundle_id;
  if (roof) {
    const drawn = drawRoofPart(store.getState(), partRoofParameters(Object.values(store.getState().elementsById), bundleId)!);
    if ('problem' in drawn) throw new Error(drawn.problem);
  }
  const member = (role: string) => getHemieBundleMembers(all(), bundleId).find((m) => getHemieBundle(m)!.role === role)!;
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
  render(
    <GeometryEditorServicePortsProvider schemaPort={schemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <HemieBundleEditor anchor={store.getState().elementsById[done.anchorId]} markedId="" onEditMembers={noop} onRedrawn={noop} onDone={noop} onDelete={noop} onOpenPart={noop} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return { store, all, member, byName, drawByHand, check, bundleId, zoneId };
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
    check(member('front-wall'), "Bay front 'Bay 1 front' has 0 windows. Give the bay front exactly one window.", 'place_again');
    fireEvent.click(screen.getByRole('button', { name: 'Place again' }));
    expect(member('front-window')).toBeTruthy();
    expect(byName('Vent')?.parent_element).toBe(left.name);
    expect(byName('Sill')?.parent_element).toBe(member('left-window').name);
    act(() => { undoOfferedChange(); });
    expect(member('front-window')).toBeUndefined();
    expect(byName('Vent')).toBeTruthy();
  });

  it('places a conservatory again from an error on its roof: the roof glazing comes back', () => {
    const { store, all, check, bundleId } = panel('conservatory', { roof: true });
    const roof = () => partRoofMembers(all(), bundleId);
    const lights = roof().filter((m) => m.type === 'BuildingElementTransparent');
    expect(lights.length).toBeGreaterThan(0);
    act(() => store.getState().removeElements(lights.map((m) => m.id)));
    const plane = roof().find((m) => m.type === 'BuildingElementOpaque')!;
    check(plane, "The roof of conservatory 'Conservatory 1' has no glazing to take the glazing construction from. Choose Place again on the conservatory.", 'place_again');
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

  it('deletes the second window drawn in a bay facet, and keeps the bay\'s own', () => {
    const { member, byName, drawByHand, check } = panel('bay');
    drawByHand('Hand', member('front-wall'));
    check(member('front-wall'), "Bay front 'Bay 1 front' has 2 windows. Give the bay front exactly one window.", 'delete');
    fireEvent.click(screen.getByRole('button', { name: 'Delete window' }));
    expect(byName('Hand')).toBeUndefined();
    expect(member('front-window')).toBeTruthy();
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
    check(member('floor'), "Conservatory 'Conservatory 1' has 2 storeys. A conservatory is a single storey: draw nothing over it.", 'detach');
    const row = screen.getByText(/draw nothing over it/).closest('.part-editor__issue') as HTMLElement;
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
