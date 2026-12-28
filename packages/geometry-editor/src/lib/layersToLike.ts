// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ArealHeatCapacityInput } from '../../../geometry-editor-host/src/schemaPort';
import { pitchFacing } from '../geometry/constants';
import type { Element } from '../geometry/types';
import { ASSEMBLY_SET_ASIDE_KEY, WALL_LAYERS_SET_ASIDE_KEY } from './assemblyAppliedUi';
import { assemblyPitchDegForElement } from './assemblyFabric';
import type { BundledAssemblyLibrary } from './assemblyLibrary';
import { isVulcanUiPartyFloorElement } from './assemblyMaterialFabric';
import { getDormerBundleInfo } from './dormerGeometry';
import { followedElement, type FabricPreset } from './fabricPreset';
import { fabricRow, type FabricModel } from './fabricRows';
import { copiedLayersPatch } from './multiSelectAssemblyApply';
import { isRoofLikeOpaqueElement } from './roofElement';
import { ownsConstruction, storeyWallFinder } from './roofWallConstruction';
import { inferThermalMethod, switchClears, thermalEntrySwitchPatch, thermalMethodElementType } from './thermalMethod';
import { isInternalFloorElement } from './zoneDerivation';

type Extra = Record<string, unknown>;
type Words = readonly [one: string, many: string];
const words = (one: string, rest = ''): Words => [`${one}${rest}`, `${one}s${rest}`];

/** The surface an element is, in the words of the line: elements of one surface can take each other's layers. Null for one that takes none. */
function layersSurface(element: Element, all: readonly Element[]): Words | null {
  const facing = pitchFacing(assemblyPitchDegForElement(element));
  const surface = facing === 'vertical' ? 'wall' : facing === 'up' ? 'ceiling' : 'floor';
  switch (element.type) {
    case 'BuildingElementOpaque':
      if (element.is_external_door) return words('door');
      if (!isRoofLikeOpaqueElement(element)) return facing === 'down' ? words('exposed floor') : words('external wall');
      if (element.is_unheated_pitched_roof) return words('roof slope', ' over a cold loft');
      return element.pitch === 0 ? words('flat roof') : words('roof slope');
    case 'BuildingElementGround': return words('ground floor');
    case 'BuildingElementPartyWall': return words(`party ${surface}`);
    case 'BuildingElementAdjacentUnconditionedSpace_Simple': return words(surface, ' to unheated space');
    case 'BuildingElementAdjacentConditionedSpace':
      if (isVulcanUiPartyFloorElement(element)) return words(`party ${surface}`);
      return words(`internal ${isInternalFloorElement(element, all as Element[]) ? 'floor' : surface}`);
    default: return null;
  }
}

/** What the layers would replace that `switchClears` does not name: layers or rows kept aside, and a U-value or resistance that a preset or the Fabric tab gives. */
const ASIDE_KEYS = [ASSEMBLY_SET_ASIDE_KEY, WALL_LAYERS_SET_ASIDE_KEY] as const;
const U_KEYS = ['u_value', 'thermal_resistance_construction', 'u_value_whole_wall', 'thermal_resistance_floor_construction'] as const;
const stated = (extra: Extra | undefined, key: string) => extra?.[key] !== undefined && extra[key] !== null && extra[key] !== '';

export interface LayersToLike {
  /** Each element's update, by its id. */
  patches: Record<string, Partial<Element>>;
  count: number;
  /** The elements in words, for the count: "external walls". */
  noun: string;
  /** They take the U-value of their age band now, which the layers replace. */
  replacesBand: boolean;
}

/**
 * The one rule for which elements the layers of `source` can be given to at once: those of its type and surface, whichever
 * way they face, with no layers, no value of their own that the layers would replace, and no U-value or resistance from their
 * preset or the Fabric tab. One that takes its construction from another element (a dormer's member,
 * a roof's wall over a storey wall, a bay's wall) is left to that element. `preset`: the model's, as the target takes it.
 * `bands`: the model as the Fabric tab's rows are read, on an existing building.
 */
export function layersToLike(source: Element, all: readonly Element[], options: {
  library: BundledAssemblyLibrary | null;
  arealHeatCapacity: ArealHeatCapacityInput;
  bands: FabricModel | null;
  preset: FabricPreset | null;
}): LayersToLike | null {
  const { library, arealHeatCapacity, bands, preset } = options;
  const surface = layersSurface(source, all);
  if (!surface || !library) return null;
  const replacesBand = !!bands && thermalMethodElementType(source.type, true);
  const under = storeyWallFinder(all);
  const patches: Record<string, Partial<Element>> = {};
  for (const element of all) {
    const extra = element.extra_json as Extra | undefined;
    if (element.id === source.id || element.type !== source.type || element.isPlaceholder
      || layersSurface(element, all)![0] !== surface[0]
      // Layers for one kind of ground floor are not another's: a suspended floor's hold its void.
      || (element.type === 'BuildingElementGround' && element.floor_type !== (source as typeof element).floor_type)
      || ASIDE_KEYS.some((key) => stated(extra, key))
      || getDormerBundleInfo(element) || (!ownsConstruction(element) && under(element))) continue;
    const row = bands ? fabricRow(element, all, bands) : undefined;
    const given = { ...followedElement(element, preset).extra_json, ...row?.takes } as Extra;
    // With layers, HEM:EPC does not read a wall's added insulation, and reads its wall type for the air leakage only.
    if (row?.host || row?.ownType || (bands && stated(extra, 'retrofit_insulation')) || U_KEYS.some((key) => stated(given, key))) continue;
    const copied = copiedLayersPatch(source, element, library, arealHeatCapacity);
    if (!copied) continue;
    const switched = thermalEntrySwitchPatch(element, inferThermalMethod(element, replacesBand), 'calculation',
      { constructionBands: replacesBand, constructionType: row?.constructionType });
    const patch = { extra_json: { ...switched.extra_json, ...copied } } as Partial<Element>;
    if (!switchClears(element, patch).length) patches[element.id] = patch;
  }
  const count = Object.keys(patches).length;
  return count ? { patches, count, noun: surface[count === 1 ? 0 : 1], replacesBand } : null;
}

/** The line that offers it: "Layers · Apply to 5 other external walls with no layers". */
export const layersToLikeText = ({ count, noun, replacesBand }: LayersToLike): string =>
  `Layers · Apply to ${count} other ${noun} with no layers${replacesBand ? `, in place of ${count === 1 ? 'its' : 'their'} age band U-value${count === 1 ? '' : 's'}` : ''}`;
