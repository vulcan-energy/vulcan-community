// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Seeded plans for the roof's property tests (`roofValid.test.ts`, `roofFitChoice.test.ts`).

import fc from 'fast-check';
import type { FitRoofInput } from '../../fitRoof';

/** A gate run is small and seeded; `VULCAN_PROPS=deep` runs many plans from a random seed, and `VULCAN_PROPS_SEED` replays one. */
export const runs = (gateRuns: number): fc.Parameters<unknown> => {
  const env = process.env;
  if (env.VULCAN_PROPS_SEED) return { seed: Number(env.VULCAN_PROPS_SEED), path: env.VULCAN_PROPS_PATH, endOnFailure: true };
  if (env.VULCAN_PROPS === 'deep') return { numRuns: Number(env.VULCAN_PROPS_RUNS ?? 1000) };
  return { numRuns: gateRuns, seed: 20261222 };
};

// Plans as the roof reviews drew them (an L, a T, a Z, a bay, a step, a U), walls eaves or gable, on a 5 cm grid: no two
// lines are nearer than the check's own tolerance, and at 45 degrees a 10 cm jog is exactly the same-height limit.
const cm5 = (lo: number, hi: number) => fc.integer({ min: Math.round(lo * 20), max: Math.round(hi * 20) }).map((v) => v / 20);
const shapes = fc.oneof(
  fc.tuple(cm5(6, 12), cm5(5, 9), cm5(2, 4), cm5(2, 6)).map(([W, D, w, d]) => [[0, 0], [W, 0], [W, D], [W - w, D], [W - w, D + d], [0, D + d]]),
  fc.tuple(cm5(8, 14), cm5(5, 8), cm5(2, 5), cm5(2, 5), cm5(1, 2)).map(([W, D, w, d, o]) => [[0, 0], [W, 0], [W, D], [o + w, D], [o + w, D + d], [o, D + d], [o, D], [0, D]]),
  fc.tuple(cm5(6, 10), cm5(5, 7), cm5(1, 3), cm5(4, 8), cm5(-2, 3)).map(([a, h, s, c, o]) => [[0, 0], [a, 0], [a, h - s], [a + c, h - s], [a + c, 2 * h - s], [a - o, 2 * h - s], [a - o, h], [0, h]]),
  fc.tuple(cm5(7, 12), cm5(5, 8), cm5(2, 4), cm5(0.6, 1.5), cm5(1, 2), cm5(0.3, 0.7)).map(([W, D, bw, bd, o, c]) => [[0, 0], [o, 0], [o + c, -bd], [o + bw - c, -bd], [o + bw, 0], [W, 0], [W, D], [0, D]]),
  fc.tuple(cm5(6, 12), cm5(5, 8), cm5(0.5, 3), cm5(2, 4)).map(([W, D, s, w]) => [[0, 0], [w, 0], [w, -s], [W, -s], [W, D], [0, D]]),
  fc.tuple(cm5(10, 14), cm5(6, 9), cm5(2.5, 4), cm5(2.5, 4), cm5(2, 4)).map(([W, D, a, c, d]) => [[0, 0], [W, 0], [W, D + d], [W - c, D + d], [W - c, D], [a, D], [a, D + d], [0, D + d]]),
);
// Each plan as one of the shapes a roof's input can take: one pitch; gable walls as half-hips from a height; a mansard;
// one wall with its own pitch.
export const plans = fc.tuple(shapes, fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }), fc.constantFrom(30, 35, 40), fc.integer({ min: 1, max: 359 }),
  fc.constantFrom('one pitch', 'half-hip', 'mansard', 'edgePitch'), fc.nat())
  .map(([plan, gables, pitch, bearing, kind, k]): { input: FitRoofInput; bearing: number } => {
    const input: FitRoofInput = { ring: plan.map(([x, y]) => ({ x, y })), edges: plan.map((_, i) => (gables[i] ? 'gable' : 'eaves')), pitch };
    if (kind === 'half-hip') Object.assign(input, { edges: input.edges.map((e) => (e === 'gable' ? 'half-hip' : e)), halfHipHeight: 1.2 });
    if (kind === 'mansard') Object.assign(input, { pitch: pitch + 30, mansard: { breakHeight: 2.2, upperPitch: pitch - 10 } });
    if (kind === 'edgePitch') input.edgePitch = plan.map((_, i) => (i === k % plan.length ? 50 : undefined));
    return { input, bearing };
  });
