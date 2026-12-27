// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DrawToolbar } from '../DrawToolbar';
import type { DrawMode } from '../../../hooks/useDrawingMode';
import type { ElementType } from '../../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../../stores/geometryStore';
import { GeometryEditorServicePortsProvider } from '../../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../../lib/geometrySchemaPort';
import { CHECKING_TARGET_CHOICES } from '../../../lib/unsupportedChoices';

function renderToolbar(
  drawElementType: ElementType,
  overrides: Partial<React.ComponentProps<typeof DrawToolbar>> = {},
  port?: typeof canonicalGeometrySchemaPort,
  store = createGeometryStore({ defaultDefaultsPath: null, ...(port ? { schemaPort: port } : {}) }),
) {
  const toolbar = (
    <GeometryStoreProvider store={store}>
    <DrawToolbar
      drawMode={'tb-plan-line' as DrawMode}
      setDrawMode={vi.fn()}
      drawElementType={drawElementType}
      setDrawElementType={vi.fn()}
      showOverlayPanel={false}
      setShowOverlayPanel={vi.fn()}
      showShortcuts={false}
      setShowShortcuts={vi.fn()}
      currentFloorZ={0}
      setCurrentFloorZ={vi.fn()}
      floors={[]}
      elementsById={{}}
      ensureFloorForZ={() => 'floor-0'}
      removeFloor={vi.fn()}
      copyStorey={vi.fn()}
      updateFloor={vi.fn()}
      setDrawPoints={vi.fn()}
      setRoomWalls={vi.fn()}
      setRoomWallElements={vi.fn()}
      setOrthogonalRoomStart={vi.fn()}
      setOrthogonalRoomEnd={vi.fn()}
      drawPreset=""
      setDrawPreset={vi.fn()}
      presetOptions={[]}
      drawMvhrDuctRole="supply"
      setDrawMvhrDuctRole={vi.fn()}
      drawMvhrTerminalRole="intake"
      setDrawMvhrTerminalRole={vi.fn()}
      viewMode="2d"
      setViewMode={vi.fn()}
      {...overrides}
    />
    </GeometryStoreProvider>
  );
  return render(port
    ? <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>{toolbar}</GeometryEditorServicePortsProvider>
    : toolbar);
}

describe('DrawToolbar shape dropdown and internal draw modes', () => {
  afterEach(cleanup);

  // The fault as found: a flat on storey 3, drawn on F1, read "F1: Ground". The build type and storey alone decide, on every target.
  it('names the storey an upper flat is drawn on by its code alone, and a house\'s and a ground-floor flat\'s as the ground', () => {
    const named = (settings: { build_type?: string; storey_of_dwelling?: number }) => {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().setComplianceSettings(settings);
      const { container } = renderToolbar('BuildingElementOpaque', {}, undefined, store);
      const text = container.querySelector('.floor-picker-trigger-label')!.textContent;
      cleanup();
      return text;
    };
    expect(named({ build_type: 'flat', storey_of_dwelling: 3 })).toBe('F1');
    expect(named({ build_type: 'maisonette', storey_of_dwelling: 2 })).toBe('F1');
    expect(named({ build_type: 'flat', storey_of_dwelling: 1 })).toBe('F1: Ground');
    expect(named({ build_type: 'flat' })).toBe('F1: Ground');
    expect(named({ build_type: 'detached', storey_of_dwelling: 3 })).toBe('F1: Ground');
    expect(named({})).toBe('F1: Ground');
  });

  it('shows the placeholder, not an internal token, while an unlisted mode like space-label-polygon is active', () => {
    // `drawMode` carries modes this toolbar never offers (`space-label-polygon` is
    // entered from the Space Labeller's "Draw a manual room footprint" with the
    // toolbar still mounted). StandardDropdown now renders an unmatched value as a
    // literal "<value> (not in list)" entry, so feeding the raw mode through would
    // surface the internal token to the user -- the toolbar must map any mode it
    // does not offer to the placeholder instead.
    const { container } = renderToolbar('BuildingElementOpaque', {
      drawMode: 'space-label-polygon' as DrawMode,
    });

    // `className` lands on StandardDropdown's container div; the select is inside it.
    const select = container.querySelector('.shape-dropdown select') as HTMLSelectElement;
    expect(select).not.toBeNull();
    expect(select.value).toBe('');
    expect(select.selectedOptions[0]).toHaveTextContent('Shape');
    expect(screen.queryByText(/Not in the list/)).not.toBeInTheDocument();
  });
});

describe('DrawToolbar service-line modes', () => {
  afterEach(cleanup);

  it('keeps WaterPipework available in FHS draw type selector', () => {
    renderToolbar('BuildingElementOpaque');

    fireEvent.click(screen.getByRole('button', { name: 'Element type for new drawings' }));

    expect(screen.getByRole('option', { name: /Primary pipework/i })).toBeInTheDocument();
  });

  it('lists Door after External surface: it draws a hosted external door', () => {
    const setDrawMode = vi.fn();
    const setDrawElementType = vi.fn();
    renderToolbar('BuildingElementOpaque', { drawMode: 'line', setDrawMode, setDrawElementType });
    fireEvent.click(screen.getByRole('button', { name: 'Element type for new drawings' }));
    fireEvent.click(screen.getByRole('option', { name: /^Door/ }));
    expect(setDrawElementType).toHaveBeenCalledWith('BuildingElementOpaque');
    expect(setDrawMode).toHaveBeenCalledWith('door');
  });

  // The default target is not the existing-building EPC: a conservatory is ordinary walls,
  // glazing, floor and roof, which `editor_parts.rs` converts on FHS and an EPC new build.
  it('lists Conservatory on every target', () => {
    const setDrawMode = vi.fn();
    renderToolbar('BuildingElementOpaque', { drawMode: 'line', setDrawMode });
    fireEvent.click(screen.getByRole('button', { name: 'Element type for new drawings' }));
    fireEvent.click(screen.getByRole('option', { name: /^Conservatory/ }));
    expect(setDrawMode).toHaveBeenCalledWith('conservatory');
  });

  it('lists the dwelling\'s presets of the kind drawn, the first chosen, then Edit presets…', () => {
    const onChoose = vi.fn();
    const onEdit = vi.fn();
    const entries = [{ id: null, name: 'Standard template', keyValue: 'U 0.18' }, { id: 'tc', name: 'Timber-clad wall', keyValue: 'U 0.22' }];
    renderToolbar('BuildingElementOpaque', { drawMode: 'door', dwellingPresets: { entries, currentId: null, onChoose, onEdit } });
    const trigger = screen.getByRole('button', { name: 'Preset: Standard template' });
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: 'Presets' });
    expect(within(menu).getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(['Standard templateU 0.18', 'Timber-clad wallU 0.22']);
    // The toolbar's list adds nothing to save or update: only Edit presets….
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Edit presets…']);
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: /Timber-clad wall/ }));
    expect(onChoose).toHaveBeenCalledWith('tc');
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit presets…' }));
    expect(onEdit).toHaveBeenCalled();
  });

  it('lists preset files only where no dwelling preset list is given (PV, plant, ventilation)', () => {
    const presetOptions = [{ value: 'panel', label: 'Panel' }];
    const { container, unmount } = renderToolbar('OnSiteGeneration', { drawMode: 'polygon', presetOptions });
    expect(container.querySelector('.preset-dropdown select')).not.toBeNull();
    unmount();
    const entries = [{ id: null, name: 'Standard template' }];
    const toolbar = renderToolbar('BuildingElementOpaque', { drawMode: 'line', presetOptions, dwellingPresets: { entries, currentId: null, onChoose: vi.fn(), onEdit: vi.fn() } });
    expect(toolbar.container.querySelector('.preset-dropdown select')).toBeNull();
  });

  it('lists every element type group at once, under headings that are not controls', () => {
    renderToolbar('BuildingElementOpaque');

    fireEvent.click(screen.getByRole('button', { name: 'Element type for new drawings' }));
    const menu = screen.getByRole('listbox', { name: 'Element type for new drawings' });
    expect(within(menu).queryAllByRole('button')).toHaveLength(0);
    expect(within(within(menu).getByRole('group', { name: 'Building Fabric' })).getByRole('option', { name: /External surface/i })).toBeInTheDocument();
    expect(within(within(menu).getByRole('group', { name: 'Heating & Hot Water' })).getByRole('option', { name: /Primary pipework/i })).toBeInTheDocument();
  });

  it.each(['WaterPipework', 'MechanicalVentilationDuctwork'] as const)(
    'shows plan, vertical, and slope line modes for %s',
    (elementType) => {
      renderToolbar(elementType);

      const shapeSelect = screen.getByDisplayValue('— Plan Line [L]') as HTMLSelectElement;
      const optionLabels = Array.from(shapeSelect.options).map((option) => option.textContent);
      expect(optionLabels).toContain('— Plan Line [L]');
      expect(optionLabels).toContain('↕ Vertical Line [V]');
      expect(optionLabels).toContain('⟋ Slope Line [S]');
    },
  );

  it('shows a duct role selector for MVHR ductwork drawing', () => {
    const setDrawMvhrDuctRole = vi.fn();
    renderToolbar('MechanicalVentilationDuctwork', { setDrawMvhrDuctRole });

    const roleSelect = screen.getByDisplayValue('supply') as HTMLSelectElement;
    fireEvent.change(roleSelect, { target: { value: 'exhaust' } });

    expect(setDrawMvhrDuctRole).toHaveBeenCalledWith('exhaust');
  });

  it('uses point drawing and shows a terminal role selector for MVHR terminal drawing', () => {
    const setDrawElementType = vi.fn();
    const setDrawMode = vi.fn();
    const setDrawMvhrTerminalRole = vi.fn();
    renderToolbar('BuildingElementOpaque', {
      drawMode: 'none',
      setDrawElementType,
      setDrawMode,
      setDrawMvhrTerminalRole,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Element type for new drawings' }));
    fireEvent.click(screen.getByRole('option', { name: /MVHR terminal/i }));

    expect(setDrawElementType).toHaveBeenCalledWith('MechanicalVentilationTerminal');
    expect(setDrawMode).toHaveBeenCalledWith('point');

    cleanup();
    renderToolbar('MechanicalVentilationTerminal', { setDrawMvhrTerminalRole });
    const roleSelect = screen.getByDisplayValue('intake') as HTMLSelectElement;
    fireEvent.change(roleSelect, { target: { value: 'exhaust' } });

    expect(setDrawMvhrTerminalRole).toHaveBeenCalledWith('exhaust');
  });

  it('selects the likely draw shape when the element type changes', () => {
    const setDrawElementType = vi.fn();
    const setDrawMode = vi.fn();
    const setDrawPoints = vi.fn();
    renderToolbar('BuildingElementOpaque', {
      drawMode: 'none',
      setDrawElementType,
      setDrawMode,
      setDrawPoints,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Element type for new drawings' }));
    fireEvent.click(screen.getByRole('option', { name: /Ground floor/i }));

    expect(setDrawElementType).toHaveBeenCalledWith('BuildingElementGround');
    expect(setDrawMode).toHaveBeenCalledWith('polygon');
    expect(setDrawPoints).toHaveBeenCalledWith([]);
  });
});

describe('DrawToolbar Context Shading shapes', () => {
  afterEach(cleanup);

  it('offers a line as well as a polygon', () => {
    const { container } = renderToolbar('ContextShading', { drawMode: 'polygon' });
    const select = container.querySelector('.shape-dropdown select') as HTMLSelectElement;
    expect([...select.options].map((option) => option.textContent)).toEqual(
      expect.arrayContaining(['— Line [L]', '□ Polygon [P]']),
    );
    expect(select.value).toBe('polygon');
  });
});


// A target that references products, whose element type refusals are not read yet: the current type may be one it refuses.
describe('DrawToolbar while the target\'s refused choices are not known', () => {
  afterEach(cleanup);

  it('stops the draw and offers no shape until they are read', () => {
    const port = { ...canonicalGeometrySchemaPort, targetRules: () => ({ hemDatabaseProducts: true }) };
    const setDrawMode = vi.fn();
    const { container } = renderToolbar('BuildingElementOpaque', { drawMode: 'line', setDrawMode }, port as typeof canonicalGeometrySchemaPort);
    expect(setDrawMode).toHaveBeenCalledWith('none');
    const shapes = [...container.querySelectorAll<HTMLOptionElement>('.shape-dropdown option')].filter((option) => option.value !== '');
    expect(shapes.length).toBeGreaterThan(0);
    expect(shapes.every((option) => option.disabled && option.title === CHECKING_TARGET_CHOICES)).toBe(true);
  });

  it('draws once the element type refusals are read, before the product refusals', () => {
    const port = { ...canonicalGeometrySchemaPort, targetRules: () => ({ hemDatabaseProducts: true }) } as typeof canonicalGeometrySchemaPort;
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
    store.getState().setTargetChoices({ targetBundleId: store.getState().targetBundleId, existing: false, fixed: [] });
    const setDrawMode = vi.fn();
    const { container } = renderToolbar('BuildingElementOpaque', { drawMode: 'line', setDrawMode }, port, store);
    expect(setDrawMode).not.toHaveBeenCalled();
    const shapes = [...container.querySelectorAll<HTMLOptionElement>('.shape-dropdown option')].filter((option) => option.value !== '');
    expect(shapes.some((option) => option.disabled)).toBe(false);
  });

  it('draws on a target that references no products', () => {
    const setDrawMode = vi.fn();
    renderToolbar('BuildingElementOpaque', { drawMode: 'line', setDrawMode });
    expect(setDrawMode).not.toHaveBeenCalled();
  });
});
