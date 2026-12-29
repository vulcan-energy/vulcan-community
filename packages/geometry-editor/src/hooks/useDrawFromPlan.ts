// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// "Draw F1 from plan": the assessor drags a box round one floor of the floor plan, and Vulcan draws that floor.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { GuideOverlay, GuideOverlaySource } from '../geometry/guideOverlay';
import type { GeometryWorkspaceResourcePort } from '../../../geometry-editor-host/src/workspaceResourcePort';
import { drawOverlayPdfPart } from '../lib/overlayPdfImport';
import { drawPlan, isFloorDrawn, planPicture, planProblemMessage, type PlanBox } from '../lib/planReader/drawPlan';
import { readPlanInWorker } from '../lib/planReader/readPlanInWorker';
import { amendUndoToast, changeWithUndo, showNotice } from '../lib/undoToast';
import { fhsFloorCodeForCanvasFloor } from '../lib/storeySemantics';
import type { GeometryStoreApi } from '../stores/geometryStore';

type Deps = {
  store: GeometryStoreApi;
  workspaceResourcePort: GeometryWorkspaceResourcePort;
  guideOverlay: GuideOverlay | null;
  planSource: GuideOverlaySource | undefined;
  overlayImg: HTMLImageElement | null;
  floorZ: number;
  /** The middle of what was drawn, which can be away from the box. */
  onDrawn: (middle: { x: number; y: number }) => void;
};

/** Why Vulcan cannot draw this floor from the plan now, or null. */
export function drawFromPlanOff(overlay: GuideOverlay | null, isLoaded: boolean, isDrawn: boolean, floorZ: number): string | null {
  if (!overlay?.pxPerM) return 'Calibrate the plan first.';
  if (!isLoaded) return 'The plan did not load. Replace the overlay.';
  return isDrawn ? `${fhsFloorCodeForCanvasFloor(floorZ)} is drawn. Delete its walls and floor to draw it from the plan.` : null;
}

export function useDrawFromPlan({ store, workspaceResourcePort, guideOverlay, planSource, overlayImg, floorZ, onDrawn }: Deps) {
  const [step, setStep] = useState<'off' | 'box' | 'reading'>('off');
  const reading = useRef<AbortController | null>(null);
  const stop = useCallback(() => {
    reading.current?.abort();
    reading.current = null;
    setStep('off');
  }, []);
  const isDrawn = useStore(store, (state) => isFloorDrawn(state.elementsById, floorZ));
  // Another floor, another plan or place of it, or walls that came back (Undo) make it another drawing.
  useEffect(() => stop, [stop, floorZ, isDrawn, guideOverlay?.path, guideOverlay?.pxPerM, guideOverlay?.pos_m.x, guideOverlay?.pos_m.y]);
  useEffect(() => {
    if (step === 'off') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      stop();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [step, stop]);

  const readBox = useCallback(async (box: PlanBox) => {
    if (!guideOverlay?.pxPerM || !overlayImg) return;
    const picture = planPicture({ ...guideOverlay, pxPerM: guideOverlay.pxPerM }, box);
    if (!picture) {
      showNotice(`The box is ${(box.width / guideOverlay.pxPerM).toFixed(1)} m by ${(box.height / guideOverlay.pxPerM).toFixed(1)} m. Drag it round one whole floor.`, { error: true });
      return;
    }
    const controller = new AbortController();
    reading.current = controller;
    setStep('reading');
    try {
      const canvas = document.createElement('canvas');
      canvas.width = picture.width;
      canvas.height = picture.height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('Failed to create canvas context to read the plan.');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, picture.width, picture.height);
      const { from } = picture;
      let words: Awaited<ReturnType<typeof drawOverlayPdfPart>> = [];
      if (planSource?.kind === 'pdf') {
        const file = await workspaceResourcePort.readFile(planSource.source_path).catch(() => null);
        if (!file) {
          if (!controller.signal.aborted) showNotice('Vulcan cannot read the PDF of this plan. Replace the overlay.', { error: true });
          return;
        }
        words = await drawOverlayPdfPart(file, planSource.page ?? 1, from, context);
      } else {
        context.imageSmoothingQuality = 'high';
        context.drawImage(overlayImg, -from.x * picture.width / from.width, -from.y * picture.height / from.height,
          overlayImg.width * picture.width / from.width, overlayImg.height * picture.height / from.height);
      }
      const { data } = context.getImageData(0, 0, picture.width, picture.height);
      const found = await readPlanInWorker(controller.signal, { width: picture.width, height: picture.height, data, metresPerPixel: picture.metresPerPixel }, picture.box, words);
      if ('problem' in found) {
        showNotice(planProblemMessage(found.problem, floorZ), { error: true });
        return;
      }
      let drawn: ReturnType<typeof drawPlan> | undefined;
      const toast = changeWithUndo(store, `Drew ${fhsFloorCodeForCanvasFloor(floorZ)} from the plan.`, () => { drawn = drawPlan(store, found, picture.topLeft, floorZ); });
      if (!drawn || 'problem' in drawn) return;
      if (toast !== null) amendUndoToast(toast, { message: drawn.message, stays: true });
      const floor = store.getState().elementsById[drawn.elementIds[drawn.elementIds.length - 1]].coordinates;
      onDrawn({ x: floor.reduce((sum, point) => sum + point.x, 0) / floor.length, y: floor.reduce((sum, point) => sum + point.y, 0) / floor.length });
    } catch (error) {
      if (controller.signal.aborted) return;
      console.warn('[GuideOverlay] Failed to read the plan:', error);
      showNotice('Vulcan could not read the plan. Try again.', { error: true });
    } finally {
      if (reading.current === controller) stop();
    }
  }, [floorZ, guideOverlay, onDrawn, overlayImg, planSource, stop, store, workspaceResourcePort]);

  return { step, off: drawFromPlanOff(guideOverlay, overlayImg !== null, isDrawn, floorZ), startBox: useCallback(() => setStep('box'), []), stop, readBox };
}
