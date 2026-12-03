// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, screen } from '@testing-library/react';
import { findTooltipText } from './findTooltipText';
import { describe, expect, it } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { drawRoofPart, type RoofParameters } from '../../lib/roofPart';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { HemieBundleEditor } from '../HemieBundleEditor';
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

function editor(p: Partial<RoofParameters>) {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addElements(walls().map((e) => ({ ...e, id: undefined })) as never);
  const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 2.5 }, use: 'room', ...p } as RoofParameters);
  if ('problem' in placed) throw new Error(placed.problem);
  const anchor = () => store.getState().elementsById[placed.anchorId];
  const noop = () => {};
  const ui = (
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <HemieBundleEditor anchor={anchor()} markedId="" onMark={noop} onEditMembers={noop} onRedrawn={noop} onDone={noop} onDelete={noop} onOpenPart={noop} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>
  );
  return { store, anchor, ...render(ui) };
}

/** Each label shows its tooltip text on hover. */
async function expectTips(tips: Record<string, RegExp>) {
  for (const [label, tip] of Object.entries(tips)) {
    const trigger = screen.getAllByText(label).find((node) => node.closest('.part-editor__label'))!.closest('.tooltip-container')!;
    expect(trigger, label).toBeTruthy();
    fireEvent.mouseEnter(trigger);
    expect(await findTooltipText(tip), label).toBeTruthy();
    fireEvent.mouseLeave(trigger);
  }
}

describe('room in the roof on the part editor', () => {
  it('gives every roof field label its tooltip', async () => {
    editor({ maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
    await expectTips({
      Shape: /type of every edge/,
      Use: /You give the loft insulation in Fabric › Pitched roof/,
      'Walls at the foot of the slopes': /Common: the room is as wide as the roof/,
      'Knee wall height': /top of the wall where the slope starts/,
      'Max ceiling height': /highest point/,
      'Flat ceiling width': /flat part of the ceiling/,
      'Full width': /across the ridge, from eaves to eaves/,
      Length: /along the ridge/,
      Pitch: /works it out from the room measurements/,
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
    expect(screen.queryByText('Pitch')).toBeNull();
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
          <HemieBundleEditor anchor={anchor()} markedId="" onMark={noop} onEditMembers={noop} onRedrawn={noop} onDone={noop} onDelete={noop} onOpenPart={noop} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    expect(screen.getByRole('alert').textContent).toBe('The storey outline under this roof is gone: draw its walls again, or delete the roof.');
    expect(screen.queryByLabelText('Max ceiling height')).toBeNull();
  });
});
