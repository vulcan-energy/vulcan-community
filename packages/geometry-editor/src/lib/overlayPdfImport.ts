// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { GlobalWorkerOptions, OPS, getDocument } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { OVERLAY_PDF_SCALE, readPlanLines, type PlanCorners, type PlanLines } from './planCorners';

let overlayPdfWorkerConfigured = false;

const ensureOverlayPdfWorker = () => {
  if (overlayPdfWorkerConfigured) return;
  GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  overlayPdfWorkerConfigured = true;
};

export type OverlayPdfDocumentHandle = {
  file: File;
  pdf: PDFDocumentProxy;
  numPages: number;
};

export const openOverlayPdfDocument = async (file: File): Promise<OverlayPdfDocumentHandle> => {
  ensureOverlayPdfWorker();
  const data = await file.arrayBuffer();
  const pdf = await getDocument({ data }).promise;
  return {
    file,
    pdf,
    numPages: pdf.numPages,
  };
};

export const renderOverlayPdfPageToBlob = async (
  pdf: PDFDocumentProxy,
  pageNumber: number,
  scale = 1.5,
): Promise<Blob> => {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Failed to create canvas context for PDF overlay rendering.');
  }
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvas, canvasContext: context, viewport }).promise;
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error('Failed to encode PDF overlay image.'));
    }, 'image/png');
  });
};

export const renderOverlayPdfPageToFile = async (
  pdf: PDFDocumentProxy,
  pageNumber: number,
  outputName: string,
  scale = OVERLAY_PDF_SCALE,
): Promise<File> => {
  const blob = await renderOverlayPdfPageToBlob(pdf, pageNumber, scale);
  return new File([blob], outputName, { type: 'image/png' });
};

/** The lines of the page an overlay picture was made from, in that picture's pixels. */
export const readOverlayPdfPlan = async (file: File, pageNumber: number) => {
  const { pdf } = await openOverlayPdfDocument(file);
  try {
    return await readPlanLines(pdf, pageNumber, OPS);
  } finally {
    await pdf.destroy();
  }
};

/** The corners of a page's lines at the overlay's scale, found in a worker that `signal` stops. */
export const findOverlayPlanCorners = (lines: PlanLines, pxPerM: number, signal: AbortSignal) => new Promise<PlanCorners>((resolve, reject) => {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./planCornersWorker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }: MessageEvent<PlanCorners>) => { worker.terminate(); resolve(data); };
  worker.onerror = (event) => { worker.terminate(); reject(new Error(event.message || 'The plan corner worker did not start.')); };
  signal.addEventListener('abort', () => { worker.terminate(); reject(signal.reason); }, { once: true });
  worker.postMessage({ lines, pxPerM });
});
