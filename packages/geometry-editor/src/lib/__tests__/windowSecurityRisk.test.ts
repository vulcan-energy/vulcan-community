// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR } from '../overrideProvenance';
import { withoutUnchosenSecurityRisk } from '../windowSecurityRisk';

type WindowWithSecurityOverride = Element & {
  _windowSecurityRiskUserOverride?: boolean;
};

function windowAt(
  z: number,
  floorId: string,
  extra_json?: Record<string, unknown>,
  override?: boolean,
): WindowWithSecurityOverride {
  return {
    id: 'window',
    name: 'Window',
    type: 'BuildingElementTransparent',
    parent_element: null,
    floorId,
    coordinates: [{ x: 0, y: 0, z }, { x: 1, y: 0, z }],
    ...(extra_json === undefined ? {} : { extra_json }),
    ...(override === undefined
      ? {}
      : { [WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.flag]: override }),
  } as WindowWithSecurityOverride;
}

describe('window security risk provenance', () => {
  it.each([false, true])('keeps a chosen value (%s)', (value) => {
    const chosen = windowAt(0, 'ground', { security_risk: value }, true);
    expect(withoutUnchosenSecurityRisk(chosen)).toBe(chosen);
  });

  it.each([undefined, false])('takes out a value with no choice, and a marker a reset left (flag %s)', (flag) => {
    expect(withoutUnchosenSecurityRisk(windowAt(0, 'ground', { security_risk: true, g_value: 0.6 }, flag)).extra_json).toEqual({ g_value: 0.6 });
    expect(withoutUnchosenSecurityRisk(windowAt(1, 'first', { security_risk: true, _security_risk_chosen: true }, false)).extra_json).toEqual({});
  });
});
