// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { unavailableGeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import { JUNCTION_METHOD_VERSION } from '../../thermalBridge/calculatedPsi';
import type { Element } from '../../types';
import { validateElementCore } from '../validateElement';

const warningsOf = (psi: number, solved: Record<string, unknown> | undefined, words = 'earlier method') => {
  const el = {
    id: 'x', name: 'TB', type: 'ThermalBridgeLinear', zoneId: 'z', length: 4, linear_thermal_transmittance: psi,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }], extra_json: { junction_type: 'E5', thermal_bridge_solver: solved },
  } as unknown as Element;
  return (validateElementCore(el, { schemaPort: unavailableGeometrySchemaPort, elementsById: { x: el }, complianceValidationEnabled: true }).warnings ?? [])
    .map(({ message }) => message).filter((message) => message.includes(words));
};

describe('a ψ that an earlier method calculated', () => {
  it('gets a warning until the junction is solved again or another ψ is entered', () => {
    expect(warningsOf(0.2, { psi_w_per_m_k: 0.2 })).toHaveLength(1);
    expect(warningsOf(0.1, { psi_w_per_m_k: 0.2 })).toEqual([]);
    expect(warningsOf(0.1, { psi_w_per_m_k: 0.2, psi_allocation: 'half_per_dwelling' })).toHaveLength(1);
    expect(warningsOf(0.2, { psi_w_per_m_k: 0.2, method_version: JUNCTION_METHOD_VERSION })).toEqual([]);
    expect(warningsOf(0.32, { psi_w_per_m_k: 0.2 })).toEqual([]);
    expect(warningsOf(0.2, undefined)).toEqual([]);
  });
});

it('compares a ψ with Table 3.7 only when nobody calculated it', () => {
  const solved = { psi_w_per_m_k: 0.21, method_version: JUNCTION_METHOD_VERSION };
  expect(warningsOf(0.21, solved, 'Table 3.7')).toEqual([]);
  expect(warningsOf(0.22, solved, 'Table 3.7')).toHaveLength(1);
});
