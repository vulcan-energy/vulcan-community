// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';
import {
  arealHeatCapacityBandFromJPerM2K,
  arealHeatCapacityJPerM2KFromBand,
  convertUvalueToResistance,
  computeOpaqueUAndTotals,
  moveLayerToGap,
  normalizeAssemblyLayers,
  R_SE,
  rSiForPitch,
  resolveFabricArealHeatCapacityForElement,
} from '../assemblyCalculator';
import type { AssemblyLayer, AssemblyLayerSolid } from '../assemblyTypes';
import fabricValues from '../../../../../crates/vulcan-model-transform/src/fabric_values.json';

describe('assemblyCalculator — hem_engine parity', () => {
  it('R_SE is 1/(h_ce + h_re) of the fabric table, not the ground floor 0.04', () => {
    const { h_ce, h_re } = fabricValues.surface_coefficients;
    expect(R_SE).toBe(1 / (h_ce + h_re));
  });

  it('convertUvalueToResistance matches hem_engine test (u=2, pitch=40)', () => {
    expect(convertUvalueToResistance(2, 40)).toBeCloseTo(0.35985829616804244, 12);
  });

  it('rSiForPitch: vertical wall 90° uses horizontal R_si', () => {
    const r90 = rSiForPitch(90);
    const rHoriz = rSiForPitch(60);
    expect(r90).toBe(rHoriz);
  });

  it('rSiForPitch: roof (low pitch) uses upward R_si; floor uses downward', () => {
    expect(rSiForPitch(30)).toBeCloseTo(1 / (5.13 + 5.0), 12);
    expect(rSiForPitch(130)).toBeCloseTo(1 / (5.13 + 0.7), 12);
  });

  it('computeOpaqueUAndTotals: simple wall', () => {
    const rLayers = 2.0;
    const { u, rTot, rSi, rSe } = computeOpaqueUAndTotals(rLayers, 90);
    expect(rSe).toBe(R_SE);
    const expectedU = 1 / (rSi + rLayers + rSe);
    expect(u).toBeCloseTo(expectedU, 10);
    expect(rTot).toBeCloseTo(rSi + rLayers + rSe, 10);
  });
});


describe('areal heat capacity classes', () => {
  it('picks the nearest class on the scale (ties → lighter)', () => {
    expect(arealHeatCapacityBandFromJPerM2K(60_000, 'surface')).toBe('Very light');
    expect(arealHeatCapacityBandFromJPerM2K(62_500, 'surface')).toBe('Very light');
    expect(arealHeatCapacityBandFromJPerM2K(62_501, 'surface')).toBe('Light');
    expect(arealHeatCapacityBandFromJPerM2K(92_500, 'surface')).toBe('Light');
    expect(arealHeatCapacityBandFromJPerM2K(92_501, 'surface')).toBe('Medium');
    expect(arealHeatCapacityBandFromJPerM2K(345_000, 'full_depth')).toBe('Very light');
    expect(arealHeatCapacityBandFromJPerM2K(345_001, 'full_depth')).toBe('Light');
  });

  it('gives a 303 kJ/(m²·K) cavity wall the class each target reads nearest to it', () => {
    // HEM:FHS a7 reads Very heavy as 250 kJ; a9 reads it as 1350 kJ, and Very light as 240 kJ.
    expect(resolveFabricArealHeatCapacityForElement(303_000, 'surface')).toBe('Very heavy');
    expect(resolveFabricArealHeatCapacityForElement(303_000, 'full_depth')).toBe('Very light');
  });

  it('rounds where the target takes a number', () => {
    expect(resolveFabricArealHeatCapacityForElement(114_450.2, 'number')).toBe(114_450);
  });

  it('maps classes to and from J/(m²·K) on each scale', () => {
    expect(arealHeatCapacityJPerM2KFromBand('Medium', 'surface')).toBe(110_000);
    expect(arealHeatCapacityJPerM2KFromBand('Medium', 'full_depth')).toBe(650_000);
    expect(arealHeatCapacityJPerM2KFromBand(110_000, 'full_depth')).toBe(110_000);
  });
});


describe('normalizeAssemblyLayers', () => {
  it('adds stable id to bridge rows missing id', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.3);
    const layers: AssemblyLayer[] = [
      {
        kind: 'solid',
        materialId: 'x',
        thickness_m: 0.1,
        repeatingBridges: [{ id: '', bridgeMaterialId: 'y', definition: { mode: 'framing_fraction', framingFraction: 0.1 } }],
      },
    ];
    const out = normalizeAssemblyLayers(layers);
    const b = (out[0] as AssemblyLayerSolid).repeatingBridges?.[0];
    expect(b?.id?.startsWith('bridge-migrated-0-')).toBe(true);
    vi.restoreAllMocks();
  });

  it('preserves existing bridge id', () => {
    const layers: AssemblyLayer[] = [
      {
        kind: 'solid',
        materialId: 'x',
        thickness_m: 0.1,
        repeatingBridges: [
          { id: 'keep-me', bridgeMaterialId: 'y', definition: { mode: 'framing_fraction', framingFraction: 0.1 } },
        ],
      },
    ];
    expect(normalizeAssemblyLayers(layers)[0]).toEqual(layers[0]);
  });
});

describe('moveLayerToGap', () => {
  const L = (id: string): AssemblyLayer => ({ kind: 'solid', materialId: id, thickness_m: 0.1 });

  it('moves first to gap after last', () => {
    const layers = [L('a'), L('b'), L('c')];
    expect(moveLayerToGap(layers, 0, 3).map((x) => (x as AssemblyLayer & { kind: 'solid' }).materialId)).toEqual([
      'b',
      'c',
      'a',
    ]);
  });

  it('moves last to gap before first', () => {
    const layers = [L('a'), L('b'), L('c')];
    expect(moveLayerToGap(layers, 2, 0).map((x) => (x as AssemblyLayer & { kind: 'solid' }).materialId)).toEqual([
      'c',
      'a',
      'b',
    ]);
  });

  it('moves middle item to gap after last (one step down past next)', () => {
    const layers = [L('a'), L('b'), L('c')];
    expect(moveLayerToGap(layers, 1, 3).map((x) => (x as AssemblyLayer & { kind: 'solid' }).materialId)).toEqual([
      'a',
      'c',
      'b',
    ]);
  });

  it('no-ops on invalid indices', () => {
    const layers = [L('a'), L('b')];
    expect(moveLayerToGap(layers, -1, 1)).toBe(layers);
    expect(moveLayerToGap(layers, 0, 99)).toBe(layers);
  });
});
