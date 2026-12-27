// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { renderHook } from '@testing-library/react';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { frameOrbitOn, useDocumentSceneFrame, useFirstElementFrame } from '../documentSceneFrame';

type Centre = [number, number, number] | null;

describe('useDocumentSceneFrame', () => {
  type Props = { key: number; centre: Centre; paused?: boolean };
  const render = (initialProps: Props) => renderHook(
    ({ key, centre, paused }: Props) => useDocumentSceneFrame(key, centre, paused),
    { initialProps },
  );

  it('keeps the frame while the user edits one model', () => {
    const { result, rerender } = render({ key: 1, centre: [5, 1, 5] });
    const first = result.current;
    rerender({ key: 1, centre: [6, 1, 7] });
    expect(result.current).toBe(first);
    expect(result.current).toEqual([5, 1, 5]);
  });

  it('frames the next model when another model opens', () => {
    const { result, rerender } = render({ key: 1, centre: [5, 1, 5] });
    rerender({ key: 2, centre: [40, 2, -30] });
    expect(result.current).toEqual([40, 2, -30]);
  });

  it('frames the first drawn element of an empty model', () => {
    const { result, rerender } = render({ key: 1, centre: null });
    expect(result.current).toEqual([0, 0, 0]);
    rerender({ key: 1, centre: [3, 1, 3] });
    expect(result.current).toEqual([3, 1, 3]);
  });

  it('keeps the frame when the model becomes empty', () => {
    const { result, rerender } = render({ key: 1, centre: [5, 1, 5] });
    const first = result.current;
    rerender({ key: 1, centre: null });
    expect(result.current).toBe(first);
  });

  it('waits while 2D covers the view, then frames the model 3D shows', () => {
    const { result, rerender } = render({ key: 1, centre: [5, 1, 5] });
    // Another model opens in 2D: hidden 3D still holds the last model's elements.
    rerender({ key: 2, centre: [5, 1, 5], paused: true });
    expect(result.current).toEqual([5, 1, 5]);
    rerender({ key: 2, centre: [40, 2, -30], paused: false });
    expect(result.current).toEqual([40, 2, -30]);
  });
});

describe('useFirstElementFrame', () => {
  type Props = { key: number; hasElements: boolean };
  const render = (initialProps: Props) => {
    const onFirst = vi.fn();
    const hook = renderHook(
      ({ key, hasElements }: Props) => useFirstElementFrame(key, hasElements, onFirst),
      { initialProps },
    );
    return { ...hook, onFirst };
  };

  it('frames once when an empty model gets its first element', () => {
    const { rerender, onFirst } = render({ key: 1, hasElements: false });
    expect(onFirst).not.toHaveBeenCalled();
    rerender({ key: 1, hasElements: true });
    expect(onFirst).toHaveBeenCalledTimes(1);
    rerender({ key: 1, hasElements: true });
    expect(onFirst).toHaveBeenCalledTimes(1);
  });

  it('does not frame when the model empties and an undo brings the element back', () => {
    const { rerender, onFirst } = render({ key: 1, hasElements: true });
    rerender({ key: 1, hasElements: false });
    rerender({ key: 1, hasElements: true });
    expect(onFirst).not.toHaveBeenCalled();
  });

  it('leaves a model open to the open reset', () => {
    const { rerender, onFirst } = render({ key: 1, hasElements: false });
    rerender({ key: 2, hasElements: true });
    expect(onFirst).not.toHaveBeenCalled();
  });

  it('frames the first element of a new empty model', () => {
    const { rerender, onFirst } = render({ key: 1, hasElements: true });
    rerender({ key: 2, hasElements: false });
    rerender({ key: 2, hasElements: true });
    expect(onFirst).toHaveBeenCalledTimes(1);
  });
});

describe('frameOrbitOn', () => {
  it('moves the orbit target and the camera to the model', () => {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(100, 100, 100);
    let updates = 0;
    const orbit = { target: new THREE.Vector3(), object: camera, update: () => { updates += 1; } };
    frameOrbitOn(orbit, [40, 2, -30]);
    expect(orbit.target.toArray()).toEqual([40, 2, -30]);
    expect(camera.position.toArray()).toEqual([50, 10, -20]);
    expect(updates).toBe(1);
  });
});
