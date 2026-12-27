// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import type { DistantShading, SentShadingPart } from '../types/buildErrors';
import { deriveContextShadingCached } from './contextShadingDerivedCache';
import { elementLinks, windowFront, type ElementLink, type LinkModel } from './elementLinks';
import { segmentTangentAndOpeningOutwardModelXY } from './openingSegmentOutward';

type PlanPoint = { x: number; y: number };

/**
 * A window shading object (`shading_type` object) as the plan draws it: on its window's outward axis at its
 * `distance`, else where it stands, as wide as the window. `distance` is the object's own, and only when it is a
 * positive number. Null for any other shading, an object with neither, or a window not drawn as a line.
 */
export function windowShadingObjectGeometry(element: Element, elementsById: Record<string, Element>, nameToId: Record<string, string>) {
  if (element.type !== 'WindowShading' || element.shading_type !== 'object' || !element.parent_element) return null;
  const parentId = nameToId[element.parent_element as string];
  const parent = parentId ? elementsById[parentId] : undefined;
  if (!parent || parent.type !== 'BuildingElementTransparent' || !parent.coordinates || parent.coordinates.length !== 2) return null;
  const [a, b] = parent.coordinates as Array<{ x: number; y: number; z: number }>;
  const { tangent, openingOutward } = segmentTangentAndOpeningOutwardModelXY(a.x, a.y, b.x, b.y);
  const width = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const midpoint = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const distance = typeof element.distance === 'number' && Number.isFinite(element.distance) && element.distance > 0 ? element.distance : undefined;
  const coord = element.coordinates?.[0];
  const along = distance ?? (coord && (coord.x - midpoint.x) * openingOutward[0] + (coord.y - midpoint.y) * openingOutward[1]);
  if (along === undefined) return null;
  const center = { x: midpoint.x + openingOutward[0] * along, y: midpoint.y + openingOutward[1] * along };
  const halfWidth = width / 2;
  const start = { x: center.x - tangent[0] * halfWidth, y: center.y - tangent[1] * halfWidth };
  const end = { x: center.x + tangent[0] * halfWidth, y: center.y + tangent[1] * halfWidth };
  return { parent, midpoint, center, start, end, tangent, openingOutward, width, distance };
}

/**
 * One link line on the plan, in model coordinates. A line with a `distance` carries a pill (`contextShadingPartPill`)
 * with the value the run uses: `text` when that is more than the distance. `labelOf` names the element whose own label
 * shows the value instead (a window shading object's distance, `getSmartLabelPillTexts`): that line has no pill.
 */
export type LinkLine = Readonly<{
  key: string; from: PlanPoint; to: PlanPoint; distance?: number; text?: string; labelOf?: string; ends: readonly [string, string];
}>;

/** What the link lines read from the target's conversion: the parts it sends, and an existing building's quadrants. */
export type LinkLineModel = LinkModel & Readonly<{ contextShading?: readonly SentShadingPart[]; distantShading?: DistantShading }>;

const clockwise = (from: number, to: number) => (((to - from) % 360) + 360) % 360;
/** The bearing halfway along an arc, clockwise from `from`. */
const arcMiddle = (from: number, to: number) => (from + clockwise(from, to) / 2) % 360;
const inArc = (bearing: number, from: number, to: number) => clockwise(from, bearing) <= clockwise(from, to === from ? from + 360 : to);

/**
 * A Context Shading part's pill: on an existing building, the quadrant it falls in and that quadrant's level as sent
 * ("Back · Heavy"); else, for an object of several parts, the part as the conversion sends it, distance and arc
 * ("8.50m · 145°–157°", the nearer distance of a joined part). None for a one-part object, whose own label shows its
 * arc and distance; none before a conversion, or for a part the conversion did not send.
 */
function contextPartPill(name: string, part: { start_angle: number; end_angle: number }, parts: number, model: LinkLineModel) {
  const middle = arcMiddle(part.start_angle, part.end_angle);
  if (model.distantShading) {
    const quadrant = model.distantShading.quadrants.find((q) => Math.abs(((middle - q.centre + 540) % 360) - 180) <= 45);
    return quadrant ? { text: `${quadrant.name} · ${quadrant.level_label}` } : null;
  }
  if (parts < 2) return null;
  const sent = model.contextShading?.find((candidate) => candidate.name === name && inArc(middle, candidate.from, candidate.to));
  if (sent?.distance === undefined) return null;
  return { distance: sent.distance, text: `${sent.distance.toFixed(2)}m · ${sent.from}°–${sent.to === 0 ? 360 : sent.to}°` };
}

/** Where a line meets an element: a point's point, a line's midpoint, a shape's centre. Null when it is not drawn. */
function anchor(element: Element | undefined): PlanPoint | null {
  const coords = element?.coordinates;
  if (!coords?.length) return null;
  const x = coords.reduce((sum, c) => sum + c.x, 0) / coords.length;
  const y = coords.reduce((sum, c) => sum + c.y, 0) / coords.length;
  return { x, y };
}

/**
 * The link lines of the element hovered or selected (D3 of the standard link), from its links (`linkView`): a window
 * to its shading object, with the object's distance; a window to each Context Shading part in front of it, and that
 * part's measured line, with a pill when its label does not say the value (`contextPartPill`), except an object the run does not use; a space heating's heat
 * source to each of its emitters; an emitter to its circuit's heat source; a PV array to each shading source
 * (`pvShading`), with the distance sent. A host link has no line: the host lights. Circuit lines carry no pill.
 */
export function linkLines(id: string, links: readonly ElementLink[], model: LinkLineModel): LinkLine[] {
  const self = model.elementsById[id];
  if (!self) return [];
  const byId = model.elementsById;
  const nameToId = Object.fromEntries(Object.values(byId).flatMap((element) => (element.name ? [[element.name, element.id]] : [])));
  const lines: LinkLine[] = [];
  const point = (elementId: string) => anchor(byId[elementId]);
  const shadingLine = (window: Element, shading: Element, key: string) => {
    const object = windowShadingObjectGeometry(shading, byId, nameToId);
    if (object && object.parent.id === window.id) {
      lines.push({
        key, from: object.midpoint, to: object.center, ends: [window.id, shading.id],
        ...(object.distance === undefined ? {} : { distance: object.distance, labelOf: shading.id }),
      });
    }
  };
  const contextLines = (window: Element, shading: Element, parts: readonly number[], key: string) => {
    const front = windowFront(window);
    const derived = deriveContextShadingCached(shading as Extract<Element, { type: 'ContextShading' }>, byId, model.floors, model.offsetDeg)?.derived;
    if (!front || !derived || 'issue' in derived) return;
    if (model.distantShading?.unused_objects?.includes(shading.name ?? '')) return;
    for (const index of parts) {
      const part = derived.parts[index];
      if (!part) continue;
      lines.push({ key: `${key}-${index}`, from: front.midpoint, to: part.to, ends: [window.id, shading.id] });
      const pill = contextPartPill(shading.name ?? '', part, derived.parts.length, model);
      lines.push({ key: `${key}-${index}-measured`, from: part.from, to: part.to, ends: [shading.id, shading.id], ...pill });
    }
  };
  // A circuit's lines: from its heat source (where placed, else the circuit) to each emitter.
  const circuitLines = (circuit: Element) => {
    const circuitLinks = circuit.id === id ? links : elementLinks(circuit.id, model);
    const sourceId = circuitLinks.find((link) => link.kind === 'heat-source')?.id ?? circuit.id;
    const from = point(sourceId);
    if (!from) return;
    for (const link of circuitLinks) {
      if (link.kind !== 'named-by' || byId[link.id]?.type !== 'WetEmitter') continue;
      const to = point(link.id);
      if (to) lines.push({ key: `circuit-${circuit.id}-${link.id}`, from, to, ends: [sourceId, link.id] });
    }
  };
  const isCircuit = (element: Element | undefined) => element?.type === 'System' && element.subcategory === 'SpaceHeatSystem';

  for (const link of links) {
    const other = byId[link.id]!;
    if (link.kind === 'hosted' && self.type === 'BuildingElementTransparent') shadingLine(self, other, `shading-${other.id}`);
    if (link.kind === 'host' && self.type === 'WindowShading') shadingLine(other, self, `shading-${self.id}`);
    if (link.kind === 'shaded-by' && link.parts) contextLines(self, other, link.parts, `context-${other.id}`);
    if (link.kind === 'shades' && link.parts) contextLines(other, self, link.parts, `context-${other.id}`);
    if (link.kind === 'heated' && isCircuit(other)) circuitLines(other);
    if (link.kind === 'names' && self.type === 'WetEmitter' && isCircuit(other)) {
      const sourceId = elementLinks(other.id, model).find((candidate) => candidate.kind === 'heat-source')?.id ?? other.id;
      const from = point(sourceId);
      const to = point(self.id);
      if (from && to) lines.push({ key: `circuit-${other.id}-${self.id}`, from, to, ends: [sourceId, self.id] });
    }
    if (link.kind === 'pv-shading') {
      const item = model.pvShading?.[self.name ?? '']?.find((candidate) => nameToId[candidate.source] === other.id);
      const from = point(self.id);
      const to = point(other.id);
      if (from && to && item) lines.push({ key: `pv-${other.id}`, from, to, ends: [self.id, other.id], distance: item.shading.distance });
    }
  }
  if (isCircuit(self)) circuitLines(self);
  return lines;
}
