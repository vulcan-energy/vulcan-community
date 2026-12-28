// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { quickAddActive, useWallQuickAdd, type WallQuickAddDeps } from '../useWallQuickAdd';

const csv = `Metadata,,
GlobalOrientationOffset,0,
VulcanCsvVersion,3

Zone,,
Name,Type,volume,floor_area,height,simplified thermal bridging
Zone 1,Zone,57.6,24,2.4,FALSE

Exposed Elements,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Wall (S),Zone 1,BuildingElementOpaque,14.4,90,6,2.4,180,0,FALSE,FALSE,,"0,0,0|6,0,0",
Wall (N),Zone 1,BuildingElementOpaque,14.4,90,6,2.4,0,0,FALSE,FALSE,,"6,4,0|0,4,0",
`;

function setup(overrides: Partial<WallQuickAddDeps> = {}) {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().loadFromCSV(csv);
  const idOf = (name: string) => Object.values(store.getState().elementsById).find((element) => element.name === name)!.id;
  const deps = (over: Partial<WallQuickAddDeps> = {}): WallQuickAddDeps => ({
    store,
    active: true,
    selection: { type: 'element', id: idOf('Wall (S)') },
    selectedElementIds: [],
    elementsById: store.getState().elementsById as Record<string, Element>,
    floors: store.getState().floors,
    currentFloorZ: 0,
    epc: false,
    carrySources: {},
    rememberOpening: vi.fn(),
    setSelection: vi.fn(),
    onOpeningQuickAdd: vi.fn(),
    ...overrides,
    ...over,
  });
  const first = deps();
  const hook = renderHook((props: WallQuickAddDeps) => useWallQuickAdd(props), { initialProps: first });
  return { store, idOf, deps, first, hook };
}

const press = (key: string, target: EventTarget = window) => act(() => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
});

describe('quickAddActive', () => {
  it('is on in 2D with no tool, and off in 3D, under a thermal-bridge preview or with the Space Labeller open', () => {
    const base = { drawMode: 'none', viewMode: '2d', thermalBridgePreview: false, spaceLabellerOpen: false };
    expect(quickAddActive(base)).toBe(true);
    expect(quickAddActive({ ...base, viewMode: '3d' })).toBe(false);
    expect(quickAddActive({ ...base, thermalBridgePreview: true })).toBe(false);
    expect(quickAddActive({ ...base, spaceLabellerOpen: true })).toBe(false);
    expect(quickAddActive({ ...base, drawMode: 'line' })).toBe(false);
  });
});

describe('useWallQuickAdd', () => {
  it('W and D start placing on a selected wall; not while it is off (3D), nor typed in a field', () => {
    const off = setup({ active: false });
    press('w');
    expect(off.hook.result.current.quickAdd).toBeNull();
    off.hook.unmount();

    const { hook } = setup();
    const input = document.body.appendChild(document.createElement('input'));
    press('w', input);
    expect(hook.result.current.quickAdd).toBeNull();
    input.remove();
    press('d');
    expect(hook.result.current.quickAdd).toEqual({ kind: 'door', source: 'shortcut' });
    press('w');
    expect(hook.result.current.quickAddPlan).toMatchObject({ kind: 'window', size: { width: 1.2, height: 1.2, sill: 0.9 } });
  });

  it('a drop adds the opening, selects it, makes it the next carry and reports it', () => {
    const { store, first, hook } = setup();
    act(() => hook.result.current.startQuickAdd('window', 'chip'));
    act(() => hook.result.current.dropQuickAdd({ startM: 2.4, endM: 3.6 }));
    const added = Object.values(store.getState().elementsById).find((element) => element.type === 'BuildingElementTransparent')!;
    expect(added).toMatchObject({ parent_element: 'Wall (S)' });
    expect(first.setSelection).toHaveBeenCalledWith(expect.objectContaining({ id: added.id }));
    expect(first.onOpeningQuickAdd).toHaveBeenCalledWith({ kind: 'window', source: 'chip' });
    expect(first.rememberOpening).toHaveBeenCalledWith('window', added.id, undefined);
    expect(hook.result.current.quickAdd).toBeNull();
  });

  it('on a wall with no base, W and D start nothing and the hook gives the reason', () => {
    const { store, idOf, deps, hook } = setup();
    act(() => store.getState().updateElement(idOf('Wall (S)'), { base_height: undefined } as Partial<Element>, true));
    hook.rerender(deps({ elementsById: store.getState().elementsById as Record<string, Element> }));
    expect(hook.result.current.quickAddWallKinds).toEqual(['window', 'door']);
    expect(hook.result.current.quickAddWallRefusal).toBe("Enter the wall's base height.");
    press('w');
    expect(hook.result.current.quickAdd).toBeNull();
    act(() => hook.result.current.startQuickAdd('window', 'chip'));
    expect(hook.result.current.quickAdd).toBeNull();
    expect(hook.result.current.quickAddPlan).toBeNull();
  });

  it('a base cleared while placing ends the placing', () => {
    const { store, idOf, deps, hook } = setup();
    act(() => hook.result.current.startQuickAdd('window', 'chip'));
    expect(hook.result.current.quickAdd).not.toBeNull();
    act(() => store.getState().updateElement(idOf('Wall (S)'), { base_height: undefined } as Partial<Element>, true));
    hook.rerender(deps({ elementsById: store.getState().elementsById as Record<string, Element> }));
    expect(hook.result.current.quickAdd).toBeNull();
    expect(hook.result.current.quickAddPlan).toBeNull();
  });

  it('another wall or another floor ends the placing', () => {
    const { idOf, deps, hook } = setup();
    act(() => hook.result.current.startQuickAdd('window', 'chip'));
    hook.rerender(deps({ selection: { type: 'element', id: idOf('Wall (N)') } }));
    expect(hook.result.current.quickAdd).toBeNull();
    act(() => hook.result.current.startQuickAdd('window', 'chip'));
    hook.rerender(deps({ selection: { type: 'element', id: idOf('Wall (N)') }, currentFloorZ: 1 }));
    expect(hook.result.current.quickAdd).toBeNull();
  });
});
