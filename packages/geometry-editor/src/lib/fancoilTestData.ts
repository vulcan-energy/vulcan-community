// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Normalise `extra_json.fancoil_test_data` for FHS wet fancoil emitters
 * (`fan_speed_data[]` + `fan_power_W[]` per input_fhs).
 */

/** A blank (`null`) is a value the assessor has not entered: the converter names it (E062). */
export type FancoilSpeedRow = { temperature_diff: number | null; power_output: (number | null)[] };

export type FancoilTestDataValue = {
  fan_speed_data: FancoilSpeedRow[];
  fan_power_W: (number | null)[];
};

/** The number stated, or null for a blank or a value that is not a number. */
export function statedNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const text = String(v ?? '').trim();
  const n = text === '' ? NaN : Number(text);
  return Number.isFinite(n) ? n : null;
}

/**
 * No test data: nothing to show. A made-up row (1 K, 0 kW, 1 W) would read as data the
 * manufacturer gave and run as a fan coil with no output.
 */
const NO_TEST_DATA: FancoilTestDataValue = { fan_speed_data: [], fan_power_W: [] };

const list = (raw: unknown): (number | null)[] => (Array.isArray(raw) ? raw.map(statedNumber) : []);

/** The stored table as it is: each value stated or blank, none made up or dropped. */
export function parseFancoilTestData(raw: unknown): FancoilTestDataValue {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...NO_TEST_DATA };
  }
  const o = raw as Record<string, unknown>;
  const rows: FancoilSpeedRow[] = (Array.isArray(o.fan_speed_data) ? o.fan_speed_data : []).map((item) => {
    const r = item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : {};
    return { temperature_diff: statedNumber(r.temperature_diff), power_output: list(r.power_output) };
  });
  return { fan_speed_data: rows, fan_power_W: list(o.fan_power_W) };
}

export function serialiseFancoilTestData(v: FancoilTestDataValue): FancoilTestDataValue {
  return parseFancoilTestData(v);
}
