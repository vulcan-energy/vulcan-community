// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Reads a plan off the main thread (readPlanInWorker.ts).

import { readPlan } from './readPlan';

self.addEventListener('message', ({ data }: MessageEvent<Parameters<typeof readPlan>>) => self.postMessage(readPlan(...data)));
