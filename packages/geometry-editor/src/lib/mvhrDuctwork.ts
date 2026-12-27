// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StackFloor } from './elementCanvasFloor';
import type {
  Element,
  ElementDraft,
  MechanicalVentilation,
  MechanicalVentilationDuctwork,
  MechanicalVentilationTerminal,
  SpaceLabel,
  WaterPipework,
} from '../geometry/types';
import { normalizeOrientation360Deg, roundToTwoDecimals } from '../geometry/constants';
import { calculateDerivedBaseHeight, getElementCanvasFloorZValue, networkPoint3 } from './elementCanvasFloor';
import { extractAdjacentConditionedFootprintOuterRings, extractGroundFootprintOuterRings } from './buildingFootprintDimensions';
import { polygonPlanCentroid } from './openingSegmentOutward';
import { getParentOrientation360, hostFacing, takesHostFacing } from './parentOrientation';
import { orthogonalBendPoints, pointsConnected, primaryPipeworkPlantPairs, type PlanAxis } from './snapUtils';
import { isPointInPolygon2D as pointInPolygon } from './pointInPolygon';
import { resolveRoomTypeRule } from './spaceLabelDerivation';
import {
  MVHR_DUCT_ROLES,
  isMvhrDuctRole,
  type MvhrDuctRole,
  type MvhrTerminalRole,
} from './mvhrRoles';

export type MvhrTerminalPosition = {
  mid_height_air_flow_path: number;
  orientation360: number;
  pitch: number;
};

export type Point3 = { x: number; y: number; z: number };

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function isMvhrTerminalHost(element: Element | undefined): boolean {
  if (!element) return false;
  if (element.type === 'BuildingElementTransparent') return true;
  if (element.type !== 'BuildingElementOpaque') return false;
  if (!Array.isArray(element.coordinates) || element.coordinates.length !== 2) return false;
  return element.is_external_door !== true;
}

/** The host wall's bearing as a window or door on it takes it (getParentOrientation360). */
function deriveHostOrientation360(host: Element | undefined, offset = 0): number | undefined {
  if (!host || !isMvhrTerminalHost(host)) return undefined;
  const orientation = getParentOrientation360(host, offset);
  return orientation === undefined ? undefined : normalizeOrientation360Deg(orientation);
}

function deriveHostPitch(host: Element | undefined): number | undefined {
  if (!host || !isMvhrTerminalHost(host)) return undefined;
  const explicit = finiteNumber((host as { pitch?: unknown }).pitch);
  if (explicit !== undefined) return explicit;
  if (Array.isArray(host.coordinates) && host.coordinates.length === 2) return 90;
  return undefined;
}

function getFirstPoint3(element: Pick<Element, 'coordinates'>): Point3 | undefined {
  const point = element.coordinates?.[0];
  if (!point) return undefined;
  const x = finiteNumber(point.x);
  const y = finiteNumber(point.y);
  const z = finiteNumber(point.z);
  if (x === undefined || y === undefined || z === undefined) return undefined;
  return { x, y, z };
}

function getTerminalPoint(terminal: Pick<MechanicalVentilationTerminal, 'coordinates'>): Point3 | undefined {
  return getFirstPoint3(terminal);
}

export function deriveMechanicalVentilationTerminalPosition(
  terminal: Pick<MechanicalVentilationTerminal, 'coordinates' | 'orientation360' | 'pitch'>,
  host: Element | undefined,
  /** The model, so a window host gives its own wall's facing (hostFacing), as the converter reads it. */
  byId?: Record<string, Element>,
  offset = 0,
): MvhrTerminalPosition | null {
  const point = getTerminalPoint(terminal);
  const facing = host && byId && takesHostFacing(host) ? hostFacing(host, byId, offset) : undefined;
  const orientation360 = isMvhrTerminalHost(host)
    ? (facing ? facing.orientation360 : deriveHostOrientation360(host, offset))
    : finiteNumber(terminal.orientation360);
  const pitch = isMvhrTerminalHost(host)
    ? (facing ? facing.pitch : deriveHostPitch(host))
    : finiteNumber(terminal.pitch);
  if (!point || orientation360 === undefined || pitch === undefined) return null;
  return {
    mid_height_air_flow_path: roundToTwoDecimals(point.z),
    orientation360: roundToTwoDecimals(normalizeOrientation360Deg(orientation360)),
    pitch: roundToTwoDecimals(pitch),
  };
}

function distance3d(a: Point3, b: Point3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function sameDuctPoint(a: Point3, b: Point3): boolean {
  return pointsConnected(undefined, a, undefined, b);
}

export function ductEndpoints(duct: Pick<MechanicalVentilationDuctwork, 'coordinates'>): [Point3, Point3] | null {
  const coords = duct.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const a = coords[0]!;
  const b = coords[coords.length - 1]!;
  if (![a.x, a.y, a.z, b.x, b.y, b.z].every(Number.isFinite)) return null;
  return [a, b];
}

type DuctEndpointComponents = {
  endpoints: [Point3, Point3][];
  roots: number[];
};

function buildDuctEndpointComponents(
  ducts: ReadonlyArray<Pick<MechanicalVentilationDuctwork, 'coordinates'>>,
): DuctEndpointComponents {
  const endpoints = ducts.map(ductEndpoints).filter((v): v is [Point3, Point3] => v !== null);
  if (endpoints.length <= 1) return { endpoints, roots: endpoints.map((_, index) => index) };
  const parent = endpoints.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]!]!;
      index = parent[index]!;
    }
    return index;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  for (let i = 0; i < endpoints.length; i += 1) {
    for (let j = i + 1; j < endpoints.length; j += 1) {
      const a = endpoints[i]!;
      const b = endpoints[j]!;
      if (
        sameDuctPoint(a[0], b[0]) ||
        sameDuctPoint(a[0], b[1]) ||
        sameDuctPoint(a[1], b[0]) ||
        sameDuctPoint(a[1], b[1])
      ) {
        union(i, j);
      }
    }
  }
  return { endpoints, roots: endpoints.map((_, index) => find(index)) };
}

function countDuctEndpointComponents(
  ducts: ReadonlyArray<Pick<MechanicalVentilationDuctwork, 'coordinates'>>,
): number {
  const components = buildDuctEndpointComponents(ducts);
  return new Set(components.roots).size;
}

/** Ducts grouped into runs: each run is one endpoint component (ducts joined end to end). */
function ductEndpointRuns<T extends Pick<MechanicalVentilationDuctwork, 'coordinates'>>(
  ducts: ReadonlyArray<T>,
): T[][] {
  const valid = ducts.filter((duct) => ductEndpoints(duct) !== null);
  const { roots } = buildDuctEndpointComponents(valid);
  const runs = new Map<number, T[]>();
  valid.forEach((duct, index) => {
    const root = roots[index]!;
    runs.set(root, [...(runs.get(root) ?? []), duct]);
  });
  return [...runs.values()];
}

function ductRunTouchesPoint(
  run: ReadonlyArray<Pick<MechanicalVentilationDuctwork, 'coordinates'>>,
  point: Point3,
): boolean {
  return run.some((duct) => ductEndpoints(duct)!.some((end) => sameDuctPoint(end, point)));
}

function allDuctEndpointComponentsConnectToPoint(
  ducts: ReadonlyArray<Pick<MechanicalVentilationDuctwork, 'coordinates'>>,
  point: Point3,
): boolean {
  const runs = ductEndpointRuns(ducts);
  return runs.length > 0 && runs.every((run) => ductRunTouchesPoint(run, point));
}

type MvhrCrossRoleEndpointOverlap = {
  roles: [MvhrDuctRole, MvhrDuctRole];
  ductNames: [string | undefined, string | undefined];
  point: Point3;
};

function findExactCrossRoleDuctEndpointOverlap(
  ducts: ReadonlyArray<Pick<MechanicalVentilationDuctwork, 'coordinates' | 'duct_type' | 'name'>>,
  ignoredPoint?: Point3,
): MvhrCrossRoleEndpointOverlap | null {
  for (let i = 0; i < ducts.length; i += 1) {
    const ductA = ducts[i]!;
    if (!isMvhrDuctRole(ductA.duct_type)) continue;
    const endpointsA = ductEndpoints(ductA);
    if (!endpointsA) continue;

    for (let j = i + 1; j < ducts.length; j += 1) {
      const ductB = ducts[j]!;
      if (!isMvhrDuctRole(ductB.duct_type) || ductA.duct_type === ductB.duct_type) continue;
      const endpointsB = ductEndpoints(ductB);
      if (!endpointsB) continue;

      for (const pointA of endpointsA) {
        for (const pointB of endpointsB) {
          if (!sameDuctPoint(pointA, pointB)) continue;
          if (ignoredPoint && sameDuctPoint(pointA, ignoredPoint)) continue;
          return {
            roles: [ductA.duct_type, ductB.duct_type],
            ductNames: [ductA.name, ductB.name],
            point: pointA,
          };
        }
      }
    }
  }
  return null;
}

export type MvhrDuctTopologyWarning =
  | { kind: 'cross-role-endpoint-overlap'; message: string; overlap: MvhrCrossRoleEndpointOverlap }
  | { kind: 'disconnected-role'; role: MvhrDuctRole; message: string }
  | { kind: 'role-not-connected-to-unit'; role: MvhrDuctRole; message: string };

export function collectMvhrDuctTopologyWarnings(
  ducts: ReadonlyArray<Pick<MechanicalVentilationDuctwork, 'coordinates' | 'duct_type' | 'name'>>,
  options: {
    unitPoint?: Point3;
    unitLabel?: string;
    roles?: readonly MvhrDuctRole[];
  } = {},
): MvhrDuctTopologyWarning[] {
  const warnings: MvhrDuctTopologyWarning[] = [];
  const roles = options.roles ?? MVHR_DUCT_ROLES;
  const unitLabel = options.unitLabel ?? 'the MVHR unit';

  const crossRoleOverlap = findExactCrossRoleDuctEndpointOverlap(ducts, options.unitPoint);
  if (crossRoleOverlap) {
    warnings.push({
      kind: 'cross-role-endpoint-overlap',
      message: 'Different MVHR duct roles share an endpoint away from the MVHR unit',
      overlap: crossRoleOverlap,
    });
  }

  for (const role of roles) {
    const roleDucts = ducts.filter((duct) => duct.duct_type === role);
    if (roleDucts.length > 1 && countDuctEndpointComponents(roleDucts) > 1) {
      warnings.push({
        kind: 'disconnected-role',
        role,
        message: `Disconnected ${role} duct run for ${unitLabel}`,
      });
    }
    if (
      options.unitPoint &&
      roleDucts.length > 0 &&
      !allDuctEndpointComponentsConnectToPoint(roleDucts, options.unitPoint)
    ) {
      warnings.push({
        kind: 'role-not-connected-to-unit',
        role,
        message: `${role} duct run is not connected to ${unitLabel}`,
      });
    }
  }

  return warnings;
}

/** A duct end coincides with the terminal point (both are metres, so the one connectivity rule applies). */
export function terminalConnectsToDuctEndpoint(
  terminal: Pick<MechanicalVentilationTerminal, 'coordinates'>,
  ducts: ReadonlyArray<Pick<MechanicalVentilationDuctwork, 'coordinates'>>,
): boolean {
  const point = getTerminalPoint(terminal);
  return !!point && ducts.some((duct) => ductEndpoints(duct)?.some((end) => sameDuctPoint(end, point)));
}

type DuctRunContext = {
  unitPoint: Point3;
  roleDucts: MechanicalVentilationDuctwork[];
  run: MechanicalVentilationDuctwork[];
};

/**
 * The duct's run (its endpoint component among same-unit, same-role ducts) and its MVHR unit point
 * in metres, resolved the way validation resolves them. Null when the unit or the duct's geometry
 * is missing. `effectiveFloors` carry effective storey heights (`withEffectiveStoreyHeights`).
 */
function ductRunContext(
  duct: MechanicalVentilationDuctwork,
  elements: ReadonlyArray<Element>,
  effectiveFloors: StackFloor[],
): DuctRunContext | null {
  const parentName = duct.parent_element?.trim();
  if (!parentName || !isMvhrDuctRole(duct.duct_type)) return null;
  const units = elements.filter(
    (el): el is MechanicalVentilation => el.type === 'MechanicalVentilation' && el.name.trim() === parentName,
  );
  const unit = units.length === 1 ? units[0]! : undefined;
  const unitPoint = unit && unit.vent_type === 'MVHR' ? networkPoint3(unit, effectiveFloors) : undefined;
  if (!unit || !unitPoint) return null;
  const roleDucts = elements.filter(
    (el): el is MechanicalVentilationDuctwork =>
      el.type === 'MechanicalVentilationDuctwork' &&
      !el.isPlaceholder &&
      el.parent_element === unit.name &&
      el.duct_type === duct.duct_type,
  );
  const run = ductEndpointRuns(roleDucts).find((candidate) => candidate.includes(duct));
  return run ? { unitPoint, roleDucts, run } : null;
}

/** The MVHR unit point when the duct's run reaches it, else null. */
export function ductRunUnitPoint(
  duct: MechanicalVentilationDuctwork,
  elements: ReadonlyArray<Element>,
  effectiveFloors: StackFloor[],
): Point3 | null {
  const context = ductRunContext(duct, elements, effectiveFloors);
  return context && ductRunTouchesPoint(context.run, context.unitPoint) ? context.unitPoint : null;
}

/**
 * Where the "Disconnected" chip goes for a duct whose run the topology check reports as loose:
 * the run's end nearest the unit, which is where the fix is. A run's far end in a room is never marked.
 */
export function looseDuctRunEndNearestUnit(
  duct: MechanicalVentilationDuctwork,
  elements: ReadonlyArray<Element>,
  effectiveFloors: StackFloor[],
): Point3 | null {
  const context = ductRunContext(duct, elements, effectiveFloors);
  if (!context || ductRunTouchesPoint(context.run, context.unitPoint)) return null;
  const warnings = collectMvhrDuctTopologyWarnings(context.roleDucts, {
    unitPoint: context.unitPoint,
    roles: [duct.duct_type],
  });
  if (!warnings.some((w) => w.kind === 'disconnected-role' || w.kind === 'role-not-connected-to-unit')) return null;
  return runEndNearest(context.run, [context.unitPoint]);
}

/** The run's free end (not a joint shared with another segment of the run) nearest any of `targets`. */
function runEndNearest(run: ReadonlyArray<Pick<Element, 'coordinates'>>, targets: Point3[]): Point3 | null {
  const freeEnds = run.flatMap((segment) =>
    ductEndpoints(segment)!.filter((end) =>
      !run.some((other) => other !== segment && ductEndpoints(other)!.some((p) => sameDuctPoint(p, end)))));
  const reach = (end: Point3) => Math.min(...targets.map((target) => distance3d(end, target)));
  return freeEnds.length === 0 ? null : freeEnds.reduce((best, end) => (reach(end) < reach(best) ? end : best));
}

type PlanPoint = { x: number; y: number };

/** Height above its storey's base a new MVHR terminal gets, whether drawn, added from the unit panel or auto-planned. */
const DEFAULT_DRAWN_MVHR_TERMINAL_HEIGHT_M = 2.4;

/**
 * Physical z of a new terminal on a storey whose base is `storeyBaseHeightM` (from
 * `calculateDerivedBaseHeight` over effective floors), which is also its exported
 * `mid_height_air_flow_path`.
 */
export function defaultMvhrTerminalZ(storeyBaseHeightM: number): number {
  return roundToTwoDecimals(storeyBaseHeightM + DEFAULT_DRAWN_MVHR_TERMINAL_HEIGHT_M);
}

/**
 * Clamped plan projection onto a segment, keeping the point's z. The store places hosted children
 * with it. A point already on the segment comes back unchanged, so re-projecting adds no float noise.
 */
export function projectPointToSegment(
  point: { x: number; y: number; z?: number },
  segment: readonly [Point3, Point3],
): Point3 {
  const [a, b] = segment;
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const v2 = vx * vx + vy * vy || 1;
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * vx + (point.y - a.y) * vy) / v2));
  const q = { x: a.x + t * vx, y: a.y + t * vy };
  const onSegment = Math.hypot(q.x - point.x, q.y - point.y) < 1e-9;
  return { x: onSegment ? point.x : q.x, y: onSegment ? point.y : q.y, z: point.z ?? a.z };
}

/**
 * A terminal hosted on `host` at `planPoint`, at the default terminal height on the host's storey.
 * The unit panel's add button and the auto-duct planner both build terminals with it; the store
 * projects the point onto the host on commit.
 */
export function hostedMvhrTerminalDraft(
  role: MvhrTerminalRole,
  unitName: string,
  host: Element,
  planPoint: PlanPoint,
  effectiveFloors: StackFloor[],
): Extract<ElementDraft, { type: 'MechanicalVentilationTerminal' }> {
  const z = defaultMvhrTerminalZ(calculateDerivedBaseHeight(getElementCanvasFloorZValue(host, effectiveFloors) ?? 0, effectiveFloors));
  return {
    name: '',
    type: 'MechanicalVentilationTerminal',
    terminal_type: role,
    parent_element: unitName,
    host_element: host.name,
    floorId: host.floorId,
    coordinates: [{ x: planPoint.x, y: planPoint.y, z }],
    isPlaceholder: false,
  };
}

/** HEM takes ductwork only for MVHR: extract to wet rooms, supply to habitable rooms, intake and exhaust. */
const MVHR_AUTO_DUCT_ROLES = {
  rooms: [{ role: 'extract', wet: true }, { role: 'supply', wet: false }] as Array<{ role: MvhrDuctRole; wet: boolean }>,
  terminals: ['intake', 'exhaust'] as MvhrTerminalRole[],
};

/** Run ends sit at least this far inside a room's boundary. */
const ROOM_END_CLEARANCE_M = 0.1;
/**
 * Each run's room end is shifted by this times (its index mod RUN_END_STAGGER_STEPS), so neighbouring
 * runs never share an elbow or end, and a large plan never pushes a point out of a small room.
 */
const RUN_END_STAGGER_M = 0.05;
const RUN_END_STAGGER_STEPS = 4;

function roomServedByRole(label: SpaceLabel, wet: boolean): boolean {
  const { increments } = resolveRoomTypeRule(label.room_type ?? '').rule;
  return wet ? increments.NumberOfWetRooms === 1 : increments.NumberOfHabitableRooms === 1;
}

function distanceToSegment(p: PlanPoint, a: PlanPoint, b: PlanPoint): number {
  const q = projectPointToSegment(p, [{ ...a, z: 0 }, { ...b, z: 0 }]);
  return Math.hypot(p.x - q.x, p.y - q.y);
}

/**
 * Where a run ends in a room, shifted by `stagger` on both axes: the label's vertex centroid, or,
 * for a concave room, the first fan triangle's centroid, whichever lands strictly inside with
 * ROOM_END_CLEARANCE_M to every edge. Null when none does.
 */
function pointInsideRoom(ring: PlanPoint[], stagger: number): PlanPoint | null {
  const candidates = [polygonPlanCentroid(ring)!];
  for (let i = 1; i + 1 < ring.length; i += 1) candidates.push(polygonPlanCentroid([ring[0]!, ring[i]!, ring[i + 1]!])!);
  for (const c of candidates) {
    const p = { x: roundToTwoDecimals(c.x + stagger), y: roundToTwoDecimals(c.y + stagger) };
    if (!pointInPolygon(p, ring)) continue;
    if (ring.every((a, i) => distanceToSegment(p, a, ring[(i + 1) % ring.length]!) >= ROOM_END_CLEARANCE_M)) return p;
  }
  return null;
}

/** Shorter duct legs than this are dropped: a near-axis end runs straight rather than dog-legging a few mm. */
const MIN_DUCT_LEG_M = 0.01;

/** A dog-leg leg shorter than this reads as clutter, so the run becomes the L that still meets the constrained end. */
const MIN_DOG_LEG_LEG_M = 0.3;

const otherAxis = (axis: PlanAxis): PlanAxis => (axis === 'x' ? 'y' : 'x');

/**
 * The orthogonal plan route (see `orthogonalBendPoints`) at `start`'s height, then a vertical leg
 * at `end` when it is higher or lower. A Z with a leg under MIN_DOG_LEG_LEG_M becomes the L that
 * meets the constrained end. Callers pass it through `withoutShortLegs`.
 */
function orthogonalRoute(start: Point3, end: Point3, startAxis?: PlanAxis, endAxis?: PlanAxis, jog = 0.5): Point3[] {
  let bends = orthogonalBendPoints(start, end, startAxis, endAxis, jog);
  const plan = [start, ...bends, end];
  if (bends.length === 2 && plan.some((q, i) => i > 0 && Math.hypot(q.x - plan[i - 1]!.x, q.y - plan[i - 1]!.y) < MIN_DOG_LEG_LEG_M)) {
    bends = orthogonalBendPoints(start, end, startAxis ?? otherAxis(endAxis!), endAxis ?? otherAxis(startAxis!));
  }
  return [start, ...bends.map((q) => ({ ...q, z: start.z })), { x: end.x, y: end.y, z: start.z }, end];
}

/** The nearer grid axis to a plan direction. */
function nearerAxis(dx: number, dy: number): PlanAxis {
  return Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
}

/** The axis a segment's plan normal is nearer to. */
function segmentNormalAxis(a: PlanPoint, b: PlanPoint): PlanAxis {
  // ponytail: diagonal hosts snap to the nearest grid axis, so the last leg is not truly
  // perpendicular; route a true off-grid final leg if bay-window hosts show it.
  return nearerAxis(b.y - a.y, a.x - b.x);
}

/**
 * The axis a duct must arrive at an existing terminal along: its host's normal, else its
 * orientation (compass degrees, 0 = +y), else free.
 */
function terminalAxis(terminal: MechanicalVentilationTerminal, elements: Element[]): PlanAxis | undefined {
  const host = elements.find((el) => el.name === terminal.host_element && isMvhrTerminalHost(el));
  if (host && host.coordinates?.length >= 2) return segmentNormalAxis(host.coordinates[0]!, host.coordinates[1]!);
  const orientation = finiteNumber(terminal.orientation360);
  if (orientation === undefined) return undefined;
  const radians = (orientation * Math.PI) / 180;
  return nearerAxis(Math.sin(radians), Math.cos(radians));
}

/**
 * The host a terminal placed at `point` goes on: the nearest outside wall or window of `candidates`
 * (the caller passes those on the storey drawn on), with the point projected onto it. A terminal
 * is always on the envelope, so a click off a wall still lands on the nearest one; null only when
 * there is none, and the terminal then asks for its orientation and pitch.
 */
export function nearestMvhrTerminalHost(
  point: PlanPoint,
  candidates: Iterable<Element>,
): { host: Element; point: PlanPoint } | null {
  let best: { host: Element; point: PlanPoint; distance: number } | null = null;
  for (const host of candidates) {
    if (!host || host.isPlaceholder || !isMvhrTerminalHost(host)) continue;
    const [a, b] = host.coordinates ?? [];
    if (!a || !b) continue;
    const foot = projectPointToSegment(point, [{ x: a.x, y: a.y, z: 0 }, { x: b.x, y: b.y, z: 0 }]);
    const distance = Math.hypot(foot.x - point.x, foot.y - point.y);
    if (!best || distance < best.distance) best = { host, point: foot, distance };
  }
  if (!best) return null;
  // Kept off the host's ends, as the unit panel and auto-duct place a terminal (terminalPointOnHost).
  const [a, b] = best.host.coordinates!;
  return { host: best.host, point: terminalPointOnHost(best.point, [{ x: a!.x, y: a!.y, z: 0 }, { x: b!.x, y: b!.y, z: 0 }]) };
}

/** New terminals sit at least this far from either end of their host. */
const TERMINAL_HOST_END_INSET_M = 0.5;

/**
 * Where a new terminal goes on its host: the foot of the unit on it, kept TERMINAL_HOST_END_INSET_M
 * from either end (a host shorter than twice that takes its midpoint), rounded to 2 dp. A diagonal
 * host then re-projects the rounded point so it lies on the host, where the store keeps it.
 */
function terminalPointOnHost(unitPoint: PlanPoint, segment: readonly [Point3, Point3]): PlanPoint {
  const [a, b] = segment;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const inset = Math.min(TERMINAL_HOST_END_INSET_M / (length || 1), 0.5);
  const foot = projectPointToSegment(unitPoint, segment);
  const t = Math.max(inset, Math.min(1 - inset, length ? Math.hypot(foot.x - a.x, foot.y - a.y) / length : 0.5));
  const rounded = { x: roundToTwoDecimals(a.x + t * (b.x - a.x)), y: roundToTwoDecimals(a.y + t * (b.y - a.y)) };
  const onHost = projectPointToSegment(rounded, segment);
  return { x: onHost.x, y: onHost.y };
}

/**
 * Auto-duct plan for one MVHR unit (other unit types get none): one radial run per wet room
 * (extract) and per habitable room (supply), from the unit point to a point inside the room's space
 * label, plus a run to an intake and an exhaust terminal. Room runs are an L, longer axis first; a
 * terminal run arrives along its host's normal, as a Z dog-leg when the terminal is off the unit's
 * axis (an L when a Z leg would be under MIN_DOG_LEG_LEG_M or a Z bend hits another run or terminal;
 * then a Z jogging at 0.45 or 0.55). Terminal points are all resolved before any terminal run, and
 * terminal runs plan first, so the room runs' stagger avoids them. Each segment is its own duct
 * draft; consecutive segments share exact endpoints so each run is one connected component touching
 * the unit, and runs share no vertex but the unit point (see RUN_END_STAGGER_M).
 *
 * Everything is in metres: the unit sits at its storey's base height. A room on another storey
 * gets its L at the unit's height and a riser at the room end up (or down) to the room storey's
 * base height; the riser belongs to the room's storey. A room's storey is its label's floor: the
 * floor whose zIndex is `label.storey` (spaceLabelStorey).
 *
 * A room whose space label already holds a free run end of that role on the room's storey is
 * skipped, as is a terminal role that already has a duct; an existing terminal without a duct gets
 * one ending on its point. Re-running only fills gaps. Output order is stable (rooms by id, then
 * terminals).
 * `effectiveFloors` carry effective storey heights (`withEffectiveStoreyHeights`) in store order.
 */
export function planAutoDucts(
  unit: MechanicalVentilation,
  elements: Element[],
  spaceLabels: readonly SpaceLabel[],
  effectiveFloors: StackFloor[],
): ElementDraft[] {
  const roles = unit.vent_type === 'MVHR' ? MVHR_AUTO_DUCT_ROLES : null;
  const unitPoint = networkPoint3(unit, effectiveFloors);
  const unitStorey = getElementCanvasFloorZValue(unit, effectiveFloors);
  const unitFloorId = effectiveFloors.find((floor) => floor.zIndex === unitStorey)?.id;
  if (!roles || !unitPoint || unitStorey === undefined || !unitFloorId) return [];

  const unitDucts = elements.filter(
    (el): el is MechanicalVentilationDuctwork =>
      el.type === 'MechanicalVentilationDuctwork' && !el.isPlaceholder && el.parent_element?.trim() === unit.name,
  );
  // Every duct vertex of this unit, existing or planned, bar the unit point: a new run may not
  // share one (a shared joint away from the unit is a topology warning or an overlap error).
  const takenPoints: Point3[] = [];
  for (const duct of unitDucts) {
    for (const q of ductEndpoints(duct) ?? []) if (!sameDuctPoint(q, unitPoint)) takenPoints.push(q);
  }
  const drafts: ElementDraft[] = [];
  const addRun = (role: MvhrDuctRole, points: Point3[], endFloorId = unitFloorId) => {
    for (let i = 0; i + 1 < points.length; i += 1) {
      const [a, b] = [points[i]!, points[i + 1]!];
      if (a.x === b.x && a.y === b.y && a.z === b.z) continue;
      const length = roundToTwoDecimals(distance3d(a, b));
      drafts.push({
        name: '',
        type: 'MechanicalVentilationDuctwork',
        duct_type: role,
        parent_element: unit.name,
        // Legs at the unit's height belong to its storey; a riser to the room's.
        floorId: a.z === unitPoint.z && b.z === unitPoint.z ? unitFloorId : endFloorId,
        coordinates: [a, b],
        length,
        isPlaceholder: false,
      });
      takenPoints.push(b);
    }
  };

  const terminals = elements.filter(
    (el): el is MechanicalVentilationTerminal => el.type === 'MechanicalVentilationTerminal' && !el.isPlaceholder,
  );
  const takenHosts = new Set(terminals.map((terminal) => terminal.host_element));
  const freeHosts = elements
    .flatMap((host) => {
      if (
        host.isPlaceholder || !isMvhrTerminalHost(host) || !(host.coordinates?.length >= 2) ||
        takenHosts.has(host.name) || getElementCanvasFloorZValue(host, effectiveFloors) !== unitStorey
      ) return [];
      const segment = [host.coordinates[0]!, host.coordinates[1]!] as const;
      const point = projectPointToSegment(unitPoint, segment);
      return [{ host, segment, distance: Math.hypot(point.x - unitPoint.x, point.y - unitPoint.y) }];
    })
    .sort((a, b) => a.distance - b.distance || (a.host.name < b.host.name ? -1 : a.host.name > b.host.name ? 1 : 0));
  const ownTerminalByRole = new Map(
    terminals.filter((terminal) => terminal.parent_element?.trim() === unit.name).map((terminal) => [terminal.terminal_type, terminal]),
  );

  // Every terminal role's end point is resolved before any terminal run routes, so no run's bend
  // or elbow lands on another terminal's end: existing terminals first, then new ones on the
  // nearest free host whose terminal point is not already reserved (a window colinear with its
  // wall would otherwise give intake and exhaust the same point). Any existing terminal's point,
  // ducted or not, is held too, so a re-run never lands a new terminal on one.
  type TerminalEnd = { role: MvhrTerminalRole; point?: Point3; axis?: PlanAxis; terminal?: ElementDraft };
  const terminalEnds: TerminalEnd[] = [];
  for (const role of roles.terminals) {
    if (unitDucts.some((duct) => duct.duct_type === role)) continue;
    const existing = ownTerminalByRole.get(role);
    if (!existing) { terminalEnds.push({ role }); continue; }
    // A terminal on another storey is out of reach for now: no duct to it, and no second terminal.
    if (getElementCanvasFloorZValue(existing, effectiveFloors) !== unitStorey) continue;
    const point = getTerminalPoint(existing);
    if (point) terminalEnds.push({ role, point, axis: terminalAxis(existing, elements) });
  }
  const reserved = terminalEnds.flatMap(({ point }) => (point ? [point] : []));
  // In plan, on the unit's storey: two terminals at one plan point share their risers' foot.
  const held = terminals
    .filter((terminal) => getElementCanvasFloorZValue(terminal, effectiveFloors) === unitStorey)
    .flatMap((terminal) => getTerminalPoint(terminal) ?? []);
  for (const end of terminalEnds) {
    while (!end.point && freeHosts.length > 0) {
      const next = freeHosts.shift()!;
      const terminal = hostedMvhrTerminalDraft(end.role, unit.name, next.host, terminalPointOnHost(unitPoint, next.segment), effectiveFloors);
      // The duct ends on the terminal's own point, which already lies on the host, so the store keeps it.
      const point = terminal.coordinates[0] as Point3;
      if ([...held, ...reserved].some((q) => sameDuctPoint({ ...q, z: point.z }, point))) continue;
      Object.assign(end, { point, axis: segmentNormalAxis(...next.segment), terminal });
      reserved.push(point);
    }
  }

  // Terminal runs plan first, so the room runs' stagger steers clear of their vertices. Candidates
  // that still arrive along `axis`: the Z at half way, the L, then the Z jogging a little either side.
  // Another terminal's end is reserved in plan, at any height: its run's riser foot sits below it.
  const terminalRun = (end: Point3, axis: PlanAxis | undefined) => {
    const collides = (run: Point3[]) => run.slice(1).some((q) =>
      takenPoints.some((t) => sameDuctPoint(q, t)) || reserved.some((r) => r !== end && sameDuctPoint(q, { ...r, z: q.z })));
    const routes = axis
      ? [
        orthogonalRoute(unitPoint, end, undefined, axis),
        orthogonalRoute(unitPoint, end, otherAxis(axis), axis),
        orthogonalRoute(unitPoint, end, undefined, axis, 0.45),
        orthogonalRoute(unitPoint, end, undefined, axis, 0.55),
      ]
      : [orthogonalRoute(unitPoint, end)];
    const candidates = routes.map((route) => withoutShortLegs(route, MIN_DUCT_LEG_M));
    // ponytail: when every candidate collides the first is kept, and the topology warning asks for a
    // hand fix (seen when a sub-0.6 m offset collapses every candidate to one L); re-pick the host if
    // real models hit that.
    return candidates.find((run) => run && !collides(run)) ?? candidates[0];
  };
  for (const { role, point, axis, terminal } of terminalEnds) {
    const run = point && terminalRun(point, axis);
    if (!run) continue;
    addRun(role, run);
    if (terminal) drafts.push(terminal);
  }
  const terminalDraftCount = drafts.length;

  const labels = spaceLabels
    .flatMap((label) => {
      const floor = effectiveFloors.find((candidate) => candidate.zIndex === label.storey);
      return floor ? [{ label, floor, z: calculateDerivedBaseHeight(floor.zIndex, effectiveFloors) }] : [];
    })
    .sort((a, b) => (a.label.id < b.label.id ? -1 : a.label.id > b.label.id ? 1 : 0));
  let runIndex = 0;
  for (const { role, wet } of roles.rooms) {
    const roleDucts = unitDucts.filter((duct) => duct.duct_type === role);
    const ends = roleDucts.map((duct) => ductEndpoints(duct));
    // Free run ends with their duct's storey: not the unit point, and not a joint or elbow shared with another duct of the role.
    const freeEnds: Array<{ end: Point3; storey: number | undefined }> = [];
    roleDucts.forEach((duct, i) => {
      for (const end of ends[i] ?? []) {
        if (sameDuctPoint(end, unitPoint) || ends.some((other, j) => j !== i && other?.some((q) => sameDuctPoint(q, end)))) continue;
        freeEnds.push({ end, storey: getElementCanvasFloorZValue(duct, effectiveFloors) });
      }
    });
    for (const { label, floor, z } of labels) {
      if (!roomServedByRole(label, wet)) continue;
      // Every candidate room takes an index, served or not, so a re-run staggers exactly as the first plan did.
      const index = runIndex++;
      const ring = (label.coordinates ?? []).map((p) => ({ x: p.x, y: p.y }));
      if (ring.length < 3 || freeEnds.some(({ end, storey }) => storey === floor.zIndex && pointInPolygon(end, ring))) continue;
      // The first stagger whose run shares no vertex with another run. Stacked rooms on different
      // storeys share a centroid, so their runs would otherwise coincide on the unit's storey.
      // ponytail: a room whose every stagger collides is left for hand drawing; never seen in practice.
      for (let bump = 0; bump < RUN_END_STAGGER_STEPS; bump += 1) {
        const target = pointInsideRoom(ring, RUN_END_STAGGER_M * ((index + bump) % RUN_END_STAGGER_STEPS));
        // No interior point, or the unit sits on it: nothing sensible to route.
        if (!target || Math.hypot(target.x - unitPoint.x, target.y - unitPoint.y) < ROOM_END_CLEARANCE_M) break;
        const run = withoutShortLegs(orthogonalRoute(unitPoint, { ...target, z }), MIN_DUCT_LEG_M)!;
        if (run.slice(1).some((q) => takenPoints.some((t) => sameDuctPoint(q, t)))) continue;
        addRun(role, run, floor.id);
        break;
      }
    }
  }
  return [...drafts.slice(terminalDraftCount), ...drafts.slice(0, terminalDraftCount)];
}

export type PrimaryPipeworkPair = { heatSource: Element; cylinder: Element; heatSourcePoint: Point3; cylinderPoint: Point3 };

/** `primaryPipeworkPlantPairs` with both plant points in metres; pairs missing a point are dropped. */
export function primaryPipeworkPairs(elements: ReadonlyArray<Element>, effectiveFloors: StackFloor[]): PrimaryPipeworkPair[] {
  return primaryPipeworkPlantPairs(elements).flatMap(({ heatSource, cylinder }) => {
    const heatSourcePoint = networkPoint3(heatSource, effectiveFloors);
    const cylinderPoint = networkPoint3(cylinder, effectiveFloors);
    return heatSourcePoint && cylinderPoint ? [{ heatSource, cylinder, heatSourcePoint, cylinderPoint }] : [];
  });
}

/** Primary pipes as the CSV exports them: placeholders included. */
function primaryPipes(elements: ReadonlyArray<Element>): WaterPipework[] {
  return elements.filter((el): el is WaterPipework => el.type === 'WaterPipework' && (el.pipework_type ?? 'primary') === 'primary');
}

/** HEM's minimum primary pipe length (`Tank.primary_pipework.items.length` in input_fhs.schema.json). */
const MIN_PRIMARY_PIPE_M = 0.05;
/** A point this close to the footprint boundary counts as inside: the pipe runs in the wall line. */
const FOOTPRINT_BOUNDARY_TOLERANCE_M = 0.01;

/**
 * The dwelling footprint in plan: the lowest ground floor polygons, else (a flat) the lowest
 * horizontal adjacent-conditioned polygons, as for the FHS length and width.
 */
function dwellingFootprintRings(elements: Element[]): PlanPoint[][] {
  const ground = extractGroundFootprintOuterRings(elements);
  return ground.length > 0 ? ground : extractAdjacentConditionedFootprintOuterRings(elements);
}

function insideFootprint(p: PlanPoint, rings: PlanPoint[][]): boolean {
  return rings.some((ring) => pointInPolygon(p, ring) ||
    ring.some((a, i) => distanceToSegment(p, a, ring[(i + 1) % ring.length]!) <= FOOTPRINT_BOUNDARY_TOLERANCE_M));
}

/**
 * `points` with interior points dropped until every leg is at least `min` long. A short leg loses
 * its interior ends, so a dog-leg's tiny jog collapses to one straight-ish run and an L's short leg
 * joins its neighbour. The ends stay exact, and so does a riser's foot (a riser stays vertical
 * unless it is itself short). Null when the whole run is shorter than `min`.
 */
function withoutShortLegs(points: Point3[], min: number): Point3[] | null {
  const pts = points.filter((p, i) => i === 0 || distance3d(p, points[i - 1]!) > 0);
  const kept = (k: number) => k === 0 || k === pts.length - 1 || (pts[k + 1]!.x === pts[k]!.x && pts[k + 1]!.y === pts[k]!.y);
  for (let i = 0; i + 1 < pts.length;) {
    if (distance3d(pts[i]!, pts[i + 1]!) >= min) { i += 1; continue; }
    if (pts.length === 2) return null;
    const drop = [i + 1, i].filter((k) => !kept(k));
    // Both ends kept (a short first leg into a riser foot, or a short riser): drop the interior one.
    for (const k of drop.length > 0 ? drop : [i + 1 === pts.length - 1 ? i : i + 1]) pts.splice(k, 1);
    i = Math.max(0, i - 1);
  }
  return pts;
}

/**
 * A heat source outside the footprint leaves along the normal of its nearest footprint edge and
 * jogs halfway between that edge and the cylinder. Facing a wall, the external leg is just the
 * stand-off. Inside, both ends are free (an L).
 */
function primaryPipeRoute(start: Point3, end: Point3, rings: PlanPoint[][]): Point3[] {
  if (insideFootprint(start, rings)) return orthogonalRoute(start, end);
  // ponytail: one route, no search. Beyond a footprint corner or in the notch of an L-shaped
  // footprint the external run is longer than the stand-off; score candidate routes by external
  // length if that shows up.
  const edges = rings.flatMap((ring) => ring.map((a, i) => [a, ring[(i + 1) % ring.length]!] as const));
  const [a, b] = edges.reduce((best, edge) =>
    (distanceToSegment(start, ...edge) < distanceToSegment(start, ...best) ? edge : best));
  const axis = segmentNormalAxis(a, b);
  const edgeAt = projectPointToSegment(start, [{ ...a, z: 0 }, { ...b, z: 0 }])[axis];
  const along = end[axis] - start[axis];
  const jog = along === 0 ? 0.5 : Math.max(0, Math.min(1, ((edgeAt + end[axis]) / 2 - start[axis]) / along));
  return orthogonalRoute(start, end, axis, undefined, jog);
}

type PipePiece = { a: Point3; b: Point3; location: 'internal' | 'external' };

/**
 * `a`→`b` split where its plan projection crosses a footprint edge, each piece `internal` when its
 * plan midpoint is inside the footprint (or on its boundary). Adjacent pieces of one location join,
 * and a piece shorter than MIN_PRIMARY_PIPE_M joins its neighbour, taking the neighbour's location.
 */
function splitAtFootprint(a: Point3, b: Point3, rings: PlanPoint[][]): PipePiece[] {
  const ts = [0, 1];
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  for (const ring of rings) {
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length]!;
      const [ex, ey] = [q.x - p.x, q.y - p.y];
      const denom = dx * ey - dy * ex;
      if (denom === 0) return; // Parallel (or a vertical leg): no crossing point.
      const t = ((p.x - a.x) * ey - (p.y - a.y) * ex) / denom;
      const u = ((p.x - a.x) * dy - (p.y - a.y) * dx) / denom;
      if (t > 1e-9 && t < 1 - 1e-9 && u >= 0 && u <= 1) ts.push(t);
    });
  }
  const at = (t: number): Point3 => (t === 0 ? a : t === 1 ? b : { x: a.x + t * dx, y: a.y + t * dy, z: a.z + t * (b.z - a.z) });
  const sorted = [...new Set(ts)].sort((m, n) => m - n);
  const pieces: PipePiece[] = sorted.slice(1).map((t, i) => {
    const [p, q] = [at(sorted[i]!), at(t)];
    return { a: p, b: q, location: insideFootprint({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, rings) ? 'internal' : 'external' };
  });
  // Each join restarts the scan, so the result settles whatever order pieces join in.
  for (let i = 0; i < pieces.length;) {
    const [prev, piece] = [pieces[i - 1], pieces[i]!];
    if (prev?.location === piece.location) {
      pieces.splice(i - 1, 2, { ...prev, b: piece.b });
      i = 0;
    } else if (pieces.length > 1 && distance3d(piece.a, piece.b) < MIN_PRIMARY_PIPE_M) {
      const neighbour = prev ? i - 1 : 1;
      const [first, second] = [Math.min(i, neighbour), Math.max(i, neighbour)];
      pieces.splice(first, 2, { a: pieces[first]!.a, b: pieces[second]!.b, location: pieces[neighbour]!.location });
      i = 0;
    } else {
      i += 1;
    }
  }
  return pieces;
}

/**
 * Auto-pipe plan per pair: primary pipework from each heat source to each cylinder it heats (see
 * `primaryPipeworkPlantPairs`; a combi has no cylinder, so nothing). One orthogonal route at the
 * heat source's height (see `primaryPipeRoute`), then a riser at the cylinder when it is on another
 * storey, as `planAutoDucts` routes. Runs start and end exactly on the two plant points. A leg
 * shorter than HEM's 0.05 m minimum joins its neighbour, and each leg is split where it crosses the
 * dwelling footprint, so every pipe draft has one `location` and is at least 0.05 m; a pair closer
 * than that gets nothing. The HEM pipe fields (diameters, insulation, contents) come from the defaults'
 * primary pipework at merge, as for drawn pipes.
 *
 * Primary rows have no parent and the model transform attaches every one to every storage tank and smart hot water tank (so
 * several cylinders each get every pair's pipes, an existing transform limit); once any primary
 * pipe exists, placeholders included, the user owns that network and the plan is empty (a loose
 * one is fixed with Snap). Without a footprint the location can't be derived, so the plan is empty
 * too. Output order is stable (pairs by id). `effectiveFloors` carry effective storey heights.
 *
 * The drafts are drawn pipework: the converter takes each one's length as stated. Its own
 * `derive_primary_pipework` (vulcan-model-transform `epc_mappings.rs`) gives a default pipe only to a
 * cylinder with no primary pipe stated or drawn, so the two never measure the same pipe.
 */
export function planPrimaryPipeworkByPair(
  elements: Element[],
  effectiveFloors: StackFloor[],
): Array<{ pair: PrimaryPipeworkPair; drafts: ElementDraft[] }> {
  const rings = dwellingFootprintRings(elements);
  if (rings.length === 0 || primaryPipes(elements).length > 0) return [];
  const floorIdOf = (el: Element) => effectiveFloors.find((floor) => floor.zIndex === getElementCanvasFloorZValue(el, effectiveFloors))?.id;
  const runs: Array<{ pair: PrimaryPipeworkPair; drafts: ElementDraft[] }> = [];
  for (const pair of primaryPipeworkPairs(elements, effectiveFloors)) {
    const { heatSourcePoint: start, cylinderPoint: end } = pair;
    const [startFloorId, endFloorId] = [floorIdOf(pair.heatSource), floorIdOf(pair.cylinder)];
    const points = withoutShortLegs(primaryPipeRoute(start, end, rings), MIN_PRIMARY_PIPE_M);
    if (!startFloorId || !endFloorId || !points) continue;
    const drafts: ElementDraft[] = [];
    for (let i = 0; i + 1 < points.length; i += 1) {
      const [a, b] = [points[i]!, points[i + 1]!];
      for (const piece of splitAtFootprint(a, b, rings)) {
        drafts.push({
          name: '',
          type: 'WaterPipework',
          pipework_type: 'primary',
          location: piece.location,
          simplified_pipework: false,
          parent_element: null,
          // Legs at the heat source's height belong to its storey; a riser to the cylinder's.
          floorId: a.z === start.z && b.z === start.z ? startFloorId : endFloorId,
          coordinates: [piece.a, piece.b],
          length: roundToTwoDecimals(distance3d(piece.a, piece.b)),
          isPlaceholder: false,
        });
      }
    }
    runs.push({ pair, drafts });
  }
  return runs;
}

/**
 * What a pipe drawn with the pipework tool starts with, as the auto-pipe's pipes do: primary
 * pipework, inside or outside by where its plan midpoint is against the dwelling footprint. No
 * location without a footprint: the pipe then asks for it.
 */
export function drawnPipeDefaults(
  coordinates: readonly Point3[],
  elements: Element[],
): { pipework_type: 'primary'; location?: 'internal' | 'external' } {
  const rings = dwellingFootprintRings(elements);
  const [a, b] = [coordinates[0], coordinates[coordinates.length - 1]];
  if (rings.length === 0 || !a || !b) return { pipework_type: 'primary' };
  const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  return { pipework_type: 'primary', location: insideFootprint(middle, rings) ? 'internal' : 'external' };
}

/** `planPrimaryPipeworkByPair`'s drafts, flat. */
export function planPrimaryPipework(elements: Element[], effectiveFloors: StackFloor[]): ElementDraft[] {
  return planPrimaryPipeworkByPair(elements, effectiveFloors).flatMap((run) => run.drafts);
}

/** Whether the primary pipe's run reaches both the heat source and the cylinder of some pair. */
export function primaryPipeJoinsPlant(
  pipe: Element,
  elements: ReadonlyArray<Element>,
  effectiveFloors: StackFloor[],
): boolean {
  if (pipe.type !== 'WaterPipework' || (pipe.pipework_type ?? 'primary') !== 'primary') return false;
  const run = ductEndpointRuns(primaryPipes(elements)).find((r) => r.some((p) => p.id === pipe.id));
  return !!run && primaryPipeworkPairs(elements, effectiveFloors)
    .some((pair) => ductRunTouchesPoint(run, pair.heatSourcePoint) && ductRunTouchesPoint(run, pair.cylinderPoint));
}

/**
 * Why a primary pipe's run is loose: it does not reach both the heat source and the cylinder of any
 * pair. `looseEnd` is the run's free end nearest the plant it misses (the chip goes there). Null for
 * a connected run, a non-primary pipe, or a model with no heat source and cylinder pair.
 */
export function primaryPipeRunGap(
  pipe: Element,
  elements: ReadonlyArray<Element>,
  effectiveFloors: StackFloor[],
): { message: string; looseEnd: Point3 | null } | null {
  if (pipe.type !== 'WaterPipework' || pipe.isPlaceholder || (pipe.pipework_type ?? 'primary') !== 'primary') return null;
  const pairs = primaryPipeworkPairs(elements, effectiveFloors);
  const run = pairs.length > 0 ? ductEndpointRuns(primaryPipes(elements)).find((r) => r.some((p) => p.id === pipe.id)) : undefined;
  if (!run) return null;
  const reaches = (point: Point3) => ductRunTouchesPoint(run, point);
  if (pairs.some((pair) => reaches(pair.heatSourcePoint) && reaches(pair.cylinderPoint))) return null;
  const pair = pairs.find((p) => reaches(p.heatSourcePoint) || reaches(p.cylinderPoint)) ?? pairs[0]!;
  const missed = ([[pair.heatSource, pair.heatSourcePoint], [pair.cylinder, pair.cylinderPoint]] as const)
    .filter(([, point]) => !reaches(point));
  return {
    message: `Primary pipework run is not connected to ${missed.map(([el]) => el.name).join(' and ')}`,
    looseEnd: runEndNearest(run, missed.map(([, point]) => point)),
  };
}
