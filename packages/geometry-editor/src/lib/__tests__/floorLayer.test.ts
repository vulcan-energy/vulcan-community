// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { AssemblyLayer, MaterialRow } from '../assemblyTypes';
import { buildUserAssemblyExample, layersFromLibraryAssembly, withLayerMaterialProperties } from '../assemblyUserLibrary';
import { moveLayerToGap } from '../assemblyCalculator';
import { couldCarryFloor, floorLayer, withFloorLayer } from '../floorLayer';

/** A material, its thickness and λ. */
type Row = [material: string, mm: number, lambda: number];
const solid = ([materialId, mm, lambda_W_mK]: Row): AssemblyLayer => ({ kind: 'solid', materialId, thickness_m: mm / 1000, lambda_W_mK });
const air = (mm: number, ventilation: 'unventilated' | 'well_ventilated' = 'unventilated'): AssemblyLayer => ({ kind: 'cavity', ventilation, gap_thickness_m: mm / 1000, surface_emissivity: 'high' });
const board = solid(['plasterboard', 12.5, 0.21]), osb = solid(['osb', 10, 0.13]), render = solid(['render', 15, 0.5]), cladding = solid(['cladding', 20, 0.13]);
const block = solid(['block', 100, 0.18]), brick = solid(['brick', 102.5, 0.77]), brick215 = solid(['brick', 215, 0.77]);
const wool = (mm: number) => solid(['wool', mm, 0.035]), pir = (mm: number) => solid(['pir', mm, 0.022]);
const stone = (mm: number) => solid(['stone', mm, 2.3]), concrete = (mm: number) => solid(['concrete', mm, 2.3]);

const nameOf = (layer: AssemblyLayer) => (layer.kind === 'cavity' ? 'air' : layer.materialId);

describe('the layers that a floor could rest on', () => {
  // From the room out. One name: Vulcan fills it in. More: the assessor chooses.
  it.each<[string, AssemblyLayer[], string]>([
    ['solid brick', [board, brick215], 'brick'],
    ['solid brick, insulated outside', [board, brick215, wool(100), render], 'brick'],
    ['solid brick, 50 mm inside', [board, pir(50), brick215], 'brick'],
    ['solid brick, 50 mm and a gap inside', [board, pir(50), air(25), brick215], 'brick'],
    ['solid brick, 100 mm inside', [board, wool(100), brick215], 'wool brick'],
    ['solid brick, 100 mm and a board inside', [board, wool(100), osb, air(25), brick215], 'wool brick'],
    ['stone', [board, stone(500)], 'stone'],
    ['stone, 80 mm inside', [board, wool(80), stone(500)], 'wool stone'],
    ['empty cavity', [board, block, air(50), brick], 'block'],
    ['filled cavity', [board, block, wool(100), brick], 'block'],
    ['partly filled cavity', [board, block, pir(100), air(50), brick], 'block'],
    ['two leaves of brick', [board, brick, air(50), brick], 'brick'],
    ['two leaves of block', [board, block, wool(100), block, render], 'block'],
    ['cavity, 50 mm inside', [board, pir(50), block, air(50), brick], 'block'],
    ['cavity, 80 mm inside', [board, pir(80), block, air(50), brick], 'pir block'],
    ['cavity with a thick outer leaf', [board, block, wool(100), brick215], 'block brick'],
    ['block inside stone', [board, block, air(50), stone(450)], 'block stone'],
    ['brick-clad frame', [board, wool(140), osb, air(50), brick], 'wool brick'],
    ['brick-clad frame, insulated inside', [board, pir(50), wool(140), osb, air(50), brick], 'pir wool brick'],
    ['brick-clad frame, studs partly filled', [board, wool(60), air(30), osb, air(50), brick], 'wool brick'],
    ['brick-clad frame, empty studs', [board, air(100), osb, air(50), brick], 'air brick'],
    ['brick-clad frame, vented cavity', [board, wool(140), osb, air(50, 'well_ventilated'), brick], 'wool'],
    ['board-clad frame', [board, wool(140), osb, air(50), cladding], 'wool'],
    ['rendered frame, 60 mm outside', [board, wool(140), osb, pir(60), render], 'wool'],
    ['rendered frame, 60 mm outside with no board', [board, wool(140), pir(60), render], 'wool pir'],
    ['the same, with a membrane', [board, wool(140), solid(['membrane', 0.2, 0.2]), pir(60), render], 'wool pir'],
    ['rendered frame, 100 mm outside', [board, wool(140), osb, pir(100), render], 'wool pir'],
    ['half brick, 50 mm inside', [board, pir(50), brick], 'pir brick'],
    ['block with a lining of 100 mm', [board, wool(100), osb, air(25), block], 'wool block'],
    ['block, rendered', [board, solid(['block', 215, 0.15]), render], 'block'],
    ['block in two layers of 50 mm', [board, solid(['block', 50, 0.18]), solid(['block', 50, 0.18]), wool(50)], 'block'],
    ['insulated formwork', [board, pir(65), concrete(150), pir(65), render], 'pir concrete'],
    ['thick insulated formwork', [board, pir(100), concrete(150), pir(100), render], 'pir concrete'],
    ['panel, board-clad', [board, osb, pir(120), osb, air(50), cladding], 'pir'],
    ['panel, brick-clad', [board, osb, pir(120), osb, air(50), brick], 'pir brick'],
    ['panel, 50 mm inside', [board, pir(50), osb, pir(120), osb, render], 'pir'],
    ['steel frame, brick-clad', [board, wool(100), osb, pir(50), air(50), brick], 'wool pir brick'],
    ['steel frame, rendered', [board, wool(100), osb, pir(100), render], 'wool pir'],
    ['solid timber', [solid(['clt', 100, 0.13]), wool(160), render], 'clt'],
    ['concrete sandwich', [board, concrete(150), pir(75), concrete(75)], 'concrete'],
    ['block and brick that touch', [board, block, brick], 'brick'],
    ['only a cavity', [board, air(100), osb, render], 'air'],
    ['nothing of 75 mm', [board, solid(['timber', 50, 0.13])], 'plasterboard timber'],
    ['no thickness', [board, solid(['brick', 0, 0.77])], ''],
    ['no conductivity', [{ kind: 'solid', materialId: 'mystery', thickness_m: 0.1 }, brick215], ''],
  ])('%s', (_name, layers, expected) => {
    expect(couldCarryFloor(layers).map((at) => nameOf(layers[at]!)).join(' ')).toBe(expected);
    expect(floorLayer(layers)?.isOnly ?? null).toBe(expected && expected !== 'air' && !expected.includes(' ') ? true : null);
  });

  it('reads a party wall from the room of each home', () => {
    const layers = [board, block, wool(75), brick, wool(80), board];
    expect(couldCarryFloor(layers)).toEqual([1]);
    expect(couldCarryFloor(layers, 'far')).toEqual([4, 3]);
    const chosen = withFloorLayer(withFloorLayer(layers, 1), 3, 'far');
    expect([floorLayer(chosen), floorLayer(chosen, 'far')]).toEqual([{ at: 1, isOnly: true }, { at: 3, isOnly: false }]);
  });
});

describe('the choice of the assessor', () => {
  const clad = [board, wool(140), osb, air(50), brick];
  const chosen = withFloorLayer(clad, 4);

  it('stays on its layer, and goes with it', () => {
    expect(floorLayer(clad)).toBeNull();
    expect(floorLayer(chosen)).toEqual({ at: 4, isOnly: false });
    expect(floorLayer(withFloorLayer(chosen, 1))).toEqual({ at: 1, isOnly: false });
    // Moved, and with a layer split in two before it.
    expect(floorLayer(moveLayerToGap(chosen, 4, 3))).toEqual({ at: 3, isOnly: false });
    expect(floorLayer([board, wool(90), ...chosen.slice(1)])).toEqual({ at: 5, isOnly: false });
    expect(floorLayer(chosen.slice(0, 4))).toEqual({ at: 1, isOnly: true });
  });

  it('can be a cavity, which Vulcan does not fill in', () => {
    expect(floorLayer(withFloorLayer([board, air(100), osb, render], 1))).toEqual({ at: 1, isOnly: false });
  });

  it.each([['a brick', 4], ['the cavity', 3]])('on %s is kept by the library, which has one row for the layers', (_name, at) => {
    const materials = new Map(clad.flatMap((l) => (l.kind === 'solid' ? [[l.materialId, { id: l.materialId, name: l.materialId, shortName: l.materialId, lambda_W_mK: l.lambda_W_mK! } as MaterialRow] as const] : [])));
    const [plain, saved] = [clad, withFloorLayer(clad, at)].map((layers) => buildUserAssemblyExample(layers, 'BuildingElementOpaque', 'wall', materials, []));
    expect(saved!.id).toBe(plain!.id);
    const picked = withLayerMaterialProperties(layersFromLibraryAssembly(saved!, materials, new Map()), materials);
    expect(floorLayer(picked)).toEqual({ at, isOnly: false });
  });
});
