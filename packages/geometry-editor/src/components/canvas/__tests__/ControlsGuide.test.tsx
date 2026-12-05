// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ControlsGuide } from '../ControlsGuide';
import type { CanvasViewMode } from '../DrawToolbar';
import { createGeometryStore, GeometryStoreProvider } from '../../../stores/geometryStore';

function renderGuide(viewMode: CanvasViewMode, onClose = vi.fn()) {
  render(
    <GeometryStoreProvider store={createGeometryStore({ defaultDefaultsPath: null })}>
      <ControlsGuide
        viewMode={viewMode}
        onClose={onClose}
        labelVisibility="selected"
        setLabelVisibility={vi.fn()}
        showLineDimensions
        setShowLineDimensions={vi.fn()}
      />
    </GeometryStoreProvider>,
  );
  return onClose;
}

afterEach(cleanup);

describe('ControlsGuide', () => {
  it('lists the 2D gestures and settings in 2D', () => {
    renderGuide('2d');
    expect(screen.getByText('Marquee select')).toBeTruthy();
    expect(screen.getByText('Draw line')).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Always show labels' })).toBeTruthy();
    expect(screen.getByText('Show line dimensions')).toBeTruthy();
    expect(screen.queryByText('Turn the view')).toBeNull();
  });

  it('lists the 3D gestures in 3D and leaves out what works only in 2D', () => {
    renderGuide('3d');
    expect(screen.getByText('Turn the view')).toBeTruthy();
    expect(screen.getAllByText('Pan the view')).toHaveLength(2);
    expect(screen.getByText('Add an element to the selection or remove it')).toBeTruthy();
    expect(screen.getByText('Snap to corners')).toBeTruthy();
    expect(screen.queryByText('Snap to parent')).toBeNull();
    expect(screen.queryByText('Snap to right angles')).toBeNull();
    expect(screen.queryByText('Vertex snap mode')).toBeNull();
    expect(screen.queryByText('Cancel drawing / Clear selection')).toBeNull();
    expect(screen.queryByText('Marquee select')).toBeNull();
    expect(screen.queryByText('Draw line')).toBeNull();
    expect(screen.queryByText('Fit the model in view')).toBeNull();
    expect(screen.queryByRole('option', { name: 'Always show labels' })).toBeNull();
    expect(screen.queryByText('Show line dimensions')).toBeNull();
    // The model's own keys work in both views.
    expect(screen.getByText('Undo')).toBeTruthy();
  });

  it('closes on Escape, and that Escape does not reach the canvas', () => {
    // The canvas's own Escape (useKeyboardShortcuts) listens on the document and the window.
    const canvasEscape = vi.fn();
    document.addEventListener('keydown', canvasEscape);
    window.addEventListener('keydown', canvasEscape);
    try {
      const onClose = renderGuide('2d');
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(canvasEscape).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', canvasEscape);
      window.removeEventListener('keydown', canvasEscape);
    }
  });
});
