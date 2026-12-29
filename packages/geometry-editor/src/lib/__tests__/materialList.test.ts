// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { BundledAssemblyLibrary } from '../assemblyLibrary';
import type { AssemblyLayer, MaterialRow } from '../assemblyTypes';
import { ownMaterial } from '../assemblyUserLibrary';
import { layerWithOwnMaterial } from './layerWithOwnMaterial';
import { JUNCTION_DRAWING_KEY, libraryOfModel, materialSections } from '../materialList';

const row = (id: string, name: string, category: string | undefined, lambda_W_mK: number): MaterialRow => ({ id, name, shortName: name, category, lambda_W_mK });
const BRICK = row('mat.br443.brick_outer', 'Brick', 'brick_block', 0.77);
const PIR = row('mat.iso.cellular_polyisocyanurate', 'Cellular Polyisocyanurate', 'gravels_beddings', 0.023);
const SOIL = row('mat.iso.soil', 'Soil', 'soils_subgrade', 1.2);
const STONE = row('mat.iso.sandstone', 'Sandstone', 'soils_subgrade', 1.83);
const STARTER = row('starter.board', 'Board', 'starter', 0.2);
const libraryOf = (...rows: MaterialRow[]): BundledAssemblyLibrary => ({
  materialsById: new Map(rows.map((m) => [m.id, m])), cavityResistanceByType: new Map(), cavityRows: [], examples: [], materialCategories: [{ id: 'starter', label: 'Starter materials' }],
});
const LIBRARY = libraryOf(BRICK, PIR, SOIL, STONE, STARTER);
const solid = (materialId: string): AssemblyLayer & { kind: 'solid' } => ({ kind: 'solid', materialId, thickness_m: 0.1 });
const wall = (...layers: AssemblyLayer[]) => ({ extra_json: { vulcan_assembly_v1: { schemaVersion: 1, assemblyId: 'a', appliedAt: '', assemblySnapshot: { layers } } } });
const titled = (library: BundledAssemblyLibrary, value = '', withSoils = false) =>
  Object.fromEntries(materialSections(library, value, withSoils).map((s) => [s.title, s.options.map((o) => o.label)]));

describe('the list of materials', () => {
  it('has all materials of the assessor first, each once, then those of the library in the model, then the groups', () => {
    const ga = { name: 'Celotex GA4000', lambda_W_mK: 0.022, density_kg_m3: 30, specific_heat_J_kg_K: 1400 };
    // One product, entered on two walls.
    const [first, second] = [STARTER, BRICK].map(({ id }) => layerWithOwnMaterial(solid(id), ownMaterial(ga)));
    const spare = ownMaterial({ name: 'Lime plaster', lambda_W_mK: 0.7 });
    const studs = { ...solid(BRICK.id), repeatingBridges: [{ id: 'b', bridgeMaterialId: STARTER.id, definition: { mode: 'framing_fraction' as const, framingFraction: 0.1 } }] };
    const library = libraryOfModel(libraryOf(...LIBRARY.materialsById.values(), spare), [wall(first!), wall(second!, studs), undefined])!;
    const sections = materialSections(library, second!.materialId, false);
    expect(sections.map((s) => s.title)).toEqual(['Yours', 'In this model', 'Insulation', 'Tiles & stone']);
    expect(sections.filter((s) => s.startsOpen).map((s) => s.title)).toEqual(['Yours', 'In this model']);
    expect(titled(library, second!.materialId)).toMatchObject({ Yours: ['Celotex GA4000', 'Lime plaster'], 'In this model': ['Board', 'Brick'] });
    // The row is the material of this layer, so that the layer shows its name.
    expect(sections[0]!.options.map((o) => o.value)).toContain(second!.materialId);
  });

  it('has the materials of a drawing, with the names that only the drawing has', () => {
    const own = ownMaterial({ name: 'Thermal pad', lambda_W_mK: 0.2 });
    const drawing = { regions: [{ materialRef: own.id }, { materialRef: PIR.id }], materials: [own, { id: 'user:mat:bad' }, null] };
    const library = libraryOfModel(LIBRARY, [{ extra_json: { [JUNCTION_DRAWING_KEY]: drawing } }])!;
    expect(titled(library)).toMatchObject({ Yours: ['Thermal pad'], 'In this model': ['Cellular Polyisocyanurate'] });
    expect(library.materialsById.has('user:mat:bad')).toBe(false);
  });

  it('has soil for a junction and not for a layer, unless the layer is soil, and has stone for both', () => {
    expect(titled(LIBRARY)).not.toHaveProperty('Soils');
    expect(titled(LIBRARY, '', true)).toMatchObject({ Soils: ['Soil'], 'Tiles & stone': ['Sandstone'] });
    expect(titled(LIBRARY, SOIL.id)['In this model']).toEqual(['Soil']);
    expect(titled(LIBRARY)['Tiles & stone']).toEqual(['Sandstone']);
  });

  it('keeps the groups of a library that has its own, and says where each λ is from', () => {
    expect(titled(LIBRARY)['Starter materials']).toEqual(['Board']);
    const [pir, other, block] = [['PIR', 0.022], ['Other', 0.03], [undefined, 0.2]].map(([insulation, lambda_W_mK]) => ownMaterial({ name: 'Mine', insulation, lambda_W_mK, density_kg_m3: 30 } as MaterialRow));
    const options = materialSections(libraryOf({ ...BRICK, sourceRef: 'BR 443 §3.3 · ρ,c another standard', density_kg_m3: 1700 }, pir!, other!, block!), '', false).flatMap((s) => s.options);
    expect(options.map(({ aside, description }) => [aside, description])).toEqual([
      ['λ 0.022', 'Yours · PIR'], ['λ 0.03', 'Yours · Other insulation'], ['λ 0.2', 'Yours'], ['λ 0.77', 'BR 443 §3.3']]);
  });

  it('shows the density and the specific heat only of rows that read the same, where they differ', () => {
    const mine = (density_kg_m3: number | undefined, specific_heat_J_kg_K: number) => ownMaterial({ name: 'Mine', lambda_W_mK: 0.2, density_kg_m3, specific_heat_J_kg_K });
    const shown = (...rows: MaterialRow[]) => materialSections(libraryOf(...rows), '', false)[0]!.options.map((o) => o.description).sort();
    expect(shown(mine(30, 1000))).toEqual(['Yours']);
    expect(shown(mine(30, 1000), mine(30, 1400))).toEqual(['Yours · c 1000 J/kg·K', 'Yours · c 1400 J/kg·K']);
    expect(shown(mine(30, 1000), mine(40, 1000), mine(undefined, 1000))).toEqual(['Yours', 'Yours · ρ 30 kg/m³', 'Yours · ρ 40 kg/m³']);
    expect(shown({ ...BRICK, density_kg_m3: 1700 }, { ...BRICK, id: 'mat.brick_two', density_kg_m3: 1500 })).toEqual(['ρ 1500 kg/m³', 'ρ 1700 kg/m³']);
  });
});
