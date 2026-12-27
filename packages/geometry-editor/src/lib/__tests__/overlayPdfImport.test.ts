// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, it, vi } from 'vitest';

vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, OPS: {} }));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '' }));

import { findOverlayPlanCorners } from '../overlayPdfImport';

afterEach(() => vi.unstubAllGlobals());

it('stops the corner search when the floor or the scale changes', async () => {
  const terminate = vi.fn();
  vi.stubGlobal('Worker', class { terminate = terminate; postMessage() {} });
  const stop = new AbortController();
  const search = findOverlayPlanCorners({} as Parameters<typeof findOverlayPlanCorners>[0], 50, stop.signal);
  stop.abort();
  await expect(search).rejects.toThrow('aborted');
  expect(terminate).toHaveBeenCalledOnce();
});
