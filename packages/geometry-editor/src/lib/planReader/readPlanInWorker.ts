// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { readPlan } from './readPlan';

/** `readPlan` in its own worker, so the canvas stays live. `signal` stops it at once. */
export const readPlanInWorker = (signal: AbortSignal, ...input: Parameters<typeof readPlan>) => new Promise<ReturnType<typeof readPlan>>((resolve, reject) => {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./planReaderWorker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }: MessageEvent<ReturnType<typeof readPlan>>) => { worker.terminate(); resolve(data); };
  worker.onerror = (event) => { worker.terminate(); reject(new Error(event.message || 'The plan reader did not start.')); };
  signal.addEventListener('abort', () => { worker.terminate(); reject(signal.reason); }, { once: true });
  worker.postMessage(input);
});
