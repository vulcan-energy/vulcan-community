// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, screen } from '@testing-library/react';
import { findTooltipText } from './findTooltipText';
import { describe, expect, it } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { drawRoofPart, type RoofParameters } from '../../lib/roofPart';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { HemieBundleEditor } from '../HemieBundleEditor';
import { goToTarget } from '../canvas/elementsZonesPanelModel';
import { compactElementMessage } from '../../geometry/validation/types';
import { currentChoicePreview } from '../../lib/choicePreview';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';

// The converter's floor zone: fitting a room in the roof keeps the ceiling height below it.
registerFakeFabricPresets();

// A room in the roof on the part editor: detached, 8 × 5, hipped all round, common walls.
let n = 0;
const wall = (name: string, a: [number, number], b: [number, number]) => ({
  id: `w${(n += 1)}`, name, type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null,
  coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
  width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
}) as unknown as Element;
const walls = () => [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 5]), wall('Rear', [8, 5], [0, 5]), wall('West', [0, 5], [0, 0])];
/** West is a party wall. */
const semi = () => walls().map((e) => (e.name === 'West' ? { ...e, type: 'BuildingElementPartyWall' } as Element : e));

/** The part editor, at `goTo` (a To check row's field, as `requestGoTo` asks for it) when given. */
function editor(p: Partial<RoofParameters>, of = walls, existing = false, goTo?: string) {
  const schemaPort = existing ? { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } : canonicalGeometrySchemaPort;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort });
  store.getState().addElements(of().map((e) => ({ ...e, id: undefined })) as never);
  const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 2.5 }, use: 'room', ...p } as RoofParameters);
  if ('problem' in placed) throw new Error(placed.problem);
  const anchor = () => store.getState().elementsById[placed.anchorId];
  const noop = () => {};
  const ui = () => (
    <GeometryEditorServicePortsProvider schemaPort={schemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <HemieBundleEditor anchor={anchor()} markedId={placed.anchorId} onEditMembers={noop} onRedrawn={noop} onDone={noop} onDelete={noop} onOpenPart={noop} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>
  );
  if (goTo) store.getState().requestGoTo(placed.anchorId, goTo);
  return { store, anchor, ui, ...render(ui()) };
}

/** Each label shows its tooltip text on hover. */
async function expectTips(tips: Record<string, RegExp>) {
  for (const [label, tip] of Object.entries(tips)) {
    const trigger = screen.getAllByText(label).find((node) => node.closest('.part-editor__label'))!.closest('.help-trigger')!;
    expect(trigger, label).toBeTruthy();
    fireEvent.mouseEnter(trigger);
    expect(await findTooltipText(tip), label).toBeTruthy();
    fireEvent.mouseLeave(trigger);
  }
}

describe('room in the roof on the part editor', () => {
  const role = (e: Element) => (e.extra_json?.hemie_bundle as { role?: string } | undefined)?.role;
  const loftWalls = (store: ReturnType<typeof editor>['store']) => Object.values(store.getState().elementsById).filter((e) => role(e)?.startsWith('gable:loft')).map((e) => e.coordinates[0].x).sort();

  describe('Room position', () => {
    const gables = { East: 'gable', West: 'gable' } as const;
    const typeLength = (value: string) => {
      const length = screen.getByLabelText('Length') as HTMLInputElement;
      fireEvent.focus(length);
      fireEvent.change(length, { target: { value } });
      fireEvent.blur(length);
    };

    it('shows only for a shorter room; a new shorter room stands against the one party gable', async () => {
      const { store, ui, rerender } = editor({ edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 }, semi);
      expect(screen.queryByRole('group', { name: 'Room position' })).toBeNull();
      typeLength('4');
      rerender(ui());
      const group = screen.getByRole('group', { name: 'Room position' });
      expect([...group.querySelectorAll('button')].map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
        ['Middle', 'false'],
        ['External gable (East)', 'false'],
        ['Party gable (West)', 'true'],
      ]);
      expect(loftWalls(store)).toEqual([4]);
      await expectTips({ 'Room position': /when the room stands against that gable/ });
      // The full length again: no position, and no field.
      typeLength('');
      rerender(ui());
      expect(screen.queryByRole('group', { name: 'Room position' })).toBeNull();
      expect(store.getState().elementsById[Object.keys(store.getState().elementsById).find((id) => (store.getState().elementsById[id].extra_json?.hemie_bundle as { parameters?: object } | undefined)?.parameters)!].extra_json!.hemie_bundle).not.toHaveProperty('parameters.roomPosition');
    });

    it('a choice that cannot be drawn is disabled, with the reason as its hint', () => {
      // 7.6 m of an 8 m roof: 0.2 m of loft at each end in the middle; 0.4 m against a gable.
      editor({ edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1, roomLength: 7.6, roomPosition: 'West' }, semi);
      const middle = screen.getByRole('button', { name: 'Middle' });
      expect(middle.getAttribute('aria-disabled')).toBe('true');
      expect(screen.getByRole('button', { name: 'External gable (East)' }).getAttribute('aria-disabled')).toBeNull();
    });

    it('with no party gable a new shorter room is in the middle', () => {
      const { store } = editor({ edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      typeLength('4');
      expect(loftWalls(store)).toEqual([2, 6]);
    });

    it('a saved shorter room with no position stays in the middle when its length changes', () => {
      const { store } = editor({ edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1, roomLength: 4 }, semi);
      typeLength('3');
      expect(loftWalls(store)).toEqual([2.5, 5.5]);
    });

    it('pointing at or focusing a choice shows it in the section along the ridge, not on the canvas; leaving restores; the model is untouched until a click', () => {
      const { store } = editor({ edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1, roomLength: 4 }, semi);
      const before = store.getState();
      const party = screen.getByRole('button', { name: 'Party gable (West)' });
      const preview = () => screen.queryByTestId('room-position-preview');
      fireEvent.pointerEnter(party);
      // Against the party gable, on the left (West): flush with the roof's left end.
      const left = Number(document.querySelector('.roof-section__eaves')!.getAttribute('x1')) + 8;
      expect(Number(preview()!.getAttribute('x'))).toBeCloseTo(left, 3);
      expect(currentChoicePreview()).toBeNull();
      fireEvent.pointerLeave(party);
      expect(preview()).toBeNull();
      fireEvent.focus(party);
      expect(preview()).not.toBeNull();
      fireEvent.blur(party);
      expect(preview()).toBeNull();
      // Pointing at the choice made now shows nothing.
      fireEvent.pointerEnter(screen.getByRole('button', { name: 'Middle' }));
      expect(preview()).toBeNull();
      const after = store.getState();
      expect(after.elementsById).toBe(before.elementsById);
      expect(after.history).toBe(before.history);
      expect([after.historyIndex, after.lastSavedCsv]).toEqual([before.historyIndex, before.lastSavedCsv]);
      // A click commits it and clears the preview.
      fireEvent.pointerEnter(party);
      fireEvent.click(party);
      expect(preview()).toBeNull();
      expect(loftWalls(store)).toEqual([4]);
    });
  });

  describe('Room over', () => {
    // The main part 8 × 5 and a rear wing 3 × 3 at its east end.
    const ell = () => [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 8]), wall('Wing N', [8, 8], [5, 8]), wall('Wing W', [5, 8], [5, 5]), wall('Rear', [5, 5], [0, 5]), wall('West', [0, 5], [0, 0])];
    const p = { maxCeilingHeight: 2.1, kneeWallHeight: 1.1, edges: { 'Wing N': 'gable', West: 'gable' } } as const;
    const parameters = (store: ReturnType<typeof editor>['store']) => Object.values(store.getState().elementsById)
      .map((e) => (e.extra_json?.hemie_bundle as { parameters?: RoofParameters } | undefined)?.parameters).find(Boolean)!;

    const list = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Room over' });
    const shown = () => (list().value ? list().selectedOptions[0]!.textContent : null);
    const choose = (label: string) => fireEvent.change(list(), { target: { value: [...list().options].find((o) => o.textContent === label)!.value } });

    it('puts the room under the wing chosen', async () => {
      const { store } = editor(p, ell);
      expect(shown()).toBe('Whole roof');
      choose('North wing');
      expect(parameters(store).roomWing).toBe('Wing N');
      await expectTips({ 'Room over': /Choose Whole roof, one wing, or one end of a wing/ });
    });

    it('a saved Room over that names no wing now: none is chosen, and choosing one draws the room', () => {
      const { store, anchor, ui, rerender } = editor({ ...p, roomWing: 'Wing N' }, ell);
      const tag = anchor().extra_json!.hemie_bundle as { parameters: RoofParameters };
      store.getState().writeAs('derived', () => store.setState((state) => ({ elementsById: { ...state.elementsById, [anchor().id]: { ...anchor(), extra_json: { hemie_bundle: { ...tag, parameters: { ...tag.parameters, roomWing: 'Gone' } } } } as Element } })));
      rerender(ui());
      expect(shown()).toBeNull();
      choose('North wing');
      expect(parameters(store).roomWing).toBe('Wing N');
    });

    it('puts the room over one end of a wing beside the part on its side, and its length follows the drawing', () => {
      const { store, ui, rerender } = editor(p, ell);
      expect([...list().options].map((o) => o.textContent)).toEqual(['Whole roof', 'Main wing', 'North wing', 'Main wing, west end']);
      choose('Main wing, west end');
      rerender(ui());
      expect(shown()).toBe('Main wing, west end');
      expect(screen.getByLabelText('Length')).toHaveAttribute('placeholder', '5.00');
      expect(loftWalls(store)).toEqual([5]);
      // The wing's west wall drawn 1 m further in: Front, Rear and West move to it, and the roof drawn again takes the length there.
      const at = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
      for (const name of ['Front', 'Rear', 'West']) store.getState().updateElement(at(name).id, { coordinates: at(name).coordinates.map((q) => (q.x === 0 ? { ...q, x: 1 } : q)) } as Partial<Element>);
      rerender(ui());
      fireEvent.click(screen.getByRole('button', { name: /Refit/ }));
      rerender(ui());
      expect(shown()).toBe('Main wing, west end');
      expect(screen.getByLabelText('Length')).toHaveAttribute('placeholder', '4.00');
      expect(parameters(store).roomLength).toBeUndefined();
      choose('Main wing');
      expect(parameters(store).roomArm).toBeUndefined();
      expect(loftWalls(store)).toEqual([]);
    });

    it('takes the full width and length from the wing, and ends the room in a wall to the loft at the junction', () => {
      editor({ ...p, roomWing: 'Wing N' }, ell);
      expect(shown()).toBe('North wing');
      expect(screen.getByLabelText('Length')).toHaveAttribute('placeholder', '3.00');
      expect(screen.getByText('3.00 m')).toBeTruthy();
      // The wing's gable at its far end, a wall to the loft where it meets the main roof.
      expect(screen.getByText((text) => text.split(' · ').sort().join() === 'External,Wall to the loft')).toBeTruthy();
    });

    it('a length refused on the whole roof names Room over, which shows, and a wing chosen draws the room', () => {
      const { store, ui, rerender } = editor(p, ell);
      const length = screen.getByLabelText('Length') as HTMLInputElement;
      fireEvent.focus(length);
      fireEvent.change(length, { target: { value: '2' } });
      fireEvent.blur(length);
      rerender(ui());
      expect(screen.getByRole('alert').textContent).toMatch(/Or set Room over to one wing\.$/);
      choose('North wing');
      expect(parameters(store).roomWing).toBe('Wing N');
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  // A new user looked for "Pitched roof" in the Fabric tab, whose row is "Unheated pitched roof".
  it('on an existing building, names each Fabric row it links to as the Fabric tab does', () => {
    editor({ use: undefined }, walls, true);
    expect(screen.getByRole('button', { name: 'Fabric › Unheated pitched roof' })).toBeTruthy();
  });

  // On a new build the Fabric tab's roof row is the presets' "Roofs" (`PRESET_ROWS`), for a loft and a room in the roof.
  it('on a new build, names the Fabric tab\'s roof row', () => {
    const { unmount } = editor({ use: undefined });
    expect(screen.getByRole('button', { name: 'Fabric › Roofs' })).toBeTruthy();
    unmount();
    editor({ maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
    expect(screen.getByRole('button', { name: 'Fabric › Roofs' })).toBeTruthy();
  });

  it('gives every roof field label its tooltip', async () => {
    editor({ maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
    await expectTips({
      Shape: /type of every edge/,
      Use: /You give the loft insulation in Global Settings › Fabric/,
      'Walls at the foot of the slopes': /Common: the room is as wide as the roof/,
      'Knee wall height': /top of the wall where the slope starts/,
      'Max ceiling height': /highest point/,
      'Flat ceiling width': /flat part of the ceiling/,
      'Full width': /across the ridge, between the inside faces of the storey walls/,
      Length: /along the ridge/,
      'Room pitch': /works it out from the room measurements/,
      Gables: /Party: a gable on a party wall/,
      Parts: /slopes and glazing of this roof/,
    });
  });

  it('gives the pitch of a plain roof its tooltip, with the default for a dwelling roof', async () => {
    editor({ use: undefined });
    await expectTips({ Pitch: /If you leave it blank, Vulcan uses Average \(45°\)/ });
  });

  it('gives the set-in room width its tooltip, and marks each blank measurement the notice names as invalid', async () => {
    editor({ roomWalls: 'set-in' });
    await expectTips({ Width: /between its set-in walls/ });
    expect(screen.getByLabelText('Width')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Max ceiling height')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Flat ceiling width')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByRole('alert').textContent).toBe('Give Roof 1 a width and a max ceiling height.');
  });

  it('gives the mansard and half-hip fields their tooltips, and marks them invalid while blank', async () => {
    editor({ use: undefined, mansard: true, edges: { East: 'half-hip' } });
    await expectTips({
      'Break height': /lower slope ends and the upper slope starts/,
      'Upper pitch': /slopes above the break/,
      'Half-hip height': /half-hip slope starts/,
    });
    for (const label of ['Break height', 'Upper pitch', 'Half-hip height']) expect(screen.getByLabelText(label), label).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert').textContent).toBe('Give Roof 1 a break height, an upper pitch and a half-hip height.');
  });

  it('common walls: the notice names the knee height, as it does the max ceiling height, and no field says "required"', () => {
    editor({ maxCeilingHeight: 2.1 });
    expect(screen.getByLabelText('Knee wall height').closest('[data-field]')!.textContent).not.toContain('required');
    expect(document.body.querySelector('.part-editor__required, .part-editor__note')).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('Give Roof 1 a knee wall height.');
    // No pitch readout until the room gives one.
    expect(screen.queryByText('Room pitch')).toBeNull();
  });

  it('Length: blank, the roof\'s full length from the drawing; typed, the room is drawn that long', () => {
    const { store, rerender, ui } = editor({ edges: { East: 'gable', West: 'gable' }, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
    expect(screen.getByText('External · External')).toBeTruthy();
    const length = screen.getByLabelText('Length') as HTMLInputElement;
    expect(length.placeholder).toBe('8.00');
    expect(length.closest('[data-field]')!.textContent).toContain('from the drawing');
    fireEvent.focus(length);
    fireEvent.change(length, { target: { value: '4' } });
    fireEvent.blur(length);
    const knees = Object.values(store.getState().elementsById).filter((e) => (e.extra_json?.hemie_bundle as { role?: string } | undefined)?.role?.startsWith('knee:'));
    expect(knees.map((k) => (k as { width?: number }).width)).toEqual([4, 4]);
    rerender(ui());
    expect(screen.getByText('Wall to the loft · Wall to the loft')).toBeTruthy();
  });

  it('Room in roof hides Pitch: the Room pitch readout says where it comes from', () => {
    editor({ edges: { East: 'gable', West: 'gable' }, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
    expect(screen.queryByLabelText('Pitch in degrees')).toBeNull();
    const pitch = screen.getByText('Room pitch').closest('.part-editor__field')!;
    expect(pitch.textContent).toContain('21.8°');
    expect(pitch.querySelector('.field-label-row__source')!.textContent).toBe('from the measurements');
  });

  it('lists under Knee wall height each knee wall at another height, and says which were set on the wall', () => {
    const { store, rerender, ui } = editor({ edges: { East: 'gable', West: 'gable' }, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
    const notes = () => [...screen.getByLabelText('Knee wall height').closest('[data-field]')!.querySelectorAll('.field-source-note')].map((n) => n.textContent);
    expect(notes()).toEqual([]);
    const knees = Object.values(store.getState().elementsById).filter((e) => (e.extra_json?.hemie_bundle as { role?: string } | undefined)?.role?.startsWith('knee:'));
    store.getState().updateElement(knees[0]!.id, { height: 1.5, _heightUserOverride: true } as never);
    store.getState().updateElement(knees[1]!.id, { height: 1.2 });
    rerender(ui());
    expect(notes()).toEqual([`${knees[0]!.name}: 1.5 m, set on the wall.`, `${knees[1]!.name}: 1.2 m.`]);
  });

  it('a shorter room under a mono roof: the high back wall stays among its gables', () => {
    editor({ edges: { East: 'gable', Rear: 'gable', West: 'gable' }, maxCeilingHeight: 2.1, kneeWallHeight: 1.1, roomLength: 4 });
    expect(screen.getByText('External · Wall to the loft · Wall to the loft')).toBeTruthy();
  });

  it('a refused measurement stays on screen with the problem', () => {
    const { anchor } = editor({ maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
    const knee = screen.getByLabelText('Knee wall height') as HTMLInputElement;
    fireEvent.focus(knee);
    fireEvent.change(knee, { target: { value: '2.5' } });
    fireEvent.blur(knee);
    expect(screen.getByRole('alert').textContent).toBe('Make the max ceiling height more than the knee wall height.');
    expect((screen.getByLabelText('Knee wall height') as HTMLInputElement).value).toBe('2.5');
    // Nothing was drawn: the part keeps its knee height.
    expect((anchor().extra_json as { hemie_bundle: { knee_wall_height?: number } }).hemie_bundle.knee_wall_height).not.toBe(2.5);
  });

  it('with the storey outline gone, the notice says so and the room fields are not shown', () => {
    const { store, anchor, rerender } = editor({ maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
    const state = store.getState();
    for (const e of Object.values(state.elementsById)) if (e.type === 'BuildingElementOpaque' && e.pitch === 90 && !e.extra_json?.hemie_bundle) state.removeElement(e.id);
    const noop = () => {};
    rerender(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <HemieBundleEditor anchor={anchor()} markedId="" onEditMembers={noop} onRedrawn={noop} onDone={noop} onDelete={noop} onOpenPart={noop} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    expect(screen.getByRole('alert').textContent).toBe('The storey outline under this roof is gone: draw its walls again, or delete the roof.');
    expect(screen.queryByLabelText('Max ceiling height')).toBeNull();
  });

  // A To check row on the room (the open's drawn room, `roomDrawnLine`) opens the part at the field it names first
  // (estimateRecord `CHECK_FIELD`), and each part field a row can name is one the editor shows (`ROOF_PART_FIELD_KEYS`).
  it('opens at the field a row names, again on a second click', () => {
    const fields = { roomLength: 'Length', roomWidth: 'Width', kneeWallHeight: 'Knee wall height', maxCeilingHeight: 'Max ceiling height', ceilingWidth: 'Flat ceiling width' } as const;
    for (const [key, label] of Object.entries(fields)) {
      const { unmount } = editor({ edges: { East: 'gable', West: 'gable' }, roomWalls: 'set-in', roomWidth: 3, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 }, walls, false, key);
      expect(document.activeElement, key).toBe(screen.getByLabelText(label));
      unmount();
    }
    const { ui, rerender, store, anchor, unmount } = editor({ edges: { East: 'gable', West: 'gable' }, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 }, walls, false, 'roomLength');
    expect(document.activeElement).toBe(screen.getByLabelText('Length'));
    (screen.getByLabelText('Max ceiling height') as HTMLInputElement).focus();
    // A redraw, or the editor opened again, keeps the assessor where they are: the go-to landed once.
    rerender(ui());
    expect(document.activeElement).toBe(screen.getByLabelText('Max ceiling height'));
    unmount();
    render(ui());
    expect(document.activeElement).not.toBe(screen.getByLabelText('Length'));
    // The same row clicked again is a new request, and goes to the field.
    act(() => store.getState().requestGoTo(anchor().id, 'roomLength'));
    expect(document.activeElement).toBe(screen.getByLabelText('Length'));
  });

  // A blank that the roof needs stops the run (validateElement), in the form's own words, and its row lands on the
  // field: no other test reads the check and the form together.
  it.each([
    ['no heights', {}, 'Give Roof 1 a knee wall height and a max ceiling height.', 'Knee wall height'],
    ['set in, no width', { roomWalls: 'set-in', maxCeilingHeight: 2.1 }, 'Give Roof 1 a width.', 'Width'],
    ['a mansard', { use: undefined, mansard: true }, 'Give Roof 1 a break height and an upper pitch.', 'Break height'],
    ['a mansard, no upper pitch', { use: undefined, mansard: true, breakHeight: 1 }, 'Give Roof 1 an upper pitch.', 'Upper pitch'],
    ['a half-hip', { use: undefined, edges: { East: 'half-hip' } }, 'Give Roof 1 a half-hip height.', 'Half-hip height'],
  ] as const)('a blank measurement is an error of the roof: %s', (_, p, message, label) => {
    const { store, anchor } = editor(p as Partial<RoofParameters>);
    const [blank, ...others] = store.getState().validateElement(anchor()!).issues;
    expect(others).toEqual([]);
    expect(compactElementMessage(blank!.message, anchor()!)).toBe(message);
    expect(screen.getByRole('alert').textContent).toBe(message);
    act(() => goToTarget(store.getState(), { elementId: anchor()!.id, fieldKey: blank!.fieldKey }));
    expect(document.activeElement).toBe(screen.getByLabelText(label));
  });

  it('a slope changed by hand keeps the error while its slopes are the cold loft\'s, and not once they are heated', () => {
    const { store, anchor } = editor({ edges: { East: 'gable', West: 'gable' } });
    const said = () => store.getState().validateElement(anchor()!).issues.map((i) => compactElementMessage(i.message, anchor()!)).filter((m) => /^Give /.test(m));
    const slopes = () => Object.values(store.getState().elementsById).filter((e) => role(e)?.startsWith('slope'));
    const bundle = () => anchor()!.extra_json!.hemie_bundle as { parameters: RoofParameters };
    act(() => { store.getState().updateElement(anchor()!.id, { extra_json: { ...anchor()!.extra_json, hemie_bundle: { ...bundle(), parameters: { ...bundle().parameters, drawn: true } } } } as never); });
    expect(said()).toEqual(['Give Roof 1 a knee wall height and a max ceiling height.']);
    // Slopes that the assessor made heated are a room drawn by hand: nothing is blank for the run.
    act(() => { for (const { id } of slopes()) store.getState().updateElement(id, { is_unheated_pitched_roof: false } as never); });
    expect(said()).toEqual([]);
  });

  it('a value that the form shows as 0, or a roof with every measurement, is not blank', () => {
    for (const p of [{ roomWalls: 'set-in', roomWidth: 5, maxCeilingHeight: 2.1 }, { maxCeilingHeight: 2.1, kneeWallHeight: 1.1 }, { use: 'loft' }] as const) {
      const { store, anchor, unmount } = editor({ edges: { East: 'gable', West: 'gable' }, ...p });
      expect(store.getState().validateElement(anchor()!).issues).toEqual([]);
      unmount();
    }
  });
});

describe('walls in line on the part editor', () => {
  const party = () => ({ ...wall('Party', [0, 6], [0, 0]), type: 'BuildingElementPartyWall' } as Element);
  /** A house 10 × 6 with an extension across its whole rear, or 4 m of it, in line with its party wall. */
  const across = () => [wall('Front', [0, 0], [10, 0]), wall('East', [10, 0], [10, 6]), wall('Ext East', [10, 6], [10, 9]), wall('Ext Rear', [10, 9], [0, 9]), wall('Ext West', [0, 9], [0, 6]), party()];
  const arm = () => [wall('Front', [0, 0], [10, 0]), wall('East', [10, 0], [10, 6]), wall('Rear', [10, 6], [4, 6]), wall('Ext East', [4, 6], [4, 9]), wall('Ext Rear', [4, 9], [0, 9]), wall('Ext West', [0, 9], [0, 6]), party()];
  const note = /in line with/;

  it('says when the type set on a wall is not drawn: an extension across the whole rear, and a swapped junction', () => {
    const { unmount } = editor({ use: 'loft', edges: { East: 'gable', 'Ext East': 'gable', 'Ext West': 'eaves' } }, across);
    expect(screen.getByText(note).textContent).toBe('Ext West is in line with Party, so this roof draws them as one edge: gable.');
    unmount();
    editor({ use: 'loft', edges: { East: 'gable', 'Ext Rear': 'gable', 'Ext West': 'eaves' }, junction: 1 }, arm);
    expect(screen.getByText(note).textContent).toBe('Ext West is in line with Party, so this roof draws them as one edge: gable.');
  });

  it('says when a party wall is not drawn as a gable: a longer outside wall in line with it has eaves', () => {
    const short = () => [wall('Front', [0, 0], [10, 0]), wall('East', [10, 0], [10, 10]), wall('Rear', [10, 10], [0, 10]), wall('West', [0, 10], [0, 4]), { ...wall('Party', [0, 4], [0, 0]), type: 'BuildingElementPartyWall' } as Element];
    editor({ use: 'loft', edges: { East: 'gable' } }, short);
    expect(screen.getByText(note).textContent).toBe('Party is in line with West, so this roof draws them as one edge: eaves.');
  });

  it('is one line for two such lines of walls', () => {
    editor({ use: 'loft', edges: { East: 'gable', 'Ext East': 'eaves', 'Ext West': 'eaves' } }, across);
    expect(screen.getAllByText(note)).toHaveLength(1);
    expect(screen.getByText(note).textContent).toBe('Ext East is in line with East, so this roof draws them as one edge: gable. Ext West is in line with Party, so this roof draws them as one edge: gable.');
  });

  it('says nothing when each type is drawn, or a wall has none of its own', () => {
    const { unmount } = editor({ use: 'loft', edges: { East: 'gable', 'Ext Rear': 'gable', 'Ext West': 'eaves' } }, arm);
    expect(screen.queryByText(note)).toBeNull();
    unmount();
    editor({ use: 'loft', edges: { East: 'gable', 'Ext East': 'gable' } }, across);
    expect(screen.queryByText(note)).toBeNull();
  });
});

describe('the roof editor shows the floor the roof leaves under no roof', () => {
  it('a front 0.25 m in for its last 3 m: a warning names the strip and its fix, as the Elements row does', () => {
    // The roof goes on Front b's line: by hand 5 × 0.25 = 1.25 m² beside Front a has no roof over it.
    const stepped = () => [wall('Front a', [0, 0], [5, 0]), wall('Step', [5, 0], [5, 0.25]), wall('Front b', [5, 0.25], [8, 0.25]), wall('East', [8, 0.25], [8, 5]), wall('Rear', [8, 5], [0, 5]), wall('West', [0, 5], [0, 0])];
    editor({ use: undefined }, stepped);
    const said = screen.getByText("'Roof 1' does not cover 1.25 m² of floor beside Front a. Put Front a in line with Front b, delete Step, then refit the roof, or draw the roof planes.");
    // A warning, as a warning shows elsewhere in the editor: amber, and read out as a status.
    expect(said.getAttribute('role')).toBe('status');
    expect(said.classList.contains('part-editor__notice--warning')).toBe(true);
  });
});
