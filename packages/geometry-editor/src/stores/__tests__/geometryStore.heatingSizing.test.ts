// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';

import { createGeometryStore } from '../geometryStore';
import { NO_TARGET_SIZING_REASON_PREFIX } from '../../lib/heatingSizing';
import {
  NO_HEATING_SIZING_PROVIDER,
  selectHeatingSizing,
  type HeatingSizingComputation,
  type HeatingSizingProvider,
} from '../geometryStore/slices/heatingSizingSlice';

const loss = {
  coldestHourC: -3,
  setpointC: 21,
  zones: { zone: { htcWPerK: 100, fabricWPerK: 60, thermalBridgesWPerK: 10, ventilationWPerK: 30, designLossKw: 2.4 } },
};
const heated = (boilerKw: number) => ({
  Zone: { zone: {} },
  SpaceHeatSystem: { rads: { type: 'WetDistribution', Zone: 'zone', HeatSource: { name: 'boiler' }, design_flow_temp: 55,
    emitters: [{ wet_emitter_type: 'radiator', c: 0.05, n: 1.3 }] } },
  HeatSourceWet: { boiler: { type: 'Boiler', rated_power: boilerKw, modulation_load: 0.3 } },
});
const request = (model: Record<string, unknown>) => ({ targetBundleId: 'rust-fhs-a9', model });

function deferredProvider() {
  const calls: Array<{ resolve: (value: HeatingSizingComputation) => void; reject: (error: Error) => void; signal: AbortSignal }> = [];
  const provider: HeatingSizingProvider = {
    compute: vi.fn((_request, signal) => new Promise<HeatingSizingComputation>((resolve, reject) => calls.push({ resolve, reject, signal }))),
  };
  return { provider, calls };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('heating sizing slice', () => {
  it('sizes a prepared model with the provider and caches an unchanged model', async () => {
    const { provider, calls } = deferredProvider();
    const store = createGeometryStore({ heatingSizingProvider: provider });
    store.getState().requestHeatingSizing(request(heated(24)));
    expect(selectHeatingSizing(store.getState()).status).toBe('computing');
    calls[0].resolve({ status: 'ready', model: heated(24), designHeatLoss: loss });
    await flush();
    const ready = selectHeatingSizing(store.getState());
    expect(ready.status).toBe('ready');
    expect(ready.result?.heatSources[0]).toMatchObject({ name: 'boiler', verdict: 'too-big', designLossKw: 2.4 });

    store.getState().requestHeatingSizing(request(heated(24)));
    expect(provider.compute).toHaveBeenCalledTimes(1);
    expect(selectHeatingSizing(store.getState())).toBe(ready);
  });

  it('aborts and ignores the older computation when a newer model arrives', async () => {
    const { provider, calls } = deferredProvider();
    const store = createGeometryStore({ heatingSizingProvider: provider });
    store.getState().requestHeatingSizing(request(heated(24)));
    store.getState().requestHeatingSizing(request(heated(2)));
    expect(calls[0].signal.aborted).toBe(true);
    calls[1].resolve({ status: 'ready', model: heated(2), designHeatLoss: loss });
    calls[0].resolve({ status: 'ready', model: heated(24), designHeatLoss: loss });
    await flush();
    expect(selectHeatingSizing(store.getState()).result?.heatSources[0].verdict).toBe('too-small');
  });

  it('does not restart a computation for the model already computing', () => {
    const { provider } = deferredProvider();
    const store = createGeometryStore({ heatingSizingProvider: provider });
    store.getState().requestHeatingSizing(request(heated(24)));
    store.getState().requestHeatingSizing(request(heated(24)));
    expect(provider.compute).toHaveBeenCalledTimes(1);
  });

  it('keys the cache on the run input when given: hidden inputs change the run, not the model', async () => {
    const { provider, calls } = deferredProvider();
    const store = createGeometryStore({ heatingSizingProvider: provider });
    store.getState().requestHeatingSizing({ ...request(heated(24)), input: '{"hidden_inputs":{"a":1}}', job: 'j1' });
    calls[0].resolve({ status: 'ready', model: heated(24), designHeatLoss: loss });
    await flush();
    store.getState().requestHeatingSizing({ ...request(heated(24)), input: '{"hidden_inputs":{"a":2}}', job: 'j2' });
    expect(provider.compute).toHaveBeenCalledTimes(2);
    store.getState().requestHeatingSizing({ ...request(heated(24)), input: '{"hidden_inputs":{"a":1}}', job: 'j3' });
    expect(provider.compute).toHaveBeenCalledTimes(2); // cached
  });

  it('asks again for the same model when a new engine run replaces the one it waits for', () => {
    const { provider, calls } = deferredProvider();
    const store = createGeometryStore({ heatingSizingProvider: provider });
    store.getState().requestHeatingSizing({ ...request(heated(24)), job: 'j1' });
    store.getState().requestHeatingSizing({ ...request(heated(24)), job: 'j2' });
    expect(provider.compute).toHaveBeenCalledTimes(2);
    expect(calls[0].signal.aborted).toBe(true);
  });

  it('is idle when the model has no space heating system', () => {
    const { provider } = deferredProvider();
    const store = createGeometryStore({ heatingSizingProvider: provider });
    store.getState().requestHeatingSizing(request({ Zone: { zone: {} }, SpaceHeatSystem: {} }));
    expect(selectHeatingSizing(store.getState())).toEqual({ status: 'idle' });
    expect(provider.compute).not.toHaveBeenCalled();
  });

  it('gives the reason when sizing is unavailable', async () => {
    // As the host's reason for a target build without the export (hem-target-runtime designHeatLoss.ts).
    const NO_EXPORT = `${NO_TARGET_SIZING_REASON_PREFIX} This HEM target build cannot compute the design heat loss. Released targets do not have it yet.`;
    const store = createGeometryStore();
    store.getState().requestHeatingSizing(request(heated(24)));
    expect(selectHeatingSizing(store.getState())).toEqual({ status: 'unavailable', reason: `${NO_TARGET_SIZING_REASON_PREFIX} ${NO_HEATING_SIZING_PROVIDER}` });

    const { provider, calls } = deferredProvider();
    const hosted = createGeometryStore({ heatingSizingProvider: provider });
    hosted.getState().requestHeatingSizing(request(heated(24)));
    calls[0].resolve({ status: 'unavailable', reason: NO_EXPORT });
    await flush();
    expect(selectHeatingSizing(hosted.getState())).toMatchObject({ status: 'unavailable', reason: NO_EXPORT });
  });

  it('keeps the HEM version that sizes, on a target that never sized', async () => {
    const { provider, calls } = deferredProvider();
    const store = createGeometryStore({ heatingSizingProvider: provider });
    store.setState({ targetBundleId: 'rust-fhs-a7' });
    store.getState().requestHeatingSizing(request(heated(24)));
    calls[0].resolve({ status: 'unavailable', reason: 'No export.', sizingTarget: 'HEM:FHS 1.0.0a9' });
    await flush();
    expect(selectHeatingSizing(store.getState())).toMatchObject({ status: 'unavailable', reason: 'No export.', sizingTarget: 'HEM:FHS 1.0.0a9' });

  });

  describe('on a target not yet known to size (released, not downloaded, never sized), shows nothing', () => {
    it('hides the preflight reasons', () => {
      const { provider } = deferredProvider();
      const store = createGeometryStore({ heatingSizingProvider: provider });
      store.setState({ targetBundleId: 'rust-fhs-a9' });
      for (const reason of ['Fix the model errors to size the heating.', 'HEM 1.0.0a9 is not downloaded. Run the model once to download it.']) {
        store.getState().setHeatingSizingUnavailable(reason);
        expect(selectHeatingSizing(store.getState())).toEqual({ status: 'unavailable', reason: `${NO_TARGET_SIZING_REASON_PREFIX} ${reason}` });
      }
    });

    it('hides a provider error (e.g. HEM:EPC preprocessing failed) and computes again on the next request', async () => {
      const { provider, calls } = deferredProvider();
      const store = createGeometryStore({ heatingSizingProvider: provider });
      store.setState({ targetBundleId: 'rust-fhs-a9' });
      store.getState().requestHeatingSizing(request(heated(24)));
      calls[0].reject(Object.assign(new Error('EPC preprocessing failed'), { plain: true }));
      await flush();
      expect(selectHeatingSizing(store.getState())).toMatchObject({ status: 'unavailable', reason: `${NO_TARGET_SIZING_REASON_PREFIX} EPC preprocessing failed` });
      store.getState().requestHeatingSizing(request(heated(24)));
      expect(provider.compute).toHaveBeenCalledTimes(2);
    });
  });

  describe('once the target has sized a model', () => {
    async function sizedStore() {
      const { provider, calls } = deferredProvider();
      const store = createGeometryStore({ heatingSizingProvider: provider });
      store.setState({ targetBundleId: 'rust-fhs-a9' });
      store.getState().requestHeatingSizing(request(heated(24)));
      calls[0].resolve({ status: 'ready', model: heated(24), designHeatLoss: loss });
      await flush();
      return { store, calls };
    }

    it('gives the preflight reason', async () => {
      const { store } = await sizedStore();
      store.getState().setHeatingSizingUnavailable('Fix the model errors to size the heating.');
      expect(selectHeatingSizing(store.getState())).toEqual({ status: 'unavailable', reason: 'Fix the model errors to size the heating.' });
    });

    it('shows a provider error', async () => {
      const { store, calls } = await sizedStore();
      store.getState().requestHeatingSizing(request(heated(2)));
      calls[1].reject(Object.assign(new Error('EPC preprocessing failed'), { plain: true }));
      await flush();
      expect(selectHeatingSizing(store.getState())).toMatchObject({ status: 'error', reason: 'EPC preprocessing failed' });
    });

    it('forgets it when the target changes', async () => {
      const { store } = await sizedStore();
      store.setState({ targetBundleId: 'rust-fhs-a7' });
      store.setState({ targetBundleId: 'rust-fhs-a9' });
      store.getState().setHeatingSizingUnavailable('Fix the model errors to size the heating.');
      expect(selectHeatingSizing(store.getState()).reason).toBe(`${NO_TARGET_SIZING_REASON_PREFIX} Fix the model errors to size the heating.`);
    });
  });

  it('keeps the last result while the next model computes, and the element warnings with it', async () => {
    const { provider, calls } = deferredProvider();
    const store = createGeometryStore({ heatingSizingProvider: provider });
    const boiler = { id: 'b', name: 'boiler', type: 'System', subcategory: 'HeatSourceWet' } as const;
    store.setState({ elementsById: { b: boiler }, elementIds: ['b'] });
    const sizingWarnings = () => store.getState().validateElement(boiler).warnings.filter((w) => w.source === 'sizing');
    store.getState().requestHeatingSizing(request(heated(2)));
    expect(sizingWarnings()).toEqual([]);
    calls[0].resolve({ status: 'ready', model: heated(2), designHeatLoss: loss });
    await flush();
    expect(sizingWarnings().map((w) => w.message.replace(/\u00a0/g, ' '))).toEqual([
      'boiler (System): The boiler is too small for the house on the design day.',
    ]);
    const { result } = selectHeatingSizing(store.getState());
    store.getState().requestHeatingSizing(request(heated(3)));
    expect(selectHeatingSizing(store.getState())).toMatchObject({ status: 'computing', result });
    expect(sizingWarnings()).toHaveLength(1);
    expect(store.getState().validateElement(boiler).hasIssues).toBe(false);
    calls[1].reject(new Error('failed'));
    await flush();
    expect(sizingWarnings()).toEqual([]);
  });

  it('clears to idle when a load clears the target check', async () => {
    const { provider, calls } = deferredProvider();
    const store = createGeometryStore({ heatingSizingProvider: provider });
    store.getState().setTargetValidation({ hemVersion: '1.0.0a9', items: [] });
    store.getState().requestHeatingSizing(request(heated(24)));
    calls[0].resolve({ status: 'ready', model: heated(24), designHeatLoss: loss });
    await flush();
    store.getState().setTargetValidation(null);
    expect(selectHeatingSizing(store.getState())).toEqual({ status: 'idle' });
  });
});
