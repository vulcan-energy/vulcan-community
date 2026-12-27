// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import * as THREE from 'three';

type Point3 = [number, number, number];

/** Where the default 3D camera sits from the point it looks at. */
export const DEFAULT_CAMERA_OFFSET: Point3 = [10, 8, 10];

const ORIGIN: Point3 = [0, 0, 0];

type SceneFrame<T> = { key: number; centre: T | null };

/**
 * The frame a view shows: a new object only when the view must frame the model again.
 *
 * `documentKey` is the store's `canvasViewResetKey` (an open or New Model adds one), so another
 * model is framed when it opens. Within one model the frame stays put while the user edits: it
 * moves once when an empty model gets its first element, and never when the model becomes empty
 * (so an undo after a delete does not move it). `centre` is null for an empty model. While
 * `paused` the elements are the ones shown last, so a new key waits until the view shows them.
 */
function useSceneFrame<T>(documentKey: number, centre: T | null, paused: boolean): SceneFrame<T> {
  const [frame, setFrame] = useState<SceneFrame<T>>(() => ({ key: documentKey, centre }));
  if (!paused && (frame.key !== documentKey || (frame.centre === null && centre !== null))) {
    const next = { key: documentKey, centre };
    setFrame(next);
    return next;
  }
  return frame;
}

/**
 * The point the 3D view looks at. It is a new array only when the view must frame it again
 * (`useSceneFrame`). While `paused` (2D covers the view) 3D still holds the last model's elements.
 */
export function useDocumentSceneFrame(
  documentKey: number,
  centre: Point3 | null,
  paused = false,
): Point3 {
  return useSceneFrame(documentKey, centre, paused).centre ?? ORIGIN;
}

/**
 * Calls `onFirst` during render, once, when an empty model gets its first element: the same rule
 * as the 3D frame (`useSceneFrame`). A model that opens is left to the caller's open reset.
 */
export function useFirstElementFrame(documentKey: number, hasElements: boolean, onFirst: () => void): void {
  const frame = useSceneFrame(documentKey, hasElements ? true : null, false);
  const [seen, setSeen] = useState(frame);
  if (seen !== frame) {
    setSeen(frame);
    if (frame.key === seen.key) onFirst();
  }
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
