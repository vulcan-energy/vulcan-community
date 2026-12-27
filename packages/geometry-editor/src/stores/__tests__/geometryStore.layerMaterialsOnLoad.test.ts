// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { layerWithOwnMaterial } from '../../lib/assemblyUserLibrary';
import type { BundledAssemblyLibrary } from '../../lib/assemblyLibrary';
import type { MaterialRow } from '../../lib/assemblyTypes';
import { registerFakeAssemblyFabric } from '../../lib/__tests__/fakeAssemblyFabric';

const house = readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/example_semi_detached.csv'), 'utf8');

// A build-up saved before layers stored their materials' properties: ids only, with the U and R
// it wrote. `gone` is a material the workspace library no longer has.
const envelope = {
  schemaVersion: 1,
  assemblyId: 'calculator:layered',
  appliedAt: '2026-04-18T15:31:02.422Z',
  assemblySnapshot: {
    layers: [
      { kind: 'solid', materialId: 'board', thickness_m: 0.0125 },
      { kind: 'solid', materialId: 'wool', thickness_m: 0.1, repeatingBridges: [{ id: 'b', bridgeMaterialId: 'timber', definition: { mode: 'framing_fraction', framingFraction: 0.15 } }] },
    ],
    pitchDegrees: 90,
    elementMode: 'BuildingElementOpaque',
  },
  correctedU_W_m2K: 0.38,
  thermalResistanceConstruction_m2K_W: 2.43,
};
const cell = (value: unknown) => `"${JSON.stringify(value).replace(/"/g, '""')}"`;
const saved = (layers = envelope.assemblySnapshot.layers) => house.replace(
  /^(Wall \(S\),.*?),"\{\}"$/m,
  `$1,${cell({ u_value: 0.38, thermal_resistance_construction: 2.43, vulcan_assembly_v1: { ...envelope, assemblySnapshot: { ...envelope.assemblySnapshot, layers } } })}`,
);

const material = (id: string, lambda: number): MaterialRow =>
  ({ id, name: id, shortName: id, lambda_W_mK: lambda, density_kg_m3: 500, specific_heat_J_kg_K: 1000 });
const library: BundledAssemblyLibrary = {
  materialsById: new Map([material('board', 0.25), material('wool', 0.04), material('timber', 0.13)].map((m) => [m.id, m])),
  cavityResistanceByType: new Map(),
  cavityRows: [],
  examples: [],
  materialCategories: [],
};

const wallLayers = (store: ReturnType<typeof createGeometryStore>) => {
  const wall = Object.values(store.getState().elementsById).find((e) => e.name === 'Wall (S)')!;
  return (wall.extra_json as { vulcan_assembly_v1: typeof envelope }).vulcan_assembly_v1.assemblySnapshot.layers as Record<string, unknown>[];
};
const filledLine = (notices: string[]) => notices.find((n) => n.startsWith('Opening the model'))?.split('\n').slice(1).join('\n');

describe('a build-up saved before its layers stored their materials\' properties', () => {
  it('takes them from the library on open, and the open notice lists the element', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().setBundledAssemblyLibrary(library);
    const { notices } = store.getState().loadFromCSV(saved());
    const [board, wool] = wallLayers(store);
    expect(board).toMatchObject({ lambda_W_mK: 0.25, density_kg_m3: 500, specific_heat_J_kg_K: 1000 });
    expect(wool.repeatingBridges).toEqual([expect.objectContaining({ bridgeMaterialId: 'timber', lambda_W_mK: 0.13 })]);
    expect(filledLine(notices)).toContain("Wall (S) build-up is now filled in with the library's material values, because an earlier version saved the build-up without them");
  });

  it('takes them when the library loads after the model, with the notice then', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(saved());
    expect(wallLayers(store)[0].lambda_W_mK).toBeUndefined();
    store.getState().setBundledAssemblyLibrary(library);
    expect(wallLayers(store)[0].lambda_W_mK).toBe(0.25);
    expect(store.getState().lateLoadNotice).toMatch(/^Opening the model updated 1 value\. Save to keep it\.\nWall \(S\) build-up is now filled in with the library's material values/);
  });

  it('keeps a material the library lacks without properties, and a stated one as stated', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().setBundledAssemblyLibrary(library);
    const layers = [{ kind: 'solid', materialId: 'gone', thickness_m: 0.1 }, { kind: 'solid', materialId: 'wool', thickness_m: 0.1, lambda_W_mK: 0.035 }];
    const { notices } = store.getState().loadFromCSV(saved(layers as never));
    expect(wallLayers(store)).toEqual(layers);
    // The open notice also lists the template values the file ran with: no build-up line.
    expect(filledLine(notices) ?? '').not.toContain('Wall (S) build-up');
  });

  it('an own material goes through the CSV with its name and values, to a library that lacks it', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().setBundledAssemblyLibrary(library);
    const own = [{ kind: 'solid', materialId: 'user:mat:1', thickness_m: 0.1, material_name: 'Wood “fibre”, 60 mm', material_category: 'insulation', lambda_W_mK: 0.041 }];
    store.getState().loadFromCSV(saved(own as never));
    const again = createGeometryStore({ defaultDefaultsPath: null });
    again.getState().setBundledAssemblyLibrary(library);
    again.getState().loadFromCSV(store.getState().generateCSV());
    expect(wallLayers(again)).toEqual(own);
  });

  it('is stable: saved and opened again, it changes nothing', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().setBundledAssemblyLibrary(library);
    store.getState().loadFromCSV(saved());
    const again = createGeometryStore({ defaultDefaultsPath: null });
    again.getState().setBundledAssemblyLibrary(library);
    const { notices } = again.getState().loadFromCSV(store.getState().generateCSV());
    expect(filledLine(notices) ?? '').not.toContain('layer material values');
  });
});

describe('a wall saved with the U-value and resistance its layers wrote', () => {
  const wall = (store: ReturnType<typeof createGeometryStore>) =>
    Object.values(store.getState().elementsById).find((e) => e.name === 'Wall (S)')!.extra_json as Record<string, unknown>;
  const withValues = (u: number, r: number, layers = envelope.assemblySnapshot.layers) =>
    saved(layers).replace('""u_value"":0.38,""thermal_resistance_construction"":2.43', `""u_value"":${u},""thermal_resistance_construction"":${r}`);

  describe('with the Rust calculator registered', () => {
    registerFakeAssemblyFabric();

    it('loses them on open: the layers give them; a changed U-value is listed', () => {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().setBundledAssemblyLibrary(library);
      const { notices } = store.getState().loadFromCSV(saved());
      expect(wall(store)).not.toHaveProperty('u_value');
      expect(wall(store)).not.toHaveProperty('thermal_resistance_construction');
      expect(notices.join('\n')).toContain('Wall (S) U-value changed from 0.38 to 0.37, because its layers give it');
    });

    it('takes the layers\' heat capacity on the target\'s scale where an old build-up (0.2.0) kept none', () => {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().setBundledAssemblyLibrary(library);
      // 0.2.0 stored a class and no layer sum: the converter sends the layers' value, so the editor shows it.
      const { notices } = store.getState().loadFromCSV(saved().replace('""u_value"":0.38,', '""u_value"":0.38,""areal_heat_capacity"":""Medium"",'));
      // Σ d·ρ·c = (0.0125 + 0.1) × 500 × 1000 = 56 250 J/(m²K), nearest "Very light" (50 000) on HEM:FHS a7's surface scale.
      expect(wall(store)).toMatchObject({
        areal_heat_capacity: 'Very light',
        vulcan_assembly_v1: { arealHeatCapacity_J_m2K: 56250, arealHeatCapacityWrittenToElement_J_m2K: 50000 },
      });
      expect(notices.join('\n')).toContain('Wall (S) areal heat capacity changed from Medium to Very light, because its layers give it');
      // Saved and opened again, it changes nothing.
      const again = createGeometryStore({ defaultDefaultsPath: null });
      again.getState().setBundledAssemblyLibrary(library);
      expect(again.getState().loadFromCSV(store.getState().generateCSV()).notices.join('\n')).not.toContain('Wall (S)');
    });

    it('drops values equal to the layers\' silently', () => {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().setBundledAssemblyLibrary(library);
      const { notices } = store.getState().loadFromCSV(withValues(0.37, 2.55));
      expect(wall(store)).not.toHaveProperty('u_value');
      expect(notices.join('\n')).not.toContain('Wall (S): U-value');
    });

    it('keeps them when the layers give no value (a material without its conductivity)', () => {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().setBundledAssemblyLibrary(library);
      store.getState().loadFromCSV(saved([{ kind: 'solid', materialId: 'gone', thickness_m: 0.1 }] as never));
      expect(wall(store)).toMatchObject({ u_value: 0.38, thermal_resistance_construction: 2.43 });
    });

    it('loses them when the library loads after the model and fills the layers', () => {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().loadFromCSV(saved());
      expect(wall(store)).toMatchObject({ u_value: 0.38 });
      store.getState().setBundledAssemblyLibrary(library);
      expect(wall(store)).not.toHaveProperty('u_value');
      expect(store.getState().lateLoadNotice).toContain('Wall (S) U-value changed from 0.38 to 0.37, because its layers give it');
    });

    // No other test opens a mass distribution class.
    it.each([
      ['one that Vulcan suggested is the one its layers give now', 'D: Mass equally distributed', 'D: Mass equally distributed', 'M: Mass concentrated inside'],
      ['one that the assessor chose stays', 'I: Mass concentrated at internal side', 'D: Mass equally distributed', 'I: Mass concentrated at internal side'],
    ])('mass distribution class: %s', (_, stored, suggested, opened) => {
      const layers = ['wool', 'brick', 'wool'].map((materialId) => ({ kind: 'solid', materialId, thickness_m: 0.1, lambda_W_mK: materialId === 'brick' ? 0.77 : 0.04, density_kg_m3: 500, specific_heat_J_kg_K: 1000 }));
      const text = saved(layers as never)
        .replace('""u_value"":0.38,', `""u_value"":0.38,""mass_distribution_class"":""${stored}"",`)
        .replace('""appliedAt""', `""massDistributionClass"":""${suggested}"",""appliedAt""`);
      const withBrick = { ...library, materialsById: new Map([...library.materialsById, ['brick', { ...material('brick', 0.77), category: 'brick_block' }], ['wool', { ...material('wool', 0.04), category: 'gravels_beddings' }]]) };
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().setBundledAssemblyLibrary(withBrick);
      const { notices } = store.getState().loadFromCSV(text);
      expect(wall(store).mass_distribution_class).toBe(opened);
      expect(notices.join('\n').includes('Wall (S) mass distribution changed from')).toBe(stored !== opened);
    });
  });

  describe('with an own material in the layers', () => {
    registerFakeAssemblyFabric();
    const gypsum: MaterialRow = { ...material('mat.br443.gypsum_std', 0.21), category: 'boards_sheets' };
    const withGypsum = { ...library, materialsById: new Map([...library.materialsById, [gypsum.id, gypsum]]) };
    const lining = { kind: 'solid' as const, materialId: gypsum.id, thickness_m: 0.0125 };
    const wool = { kind: 'solid', materialId: 'wool', thickness_m: 0.1, lambda_W_mK: 0.04, density_kg_m3: 500, specific_heat_J_kg_K: 1000 };
    const I = 'I: Mass concentrated at internal side';
    const D = 'D: Mass equally distributed';
    it.each([
      ['keeps the class that the library one gives', I, I, I],
      ['corrects a class that Vulcan suggested', D, D, I],
      ['keeps one that the assessor chose', D, I, D],
    ])('%s', (_, stored, suggested, opened) => {
      const text = saved([layerWithOwnMaterial(lining, gypsum), wool] as never)
        .replace('""u_value"":0.38,', `""u_value"":0.38,""mass_distribution_class"":""${stored}"",`)
        .replace('""appliedAt""', `""massDistributionClass"":""${suggested}"",""appliedAt""`);
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().setBundledAssemblyLibrary(withGypsum);
      const { notices } = store.getState().loadFromCSV(text);
      expect(wall(store).mass_distribution_class).toBe(opened);
      expect(notices.join('\n').includes('Wall (S) mass distribution changed from')).toBe(stored !== opened);
    });
  });

  it('keeps them in a host without the calculator', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().setBundledAssemblyLibrary(library);
    store.getState().loadFromCSV(saved());
    expect(wall(store)).toMatchObject({ u_value: 0.38, thermal_resistance_construction: 2.43 });
  });
});
