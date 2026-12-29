// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { MaterialRow } from '../assemblyTypes';
import { fhsMassDistributionFromSuggestion, suggestMassDistributionClass } from '../assemblyMassHeuristic';
import { ownMaterials } from '../assemblyUserLibrary';
import { layerWithOwnMaterial } from './layerWithOwnMaterial';

const m = (id: string, category: string, lambda: number, density?: number, specificHeat?: number): MaterialRow =>
  ({ id, name: id, shortName: id, category, lambda_W_mK: lambda, density_kg_m3: density, specific_heat_J_kg_K: specificHeat });

const mats = new Map([
  m('brick', 'brick_block', 0.77, 1700, 800),
  m('block', 'brick_block', 0.51, 1400, 1000),
  m('aircrete', 'brick_block', 0.11, 480, 1050),
  m('plaster', 'plaster', 0.5, 1300, 1000),
  m('plasterboard', 'boards_sheets', 0.21, 700, 1000),
  m('ply', 'timber', 0.12, 540, 1200),
  m('softwood', 'timber', 0.13, 513, 1381),
  m('render', 'screeds_renders', 0.8, 1600, 1000),
  m('screed', 'screeds_renders', 0.41, 1200, 840),
  m('concrete', 'concrete', 2.3, 2300, 1000),
  m('tile', 'tiles', 1, 1900, 800),
  m('wool', 'gravels_beddings', 0.035, 30, 1000),
  m('board of unknown mass', 'boards_sheets', 0.2),
].map((row) => [row.id, row] as const));

/** The class of layers, inside to outside, each `[material, mm]`. */
const classOf = (layers: [string, number][], materials = mats) => suggestMassDistributionClass(
  layers.map(([materialId, mm]) => ({ kind: 'solid', materialId, thickness_m: mm / 1000 })), materials);

describe('suggestMassDistributionClass', () => {
  it.each<[string, [string, number][], string]>([
    ['cavity wall, wet plaster', [['plaster', 13], ['block', 100], ['wool', 100], ['brick', 102.5]], 'IE'],
    ['cavity wall, plasterboard', [['plasterboard', 12.5], ['block', 100], ['wool', 100], ['brick', 102.5]], 'IE'],
    ['cavity wall, aircrete', [['plasterboard', 12.5], ['aircrete', 100], ['wool', 100], ['brick', 102.5]], 'IE'],
    ['timber frame, brick outside', [['plasterboard', 12.5], ['wool', 140], ['ply', 9], ['brick', 102.5]], 'E'],
    ['timber frame, cladding', [['plasterboard', 12.5], ['wool', 140], ['ply', 9], ['softwood', 20]], 'D'],
    ['timber frame, two boards inside and render outside', [['plasterboard', 30], ['wool', 140], ['ply', 11], ['render', 20]], 'D'],
    ['timber frame, tiles outside', [['plasterboard', 12.5], ['wool', 140], ['ply', 9], ['tile', 20]], 'D'],
    ['block, insulation outside, thin render', [['plaster', 13], ['block', 100], ['wool', 100], ['render', 10]], 'I'],
    ['solid brick', [['plaster', 13], ['brick', 215]], 'D'],
    ['solid brick, insulation inside', [['plasterboard', 12.5], ['wool', 50], ['brick', 215]], 'E'],
    ['solid brick, insulation on both sides', [['plasterboard', 12.5], ['wool', 50], ['brick', 215], ['wool', 100], ['render', 10]], 'M'],
    ['filled cavity, insulation inside', [['plasterboard', 12.5], ['wool', 50], ['block', 100], ['wool', 50], ['brick', 102.5]], 'E'],
    ['filled cavity, insulation outside', [['plaster', 13], ['block', 100], ['wool', 50], ['brick', 102.5], ['wool', 100], ['render', 10]], 'I'],
    ['ceiling under a loft', [['plasterboard', 12.5], ['wool', 270]], 'D'],
    ['screed on insulation on a slab', [['screed', 65], ['wool', 100], ['concrete', 150]], 'IE'],
    // The layers of one side count together, and timber counts by its own heat capacity.
    ['two thin heavy layers', [['screed', 30], ['tile', 20], ['wool', 100]], 'I'],
    ['solid timber wall, insulation outside', [['softwood', 100], ['wool', 100]], 'I'],
    // Whatever the category that the library has it in.
    ['a layer of 50 kJ/(m²·K)', [['of 50 kJ', 100], ['wool', 100]], 'D'],
    ['a layer of 51 kJ/(m²·K)', [['of 51 kJ', 100], ['wool', 100]], 'I'],
  ])('%s', (_, layers, expected) => {
    const limits = new Map([...mats, ['of 50 kJ', m('of 50 kJ', 'concrete', 0.5, 500, 1000)],
      ['of 51 kJ', { ...m('of 51 kJ', 'timber', 0.5), volumetric_heat_capacity_MJ_m3K: 0.51 }]]);
    expect(classOf(layers, limits)).toBe(expected);
  });

  it('gives no class where the heat capacity of a layer beside insulation is not known', () => {
    expect(classOf([['board of unknown mass', 12.5], ['wool', 100], ['brick', 102.5]])).toBeUndefined();
    expect(classOf([['not in the library', 12.5], ['wool', 100], ['brick', 102.5]])).toBeUndefined();
    // Without insulation the class is D at any heat capacity.
    expect(classOf([['board of unknown mass', 12.5], ['brick', 102.5]])).toBe('D');
  });

  it.each([['cellular glass', 0.05], ['nail base sheathing', 0.064]])('takes a board of insulation of the library as insulation: %s', (_, lambda) => {
    expect(classOf([['board', 50], ['brick', 215], ['board', 50]], new Map([...mats, ['board', m('board', 'gravels_beddings', lambda, 136, 800)]]))).toBe('M');
  });

  it.each([['cork', 0.08, 'tiles'], ['carpet', 0.06, 'boards_sheets']])('takes a thin floor finish as no insulation: %s', (name, lambda, category) => {
    const materials = new Map([...mats, [name, m(name, category, lambda, 300, 1500)]]);
    expect(classOf([[name, 5], ['concrete', 150]], materials)).toBe('D');
    expect(classOf([[name, 5], ['concrete', 150], ['wool', 100]], materials)).toBe('I');
  });
});

describe('fhsMassDistributionFromSuggestion', () => {
  it('maps TP-07 letters to FHS enum strings', () => {
    expect(fhsMassDistributionFromSuggestion('D')).toBe('D: Mass equally distributed');
    expect(fhsMassDistributionFromSuggestion('IE')).toBe('IE: Mass divided over internal and external side');
  });
});

describe('a material of the assessor\'s own', () => {
  /** The class of 100 mm of an own material, made from `start` with `values`, inside 100 mm of wool. */
  const own = (start: string, values: Partial<MaterialRow>) => {
    const layer = layerWithOwnMaterial({ kind: 'solid', materialId: start, thickness_m: 0.1 }, mats.get(start)!);
    const edited = layerWithOwnMaterial(layer, { ...ownMaterials([layer])[0]!, ...values });
    return suggestMassDistributionClass([edited, { kind: 'solid', materialId: 'wool', thickness_m: 0.1 }], new Map([...mats, ...ownMaterials([edited]).map((row) => [row.id, row] as const)]));
  };

  it('is insulation at 0.06 W/(m·K) where it states a type, and not where it states none', () => {
    const fibre = m('fibre', 'none', 0.06, 160, 1000);
    const beside = (row: MaterialRow) => classOf([['brick', 100], ['fibre', 100]], new Map([...mats, ['fibre', row]]));
    expect(beside({ ...fibre, insulation: 'Other' })).toBe('I');
    expect(beside(fibre)).toBe('D');
  });

  it('has the mass of its own values, whatever it started from', () => {
    expect(own('block', {})).toBe('I');
    expect(own('block', { density_kg_m3: 400 })).toBe('D');
    expect(own('ply', { density_kg_m3: 2000 })).toBe('I');
    expect(own('block', { density_kg_m3: undefined })).toBeUndefined();
  });
});
