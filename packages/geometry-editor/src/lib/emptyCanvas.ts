// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { GuideOverlayByFloor } from '../geometry/guideOverlayByFloor';

/**
 * Whether a host's start guidance shows: an empty canvas (no element, no zone, no floor plan on any
 * floor), no draw tool in use and the Overlay panel closed (the guidance would sit over them), and
 * the File bar and Draw toolbar on screen in the 2D view (its links open controls there, and drawing is in 2D).
 */
export function showsEmptyCanvasGuidance(state: Readonly<{
  elementIds: readonly string[];
  zones: readonly unknown[];
  guideOverlayByFloor: GuideOverlayByFloor;
  drawing: boolean;
  controlsHidden: boolean;
  viewMode: '2d' | '3d';
}>): boolean {
  return state.elementIds.length === 0 && state.zones.length === 0
    && !Object.values(state.guideOverlayByFloor).some((overlay) => overlay.path)
    && !state.drawing && !state.controlsHidden && state.viewMode === '2d';
}
