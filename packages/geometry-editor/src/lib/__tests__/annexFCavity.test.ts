// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { AssemblyLayer, CavityRow } from '../assemblyTypes';
import {
  collectCavityLayerIndices,
  defaultAnnexFAirVoidLevelForCavityType,
  effectiveAnnexFAirVoidLevelForStack,
  annexFEnvelopeInputs,
  resolveAnnexFPrimaryCavityLayerIndex,
} from '../annexFCavity';

const sampleRows: CavityRow[] = [
  {
    cavityType: 'unventilated_wall_cavity_high_emissivity',
    fixedResistance_m2K_W: 0.18,
    shortLabel: 'Wall cavity',
    iso6946AnnexFAirVoidLevelDefault: 0,
  },
];

describe('annexFCavity', () => {
  it('collectCavityLayerIndices', () => {
    const layers: AssemblyLayer[] = [
      { kind: 'solid', materialId: 'a', thickness_m: 0.1 },
      { kind: 'cavity', cavityType: 'c', fixedResistance_m2K_W: 0.18 },
    ];
    expect(collectCavityLayerIndices(layers)).toEqual([1]);
  });

  it('resolveAnnexFPrimaryCavityLayerIndex: single cavity', () => {
    const layers: AssemblyLayer[] = [
      { kind: 'cavity', cavityType: 'c', fixedResistance_m2K_W: 0.18 },
      { kind: 'solid', materialId: 'a', thickness_m: 0.1 },
    ];
    expect(resolveAnnexFPrimaryCavityLayerIndex(layers, null)).toBe(0);
  });

  it('effectiveAnnexFAirVoidLevelForStack reads primary cavity layer', () => {
    const layers: AssemblyLayer[] = [
      { kind: 'cavity', cavityType: 'unventilated_wall_cavity_high_emissivity', fixedResistance_m2K_W: 0.18 },
      { kind: 'solid', materialId: 'a', thickness_m: 0.1 },
    ];
    expect(effectiveAnnexFAirVoidLevelForStack(layers, sampleRows, 0)).toBe(
      defaultAnnexFAirVoidLevelForCavityType('unventilated_wall_cavity_high_emissivity', sampleRows),
    );
  });

  it('annexFEnvelopeInputs stores the inputs only when one is not at its default', () => {
    const layers: AssemblyLayer[] = [
      { kind: 'solid', materialId: 'a', thickness_m: 0.1 },
      { kind: 'cavity', cavityType: 'unventilated_wall_cavity_high_emissivity', fixedResistance_m2K_W: 0.18 },
      { kind: 'solid', materialId: 'a', thickness_m: 0.1 },
    ];
    const defaults = { nf: 0, chi: 0, invertedRoof: false, pMm: 2.5, fTimesX: 0.04 };
    expect(annexFEnvelopeInputs(layers, sampleRows, 1, defaults)).toBeUndefined();
    expect(annexFEnvelopeInputs(layers, sampleRows, 1, { ...defaults, nf: 4, chi: 0.002 })).toEqual({
      airVoidLevel: 0, airVoidLayerIndex: 1, fastenerNf_per_m2: 4, fastenerChi_W_per_m2K: 0.002,
      invertedRoof: false, p_mm_per_day: 2.5, f_times_x: 0.04,
    });
    // A value below zero is stored too, so the Rust calculator sees it and refuses it (annex_input_errors).
    const noCavity: AssemblyLayer[] = [{ kind: 'solid', materialId: 'a', thickness_m: 0.1 }];
    expect(annexFEnvelopeInputs(noCavity, sampleRows, null, { ...defaults, nf: -2 })?.fastenerNf_per_m2).toBe(-2);
    expect(annexFEnvelopeInputs(noCavity, sampleRows, null, { ...defaults, chi: -0.1 })?.fastenerChi_W_per_m2K).toBe(-0.1);
  });
});
