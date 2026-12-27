// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

import type { CommunityModelBuildInput, CommunityModelBuildResult } from '../communityModelBuildDocumentHost';
import { createCommunityModelWorkerBuilder } from '../communityModelWorkerClient';

const root = resolve(__dirname, '../../../..');
const wasmPath = resolve(__dirname, '../generated/model-wasm/vulcan_model_wasm_bg.wasm');
const text = (path: string) => readFileSync(resolve(root, path), 'utf8');

afterEach(() => vi.unstubAllGlobals());

// Needs the model WASM (scripts/build-model-wasm.sh); the WASM build workflow runs it.
it.skipIf(!existsSync(wasmPath))('answers a HEM:FHS build with its preflight after a failed download, with no other worker and no isolated page', async () => {
  let post: (event: { data: { id: number; input: CommunityModelBuildInput } }) => void = () => {};
  const startedWorker = vi.fn();
  vi.stubGlobal('Worker', startedWorker);
  vi.stubGlobal('crossOriginIsolated', false);
  const download = vi.fn().mockRejectedValueOnce(new Error('download failed')).mockImplementation(async () => new Response(readFileSync(wasmPath), { headers: { 'Content-Type': 'application/wasm' } }));
  vi.stubGlobal('fetch', download);
  vi.stubGlobal('addEventListener', (_type: string, listener: typeof post) => { post = listener; });
  const send = (id: number, input: CommunityModelBuildInput) => new Promise<{ id: number; result?: CommunityModelBuildResult; error?: string }>((done) => {
    vi.stubGlobal('postMessage', done);
    post({ data: { id, input } });
  });

  await import('../communityModelWorker');
  const input: CommunityModelBuildInput = {
    csv: text('crates/vulcan-model-wasm/tests/fixtures/min_working.csv'),
    schemaJson: text('data/schemas/input_fhs.schema.json'),
    defaultsJson: text('data/defaults/defaults_template.json'),
    profile: 'fhs',
  };

  expect(await send(1, input)).toEqual({ id: 1, error: 'download failed' });
  expect(await send(2, input)).toEqual({ id: 2, result: expect.objectContaining({ ok: true, preflight: { ok: true, is_valid: true, errors: [] } }) });
  expect(startedWorker).not.toHaveBeenCalled();
});

it('ends each build when its worker fails, and starts a new worker for the next', async () => {
  const workers: EventTarget[] = [];
  const builder = createCommunityModelWorkerBuilder({
    createWorker: () => {
      const worker = Object.assign(new EventTarget(), { terminate: vi.fn(), postMessage: () => queueMicrotask(() => worker.dispatchEvent(new Event('error'))) });
      workers.push(worker);
      return worker as unknown as Worker;
    },
  });
  const input: CommunityModelBuildInput = { csv: '', schemaJson: '{}', defaultsJson: '{}', profile: 'fhs' };
  await expect(builder.build(input)).rejects.toThrow('The model check did not start. Reload the page.');
  await expect(builder.build(input)).rejects.toThrow('The model check did not start. Reload the page.');
  expect(workers).toHaveLength(2);
});
