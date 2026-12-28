// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A stand-in for the host's Rust `window_mid_height` (`window_open_area.rs` `opening_mid_height`), which the test
 * setup registers for every test. `windowMidHeightParity.test.ts` holds it to the Rust answers in
 * `vulcan-model-transform/tests/fixtures/window_mid_height_parity.json`.
 */
import type { WindowMidHeightRule } from '../windowOpenArea';

export const fakeWindowMidHeight: WindowMidHeightRule = (inputJson) => {
  const { base_m: base, height_m: height, part = 'whole', free_m: freeM, pitch } = JSON.parse(inputJson) as {
    base_m: number; height_m: number; part?: string; free_m?: number; pitch?: number;
  };
  if (!['whole', 'top', 'bottom'].includes(part)) throw new Error(`window_mid_height: unknown part ${part}`);
  if (!Number.isFinite(base) || !Number.isFinite(height) || !(height > 0)) return 'null';
  const free = typeof freeM === 'number' && Number.isFinite(freeM) && freeM > 0 ? Math.min(freeM, height) : height;
  const along = part === 'whole' ? height / 2 : part === 'top' ? height - free / 2 : free / 2;
  const up = typeof pitch === 'number' && Number.isFinite(pitch) && pitch >= 0 && Math.round(pitch) < 90;
  const rise = up ? Math.sin((pitch! * Math.PI) / 180) : 1;
  return JSON.stringify(Math.round((base + along * rise) * 100) / 100);
};
