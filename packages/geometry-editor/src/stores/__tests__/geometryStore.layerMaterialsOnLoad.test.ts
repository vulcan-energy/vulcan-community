// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { layerWithOwnMaterial } from '../../lib/__tests__/layerWithOwnMaterial';
import type { BundledAssemblyLibrary } from '../../lib/assemblyLibrary';
import type { AssemblyLayer, MaterialRow } from '../../lib/assemblyTypes';
import { dropAssemblyEnvelopeOnFabricOverride } from '../../lib/assemblyAppliedUi';
import { refitDerivedFabricValues } from '../../lib/assemblyFabric';
import { fillLayerMaterialProperties } from '../../lib/assemblyUserLibrary';
import { computeLayersApply } from '../../lib/multiSelectAssemblyApply';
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
    const own = [{ kind: 'solid', materialId: 'user:mat:1', thickness_m: 0.1, material_name: 'Wood “fibre”, 60 mm', material_insulation: 'Other', lambda_W_mK: 0.041 }];
    store.getState().loadFromCSV(saved(own as never));
    const again = createGeometryStore({ defaultDefaultsPath: null });
    again.getState().setBundledAssemblyLibrary(library);
    again.getState().loadFromCSV(store.getState().generateCSV());
    expect(wallLayers(again)).toEqual(own);
  });

  describe('with a density that the library has corrected', () => {
    registerFakeAssemblyFabric();
    const arealHeatCapacity = { classes: 'surface', numberTypes: 'all' } as const;
    const withBoard = (density_kg_m3: number, lambda = 0.25) => ({ ...library, materialsById: new Map([...library.materialsById, ['board', { ...material('board', lambda), density_kg_m3 }]]) });
    const layers: AssemblyLayer[] = [{ kind: 'solid', materialId: 'board', thickness_m: 0.0125 }, { kind: 'solid', materialId: 'wool', thickness_m: 0.1 }];
    const patch = () => computeLayersApply({ layers, library: withBoard(950), elementMode: 'BuildingElementOpaque', pitchDeg: 90, assemblyId: 'calculator:layered', arealHeatCapacity }).patch!;
    /** The extra_json after the two fixes of an open, with the library as it is now. */
    const opened = (extra_json: Record<string, unknown>, now = withBoard(700)) => {
      const element = { id: 'e', name: 'Wall', type: 'BuildingElementOpaque' as const, pitch: 90, extra_json };
      const fill = fillLayerMaterialProperties([element], now.materialsById);
      const refit = refitDerivedFabricValues([fill.changed.e ?? element], arealHeatCapacity, now.materialsById);
      const after = refit.changed.e ?? fill.changed.e;
      return { extra: (after ?? element).extra_json as Record<string, unknown>, isChanged: !!after, lines: [...fill.lines, ...refit.lines] };
    };

    it('takes it, and the heat capacity follows with one line, once', () => {
      const { extra, lines } = opened(patch());
      expect((patch().areal_heat_capacity as number) - (extra.areal_heat_capacity as number)).toBeCloseTo(0.0125 * (950 - 700) * 1000, 6);
      expect(lines).toEqual([expect.stringMatching(/^Wall areal heat capacity changed from .+ to .+, because its layers give it$/)]);
      expect(opened(extra)).toEqual({ extra, isChanged: false, lines: [] });
    });

    it('keeps the values of an own material, whatever the library has under its id', () => {
      const own = { ...material('user:mat:1', 0.25), density_kg_m3: 950 };
      const withOwn = (density_kg_m3: number) => ({ ...library, materialsById: new Map([...library.materialsById, [own.id, { ...own, density_kg_m3 }]]) });
      const mine = computeLayersApply({ layers: [{ ...layers[0]!, materialId: own.id } as AssemblyLayer, layers[1]!], library: withOwn(950), elementMode: 'BuildingElementOpaque', pitchDeg: 90, assemblyId: 'calculator:layered', arealHeatCapacity }).patch!;
      expect(opened(mine, withOwn(700))).toMatchObject({ isChanged: false, lines: [] });
    });

    it('keeps a heat capacity that the assessor typed, and a layer with another λ', () => {
      const { vulcan_assembly_v1, ...typed } = { ...patch(), areal_heat_capacity: 90000 } as Record<string, unknown>;
      expect(opened({ ...typed, _vulcan_assembly_v1_overridden: vulcan_assembly_v1 }).extra.areal_heat_capacity).toBe(90000);
      expect(opened(patch(), withBoard(700, 0.3))).toMatchObject({ isChanged: false, lines: [] });
    });

    it('corrects the layers under a typed U-value too, and they come back with the class and the heat capacity of now', () => {
      const [I, D] = ['I: Mass concentrated at internal side', 'D: Mass equally distributed'];
      const { vulcan_assembly_v1, ...values } = patch() as Record<string, unknown>;
      const aside = (extra: Record<string, unknown>) => ({ ...values, u_value: 0.2, mass_distribution_class: I, _vulcan_assembly_v1_overridden: { ...vulcan_assembly_v1 as object, massDistributionClass: I }, ...extra });
      const { extra, lines } = opened(aside({}));
      expect(extra).toMatchObject({ u_value: 0.2, mass_distribution_class: D });
      expect(lines).toEqual([expect.stringMatching(/^Wall areal heat capacity changed/), expect.stringMatching(/^Wall mass distribution changed/)]);
      expect(opened(extra)).toEqual({ extra, isChanged: false, lines: [] });
      const cleared = (from: Record<string, unknown>) => dropAssemblyEnvelopeOnFabricOverride('BuildingElementOpaque', from, { ...from, u_value: undefined }, arealHeatCapacity);
      const { areal_heat_capacity } = extra;
      expect(cleared(extra)).toMatchObject({ mass_distribution_class: D, areal_heat_capacity, vulcan_assembly_v1: { massDistributionClass: D } });
      // What the assessor typed stays, with no line, until the layers come back.
      const typed = opened(aside({ areal_heat_capacity: 90000, mass_distribution_class: 'M: Mass concentrated inside' }));
      expect(typed).toMatchObject({ extra: { areal_heat_capacity: 90000, mass_distribution_class: 'M: Mass concentrated inside' }, lines: [] });
      expect(cleared(typed.extra)).toMatchObject({ mass_distribution_class: D, areal_heat_capacity });
    });

    it('corrects the studs of a layer', () => {
      const studs = [{ ...layers[1]!, repeatingBridges: [{ id: 'b', bridgeMaterialId: 'board', definition: { mode: 'framing_fraction', framingFraction: 0.15 } }] }] as AssemblyLayer[];
      const was = computeLayersApply({ layers: studs, library: withBoard(950), elementMode: 'BuildingElementOpaque', pitchDeg: 90, assemblyId: 'calculator:layered', arealHeatCapacity }).patch!;
      const { extra } = opened(was);
      expect(JSON.stringify(was)).toContain('"density_kg_m3":950');
      expect(JSON.stringify(extra)).not.toContain('"density_kg_m3":950');
      expect(JSON.stringify(extra)).toContain('"density_kg_m3":700');
      expect(opened(extra).isChanged).toBe(false);
    });

    it.each([['before the model', true], ['after it', false]])('takes it with no build-up line when the library loads %s', (_, isFirst) => {
      const store = createGeometryStore({ defaultDefaultsPath: null });
      if (isFirst) store.getState().setBundledAssemblyLibrary(withBoard(700));
      const { notices } = store.getState().loadFromCSV(saved([{ ...layers[0], lambda_W_mK: 0.25, density_kg_m3: 950, specific_heat_J_kg_K: 1000 }] as never));
      if (!isFirst) store.getState().setBundledAssemblyLibrary(withBoard(700));
      expect(wallLayers(store)[0]).toMatchObject({ density_kg_m3: 700 });
      expect([...notices, store.getState().lateLoadNotice].join()).not.toContain('Wall (S) build-up');
    });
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
      const layers = ['wool', 'brick', 'wool'].map((materialId) => ({ kind: 'solid', materialId, thickness_m: 0.1, lambda_W_mK: materialId === 'brick' ? 0.77 : 0.04, density_kg_m3: materialId === 'brick' ? 1700 : 30, specific_heat_J_kg_K: 1000 }));
      const text = saved(layers as never)
        .replace('""u_value"":0.38,', `""u_value"":0.38,""mass_distribution_class"":""${stored}"",`)
        .replace('""appliedAt""', `""massDistributionClass"":""${suggested}"",""appliedAt""`);
      const withBrick = { ...library, materialsById: new Map([...library.materialsById, ['brick', { ...material('brick', 0.77), density_kg_m3: 1700 }], ['wool', { ...material('wool', 0.04), density_kg_m3: 30 }]]) };
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().setBundledAssemblyLibrary(withBrick);
      const { notices } = store.getState().loadFromCSV(text);
      expect(wall(store).mass_distribution_class).toBe(opened);
      expect(notices.join('\n').includes('Wall (S) mass distribution changed from')).toBe(stored !== opened);
    });
  });

  describe('with an own material in the layers', () => {
    registerFakeAssemblyFabric();
    const block: MaterialRow = { ...material('block', 0.51), density_kg_m3: 1400 };
    const withBlock = { ...library, materialsById: new Map([...library.materialsById, [block.id, block]]) };
    const leaf = { kind: 'solid' as const, materialId: block.id, thickness_m: 0.1 };
    const wool = { kind: 'solid', materialId: 'wool', thickness_m: 0.1, lambda_W_mK: 0.04, density_kg_m3: 500, specific_heat_J_kg_K: 1000 };
    const I = 'I: Mass concentrated at internal side';
    const D = 'D: Mass equally distributed';
    it.each([
      ['keeps the class that its values give', I, I, I],
      ['corrects a class that Vulcan suggested', D, D, I],
      ['keeps one that the assessor chose', D, I, D],
    ])('%s', (_, stored, suggested, opened) => {
      const text = saved([layerWithOwnMaterial(leaf, block), wool] as never)
        .replace('""u_value"":0.38,', `""u_value"":0.38,""mass_distribution_class"":""${stored}"",`)
        .replace('""appliedAt""', `""massDistributionClass"":""${suggested}"",""appliedAt""`);
      const store = createGeometryStore({ defaultDefaultsPath: null });
      store.getState().setBundledAssemblyLibrary(withBlock);
      const { notices } = store.getState().loadFromCSV(text);
      expect(wall(store).mass_distribution_class).toBe(opened);
      expect(notices.join('\n').includes('Wall (S) mass distribution changed from')).toBe(stored !== opened);
    });
  });

  describe('with the class that an earlier rule gave its layers', () => {
    registerFakeAssemblyFabric();
    const block: MaterialRow = { ...material('block', 0.51), density_kg_m3: 1400 };
    const ofLibrary: AssemblyLayer = { kind: 'solid', materialId: block.id, thickness_m: 0.1 };
    const wool: AssemblyLayer = { kind: 'solid', materialId: 'wool', thickness_m: 0.1 };
    const [D, I, E] = ['D: Mass equally distributed', 'I: Mass concentrated at internal side', 'E: Mass concentrated at external side'];
    const now = new Map([...library.materialsById, [block.id, block]]);
    const refit = (element: Parameters<typeof refitDerivedFabricValues>[0][number]) => refitDerivedFabricValues([element], { classes: 'surface', numberTypes: 'all' }, now);
    /** An element with these layers, its class and the one that its build-up says the layers gave. */
    const savedAs = (type: typeof types[number], layers: AssemblyLayer[], mass_distribution_class: string, massDistributionClass = D) => {
      const patch = computeLayersApply({ layers, library: { ...library, materialsById: now }, elementMode: type, pitchDeg: 90, assemblyId: 'calculator:layered', groundFloorType: 'Slab_no_edge_insulation' }).patch!;
      return { id: 'e', name: 'Element', type, pitch: 90, floor_type: 'Slab_no_edge_insulation', extra_json: { ...patch, mass_distribution_class, vulcan_assembly_v1: { ...patch.vulcan_assembly_v1 as object, massDistributionClass } } };
    };
    const types = ['BuildingElementOpaque', 'BuildingElementGround', 'BuildingElementPartyWall', 'BuildingElementAdjacentConditionedSpace', 'BuildingElementAdjacentUnconditionedSpace_Simple'] as const;

    it.each(types.flatMap((type) => [[type, 'a library block', ofLibrary], [type, 'an own one', layerWithOwnMaterial(ofLibrary, block)]] as const))('%s with %s takes the class of its layers, once', (type, _, layer) => {
      const { changed, lines } = refit(savedAs(type, [layer, wool], D));
      expect(changed.e!.extra_json).toMatchObject({ mass_distribution_class: I, vulcan_assembly_v1: { massDistributionClass: I } });
      expect(lines).toEqual([expect.stringMatching(/^Element mass distribution changed from .+ to .+, because its layers give it$/)]);
      expect(refit(changed.e!)).toEqual({ changed: {}, lines: [] });
      // One that the assessor chose stays, and layers whose class is right get no line.
      expect(refit(savedAs(type, [layer, wool], E)).lines).toEqual([]);
      expect(refit(savedAs(type, [wool], D)).lines).toEqual([]);
    });

    it('keeps it as the class of the element where a layer has no heat capacity, once', () => {
      const unknown = layerWithOwnMaterial(ofLibrary, { ...block, density_kg_m3: undefined });
      const { changed, lines } = refit(savedAs('BuildingElementOpaque', [unknown, wool], I, I));
      expect(changed.e!.extra_json).toMatchObject({ mass_distribution_class: I, vulcan_assembly_v1: { massDistributionClass: undefined } });
      expect(lines).toEqual([]);
      expect(refit(changed.e!)).toEqual({ changed: {}, lines: [] });
    });
  });

  it('keeps them in a host without the calculator', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().setBundledAssemblyLibrary(library);
    store.getState().loadFromCSV(saved());
    expect(wall(store)).toMatchObject({ u_value: 0.38, thermal_resistance_construction: 2.43 });
  });
});
