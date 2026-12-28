// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Glazing in 3D reads as glass: a conservatory's wall glazing and roof glazing alike.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { buildGeometry3DEditHandleModel } from '../geometry3dEditHandles';
import { buildGeometry3DPrimitives } from '../geometry3dMapper';
import { GLASS_OPACITY, lineMeshFloorDimmingProps } from '../elementCanvasFloor3dMaterial';
import { getHemieBundle } from '../hemieBundles';
import { drawRoofPart, roofParameters } from '../roofPart';

describe('glazing in 3D', () => {
  it('a Victorian conservatory: every glazing face, on its walls and on its hipped roof, is glass', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/conservatory_footprints/victorian.csv'), 'utf8'));
    const all = () => Object.values(store.getState().elementsById);
    const anchor = all().find((e) => getHemieBundle(e)?.kind === 'conservatory' && getHemieBundle(e)?.parameters)!;
    // Its saved lean-to, refitted hipped.
    const saved = all().find((e) => getHemieBundle(e)?.part === getHemieBundle(anchor)!.bundle_id && roofParameters(e))!;
    const roof = drawRoofPart(store.getState(), { ...roofParameters(saved)!, edges: undefined, pitchChoice: 20 }, saved);
    if ('problem' in roof) throw new Error(roof.problem);
    const { elementsById, floors } = store.getState();
    const primitives = buildGeometry3DPrimitives({ elementsById, elementIds: Object.keys(elementsById), floors, currentFloorZ: 0, globalOrientationOffset: 0 });
    const glazing = primitives.filter((p) => p.elementType === 'BuildingElementTransparent');
    const roofGlazing = glazing.filter((p) => /roof .*glazing/.test(elementsById[p.elementId]!.name));
    expect(roofGlazing.length).toBeGreaterThan(0);
    // Each face drawn from its own outline (a profiled wall glazing, a roof glazing on its slope) states the glass opacity.
    const faces = glazing.filter((p) => p.kind === 'planar-face');
    expect(faces.length).toBeGreaterThanOrEqual(roofGlazing.length);
    for (const p of faces) expect(p.kind === 'planar-face' && p.opacity, elementsById[p.elementId]!.name).toBe(GLASS_OPACITY);
    // Each glazing drawn on a line (its walls' glazing, the house windows) is glass too.
    const lines = glazing.filter((p) => p.kind === 'wall-segment' || p.kind === 'polygon-prism');
    expect(lines.filter((p) => /^Conservatory 1 .* glazing$/.test(elementsById[p.elementId]!.name))).toHaveLength(5);
    for (const p of lines) expect(lineMeshFloorDimmingProps(p.elementType === 'BuildingElementTransparent', false, p.isCurrentFloor)).toMatchObject({ opacity: GLASS_OPACITY, depthWrite: false });
    expect(lineMeshFloorDimmingProps(false, false, true)).toMatchObject({ opacity: 1, depthWrite: true });
  });

  it('roof glazing saved with no face of its own lies in its roof, so no handle lifts it; a wall window keeps its handle', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/conservatory_footprints/victorian.csv'), 'utf8'));
    const { elementsById, floors } = store.getState();
    const primitives = buildGeometry3DPrimitives({ elementsById, elementIds: Object.keys(elementsById), floors, currentFloorZ: 0, globalOrientationOffset: 0 });
    const handle = (e: Element) => buildGeometry3DEditHandleModel(e, primitives, elementsById)?.elementElevationHandle;
    const windows = Object.values(elementsById).filter((e) => e.type === 'BuildingElementTransparent');
    const inRoof = windows.filter((e) => /roof .*glazing/.test(e.name) && !e.extra_json?.geometry_face);
    expect(inRoof.length).toBeGreaterThan(0);
    for (const e of inRoof) expect(handle(e), e.name).toBeNull();
    const inWall = windows.filter((e) => !getHemieBundle(e));
    expect(inWall.length).toBeGreaterThan(0);
    for (const e of inWall) expect(handle(e), e.name).not.toBeNull();
  });
});
