// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Dormers and roof windows on the roofs fidelity models: an 11.08 × 7.12 m bungalow, walls 2.4 m,
// with a roof part drawn by drawRoofPart. A room in the roof (knee walls 0.9 m, max ceiling height
// 2.4 m, flat ceiling 2.0 m wide) slopes at tan θ = 1.5 / 2.56; its south slope runs from the eaves
// at y = −4.66 to the ceiling's edge at −2.10, and the slope over the ceiling on to the ridge at −1.10.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { BuildingElementOpaque, Element } from '../../geometry/types';
import { createGeometryStore } from '../../stores/geometryStore';
import { buildDormerBundleDraft, isValidDormerHost, resolveDormerGeometry, dormerHostContinuation, getDormerDrawPreviewCutoutPolygon } from '../dormerGeometry';
import { getElementEffectiveArea } from '../elementArea';
import { drawRoofPart, roofParameters, redrawFittedRoofsOnOpen } from '../roofPart';
import { registerFakeFabricPresets } from './fakeFabricPresets';
import { isPointInPolygon2D } from '../pointInPolygon';
import { getHemieBundle } from '../hemieBundles';
import { currentUndoToast, dismissUndoToast } from '../undoToast';

registerFakeFabricPresets();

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

describe('what stands on a roof when the roof is drawn again', () => {
  const anchorOf = (elements: () => Element[]) => elements().find((e) => roofParameters(e))!;
  const isDormer = (e: Element) => !!e.extra_json?.dormer_bundle;

  it('a dormer is drawn again on the slope under it: as one placed there new', () => {
    const { store, elements, named } = load('rir_dormer');
    const anchor = anchorOf(elements);
    const was = elements().filter(isDormer).map((e) => e.name).sort();
    const foot = (elements().find((e) => (e.extra_json?.dormer_bundle as { role?: string })?.role === 'front-wall-anchor') as BuildingElementOpaque).base_height!;
    const done = drawRoofPart(store.getState(), { ...roofParameters(anchor)!, maxCeilingHeight: 2.7 }, anchor);
    if ('problem' in done) throw new Error(done.problem);
    expect(done.unplaced).toBeUndefined();
    const front = elements().find((e) => (e.extra_json?.dormer_bundle as { role?: string })?.role === 'front-wall-anchor')!;
    const host = named('Roof 1 Wall (S) slope') as BuildingElementOpaque;
    expect(front.parent_element).toBe(host.name);
    expect(Math.abs((front as BuildingElementOpaque).base_height! - foot)).toBeGreaterThan(0.01);
    const bundle = front.extra_json!.dormer_bundle as { parameters: { windowCenterPlanPoint: { x: number; y: number } } & Record<string, unknown> };
    const fresh = buildDormerBundleDraft({ host, dormerType: 'mono-pitch', windowCenterPlanPoint: bundle.parameters.windowCenterPlanPoint,
      placementDefaults: { ...bundle.parameters, sideWindows: { left: false, right: false } }, floors: store.getState().floors, globalOrientationOffset: 0, elements: elements() })!;
    expect((front as BuildingElementOpaque).base_height).toBeCloseTo((fresh.frontWall as { base_height: number }).base_height, 2);
    expect(elements().filter(isDormer).map((e) => e.name).sort()).toEqual(was);
  });

  it('a dormer a roof leaves no heated slope under, and a fan and a thermal bridge whose plane goes, are named', () => {
    const { store, elements, named } = load('rir_dormer');
    const host = named('Roof 1 Wall (S) slope');
    // Over the new west slope (a fan), and 3 cm outside its eaves (a bridge runs along an edge).
    const xs = elements().filter((e) => getHemieBundle(e)?.kind === 'roof').flatMap((e) => e.coordinates.map((q) => q.x));
    const west = Math.min(...xs);
    const [fanAt, edgeAt] = [{ x: west + 0.5, y: 0, z: 1 }, { x: west - 0.03, y: 0, z: 1 }];
    const extra = [
      { id: 'Fan 2', name: 'Fan 2', type: 'MechanicalVentilation', vent_type: 'Intermittent MEV', parent_element: host.name, coordinates: [fanAt] },
      { id: 'TB 2', name: 'TB 2', type: 'ThermalBridgeLinear', zoneId: host.zoneId, parent_element: host.name, length: 1, linear_thermal_transmittance: 0.1, coordinates: [{ ...edgeAt, y: -0.5 }, { ...edgeAt, y: 0.5 }] },
      { id: 'Fan 1', name: 'Fan 1', type: 'MechanicalVentilation', vent_type: 'Intermittent MEV', parent_element: host.name, coordinates: [{ x: 50, y: 50, z: 1 }] },
      { id: 'TB 1', name: 'TB 1', type: 'ThermalBridgeLinear', zoneId: host.zoneId, parent_element: host.name, length: 1, linear_thermal_transmittance: 0.1, coordinates: [{ x: 50, y: 50, z: 1 }, { x: 51, y: 50, z: 1 }] },
    ] as unknown as Element[];
    store.setState((state) => ({ elementsById: { ...state.elementsById, ...Object.fromEntries(extra.map((e) => [e.id, e])) }, elementIds: [...state.elementIds, ...extra.map((e) => e.id)] }));
    dismissUndoToast();
    const anchor = anchorOf(elements);
    // The ridge turned: the south slope goes, and no slope of the loft can hold a dormer.
    const p = roofParameters(anchor)!;
    const types = Object.fromEntries(['Wall (N)', 'Wall (S)'].map((w) => [w, 'gable' as const]));
    const done = drawRoofPart(store.getState(), { ...p, use: 'loft', edges: { ...Object.fromEntries(Object.keys(p.edges ?? {}).map((w) => [w, 'eaves' as const])), ...types } }, anchor);
    if ('problem' in done) throw new Error(done.problem);
    // The dormer has its own line, with its fix: no slope that holds a dormer is under it now.
    expect(currentUndoToast()?.message).toBe("Vulcan could not place Fan 1, TB 1 on the new roof. Place them again. 'Roof 1 Wall (S) slope Dormer 1' is on no roof slope. Move the dormer onto a roof slope, then open the dormer and choose the slope in On, or delete the dormer. The run stops until the dormer fits on a roof slope. Roof 1: the loft keeps the U-value 0.19 W/m²·K that you set for the heated slopes. Enter the U-value of the loft. Roof 1: the new slopes take the fabric of the other slopes.");
    expect([named('Fan 1'), named('TB 1')].map((e) => e.parent_element)).toEqual([null, null]);
    // The other two are on the new slope under them.
    const slope = elements().find((e) => getHemieBundle(e)?.kind === 'roof' && e.coordinates.length >= 3 && isPointInPolygon2D(fanAt, e.coordinates))!;
    expect(slope.name).not.toBe(host.name);
    expect([named('Fan 2'), named('TB 2')].map((e) => e.parent_element)).toEqual([slope.name, slope.name]);
  });

  it('a saved roof an older version fitted, drawn again on open, keeps its dormer on it', () => {
    const { store, elements, named } = load('rir_dormer');
    const front = () => elements().find((e) => (e.extra_json?.dormer_bundle as { role?: string })?.role === 'front-wall-anchor')!;
    const right = [front().parent_element, (front() as BuildingElementOpaque).base_height, (front() as BuildingElementOpaque).height];
    // The older slope stood 0.2 m higher, and its dormer with it.
    const host = named('Roof 1 Wall (S) slope') as BuildingElementOpaque;
    const up = [host, ...elements().filter((e) => isDormer(e) && typeof (e as BuildingElementOpaque).base_height === 'number') as BuildingElementOpaque[]];
    store.getState().writeAs('derived', () => store.setState((state) => ({ elementsById: { ...state.elementsById,
      ...Object.fromEntries(up.map((e) => [e.id, { ...e, base_height: e.base_height! + 0.2, ...(e === host ? { coordinates: e.coordinates.map((q) => ({ ...q, y: q.y * 1.02 })) } : {}) } as Element])) } })));
    const opened = createGeometryStore();
    const { notices, warnings } = opened.getState().loadFromCSV(store.getState().generateCSV());
    expect(notices.join('\n')).toContain('drew Roof 1 again');
    expect(warnings.join('\n')).not.toContain('Dormer');
    const now = Object.values(opened.getState().elementsById).find((e) => e.name === front().name) as BuildingElementOpaque;
    expect(now.parent_element).toBe(right[0]);
    expect(now.base_height).toBeCloseTo(right[1] as number, 1);
    expect(now.height).toBeCloseTo(right[2] as number, 1);
  });

  // A dormer with a window in each side wall, on the room's south slope with no depth to spare.
  const withSideWindows = () => {
    const { store, elements, named } = load('rir_gable');
    const host = named('Roof 1 Wall (S) slope') as BuildingElementOpaque;
    const draft = buildDormerBundleDraft({
      host, dormerType: 'mono-pitch', windowCenterPlanPoint: { x: 0, y: -4.2 }, bundleName: 'Dormer 1',
      placementDefaults: { windowWidth: 1.65, sideWindows: { left: true, right: true } }, floors: store.getState().floors, globalOrientationOffset: 0, elements: elements(),
    })!;
    store.getState().addElements(draft.members.map((m) => ({ ...m.updates, name: m.name, type: m.type, zoneId: host.zoneId, parent_element: m.parent })) as never);
    return { store, elements, anchor: anchorOf(elements) };
  };

  it('a dormer whose side window no longer fits its side wall is named, and the edit is made', () => {
    const { store, elements, anchor } = withSideWindows();
    dismissUndoToast();
    const done = drawRoofPart(store.getState(), { ...roofParameters(anchor)!, maxCeilingHeight: 3 }, anchor);
    if ('problem' in done) throw new Error(done.problem);
    expect(done.unplaced).toEqual(['Dormer 1']);
    expect(currentUndoToast()?.message).toBe("Vulcan could not place 'Dormer 1' on 'Roof 1 Wall (S) slope'. The side window does not fit the dormer's side wall 'Roof 1 Wall (S) slope Dormer Left Cheek'. Make the window smaller or the dormer deeper. Then open the dormer and choose 'Roof 1 Wall (S) slope' in On.");
    expect(roofParameters(anchorOf(elements))!.maxCeilingHeight).toBe(3);
  });

  it('a saved model whose roof is drawn again under such a dormer opens, and names the dormer', () => {
    const { store, anchor, elements } = withSideWindows();
    // Saved by an older fit: a slope runs on 0.1 m, and the planes are lower than the stated height gives now.
    const north = elements().find((e) => getHemieBundle(e)?.role?.startsWith('slope') && e.id !== anchor.id)!;
    const top = Math.max(...north.coordinates.map((q) => q.y));
    const tag = getHemieBundle(anchor)!;
    store.getState().writeAs('derived', () => store.setState((state) => ({ elementsById: { ...state.elementsById, [anchor.id]: { ...state.elementsById[anchor.id], extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, maxCeilingHeight: 3 } } } } as Element,
      [north.id]: { ...north, coordinates: north.coordinates.map((q) => (q.y === top ? { ...q, y: q.y + 0.1 } : q)) } as Element } })));
    const opened = createGeometryStore();
    const { notices, warnings } = opened.getState().loadFromCSV(store.getState().generateCSV());
    expect(notices.join('\n')).toContain('drew Roof 1 again');
    // Not left out: on no slope, the run stops until the assessor places it (`E_DORMER_NOT_PLACED`).
    const why = "Vulcan could not place 'Dormer 1' on 'Roof 1 Wall (S) slope'. The side window does not fit";
    expect(warnings.join('\n')).toContain(why);
    // One line names the dormer: its front wall's lost slope is not named again.
    expect([...warnings, ...notices].join('\n').split('Dormer 1').length - 1).toBe(1);
  });

  // A mono dormer with a 0.6 m front wall on the room's south slope, `typed` as the assessor typed it.
  const withFront = (typed: boolean, more: (host: BuildingElementOpaque) => Record<string, unknown> = () => ({})) => {
    const { store, elements, named } = load('rir_gable');
    const host = named('Roof 1 Wall (S) slope') as BuildingElementOpaque;
    const draft = buildDormerBundleDraft({
      host, dormerType: 'mono-pitch', windowCenterPlanPoint: { x: 0, y: -4.2 }, bundleName: 'Dormer 1',
      placementDefaults: { frontWallHeight: 0.6, windowHeight: 0.3, ...(typed ? { typedSizes: ['frontWallHeight'] } : {}), ...more(host) },
      floors: store.getState().floors, globalOrientationOffset: 0, elements: elements(),
    })!;
    store.getState().addElements(draft.members.map((m) => ({ ...m.updates, name: m.name, type: m.type, zoneId: host.zoneId, parent_element: m.parent })) as never);
    dismissUndoToast();
    const front = () => elements().find((e) => (e.extra_json?.dormer_bundle as { role?: string })?.role === 'front-wall-anchor') as BuildingElementOpaque;
    const params = () => (front().extra_json!.dormer_bundle as { parameters: { frontWallHeight: number } }).parameters;
    // A lower max ceiling height: a shallower slope, with room for a 0.5 m front wall only.
    const redraw = () => drawRoofPart(store.getState(), { ...roofParameters(anchorOf(elements))!, maxCeilingHeight: 2.0 }, anchorOf(elements));
    return { front, params, redraw, store };
  };

  it('a refit never draws a size the assessor typed smaller: the dormer is left on no slope, and the notice names it', () => {
    const { front, params, redraw } = withFront(true);
    const done = redraw();
    if ('problem' in done) throw new Error(done.problem);
    expect(done.unplaced).toEqual(['Dormer 1']);
    expect(currentUndoToast()?.message).toBe("Vulcan could not place 'Dormer 1' on 'Roof 1 Wall (S) slope': its front height of 0.6 m does not fit there. Enter 0.5 m or less for the front height, then open the dormer and choose 'Roof 1 Wall (S) slope' in On.");
    // On no slope (the run refuses it, E_DORMER_NOT_PLACED), at the size typed.
    expect(front().parent_element).toBeNull();
    expect([params().frontWallHeight, front().height]).toEqual([0.6, 0.6]);
  });

  it('a refit fits a size Vulcan set to the new slope, and the notice names the change', () => {
    const { front, params, redraw } = withFront(false);
    const done = redraw();
    if ('problem' in done) throw new Error(done.problem);
    expect(done.unplaced).toBeUndefined();
    expect(front().parent_element).toBe('Roof 1 Wall (S) slope');
    expect(params().frontWallHeight).toBeCloseTo(0.501, 3);
    expect(currentUndoToast()?.message).toContain("Vulcan changed the front height of 'Dormer 1' from 0.6 m to 0.5 m to fit the new roof.");
  });

  it('a refit that leaves no room for the dormer on the slope under it says to move or delete it', () => {
    // A dormer roof 5° shallower than the slope: the shallower slope the refit draws leaves no rise for it.
    const { front, redraw } = withFront(false, (host) => ({ dormerRoofPitch: host.pitch! - 5 }));
    const done = redraw();
    if ('problem' in done) throw new Error(done.problem);
    expect(front().parent_element).toBeNull();
    expect(currentUndoToast()?.message).toBe("'Dormer 1' does not fit on 'Roof 1 Wall (S) slope'. Move the dormer onto a slope with room for it, then open the dormer and choose the slope in On, or delete the dormer. The run stops until the dormer fits on a roof slope.");
  });

  it('one undo of a refit gives the dormer back its slope and its sizes', () => {
    const { front, params, redraw, store } = withFront(true);
    const before = [front().parent_element, params().frontWallHeight, front().height, front().coordinates];
    store.getState().seedHistory('typed');
    const done = redraw();
    if ('problem' in done) throw new Error(done.problem);
    expect(front().parent_element).toBeNull();
    store.getState().undo();
    expect([front().parent_element, params().frontWallHeight, front().height, front().coordinates]).toEqual(before);
    expect(before[0]).toBe('Roof 1 Wall (S) slope');
  });

  it('a gable-front dormer\'s front wall holds its mean height, as Save writes it and an open reads it', () => {
    const { store, elements, named } = load('rir_gable');
    const host = named('Roof 1 Wall (S) slope') as BuildingElementOpaque;
    const draft = buildDormerBundleDraft({
      host, dormerType: 'gable-front', windowCenterPlanPoint: { x: 0, y: -4.2 }, bundleName: 'Dormer 1',
      placementDefaults: { frontWallHeight: 0.6, windowHeight: 0.3 }, floors: store.getState().floors, globalOrientationOffset: 0, elements: elements(),
    })!;
    store.getState().addElements(draft.members.map((m) => ({ ...m.updates, name: m.name, type: m.type, zoneId: host.zoneId, parent_element: m.parent })) as never);
    const front = elements().find((e) => (e.extra_json?.dormer_bundle as { role?: string })?.role === 'front-wall-anchor') as BuildingElementOpaque;
    // 0.6 m to the foot of the dormer roof, 1.3 m at the ridge: 2 m wide, 1.9 m² in all.
    expect([front.height, front.area]).toEqual([0.95, 1.9]);
    // The dormer's front height (HEM:EPC's dormer_height, to the foot of its roof) stays the parameter.
    expect((front.extra_json!.dormer_bundle as { parameters: { frontWallHeight: number } }).parameters.frontWallHeight).toBe(0.6);
    const opened = createGeometryStore();
    opened.getState().loadFromCSV(store.getState().generateCSV());
    expect((Object.values(opened.getState().elementsById).find((e) => e.name === front.name) as BuildingElementOpaque).height).toBe(front.height);
  });

  it('a roof whose draw fails in a way nobody foresaw keeps its saved planes, and the model opens and says so', () => {
    const { store, elements, named } = load('rir_gable');
    const host = named('Roof 1 Wall (S) slope');
    const saved = host.coordinates.map((q) => ({ ...q, y: q.y * 1.02 }));
    store.getState().writeAs('derived', () => store.setState((state) => ({ elementsById: { ...state.elementsById, [host.id]: { ...host, coordinates: saved } as Element } })));
    const csv = store.getState().generateCSV();
    const anchor = anchorOf(elements);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = { ...store.getState(), updateElementsBulk: () => { throw new TypeError('boom'); } };
    let kept = 0;
    const out = redrawFittedRoofsOnOpen(broken as never, () => () => { kept += 1; }, (cause) => cause === 'olderFit', { uncut: false, zone: false, step: false });
    expect(out.problems).toEqual(['Vulcan could not draw Roof 1 again, so the roof keeps its saved planes. An error in Vulcan stopped the draw. Select the part, then change one of its measurements to draw it again.']);
    expect([out.drawn, kept, quiet.mock.calls.length]).toEqual([[], 1, 1]);
    expect(csv).toContain(anchor.name);
    quiet.mockRestore();
    // What the problem says to do draws the roof.
    expect('problem' in drawRoofPart(store.getState(), { ...roofParameters(anchor)!, maxCeilingHeight: 2.5 }, anchor)).toBe(false);
    expect(named(host.name).coordinates).not.toEqual(saved);
  });
});
