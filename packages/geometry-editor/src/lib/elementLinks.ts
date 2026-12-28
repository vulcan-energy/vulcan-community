// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ContextShading, Element, Floor } from '../geometry/types';
import { thermalBridgeSourceHostIds } from '../geometry/thermalBridge/tbLinkage';
import { deriveContextShadingCached } from './contextShadingDerivedCache';
import { contextShadingLeftOut } from './contextShadingGeometry';
import { collectElementReferenceNames, createElementNameLookup, createParentElementLookup } from './elementNameRemap';
import { readRecord } from './jsonTypes';
import { segmentTangentAndOpeningOutwardModelXY } from './openingSegmentOutward';
import { linkedPvShading, offSources } from './pvCloseShading';
import type { TargetValidation } from '../types/buildErrors';

/**
 * What an element is linked to, and how:
 * - `host` / `hosted`: its parent element, and what names it as parent (a window's wall, a wall's windows);
 * - `names` / `named-by`: another name it holds (an emitter's space heating, a terminal's unit, a dormer's slope);
 * - `junction` / `bridge`: the elements a thermal bridge joins, and the bridges along an element;
 * - `heat-source` / `heated`: a space heating's or cylinder's heat source, and what it heats;
 * - `shades` / `shaded-by`: a window's Context Shading in front of it (`parts`: the parts in front), and the reverse;
 * - `pv-shading`: a PV array's shading sources (`pvShading`, the converter's list), without those the panel turns off.
 */
export type ElementLinkKind = 'host' | 'hosted' | 'names' | 'named-by' | 'junction' | 'bridge' | 'heat-source' | 'heated'
  | 'shaded-by' | 'shades' | 'pv-shading';
export type ElementLink = Readonly<{ id: string; kind: ElementLinkKind; parts?: readonly number[] }>;

export type LinkModel = Readonly<{
  elementsById: Record<string, Element>;
  floors: Floor[];
  offsetDeg: number;
  /** Each array's close shading as the last check sent it (`linkedPvShading`). */
  pvShading?: TargetValidation['pvShading'];
}>;

type PlanPoint = { x: number; y: number };

/** A window's plan midpoint and outward normal, or null for one not drawn as a line (a rooflight). */
export function windowFront(window: Element): { midpoint: PlanPoint; outward: [number, number] } | null {
  if (window.type !== 'BuildingElementTransparent' || window.coordinates?.length !== 2) return null;
  const [a, b] = window.coordinates;
  const { openingOutward } = segmentTangentAndOpeningOutwardModelXY(a!.x, a!.y, b!.x, b!.y);
  return { midpoint: { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 }, outward: openingOutward };
}

/** The parts of a drawn Context Shading object in front of a window: any end of the face it sees lies outward of the glass. */
export function contextShadingPartsInFront(window: Element, shading: ContextShading, model: LinkModel): number[] {
  const front = windowFront(window);
  if (!front) return [];
  const derived = deriveContextShadingCached(shading, model.elementsById, model.floors, model.offsetDeg)?.derived;
  if (!derived || 'issue' in derived) return [];
  const ahead = (p: PlanPoint) => (p.x - front.midpoint.x) * front.outward[0] + (p.y - front.midpoint.y) * front.outward[1] > 1e-9;
  return derived.parts.flatMap((part, index) => (part.stretch.some(ahead) ? [index] : []));
}

/** The names of the heat sources a system's own record names (`HeatSource.name`, or each wet heater's `name`). */
function heatSourceNames(element: Element): string[] {
  if (element.type !== 'System') return [];
  const extra = element.extra_json;
  const family = extra && typeof extra === 'object' && !Array.isArray(extra) ? (extra as Record<string, unknown>)[String(element.subcategory)] : undefined;
  if (!family || typeof family !== 'object') return [];
  return Object.values(family as Record<string, unknown>).flatMap((entry) => {
    const source = entry && typeof entry === 'object' ? (entry as Record<string, unknown>).HeatSource : undefined;
    if (!source || typeof source !== 'object') return [];
    const own = (source as Record<string, unknown>).name;
    if (typeof own === 'string') return [own];
    return Object.values(source as Record<string, unknown>).flatMap((heater) => {
      const h = heater as Record<string, unknown> | null;
      return h && h.type === 'HeatSourceWet' && typeof h.name === 'string' ? [h.name] : [];
    });
  });
}

/** The names a heat source element holds (its `HeatSourceWet` keys). */
function heatSourceKeys(element: Element): string[] {
  const wet = element.type === 'System' ? (element.extra_json as Record<string, unknown> | undefined)?.HeatSourceWet : undefined;
  return wet && typeof wet === 'object' && !Array.isArray(wet) ? Object.keys(wet) : [];
}

/**
 * Every link of one element, both ways, from the existing resolvers: the parent lookup, the names an element
 * holds (`collectElementReferenceNames`, which a rename follows), the thermal bridge hosts (`tbLinkage`), the
 * systems' heat source names, the Context Shading in front of a window and the PV shading list. Worked out
 * only for the element hovered or selected, so its cost is one pass over the model.
 */
export function elementLinks(id: string, model: LinkModel): ElementLink[] {
  const self = model.elementsById[id];
  if (!self) return [];
  const elements = Object.values(model.elementsById).filter((element) => !element.isPlaceholder);
  const parentOf = createParentElementLookup(elements);
  const byName = createElementNameLookup(elements);
  const named = (element: Element) => [...collectElementReferenceNames(element)]
    .flatMap((name) => {
      const target = byName(name, element.zoneId) ?? byName(name);
      return target && target.id !== element.id ? [target.id] : [];
    });
  const links = new Map<string, ElementLink>();
  const add = (link: ElementLink) => { if (link.id !== id && !links.has(link.id)) links.set(link.id, link); };

  const parent = parentOf(self);
  if (parent) add({ id: parent.id, kind: 'host' });
  for (const target of named(self)) add({ id: target, kind: 'names' });
  for (const host of thermalBridgeSourceHostIds(self)) if (model.elementsById[host]) add({ id: host, kind: 'junction' });
  const ownSources = new Set(heatSourceNames(self));
  const ownKeys = new Set(heatSourceKeys(self));
  const front = windowFront(self);

  for (const other of elements) {
    if (other.id === id) continue;
    if (parentOf(other)?.id === id) add({ id: other.id, kind: 'hosted' });
    if (named(other).includes(id)) add({ id: other.id, kind: 'named-by' });
    if (thermalBridgeSourceHostIds(other).includes(id)) add({ id: other.id, kind: 'bridge' });
    if (heatSourceKeys(other).some((key) => ownSources.has(key))) add({ id: other.id, kind: 'heat-source' });
    if (heatSourceNames(other).some((name) => ownKeys.has(name))) add({ id: other.id, kind: 'heated' });
    // An object left out of the run shades no window in it.
    if (front && other.type === 'ContextShading' && !contextShadingLeftOut(other)) {
      const parts = contextShadingPartsInFront(self, other, model);
      if (parts.length) add({ id: other.id, kind: 'shaded-by', parts });
    }
    if (self.type === 'ContextShading' && !contextShadingLeftOut(self) && other.type === 'BuildingElementTransparent') {
      const parts = contextShadingPartsInFront(other, self, model);
      if (parts.length) add({ id: other.id, kind: 'shades', parts });
    }
  }

  const pv = self.type === 'OnSiteGeneration' && self.name ? model.pvShading?.[self.name] : undefined;
  const off = offSources(readRecord(self.extra_json));
  for (const item of pv ?? []) {
    const source = byName(item.source);
    if (source && !off.includes(item.source)) add({ id: source.id, kind: 'pv-shading' });
  }
  return [...links.values()];
}

type LinkInputs = Readonly<{
  hoveredElementIds: readonly string[];
  hoverWithLinks: boolean;
  selection: { type: string; id: string } | null;
  selectedElementIds: readonly string[];
  elementsById: Record<string, Element>;
  floors?: Floor[];
  globalOrientationOffset?: number;
  targetValidation?: TargetValidation | null;
}>;

/**
 * The link view of one state: what glows (`lit`), the hovered element (`head`, drawn a little bolder than its links),
 * and the element whose link lines show (`lineSource`, the hovered element, else the one selected) with its links.
 */
export type LinkView = Readonly<{ lit: ReadonlySet<string>; head: string | null; lineSource: string | null; links: readonly ElementLink[] }>;

const NO_LINKS: LinkView = { lit: new Set(), head: null, lineSource: null, links: [] };
let lastView: { inputs: unknown[]; view: LinkView } | null = null;

/**
 * The one place links are worked out for the views: the glow on the plan and in 3D, and the link lines. A hover on an
 * element lights it and its links; a panel link lights the ids it names; the one selected element keeps its links
 * lit. The selected element itself draws as selected. Worked out once per change of its inputs, so every view and
 * mesh reads the same answer.
 */
export function linkView(state: LinkInputs): LinkView {
  const pvShading = linkedPvShading(state.targetValidation, state.elementsById);
  const inputs = [state.hoveredElementIds, state.hoverWithLinks, state.selection, state.selectedElementIds, state.elementsById, state.floors, state.globalOrientationOffset, pvShading];
  if (lastView && lastView.inputs.every((input, i) => input === inputs[i])) return lastView.view;
  const model = { elementsById: state.elementsById, floors: state.floors ?? [], offsetDeg: state.globalOrientationOffset ?? 0, pvShading };
  const hovered = state.hoveredElementIds.filter((id) => state.elementsById[id]);
  const head = hovered.length === 1 ? hovered[0]! : null;
  const selected = state.selection && (state.selection.type === 'element' || state.selection.type === 'global') && state.selectedElementIds.length <= 1
    && state.elementsById[state.selection.id] ? state.selection.id : null;
  const headLinks = head && state.hoverWithLinks ? elementLinks(head, model) : [];
  const selectedLinks = !selected ? [] : selected === head && state.hoverWithLinks ? headLinks : elementLinks(selected, model);
  const lineSource = head && state.hoverWithLinks ? head : selected;
  const view: LinkView = !hovered.length && !selected ? NO_LINKS : {
    lit: new Set([...hovered, ...headLinks.map((link) => link.id), ...selectedLinks.map((link) => link.id)]),
    head,
    lineSource,
    links: head && state.hoverWithLinks ? headLinks : selectedLinks,
  };
  lastView = { inputs, view };
  return view;
}

/** What glows (`linkView`). */
export const litElementIds = (state: LinkInputs): ReadonlySet<string> => linkView(state).lit;
