// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from './types';
import { readCoordsCell } from './io/geometryCsvLayouts';

/** A coords string (quoted as formatCoords writes it, or not) read as the converter reads a coords cell; a point that is not three numbers throws. */
export const parseCoords = (coords = ''): Array<{ x: number; y: number; z: number }> => {
  const { points, unreadable } = readCoordsCell(coords.replace(/"/g, ''));
  if (unreadable !== undefined) throw new Error(`The point '${unreadable}' in the coordinates is not three numbers x,y,z.`);
  return points;
};

export const formatCoords = (coordinates: Array<{ x: number; y: number; z: number }>): string => {
  const points = coordinates.map(coord =>
    `${coord.x.toFixed(3)},${coord.y.toFixed(3)},${coord.z.toFixed(3)}`
  );
  return `"${points.join('|')}"`;
};

export const updateElementCoordinates = (
  element: Element,
  coordinates: Array<{ x: number; y: number; z: number }>
): Partial<Element> => {
  return {
    ...element,
    coordinates,
    _v: (element._v ?? 0) + 1
  };
};
