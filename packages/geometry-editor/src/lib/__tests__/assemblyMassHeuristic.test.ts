// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { MaterialRow } from '../assemblyTypes';
import { fhsMassDistributionFromSuggestion, suggestMassDistributionClass } from '../assemblyMassHeuristic';
import { layerWithOwnMaterial, ownMaterials } from '../assemblyUserLibrary';

function m(id: string, category: string, lambda: number): MaterialRow {
  return { id, name: id, shortName: id, category, lambda_W_mK: lambda };
}

const mats = new Map<string, MaterialRow>([
  ['mat.br443.brick_outer', m('mat.br443.brick_outer', 'brick_block', 0.77)],
  ['mat.br443.timber_softwood', m('mat.br443.timber_softwood', 'timber', 0.13)],
  ['mat.iso.eps', m('mat.iso.eps', 'insulation', 0.04)],
  ['mat.iso.brick', m('mat.iso.brick', 'brick_block', 0.8)],
]);

describe('suggestMassDistributionClass', () => {
  it('returns D when there is no insulation layer', () => {
    const layers = [
      { kind: 'solid' as const, materialId: 'mat.br443.brick_outer', thickness_m: 0.1 },
      { kind: 'solid' as const, materialId: 'mat.br443.brick_outer', thickness_m: 0.1 },
    ];
    expect(suggestMassDistributionClass(layers, mats)).toBe('D');
  });

  it('classifies IE when heavy masonry is both sides of insulation (similar thickness)', () => {
    const layers = [
      { kind: 'solid' as const, materialId: 'mat.br443.brick_outer', thickness_m: 0.1 },
      { kind: 'solid' as const, materialId: 'mat.iso.eps', thickness_m: 0.1 },
      { kind: 'solid' as const, materialId: 'mat.iso.brick', thickness_m: 0.1 },
    ];
    expect(suggestMassDistributionClass(layers, mats)).toBe('IE');
  });

  it('classifies I when outer heavy leaf is much thinner (EWI-style asymmetry)', () => {
    const layers = [
      { kind: 'solid' as const, materialId: 'mat.br443.brick_outer', thickness_m: 0.2 },
      { kind: 'solid' as const, materialId: 'mat.iso.eps', thickness_m: 0.1 },
      { kind: 'solid' as const, materialId: 'mat.iso.brick', thickness_m: 0.02 },
    ];
    expect(suggestMassDistributionClass(layers, mats)).toBe('I');
  });

  it('classifies M when insulation layers sit both sides of the heavy core', () => {
    const layers = [
      { kind: 'solid' as const, materialId: 'mat.iso.eps', thickness_m: 0.05 },
      { kind: 'solid' as const, materialId: 'mat.br443.brick_outer', thickness_m: 0.15 },
      { kind: 'solid' as const, materialId: 'mat.iso.eps', thickness_m: 0.05 },
    ];
    expect(suggestMassDistributionClass(layers, mats)).toBe('M');
  });

  it.each([['EPS', 0.04], ['cellular glass', 0.05], ['nail base sheathing', 0.064]])('takes a board of insulation as light, whatever category the library has it in: %s', (_, lambda) => {
    const board = { kind: 'solid' as const, materialId: 'board', thickness_m: 0.05 };
    const layers = [board, { kind: 'solid' as const, materialId: 'mat.iso.brick', thickness_m: 0.15 }, board];
    expect(suggestMassDistributionClass(layers, new Map([...mats, ['board', m('board', 'gravels_beddings', lambda)]]))).toBe('M');
  });

  it.each([
    ['cork on concrete', 'tiles', 0.08, 0.005, [], 'D'],
    ['cork on a slab over EPS', 'tiles', 0.08, 0.005, ['mat.iso.eps'], 'I'],
    ['carpet on a slab over EPS', 'boards_sheets', 0.06, 0.01, ['mat.iso.eps'], 'I'],
  ])('takes a thin floor finish as no insulation: %s', (_, category, lambda, thickness_m, below, expected) => {
    const layers = [{ kind: 'solid' as const, materialId: 'finish', thickness_m }, ...['mat.iso.brick', ...below].map((materialId) => ({ kind: 'solid' as const, materialId, thickness_m: 0.15 }))];
    expect(suggestMassDistributionClass(layers, new Map([...mats, ['finish', m('finish', category, lambda)]]))).toBe(expected);
  });

  it('classifies I when only inner leaf is heavy (external insulation)', () => {
    const layers = [
      { kind: 'solid' as const, materialId: 'mat.br443.brick_outer', thickness_m: 0.1 },
      { kind: 'solid' as const, materialId: 'mat.iso.eps', thickness_m: 0.1 },
      { kind: 'solid' as const, materialId: 'mat.br443.timber_softwood', thickness_m: 0.02 },
    ];
    expect(suggestMassDistributionClass(layers, mats)).toBe('I');
  });

  it('classifies E when only outer leaf is heavy (internal insulation)', () => {
    const layers = [
      { kind: 'solid' as const, materialId: 'mat.br443.timber_softwood', thickness_m: 0.02 },
      { kind: 'solid' as const, materialId: 'mat.iso.eps', thickness_m: 0.1 },
      { kind: 'solid' as const, materialId: 'mat.iso.brick', thickness_m: 0.1 },
    ];
    expect(suggestMassDistributionClass(layers, mats)).toBe('E');
  });

  it('does not treat BR 443 catalogue timber as heavy', () => {
    const layers = [
      { kind: 'solid' as const, materialId: 'mat.br443.timber_softwood', thickness_m: 0.05 },
      { kind: 'solid' as const, materialId: 'mat.iso.eps', thickness_m: 0.1 },
      { kind: 'solid' as const, materialId: 'mat.br443.timber_softwood', thickness_m: 0.05 },
    ];
    expect(suggestMassDistributionClass(layers, mats)).toBe('D');
  });

  it('treats gypsum plasterboard (boards_sheets) as heavy like legacy BR 443 gypsum rows', () => {
    const matsG = new Map(mats);
    matsG.set('mat.br443.gypsum_std', m('mat.br443.gypsum_std', 'boards_sheets', 0.21));
    const layers = [
      { kind: 'solid' as const, materialId: 'mat.br443.gypsum_std', thickness_m: 0.1 },
      { kind: 'solid' as const, materialId: 'mat.iso.eps', thickness_m: 0.1 },
      { kind: 'solid' as const, materialId: 'mat.iso.brick', thickness_m: 0.1 },
    ];
    expect(suggestMassDistributionClass(layers, matsG)).toBe('IE');
  });
});

describe('fhsMassDistributionFromSuggestion', () => {
  it('maps TP-07 letters to FHS enum strings', () => {
    expect(fhsMassDistributionFromSuggestion('D')).toBe('D: Mass equally distributed');
    expect(fhsMassDistributionFromSuggestion('IE')).toBe('IE: Mass divided over internal and external side');
  });
});

describe('a material of the assessor\'s own', () => {
  const base = {
    gypsum: m('mat.br443.gypsum_std', 'boards_sheets', 0.21),
    dabs: m('mat.br443.plaster_dabs', 'plaster', 0.43),
    // The library lists insulation under gravels and beddings, a heavy category.
    wool: m('mat.iso.mineral_fibre_slab', 'gravels_beddings', 0.035),
  };
  /** The class of a thin lining inside 100 mm of insulation, the lining made from `start` and then given each λ in turn. */
  const classOf = (start: MaterialRow, ...lambdas: number[]) => {
    const start0 = layerWithOwnMaterial({ kind: 'solid', materialId: start.id, thickness_m: 0.0125 }, start);
    const lining = lambdas.reduce((layer, lambda_W_mK) =>
      layerWithOwnMaterial(layer, { ...ownMaterials([layer])[0]!, name: 'My board', lambda_W_mK }), start0);
    return suggestMassDistributionClass(
      [lining, { kind: 'solid', materialId: 'mat.iso.eps', thickness_m: 0.1 }],
      new Map([...mats, ...ownMaterials([lining]).map((own) => [own.id, own] as const)]),
    );
  };

  it('is what it started from while its λ is on the same side of the insulation line, also after a slip', () => {
    expect(classOf(base.gypsum)).toBe('I');
    expect(classOf(base.gypsum, 0.19)).toBe('I');
    expect(classOf(base.gypsum, 0.02, 0.19)).toBe('I');
    expect(classOf(base.dabs, 0.4)).toBe('I');
  });

  it.each([['cellular glass', 0.05, 0.045], ['cellular glass', 0.05, 0.052], ['IN61 board', 0.055, 0.049], ['IN61 board', 0.055, 0.06]])(
    'an insulation board of the library stays insulation when its λ changes a little: %s %d to %d', (name, start, lambda_W_mK) => {
      const first = layerWithOwnMaterial({ kind: 'solid', materialId: name, thickness_m: 0.05 }, m(name, 'gravels_beddings', start));
      const board = layerWithOwnMaterial(first, { ...ownMaterials([first])[0]!, lambda_W_mK });
      // Its category also stays, so λ 0.06 is still that of an insulation board.
      expect(suggestMassDistributionClass([board, { kind: 'solid', materialId: 'mat.iso.brick', thickness_m: 0.15 }, board],
        new Map([...mats, ...ownMaterials([board]).map((own) => [own.id, own] as const)]))).toBe('M');
    });

  it('follows its own values when its λ contradicts what it started from', () => {
    expect(classOf(base.gypsum, 0.02)).toBe('D');
    expect(classOf(base.wool, 0.12)).toBe('D');
    const outside = layerWithOwnMaterial({ kind: 'solid', materialId: 'x', thickness_m: 0.05 }, base.gypsum);
    const foam = layerWithOwnMaterial(outside, { ...ownMaterials([outside])[0]!, lambda_W_mK: 0.02 });
    expect(suggestMassDistributionClass([{ kind: 'solid', materialId: 'mat.br443.brick_outer', thickness_m: 0.1 }, foam],
      new Map([...mats, ...ownMaterials([foam]).map((own) => [own.id, own] as const)]))).toBe('I');
  });
});
