// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Dormers and roof windows on the roofs fidelity models: an 11.08 × 7.12 m bungalow, walls 2.4 m,
// with a roof part drawn by drawRoofPart. A room in the roof (knee walls 0.9 m, max ceiling height
// 2.4 m, flat ceiling 2.0 m wide) slopes at tan θ = 1.5 / 2.56; its south slope runs from the eaves
// at y = −4.66 to the ceiling's edge at −2.10, and the slope over the ceiling on to the ridge at −1.10.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { buildDormerBundleDraft, isValidDormerHost, resolveDormerGeometry, dormerHostContinuation, getDormerDrawPreviewCutoutPolygon } from '../dormerGeometry';
import { getElementEffectiveArea } from '../elementArea';

const load = (name: string) => {
  const store = createGeometryStore();
  // The room in the roof with no dormer: the audit's, with its dormer taken off.
  const file = name === 'rir_gable' ? 'rir_dormer' : name;
  store.getState().loadFromCSV(readFileSync(join(import.meta.dirname, '../../geometry/__fixtures__/roofs', `bungalow_${file}.csv`), 'utf8'));
  if (name === 'rir_gable') {
    for (const e of Object.values(store.getState().elementsById)) if (e.extra_json?.dormer_bundle) store.getState().removeElement(e.id);
  }
  const elements = () => Object.values(store.getState().elementsById) as Element[];
  const named = (name: string) => elements().find((e) => e.name === name)!;
  return { store, elements, named };
};

const TAN = 1.5 / 2.56;
const COS = 2.56 / Math.hypot(2.56, 1.5);
const TAN15 = Math.tan((15 * Math.PI) / 180);

describe('a loft roof is not the dwelling’s envelope', () => {
  it('the dormer tool refuses a loft slope', () => {
    const { named } = load('loft_dormer');
    const loft = named('Roof 1 Wall (S) slope') as BuildingElementOpaque;
    expect(loft.is_unheated_pitched_roof).toBe(true);
    expect(isValidDormerHost(loft, 0)).toBe(false);
    expect(buildDormerBundleDraft({ host: loft, dormerType: 'mono-pitch', windowCenterPlanPoint: { x: 0, y: -4.2 }, globalOrientationOffset: 0 })).toBeNull();
  });
});

describe('a dormer on a vaulted ceiling', () => {
  it('nets its slope once, as before', () => {
    const { store, named } = load('vault_dormer');
    const state = store.getState();
    // 45.55 m² of 30° slope less the 2.0 × 2.4 m cut-out on the slope, 4.80 / cos 30° = 5.54.
    const host = named('Roof 1 Wall (S) slope');
    expect(getElementEffectiveArea(host, state.elementsById, state.floors, 0)).toBeCloseTo(11.08 * 3.56 / Math.cos(Math.PI / 6) - 4.8 / Math.cos(Math.PI / 6), 1); // 40.01
    // A vaulted slope runs on into nothing: the dormer is drawn as before.
    expect(dormerHostContinuation(host as BuildingElementOpaque, Object.values(state.elementsById))).toBeUndefined();
  });
});

describe('a dormer on a room in the roof runs up past the flat ceiling’s edge', () => {
  // Front at y = −4.2, 0.46 m in from the eaves; the ridge 3.1 m further in.
  const at = { x: 0, y: -4.2 };
  const place = (dormerType: 'mono-pitch' | 'gable-front') => {
    const { store, elements, named } = load('rir_gable');
    const host = named('Roof 1 Wall (S) slope') as BuildingElementOpaque;
    const draft = buildDormerBundleDraft({
      host, dormerType, windowCenterPlanPoint: at, existingNames: elements().map((e) => e.name), floors: store.getState().floors,
      globalOrientationOffset: 0, elements: elements(),
    });
    return { store, elements, named, host, draft };
  };

  it('the slope runs on as the slope over the ceiling', () => {
    const { named, elements } = load('rir_gable');
    expect(dormerHostContinuation(named('Roof 1 Wall (S) slope') as BuildingElementOpaque, elements())?.name).toBe('Roof 1 Wall (S) slope over ceiling');
  });

  it('a mono-pitch dormer at the defaults keeps the front wall the ridge allows, not 0.67 m', () => {
    const { draft } = place('mono-pitch');
    const front = draft!.members.find((m) => m.role === 'front-wall-anchor')!;
    // 1.2 m wanted needs 1.2 / (tan θ − tan 15°) = 3.77 m: the ridge stops it at 3.1 m.
    expect((front.updates as { height: number }).height).toBeCloseTo(3.1 * (TAN - TAN15), 2); // 0.99
  });

  it('a renamed eaves wall keeps the slope over the ceiling: the dormer still runs up into it', () => {
    const { store, named } = place('mono-pitch');
    store.getState().updateElement(named('Wall (S)').id, { name: 'South wall' } as never);
    const elements = Object.values(store.getState().elementsById) as Element[];
    const host = named('Roof 1 Wall (S) slope') as BuildingElementOpaque;
    expect(dormerHostContinuation(host, elements)?.name).toBe('Roof 1 Wall (S) slope over ceiling');
    const draft = buildDormerBundleDraft({
      host, dormerType: 'mono-pitch', windowCenterPlanPoint: at, existingNames: elements.map((e) => e.name), floors: store.getState().floors,
      globalOrientationOffset: 0, elements,
    });
    const front = draft!.members.find((m) => m.role === 'front-wall-anchor')!;
    expect((front.updates as { height: number }).height).toBeCloseTo(3.1 * (TAN - TAN15), 2); // 0.99, not 0.67
  });

  it('the draw preview shows the cut-out the dormer is placed with', () => {
    const { host, elements, draft } = place('mono-pitch');
    const preview = getDormerDrawPreviewCutoutPolygon(host, at, [], 0, elements());
    const placed = (draft!.members.find((m) => m.role === 'front-wall-anchor')!.updates.extra_json as { dormer_bundle: { cutout_polygon: unknown } }).dormer_bundle.cutout_polygon;
    expect(preview).toEqual(placed);
  });

  it('a gable-front dormer resolves: its ridge meets the roof over the ceiling', () => {
    const { host, elements } = place('gable-front');
    const resolved = resolveDormerGeometry({ host, dormerType: 'gable-front', windowCenterPlanPoint: at, globalOrientationOffset: 0, continuation: dormerHostContinuation(host, elements()) });
    expect(resolved).not.toBeNull();
    // The ridge stops it short of a 1.2 m front under a 35° gable: the gable keeps its pitch, and the front is lower.
    expect(resolved!.gableRoofPitch).toBeCloseTo(35, 1);
    expect(resolved!.frontWallHeight).toBeCloseTo(1.116, 3);
    // Cut short at the ceiling's edge, it has a lower front: the slope over the ceiling gives it room.
    const short = resolveDormerGeometry({ host, dormerType: 'gable-front', windowCenterPlanPoint: at, globalOrientationOffset: 0 });
    expect(short?.frontWallHeight ?? 0).toBeLessThan(resolved!.frontWallHeight - 0.1);
  });

  it('the room slope loses its own part, sloped; the slope over the ceiling keeps its loft ceiling (our assumption)', () => {
    const { store, draft, named } = place('mono-pitch');
    const host = named('Roof 1 Wall (S) slope');
    store.getState().addElements(draft!.members.map((m) => ({ ...m.updates, name: m.name, type: m.type, parent_element: m.parent, zoneId: host.zoneId })) as never);
    const state = store.getState();
    const net = (name: string) => getElementEffectiveArea(named(name), state.elementsById, state.floors, 0);
    // 2.0 m wide: 2.1 m of it on the room slope (4.2 m² in plan), 1.0 m over the ceiling.
    expect(net('Roof 1 Wall (S) slope')).toBeCloseTo(11.08 * 2.56 / COS - (2 * 2.1) / COS, 1); // 28.01
    // The 2.0 m² of loft ceiling under the dormer stands in for its undrawn faces against the
    // loft void: two side triangles of 0.29 m² and the back, about 1.8 m² in all.
    expect(net('Roof 1 Wall (S) slope over ceiling')).toBeCloseTo(11.08, 2);
  });

  it('a slope over the ceiling at another pitch is a drawing error, not a silent stop at the ceiling', () => {
    const { named, elements } = load('rir_gable');
    const host = named('Roof 1 Wall (S) slope') as BuildingElementOpaque;
    const over = { ...named('Roof 1 Wall (S) slope over ceiling'), pitch: 35 } as Element;
    const others = elements().map((e) => (e.id === over.id ? over : e));
    expect(() => dormerHostContinuation(host, others)).toThrow("'Roof 1 Wall (S) slope over ceiling' does not continue 'Roof 1 Wall (S) slope' at its pitch (35° against 30.37°). Set its pitch to 30.37°, or redraw the roof part.");
    const pitchless = elements().map((e) => (e.id === over.id ? { ...over, pitch: undefined } as unknown as Element : e));
    expect(() => dormerHostContinuation(host, pitchless)).toThrow("'Roof 1 Wall (S) slope over ceiling' has no pitch, so a dormer cannot run up into it from 'Roof 1 Wall (S) slope'. Redraw the roof part.");
    // Within 0.05° (rounding) it continues.
    const close = elements().map((e) => (e.id === over.id ? { ...over, pitch: 30.4 } as Element : e));
    expect(dormerHostContinuation(host, close)?.name).toBe('Roof 1 Wall (S) slope over ceiling');
  });
});
