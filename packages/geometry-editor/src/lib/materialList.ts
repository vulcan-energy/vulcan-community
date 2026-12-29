// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** The one list of materials: for the layers of a wall, floor or roof, and for the pieces of a junction. */

import { parseVulcanAssemblyV1FromExtraJson } from './assemblyAppliedUi';
import type { BundledAssemblyLibrary } from './assemblyLibrary';
import { isInsulation } from './assemblyMassHeuristic';
import type { MaterialRow } from './assemblyTypes';
import { isOwnMaterialId, libraryWithOwnMaterials, ownMaterials } from './assemblyUserLibrary';

/** The key of a thermal bridge's drawing in its `extra_json`. */
export const JUNCTION_DRAWING_KEY = 'thermal_bridge_junction_definition_v1';

/** The own materials that a saved drawing states, without a row that is not one. */
export function drawingMaterials(raw: unknown): MaterialRow[] {
  return !Array.isArray(raw) ? [] : (raw as (MaterialRow | null)[]).filter((m): m is MaterialRow =>
    typeof m?.id === 'string' && isOwnMaterialId(m.id) && typeof m.name === 'string' && m.lambda_W_mK > 0);
}

/**
 * The workspace library with the own materials that the model carries in its build-ups and drawings, so that each reader
 * finds them in any workspace, and with the ids of the materials that the model uses.
 */
export function libraryOfModel(library: BundledAssemblyLibrary | null, elements: Iterable<{ extra_json?: unknown } | undefined>): BundledAssemblyLibrary | null {
  if (!library) return null;
  const inModel = new Set<string>();
  const own: MaterialRow[] = [];
  for (const element of elements) {
    const layers = parseVulcanAssemblyV1FromExtraJson(element?.extra_json)?.assemblySnapshot?.layers ?? [];
    for (const layer of layers) {
      if (layer?.kind !== 'solid') continue;
      for (const id of [layer.materialId, ...(layer.repeatingBridges ?? []).map((b) => b.bridgeMaterialId)]) inModel.add(id);
    }
    const drawing = (element?.extra_json as Record<string, unknown> | undefined)?.[JUNCTION_DRAWING_KEY] as { regions?: unknown; materials?: unknown } | undefined;
    if (Array.isArray(drawing?.regions)) for (const piece of drawing.regions as ({ materialRef?: string } | null)[]) if (piece?.materialRef) inModel.add(piece.materialRef);
    own.push(...drawingMaterials(drawing?.materials), ...ownMaterials(layers));
  }
  return { ...libraryWithOwnMaterials(library, own), inModel };
}

const INSULATION = 'Insulation';
const SOILS = 'Soils';
/**
 * The groups, in the order that they show, each with the names in it and the library categories whose other materials it
 * takes. A material is in the first group that names it.
 */
const GROUPS: readonly { title: string; names?: RegExp; categories?: readonly string[] }[] = [
  { title: INSULATION, names: /sheeps wool|cratherm|wood wool|shredded wood|^insulation/i, categories: ['insulation'] },
  { title: 'Blocks & bricks', names: /brick|\bblock\b|thermalite|siporex/i, categories: ['brick_block'] },
  { title: 'Boards & sheets', names: /^(?!plaster dabs).*board|acoustic|ceiling/i, categories: ['boards_sheets'] },
  { title: 'Timber', categories: ['timber'] },
  { title: 'Plaster, render, mortar & screed', names: /mortar/i, categories: ['plaster', 'screeds_renders'] },
  { title: 'Concrete', categories: ['concrete'] },
  { title: 'Metals', names: /metallic/i, categories: ['metal'] },
  { title: 'Tiles & stone', names: /^(?!acoustic|fibreboard|.*ceiling).*tiles?\b(?! bedding)|slate|paviour|granite|marble|sandstone|^stone –|terrazzo/i, categories: ['tiles'] },
  { title: 'Roofing felt & asphalt', names: /asphalt|bitumen|roofing felt|felt & membrane|built-up roof/i, categories: ['asphalt_roofing'] },
  { title: 'Gravels & beddings', names: /gravel|slag/i, categories: ['gravels_beddings'] },
  { title: 'Plastics, rubber & glass', names: /glass cladding|float cladding|rubber|p\.v\.c|silicon/i },
  { title: 'Carpet & underlay', names: /carpet|(felt|rubber) underlay/i, categories: ['carpet'] },
  { title: SOILS, categories: ['soils_subgrade'] },
];
/** The groups whose names say more than those of the groups before them: "Cork Tiles" are tiles, "Wool Felt Underlay" is underlay. */
const NAMED_FIRST = ['Carpet & underlay', 'Tiles & stone', 'Blocks & bricks'].map((title) => GROUPS.find((g) => g.title === title)!);

function groupOf(m: MaterialRow, library: BundledAssemblyLibrary): string {
  const { name, category = '' } = m;
  const ofCategory = GROUPS.find((g) => g.categories?.includes(category));
  // A library with groups of its own keeps them.
  if (!ofCategory) return library.materialCategories.find((c) => c.id === category)?.label ?? 'Other materials';
  return (NAMED_FIRST.find((g) => g.names!.test(name))
    ?? (isInsulation(m) ? GROUPS[0] : GROUPS.find((g) => g.names?.test(name)))
    ?? ofCategory)!.title;
}

/**
 * What the trade calls a material that the library names another way, by its name: a workspace keeps its own copy of the
 * library. A product finds the generic material that it is made of, and `kind` says in the row what that is: the values
 * are those of the generic material, and never of the product.
 */
const TRADE_NAMES: readonly { name: RegExp; words: string; kind?: string }[] = [
  { name: /polyisocyanurate/i, words: 'Celotex Kingspan Recticel EcoTherm Xtratherm', kind: 'PIR board' },
  { name: /polyurethane/i, words: '', kind: 'PUR foam' },
  { name: /^phenolic foam/i, words: 'Kingspan Kooltherm', kind: 'Phenolic board' },
  { name: /expanded polystyrene/i, words: 'EPS' },
  { name: /^eps\b/i, words: 'expanded polystyrene' },
  { name: /^mineral (wool|fibre)\b/i, words: 'mineral wool rockwool stone wool' },
  { name: /^glass-?(wool|fibre)/i, words: 'mineral wool glass wool fibreglass Isover Knauf' },
  { name: /^fibreboard$/i, words: 'woodfibre', kind: 'Wood fibre board' },
  { name: /^particleboard – medium/i, words: 'OSB3', kind: 'Nearest to OSB' },
  { name: /^hardboard – medium/i, words: '', kind: 'Nearest to MDF' },
  { name: /plaster ?board/i, words: 'plasterboard Gyproc' },
  { name: /^heavyweight concrete block|block \(heavyweight\)/i, words: 'dense block' },
  { name: /aerated concrete block|thermalite|siporex/i, words: 'aircrete Celcon' },
  { name: /\bsteel\b/i, words: 'strap tie bracket angle lintel' },
];

function materialOption(m: MaterialRow, library: BundledAssemblyLibrary) {
  const isOwn = isOwnMaterialId(m.id);
  const trade = isOwn ? [] : TRADE_NAMES.filter(({ name }) => name.test(m.name));
  const insulation = m.insulation === 'Other' ? 'Other insulation' : m.insulation;
  return {
    value: m.id,
    isEditable: isOwn,
    label: m.name,
    aside: `λ ${m.lambda_W_mK}`,
    asideUnit: 'W/m·K',
    figure: m.lambda_W_mK,
    description: [
      ...trade.flatMap(({ kind }) => kind ?? []),
      // The clause that gives λ is the first of the reference.
      ...(isOwn ? ['Yours', insulation] : [m.sourceRef?.split(/ · | \(|;/)[0]]),
    ].filter(Boolean).join(' · '),
    searchText: [...trade.map(({ words }) => words), !isOwn && groupOf(m, library) === INSULATION ? 'insulation' : ''].join(' '),
  };
}

/** What tells rows that would read the same apart: symbol, field, unit. */
const TOLD_APART_BY = [['ρ', 'density_kg_m3', 'kg/m³'], ['c', 'specific_heat_J_kg_K', 'J/kg·K']] as const;

/** Rows that would read the same show the values that they differ in. */
function toldApart(rows: { m: MaterialRow; option: ReturnType<typeof materialOption> }[]) {
  const read = ({ option }: (typeof rows)[number]) => JSON.stringify([option.label, option.aside, option.description]);
  const alike = new Map<string, MaterialRow[]>();
  for (const row of rows) alike.set(read(row), [...(alike.get(read(row)) ?? []), row.m]);
  return rows.map((row) => {
    const others = alike.get(read(row))!;
    return { ...row.option, description: [
      row.option.description,
      ...TOLD_APART_BY.map(([symbol, field, unit]) => row.m[field] !== undefined && others.some((other) => other[field] !== row.m[field]) && `${symbol} ${row.m[field]} ${unit}`),
    ].filter(Boolean).join(' · ') };
  });
}

/**
 * The list: the assessor's own materials, then the library's that the model has, then its others by group. `value`, the
 * material of the layer or the piece, is always in it. `withSoils`: a junction can have soil in it. HEM adds the ground under a
 * floor by itself, so no layer is soil.
 */
export function materialSections(library: BundledAssemblyLibrary, value: string, withSoils: boolean) {
  const groups = new Map<string, MaterialRow[]>([['Yours', []], ['In this model', []], ...GROUPS.map(({ title }): [string, MaterialRow[]] => [title, []])]);
  const isInModel = (m: MaterialRow) => m.id === value || library.inModel?.has(m.id) === true;
  const rank = (m: MaterialRow) => (m.id === value ? 0 : isInModel(m) ? 1 : 2);
  for (const m of [...library.materialsById.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))) {
    const isOwn = isOwnMaterialId(m.id);
    const title = isOwn ? 'Yours' : isInModel(m) ? 'In this model' : groupOf(m, library);
    if (!withSoils && !isOwn && m.id !== value && groupOf(m, library) === SOILS) continue;
    groups.set(title, [...(groups.get(title) ?? []), m]);
  }
  return [...groups].filter(([, rows]) => rows.length > 0).map(([title, rows]) => ({
    title,
    startsOpen: title === 'Yours' || title === 'In this model',
    options: toldApart(rows.sort((a, b) => a.name.localeCompare(b.name)).map((m) => ({ m, option: materialOption(m, library) }))),
  }));
}
