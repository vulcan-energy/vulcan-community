// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { readBaseCanvasElementPalette, readCanvasElementPalette } from '../elementRendererPalette';
import { createGeometryCanvasRenderer } from '../geometryCanvasRenderer';

describe('createGeometryCanvasRenderer', () => {
  it('suppresses WebGL context-restore events only during renderer construction', () => {
    // Assigned inside a callback: declared so TS does not narrow it to null.
    let restoreListener = null as EventListener | null;
    const canvas = {
      addEventListener: vi.fn((type: string, listener: EventListener, options?: boolean | AddEventListenerOptions) => {
        if (type === 'webglcontextrestored' && options === true) {
          restoreListener = listener;
        }
      }),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const constructionRestoreEvent = {
      stopImmediatePropagation: vi.fn(),
    } as unknown as Event;
    class MockRenderer {
      constructor() {
        restoreListener?.(constructionRestoreEvent);
      }
    }

    const renderer = createGeometryCanvasRenderer(
      { canvas },
      MockRenderer as unknown as typeof THREE.WebGLRenderer,
    );

    expect(renderer).toBeInstanceOf(MockRenderer);
    expect(constructionRestoreEvent.stopImmediatePropagation).toHaveBeenCalledOnce();
    expect(canvas.removeEventListener).toHaveBeenCalledWith(
      'webglcontextrestored',
      expect.any(Function),
      true,
    );

    const laterRestoreEvent = {
      stopImmediatePropagation: vi.fn(),
    } as unknown as Event;
    restoreListener?.(laterRestoreEvent);
    expect(laterRestoreEvent.stopImmediatePropagation).not.toHaveBeenCalled();
  });
});

it('keeps normal preview colours when the renderer uses custom-light overrides', () => {
  const normal = readBaseCanvasElementPalette();
  expect(readCanvasElementPalette()).toMatchObject(normal);
  document.documentElement.setAttribute('data-vulcan-custom-theme', 'true');
  document.documentElement.style.setProperty('--bg-primary', '#ffffff');
  document.documentElement.style.setProperty('--canvas-element-light-door-stroke', '#123456');
  try {
    expect(readCanvasElementPalette().doorStroke).toBe('#123456');
    expect(readBaseCanvasElementPalette()).toEqual(normal);
  } finally {
    document.documentElement.removeAttribute('data-vulcan-custom-theme');
    document.documentElement.style.removeProperty('--bg-primary');
    document.documentElement.style.removeProperty('--canvas-element-light-door-stroke');
  }
});
