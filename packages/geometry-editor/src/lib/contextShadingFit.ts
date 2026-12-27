// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { GeometrySchemaNode, GeometrySchemaPort } from '../../../geometry-editor-host/src/schemaPort';
import type { ContextShading } from '../geometry/types';
import type { GeometryStoreApi } from '../stores/geometryStore';
import type { RoomCheck } from './roofPart';
import { CONTEXT_SHADING_COVERS_CENTRE, CONTEXT_SHADING_TOO_NARROW, contextShadingIsTree, contextShadingLeftOut, deriveContextShadingInModel } from './contextShadingGeometry';

/** The `name` of an error the fit throws for a fault in the model or its data, as against a fault in the code. */
export const ESTIMATED_MODEL_FAULT = 'EstimatedModelFault';
const modelFault = (message: string): Error => Object.assign(new Error(message), { name: ESTIMATED_MODEL_FAULT });

/** Why an object drawn from outside data is left out of a model (`fitContextShading`). */
export type ShadingLeftOutReason = 'touching' | 'covers-centre' | 'too-narrow' | 'segments';

/** An External shading object by its name, and `tree` when it is a tree group (`contextShadingIsTree`). */
export type ShadingObject = Readonly<{ name: string; tree?: true }>;

/** The object's {@link ShadingObject}. */
const shadingObject = (shading: ContextShading): ShadingObject => (contextShadingIsTree(shading) ? { name: shading.name, tree: true } : { name: shading.name });

/** An External shading object left out of a model, with its directions when the editor could derive them. */
export type ShadingLeftOut = ShadingObject & Readonly<{ reason: ShadingLeftOutReason; start_angle?: number; end_angle?: number }>;

/** The derivation issues of an object a model cannot take; any other issue is a fault in the data. */
const CANNOT_TAKE: Readonly<Record<string, ShadingLeftOutReason>> = {
  [CONTEXT_SHADING_COVERS_CENTRE]: 'covers-centre',
  [CONTEXT_SHADING_TOO_NARROW]: 'too-narrow',
};

/**
 * The objects of an opened model, drawn from outside data (a map, height data), made to fit it as the editor derives
 * them: an object against or inside the model's walls (a part at 0 m or less), over the shading centre, or narrower
 * than 1° is left out. With a `segmentLimit` (the target's schema, `shadingSegmentLimit`), the objects of the lowest
 * `rank`, then those that rise highest above the horizon, are kept while the model needs at most that many shading segments;
 * an object left out of the run (`contextShadingLeftOut`) needs none, so it stays. Returns what it left
 * out, in the model's order, so that the caller says so. Any other derivation issue (no outline, no walls) is a fault
 * in the data or the model: it throws. `fits`: the objects the fit may leave out (default all); any other object
 * stays as the model has it and its segments count first. `group`: for the segment limit, objects with the same key go in
 * or out together, by the rank and rise of the best of them (default: each object on its own).
 */
export function fitContextShading(store: GeometryStoreApi, segmentLimit: number | null, rank: (shading: ContextShading) => number = () => 0,
  fits: (shading: ContextShading) => boolean = () => true, group: (shading: ContextShading) => string = (shading) => shading.id): ShadingLeftOut[] {
  const state = store.getState();
  const elements = Object.values(state.elementsById);
  const left: ShadingLeftOut[] = [];
  const ids: string[] = [];
  const kept: { shading: ContextShading; rise: number }[] = [];
  const fixed: ContextShading[] = [];
  for (const element of elements) {
    if (element.type !== 'ContextShading') continue;
    const shading = element as ContextShading;
    if (!fits(shading)) { fixed.push(shading); continue; }
    const derived = deriveContextShadingInModel(shading, elements, state.floors, state.globalOrientationOffset);
    if (!derived) throw modelFault(`External shading ${shading.name} has no outline.`);
    if ('issue' in derived) {
      const reason = CANNOT_TAKE[derived.issue];
      if (!reason) throw modelFault(`External shading ${shading.name}: ${derived.issue}`);
      left.push({ ...shadingObject(shading), reason });
      ids.push(shading.id);
    } else if (derived.parts.some((part) => part.distance <= 0)) {
      left.push({ ...shadingObject(shading), reason: 'touching', start_angle: shading.start_angle, end_angle: shading.end_angle });
      ids.push(shading.id);
    } else {
      kept.push({ shading, rise: Math.atan2(shading.height, shading.distance) });
    }
  }
  if (segmentLimit !== null) {
    const taken = fixed.filter((shading) => !contextShadingLeftOut(shading));
    // By rank, then highest first, each group by its best object; ties keep the model's order. An object left out of
    // the run makes no segment.
    const order = (a: { shading: ContextShading; rise: number }, b: { shading: ContextShading; rise: number }) =>
      rank(a.shading) - rank(b.shading) || b.rise - a.rise;
    const groups = new Map<string, { shading: ContextShading; rise: number }[]>();
    for (const object of kept.filter(({ shading }) => !contextShadingLeftOut(shading)).sort(order)) {
      const key = group(object.shading);
      groups.set(key, [...(groups.get(key) ?? []), object]);
    }
    for (const members of groups.values()) {
      const shadings = members.map(({ shading }) => shading);
      if (shadingSegmentCount([...taken, ...shadings]) <= segmentLimit) taken.push(...shadings);
      else {
        for (const shading of shadings) {
          left.push({ ...shadingObject(shading), reason: 'segments', start_angle: shading.start_angle, end_angle: shading.end_angle });
          ids.push(shading.id);
        }
      }
    }
  }
  if (ids.length > 0 && !state.removeElements(ids)) throw modelFault('The editor refused to leave out External shading it cannot draw.');
  return left;
}

/** The estimate's buildings before its tree groups (`contextShadingIsTree`), the rank `fitEstimatedShading` takes: a building stands all year. */
export const estimatedShadingRank = (shading: ContextShading): number => (contextShadingIsTree(shading) ? 1 : 0);

/**
 * An estimated model after its first open: as it saves, what it left out, the segment limit it kept to, the segments it
 * needs, and each room in the roof the open drew off the EPC's floor area. The assessor does not see the first open's
 * notice, so the caller shows each of these as a row.
 */
export type EstimatedShading = { csv: string; drawn: ShadingObject[]; leftOut: ShadingLeftOut[]; limit: number | null; segments: number; roomChecks: RoomCheck[] };

/**
 * What an estimated model's first open may do (`loadFromCSV` `noticeKinds`): derive the External shading from its
 * drawing, draw a roof part from its measurements, and save a drawn element's size or place as its drawing gives it
 * (`values` with no `undrawnValues`, such as a wall's area from its written widths and heights), and state on an element
 * of another age band the insulation its Fabric row gave it (`bandRowsOnOpen`), which changes no result. The assessor opens
 * the model after these, and the estimate is not a saved model, so nothing is lost. Any other change is the estimate's
 * fault: a value the open fills, adds, removes or loses would reach HEM unseen, as the app does not show this notice.
 */
const FIRST_OPEN_KINDS: ReadonlySet<string> = new Set(['shading', 'roof_part_drawn']);

/** The open's result, as `loadFromCSV` returns it. */
export type FirstOpen = Readonly<{ warnings: readonly string[]; noticeKinds?: readonly string[]; roomChecks?: readonly RoomCheck[]; undrawnValues?: number }>;

/**
 * An estimated model's External shading (outlines and heights from a map and height data), fitted on its first open:
 * `fitContextShading` with the target schema's segment limit unless the model is an existing building (HEM:EPC takes
 * the four bands the converter derives from the objects, so it has no limit). Returns the model as it saves, what it
 * left out, the limit, the shading segments the drawn objects need, and the open's room floor gaps (the one line of its
 * notice that asks the assessor to act: a roof it could not draw is a warning). `opened`: the first open's result; a warning, or
 * a notice of any kind but those the open may give (`FIRST_OPEN_KINDS`), throws. `rank`: the order of the kinds of object
 * the limit keeps first (lowest first); within a rank, the highest in the sky.
 */
export function fitEstimatedShading(store: GeometryStoreApi, schemaPort: GeometrySchemaPort, opened: FirstOpen,
  rank: (shading: ContextShading) => number): EstimatedShading {
  if (opened.warnings.length > 0) throw modelFault(`Opening the estimated model warned: ${opened.warnings.join(' ')}`);
  const unexpected = (opened.noticeKinds ?? []).filter((kind) => !FIRST_OPEN_KINDS.has(kind) && !(kind === 'values' && opened.undrawnValues === 0));
  if (unexpected.length > 0) throw modelFault(`Opening the estimated model changed more than its External shading, roof parts and drawn sizes: ${unexpected.join(', ')}`);
  const limit = store.getState().complianceSettings.IsExistingBuilding === true ? null : shadingSegmentLimit(schemaPort, 'fhs');
  const leftOut = fitContextShading(store, limit, rank);
  const drawn = Object.values(store.getState().elementsById).filter((element) => element.type === 'ContextShading') as ContextShading[];
  return { csv: store.getState().getDocumentCsv(), drawn: drawn.map(shadingObject), leftOut, limit, segments: shadingSegmentCount(drawn.filter((shading) => !contextShadingLeftOut(shading))), roomChecks: [...(opened.roomChecks ?? [])] };
}

/**
 * The shading segments the objects make, as the converter counts them (`shading_segments_of`): the sky cut at every
 * whole-degree arc end and at north, neighbours with the same shading joined. The shade keys on height and distance
 * only, not the shading type, and counts a zero-width part as no arc: every object an estimate draws is an obstacle,
 * and `fitContextShading` leaves out an object narrower than 1°.
 */
export function shadingSegmentCount(objects: readonly Pick<ContextShading, 'start_angle' | 'end_angle' | 'distance' | 'parts' | 'height'>[]): number {
  const arcs: { from: number; to: number; shade: string }[] = [];
  for (const object of objects) {
    const pieces = object.parts?.length ? object.parts : [object];
    for (const piece of pieces) {
      const from = Math.round(piece.start_angle) % 360;
      const to = Math.round(piece.end_angle) % 360;
      const shade = `${object.height}:${piece.distance}`;
      if (from < to) arcs.push({ from, to, shade });
      else {
        arcs.push({ from, to: 360, shade });
        if (to > 0) arcs.push({ from: 0, to, shade });
      }
    }
  }
  const bounds = [...new Set([0, 360, ...arcs.flatMap((arc) => [arc.from, arc.to])])].sort((a, b) => a - b);
  let count = 0;
  let last: string | null = null;
  for (let i = 0; i + 1 < bounds.length; i++) {
    const shade = arcs.filter((arc) => arc.from <= bounds[i]! && bounds[i + 1]! <= arc.to).map((arc) => arc.shade).join('|');
    if (shade !== last) count += 1;
    last = shade;
  }
  return count;
}

/** A schema node's own forms: itself, its `$ref` target, and each `anyOf` / `oneOf` / `allOf` form, followed. */
function forms(root: GeometrySchemaNode, node: unknown, seen = new Set<unknown>()): GeometrySchemaNode[] {
  if (!node || typeof node !== 'object' || seen.has(node)) return [];
  seen.add(node);
  const record = node as GeometrySchemaNode;
  const ref = typeof record.$ref === 'string' ? record.$ref : undefined;
  const target = ref?.startsWith('#/')
    ? ref.slice(2).split('/').reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], root)
    : undefined;
  const nested = ['anyOf', 'oneOf', 'allOf'].flatMap((key) => (Array.isArray(record[key]) ? record[key] as unknown[] : []));
  return [record, ...forms(root, target, seen), ...nested.flatMap((form) => forms(root, form, seen))];
}

/** The most shading segments the target's schema takes (`ExternalConditions.shading_segments` `maxItems`); null for none. */
export function shadingSegmentLimit(port: GeometrySchemaPort, mode: 'core' | 'fhs'): number | null {
  const root = port.getRootSchema(mode);
  if (!root) throw new Error('The HEM version\'s schema has not loaded, so Vulcan cannot read its shading segment limit.');
  const property = (node: unknown, key: string) => forms(root, node)
    .map((form) => (form.properties as Record<string, unknown> | undefined)?.[key]).find((value) => value !== undefined);
  const segments = property(property(root, 'ExternalConditions'), 'shading_segments');
  const limit = forms(root, segments).find((form) => form.type === 'array' && typeof form.maxItems === 'number')?.maxItems;
  return typeof limit === 'number' ? limit : null;
}
