// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import fabricValues from '../../../../crates/vulcan-model-transform/src/fabric_values.json';
import { cavityPhysicalThicknessM, floorMarksOf, resolveAssemblyHeatTransferContext } from './assemblyCavityModel';
import type { AssemblyLayer } from './assemblyTypes';

/** The layer that a floor rests on: the one owner of the question, for the layers editor and the thermal bridges. */

/** Up to this conductivity a layer insulates. */
export const INSULATION_MAX_LAMBDA_W_PER_MK = fabricValues.insulation.beddings_max;
/** The least thickness of masonry, or of studs, that can carry a floor. */
export const CARRIES_MIN_MM = 75;
/** Masonry up to this thickness can be a cladding, and a floor goes over the whole of it. */
export const THIN_MASONRY_MAX_MM = 150;

/** A party wall carries a floor on each side. `far` is that of the other home, and reads the layers from there. */
export type FloorSide = 'near' | 'far';
export const FLOOR_MARK = { near: 'carriesFloor', far: 'carriesFarFloor' } as const;

/** If a layer insulates. A cavity does. */
export const insulates = (layer: AssemblyLayer): boolean => layer.kind === 'cavity' || (layer.lambda_W_mK ?? Infinity) <= INSULATION_MAX_LAMBDA_W_PER_MK;

const thicknessMm = (layer: AssemblyLayer) => (layer.kind === 'cavity' ? cavityPhysicalThicknessM(layer) ?? 0 : layer.thickness_m) * 1000;
/** Too thin to draw, and it does not insulate. */
export const isMembrane = (layer: AssemblyLayer): boolean => thicknessMm(layer) < 5 && !insulates(layer);

interface Part { at: number; mm: number; insulates: boolean; isAir: boolean }

/** The layers from the room out, those of one material that touch as one. Null while a thickness or a conductivity is not known. */
function partsOf(layers: readonly AssemblyLayer[], side: FloorSide): Part[] | null {
  const parts: (Part & { material: string; most: number })[] = [];
  for (const [at, layer] of resolveAssemblyHeatTransferContext([...layers], 90).effectiveLayers.entries()) {
    const isAir = layer.kind === 'cavity';
    const mm = thicknessMm(layer);
    if (!(mm > 0) || (!isAir && !((layer.lambda_W_mK ?? 0) > 0))) return null;
    if (isMembrane(layer)) continue;
    const material = isAir ? 'air' : `${layer.materialId} ${layer.lambda_W_mK}`;
    const last = parts[parts.length - 1];
    if (last?.material !== material) parts.push({ at, mm, insulates: insulates(layer), isAir, material, most: mm });
    else Object.assign(last, { mm: last.mm + mm }, mm > last.most ? { at, most: mm } : {});
  }
  return side === 'far' ? parts.reverse() : parts;
}

/**
 * The places of the layers that a floor could rest on. The order from the room out is known, and what it means is not: a
 * brick outside insulation is a cladding, or the wall behind a lining. So each layer that could carry is in the list.
 */
export function couldCarryFloor(layers: readonly AssemblyLayer[], side: FloorSide = 'near'): number[] {
  const parts = partsOf(layers, side) ?? [];
  /** Masonry that touches is one. */
  const masonry: { from: number; to: number; mm: number; thickest: Part }[] = [];
  parts.forEach((part, i) => {
    if (part.insulates || part.mm < CARRIES_MIN_MM) return;
    const last = masonry[masonry.length - 1];
    if (last?.to !== i - 1) masonry.push({ from: i, to: i, mm: part.mm, thickest: part });
    else Object.assign(last, { to: i, mm: last.mm + part.mm, thickest: part.mm > last.thickest.mm ? part : last.thickest });
  });
  const [first, ...further] = masonry;
  const isThick = (part?: Part) => !!part && part.insulates && part.mm >= CARRIES_MIN_MM;
  const canBeCladding = masonry.length === 1 && first!.mm <= THIN_MASONRY_MAX_MM;
  // Between studs, which need not be entered. Thinner insulation can fill a part of them, or be outside them.
  const frames = parts.slice(0, first?.from).filter((part, i) =>
    isThick(part) || (part.insulates && !part.isAir && (canBeCladding || isThick(parts[i - 1]))));
  // A leaf outside another carries only where it is thicker than a cladding.
  const could = [...frames, ...(first ? [first.thickest] : []), ...further.filter(({ mm }) => mm > THIN_MASONRY_MAX_MM).map(({ thickest }) => thickest)];
  return (could.length > 0 ? could : parts).map(({ at }) => at);
}

/** The place of the layer that the floor rests on: the assessor chose it, or it is the only one that could and is not air. Null while it is not known. */
export function floorLayer(layers: readonly AssemblyLayer[], side: FloorSide = 'near'): { at: number; isOnly: boolean } | null {
  const [only, ...others] = couldCarryFloor(layers, side);
  const chosen = resolveAssemblyHeatTransferContext([...layers], 90).effectiveLayers.findIndex((layer) => layer[FLOOR_MARK[side]]);
  // Air carries nothing. That studs stand in it is the assessor's to say.
  const isOnly = only !== undefined && others.length === 0 && layers[only]!.kind !== 'cavity';
  const at = chosen >= 0 ? chosen : isOnly ? only : undefined;
  return at === undefined ? null : { at, isOnly: isOnly && at === only };
}

/** The layers with the assessor's choice, or with none. */
export function withFloorLayer(layers: readonly AssemblyLayer[], at: number | null, side: FloorSide = 'near'): AssemblyLayer[] {
  return layers.map((layer, i) => {
    const { carriesFloor, carriesFarFloor, ...rest } = layer;
    const marks = at === null ? {} : { carriesFloor, carriesFarFloor, [FLOOR_MARK[side]]: i === at || undefined };
    return { ...rest, ...floorMarksOf(marks) } as AssemblyLayer;
  });
}
