// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { roundToTwoDecimals } from '../geometry/constants';
import type { Element, ElementType, ThermalBridgeLinear } from '../geometry/types';
import type { DrawMode } from '../hooks/useDrawingMode';
import {
  THERMAL_BRIDGE_PLAN_LEN_EPS_M,
  computeThermalBridgeLinearRunLengthM,
  inferThermalBridgeLineModeFromCoordinates,
  resolveThermalBridgeLineMode,
} from './thermalBridgeLinearGeometry';
import { readExplicitTbLineMode, type TbLineMode } from './thermalBridgeLineMode';

export const SERVICE_LINE_ELEMENT_TYPES = [
  'ThermalBridgeLinear',
  'WaterPipework',
  'MechanicalVentilationDuctwork',
] as const satisfies readonly ElementType[];

export function isServiceLineElementType(type: string): type is (typeof SERVICE_LINE_ELEMENT_TYPES)[number] {
  return (SERVICE_LINE_ELEMENT_TYPES as readonly string[]).includes(type);
}

export function isServiceLineDrawMode(mode: DrawMode): mode is 'tb-plan-line' | 'tb-vertical-line' | 'tb-slope-line' {
  return mode === 'tb-plan-line' || mode === 'tb-vertical-line' || mode === 'tb-slope-line';
}

export function serviceLineModeFromDrawMode(mode: DrawMode): TbLineMode {
  if (mode === 'tb-vertical-line') return 'vertical';
  if (mode === 'tb-slope-line') return 'slope';
  return 'plan';
}

export function serviceLineModeFromShapeValue(shape: string): TbLineMode {
  if (shape === 'tb-vertical-line') return 'vertical';
  if (shape === 'tb-slope-line') return 'slope';
  return 'plan';
}

export function serviceLineShapeValueForMode(mode: TbLineMode): 'tb-plan-line' | 'tb-vertical-line' | 'tb-slope-line' {
  if (mode === 'vertical') return 'tb-vertical-line';
  if (mode === 'slope') return 'tb-slope-line';
  return 'tb-plan-line';
}

type ServiceLine = Pick<Element, 'type' | 'coordinates' | 'extra_json'>;

/** Both ends at one point: nobody gave the line a length. */
export const serviceLineHasNoRun = (coordinates: Element['coordinates'] | undefined): boolean =>
  coordinates?.length === 2 && computeThermalBridgeLinearRunLengthM(coordinates) < THERMAL_BRIDGE_PLAN_LEN_EPS_M;

/**
 * A line's shape. A duct or a pipe takes it from its coordinates, where they show it: a line with no length, and a
 * level one made sloping, keep the shape that the assessor chose (`_tb_line_mode`).
 */
export function resolveServiceLineMode(line: ServiceLine): TbLineMode {
  if (line.type === 'ThermalBridgeLinear') return resolveThermalBridgeLineMode(line as ThermalBridgeLinear);
  const drawn = inferThermalBridgeLineModeFromCoordinates(line.coordinates);
  const chosen = readExplicitTbLineMode(line.extra_json);
  if (serviceLineHasNoRun(line.coordinates)) return chosen ?? drawn;
  return drawn === 'plan' && chosen === 'slope' ? 'slope' : drawn;
}

/** Whether the height at line end is a value of its own. A sloping line with no length has none yet: a second height alone would read as its length. */
export const serviceLineHasEndHeight = (line: ServiceLine): boolean => {
  const mode = resolveServiceLineMode(line);
  return mode === 'vertical' || (mode === 'slope' && !serviceLineHasNoRun(line.coordinates));
};

/** Whether that height is still to be given: both ends are at one height. */
export const serviceLineLacksEndHeight = (line: ServiceLine): boolean =>
  serviceLineHasEndHeight(line) && line.coordinates?.length === 2 && line.coordinates[0]!.z === line.coordinates[1]!.z;

/** The line with one end at height `z`. While the other height is not a value of its own, the whole line moves: a start height gives no length. */
export function setServiceLineEndHeight(line: ServiceLine, end: 0 | 1, z: number): Element['coordinates'] {
  const whole = !serviceLineHasEndHeight(line) || (end === 0 && serviceLineLacksEndHeight(line));
  return line.coordinates.map((point, index) => (whole || index === end ? { ...point, z: roundToTwoDecimals(z) } : { ...point }));
}

/** Asks for the rise of a sloping line that has both ends at one height: its length is not known without it. */
export const missingRiseMessage = (line: ServiceLine): string | null =>
  resolveServiceLineMode(line) === 'slope' && serviceLineLacksEndHeight(line)
    ? 'Enter a height at line end that differs from the start, or choose the Plan shape.'
    : null;

export function getServiceLineLengthFromCoordinates(
  coordinates: Array<{ x: number; y: number; z: number }> | undefined,
): number {
  if (!Array.isArray(coordinates) || coordinates.length !== 2) return 0;
  const [a, b] = coordinates;
  if (!a || !b) return 0;
  return roundToTwoDecimals(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
}

export function getServiceLinePlanLengthFromCoordinates(
  coordinates: Array<{ x: number; y: number; z: number }> | undefined,
): number {
  if (!Array.isArray(coordinates) || coordinates.length !== 2) return 0;
  const [a, b] = coordinates;
  if (!a || !b) return 0;
  return roundToTwoDecimals(Math.hypot(b.x - a.x, b.y - a.y));
}

export function applyServiceLinePlanLengthToCoordinates(
  coordinates: Array<{ x: number; y: number; z: number }> | undefined,
  planLengthM: number,
): Array<{ x: number; y: number; z: number }> | undefined {
  if (!Array.isArray(coordinates) || coordinates.length !== 2) return undefined;
  if (!Number.isFinite(planLengthM) || planLengthM <= 0) return undefined;
  const [a, b] = coordinates;
  if (!a || !b) return undefined;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const currentPlanLength = Math.hypot(dx, dy);
  if (currentPlanLength <= Number.EPSILON) return undefined;
  const scale = planLengthM / currentPlanLength;
  return [
    {
      x: roundToTwoDecimals(a.x),
      y: roundToTwoDecimals(a.y),
      z: roundToTwoDecimals(a.z),
    },
    {
      x: roundToTwoDecimals(a.x + dx * scale),
      y: roundToTwoDecimals(a.y + dy * scale),
      z: roundToTwoDecimals(b.z),
    },
  ];
}

/** The line as drawn, level: a click gives no height, so a vertical line (one point) has no length and a sloping one no rise until the assessor enters it. */
export function createServiceLineCoordinates(
  start: { x: number; y: number },
  end: { x: number; y: number },
  physicalZ: number,
): Array<{ x: number; y: number; z: number }> {
  return [start, end].map(({ x, y }) => ({
    x: roundToTwoDecimals(x),
    y: roundToTwoDecimals(y),
    z: roundToTwoDecimals(physicalZ),
  }));
}
