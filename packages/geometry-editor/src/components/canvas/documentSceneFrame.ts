// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import * as THREE from 'three';

type Point3 = [number, number, number];

/** Where the default 3D camera sits from the point it looks at. */
export const DEFAULT_CAMERA_OFFSET: Point3 = [10, 8, 10];

const ORIGIN: Point3 = [0, 0, 0];

/**
 * The point the 3D view looks at. It is a new array only when the view must frame it again.
 *
 * `documentKey` is the store's `canvasViewResetKey` (an open or New Model adds one), so another
 * model is framed when it opens. Within one model the frame stays put while the user edits: it
 * moves once when an empty model gets its first element, and never when the model becomes empty.
 * `centre` is null for an empty model. While `paused` (2D covers the view) the elements are the
 * ones shown last, so a new key waits until 3D shows the new model's elements.
 */
export function useDocumentSceneFrame(
  documentKey: number,
  centre: Point3 | null,
  paused = false,
): Point3 {
  const [frame, setFrame] = useState<{ key: number; centre: Point3 | null }>(() => ({ key: documentKey, centre }));
  let shown = frame;
  if (!paused && (frame.key !== documentKey || (frame.centre === null && centre !== null))) {
    shown = { key: documentKey, centre };
    setFrame(shown);
  }
  return shown.centre ?? ORIGIN;
}

/** Points the orbit at `target` and puts the camera at the default offset from it. */
export function frameOrbitOn(
  orbit: { target: THREE.Vector3; object: THREE.Camera; update: () => void },
  target: Point3,
): void {
  orbit.target.set(target[0], target[1], target[2]);
  orbit.object.position.set(
    target[0] + DEFAULT_CAMERA_OFFSET[0],
    target[1] + DEFAULT_CAMERA_OFFSET[1],
    target[2] + DEFAULT_CAMERA_OFFSET[2],
  );
  orbit.update();
}
