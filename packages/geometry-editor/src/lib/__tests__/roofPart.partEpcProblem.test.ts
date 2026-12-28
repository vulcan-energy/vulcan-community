// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { createGeometryStore } from '../../stores/geometryStore';
import { drawHemieBundle, getHemieBundle } from '../hemieBundles';
import { fitRoofPart, partRoofEpcProblem, partRoofParameters, type RoofParameters } from '../roofPart';
import { roofOutline } from './drawnOutline';

it('a bay roof both flat and pitched (a mansard with a flat top) is refused for HEM:EPC where it is drawn', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([{
    name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }],
    width: 6, height: 2.8, area: 16.8, pitch: 90, orientation360: 180, base_height: 0,
  }] as never);
  const host = Object.values(store.getState().elementsById).find((e) => e.name === 'Wall (S)')!;
  const placed = drawHemieBundle(store.getState(), 'bay', host as never, { centre: 3, openingWidth: 2.4, depth: 0.6, frontWidth: 1.2 } as never, undefined, true);
  if ('problem' in placed) throw new Error(placed.problem);
  const all = Object.values(store.getState().elementsById);
  const base = partRoofParameters(all, getHemieBundle(store.getState().elementsById[placed.anchorId])!.bundle_id)!;
  const outline = roofOutline(all, base)!;
  const fitted = (p: RoofParameters) => {
    const fit = fitRoofPart(outline, p);
    if ('problem' in fit) throw new Error(fit.problem);
    return fit;
  };
  const flatTop = { ...base, mansard: true, breakHeight: 0.3, upperPitch: 0 } as RoofParameters;
  expect(partRoofEpcProblem(outline, flatTop, fitted(flatTop))).toBe('HEM:EPC takes a bay roof that is all flat or all pitched. Make the upper pitch more than 0°, or choose Flat.');
  // The fix: an upper pitch above 0°.
  const pitched = { ...flatTop, upperPitch: 20 };
  expect(partRoofEpcProblem(outline, pitched, fitted(pitched))).toBeNull();
  expect(partRoofEpcProblem(outline, base, fitted(base))).toBeNull();
});
