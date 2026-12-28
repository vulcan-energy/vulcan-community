// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { findPlanCorners, type PlanLines } from './planCorners';

/** Finds one plan page's corners off the main thread: a dense page takes seconds. */
self.onmessage = ({ data }: MessageEvent<{ lines: PlanLines; pxPerM: number }>) => {
  const corners = findPlanCorners(data.lines, data.pxPerM);
  self.postMessage(corners, { transfer: [corners.buffer] });
};
