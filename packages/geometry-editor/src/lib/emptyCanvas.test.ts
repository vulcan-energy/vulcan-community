// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { showsEmptyCanvasGuidance } from './emptyCanvas';

const plan = { path: 'input/overlays/plan.png', opacity01: 0.5, pos_m: { x: 0, y: 0 } };
const empty = { elementIds: [], zones: [], guideOverlayByFloor: {}, drawing: false, controlsHidden: false, viewMode: '2d' as const };

describe('showsEmptyCanvasGuidance', () => {
  it('shows on an empty canvas with no draw tool in use', () => {
    expect(showsEmptyCanvasGuidance(empty)).toBe(true);
  });

  it('goes with the first element, zone or floor plan on any floor', () => {
    expect(showsEmptyCanvasGuidance({ ...empty, elementIds: ['w1'] })).toBe(false);
    expect(showsEmptyCanvasGuidance({ ...empty, zones: [{}] })).toBe(false);
    expect(showsEmptyCanvasGuidance({ ...empty, guideOverlayByFloor: { 2.6: plan } })).toBe(false);
  });

  it('stands aside while a draw tool is in use, and while the controls its links open are hidden', () => {
    expect(showsEmptyCanvasGuidance({ ...empty, drawing: true })).toBe(false);
    expect(showsEmptyCanvasGuidance({ ...empty, controlsHidden: true })).toBe(false);
    // Drawing is in 2D only.
    expect(showsEmptyCanvasGuidance({ ...empty, viewMode: '3d' })).toBe(false);
  });
});
