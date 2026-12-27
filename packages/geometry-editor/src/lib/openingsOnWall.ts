// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { BuildingElementOpaque, Element, Floor } from '../geometry/types';
import { bayOpeningInHost } from './hemieBundles';
import { heightOnWall } from './parentOrientation';
import { onWallLine } from './pvHostDerivation';

/** How far two openings on one wall may share an edge before they overlap (m): coordinates are rounded to 1 cm. */
export const OPENING_OVERLAP_TOL_M = 0.01;

/** A window, door or bay opening in a wall: its stretch along the wall from the wall's first point, and its bottom and top above the wall's foot (m). */
type OpeningOnWall = { id: string; label: string; from: number; to: number; bottom: number; top: number };

/** What is in `wall` already: each window, door and bay opening with a place and a height there. */
export function openingsOnWall(wall: Element, elementsById: Record<string, Element>, floors: Floor[]): OpeningOnWall[] {
  const elements = Object.values(elementsById);
  const model = { elementsById, floors };
  return elements.flatMap((e) => {
    if (e.zoneId !== wall.zoneId || e.parent_element !== wall.name) return [];
    const bay = bayOpeningInHost(e, elements);
    if (bay) return [{ id: e.id, label: `bay '${bay.name}'`, from: bay.from, to: bay.to, bottom: 0, top: bay.height }];
    const door = e.type === 'BuildingElementOpaque' && (e as BuildingElementOpaque).is_external_door;
    if (e.type !== 'BuildingElementTransparent' && !door) return [];
    const along = onWallLine(e, wall)?.points.map((p) => p.along) ?? [];
    const bottom = heightOnWall(e, model);
    const height = (e as { height?: number }).height;
    if (along.length !== 2 || bottom === undefined || !(typeof height === 'number' && height > 0)) return [];
    return [{ id: e.id, label: `${door ? 'door' : 'window'} '${e.name}'`, from: Math.min(...along), to: Math.max(...along), bottom, top: bottom + height }];
  });
}
