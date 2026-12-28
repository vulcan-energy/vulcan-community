// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { GeometryDetailedJunctionSolverContribution } from '../../../../geometry-editor-host/src/inspectorContributions';
import type { Element, Floor, ThermalBridgeLinear, ThermalBridgePoint, Zone } from '../types';
import { hasOutdatedCalculatedPsi, isConstructionDetailPsi, solveOfCalculatedPsi } from './calculatedPsi';
import { baseLinearPsiForJunction, getPApportionedLinearPsiForEditor } from './linearTbPsi';
import { linearTbSegmentLengthM } from './tbLinkage';

/** The junction types of Table 3.7 as a list of many of them reads, the parts that meet by their plain names. */
export const JUNCTION_PLAIN_NAMES: Readonly<Record<string, string>> = {
  E1: 'Lintels, perforated steel', E2: 'Lintels, other', E3: 'Sills', E4: 'Window and door sides',
  E5: 'Ground floor at outside wall', E6: 'Upper floor at outside wall', E7: 'Party floor at outside wall',
  E8: 'Balcony', E9: 'Balcony between homes', E10: 'Eaves', E11: 'Eaves, insulated in the slope',
  E12: 'Gable', E13: 'Gable, insulated in the slope', E14: 'Flat roof edge', E15: 'Flat roof with parapet',
  E16: 'Outer corners', E17: 'Inner corners', E18: 'Party wall at outside wall', E19: 'Ground floor at outside wall, inverted',
  E20: 'Exposed floor at outside wall', E21: 'Exposed floor at outside wall, inverted', E22: 'Basement floor',
  E23: 'Balcony through the insulation', E24: 'Eaves, inverted', E25: 'Staggered party wall',
  P1: 'Party wall at ground floor', P2: 'Party wall at upper floor', P3: 'Party wall at party floor',
  P4: 'Party wall at roof', P5: 'Party wall at roof, insulated in the slope', P6: 'Party wall at ground floor, inverted',
  P7: 'Party wall at exposed floor', P8: 'Party wall at exposed floor, inverted',
  R1: 'Roof window heads', R2: 'Roof window sills', R3: 'Roof window sides', R4: 'Ridge', R5: 'Ridge, inverted',
  R6: 'Flat ceiling', R7: 'Flat ceiling, inverted', R8: 'Roof at wall, insulated in the slope',
  R9: 'Roof at wall, flat ceiling', R10: 'Hips, valleys and other roof junctions', R11: 'Rooflight kerbs',
};

type PsiSource = 'Default' | 'Detail pack' | 'ψ file' | 'Typed' | 'Calculated' | 'Calculated, out of date' | 'Required';

type PsiModel = Readonly<{
  elementsById: Record<string, Element>;
  floors: Floor[];
  globalOrientationOffset: number;
  junctionPsiDefaultsMap: Record<string, number>;
}>;

/** One distinct junction: its lines have one type, one ψ, one source and, where a host compares them, the same build-ups. */
export type PsiRow = Readonly<{
  bridges: readonly Element[];
  name: string;
  code?: string;
  length?: number;
  psi?: number;
  source: PsiSource;
  /** W/K; absent when a bridge has no value. */
  heatLoss?: number;
}>;

const codeOf = (bridge: ThermalBridgeLinear): string => {
  const code = bridge.extra_json?.junction_type;
  return typeof code === 'string' ? code.trim() : '';
};

function psiSourceOf(bridge: ThermalBridgeLinear, model: PsiModel, solver: GeometryDetailedJunctionSolverContribution | null): PsiSource {
  const psi = bridge.linear_thermal_transmittance;
  if (typeof psi !== 'number' || !Number.isFinite(psi)) return 'Required';
  if (solveOfCalculatedPsi(bridge)) {
    return hasOutdatedCalculatedPsi(bridge) || solver?.changedSinceCalculation(bridge, model) ? 'Calculated, out of date' : 'Calculated';
  }
  if (isConstructionDetailPsi(bridge)) return 'Detail pack';
  const code = codeOf(bridge);
  /** The whole value, or this home's share of it. */
  const isFrom = (values: Record<string, number> | null) =>
    [baseLinearPsiForJunction(code, values), getPApportionedLinearPsiForEditor(code, values, model.elementsById, bridge.extra_json)]
      .some((value) => value !== undefined && Math.abs(value - psi) < 1e-9);
  if (!code) return 'Typed';
  return isFrom(null) ? 'Default' : isFrom(model.junctionPsiDefaultsMap) ? 'ψ file' : 'Typed';
}

/** The W/K of one bridge; undefined when a value of it is blank. */
function heatLossOf(bridge: ThermalBridgeLinear | ThermalBridgePoint): number | undefined {
  const [value, length] = bridge.type === 'ThermalBridgePoint'
    ? [bridge.heat_transfer_coeff, 1] : [bridge.linear_thermal_transmittance, linearTbSegmentLengthM(bridge)];
  return Number.isFinite(value) && length !== undefined ? value * length : undefined;
}

/** The sum of the values; undefined when one is. */
const sumOf = (values: readonly (number | undefined)[]) =>
  values.reduce<number | undefined>((sum, value) => (sum === undefined || value === undefined ? undefined : sum + value), 0);

export const fixed = (value: number | undefined, digits: number, unit = ''): string =>
  (value === undefined ? '—' : `${value.toFixed(digits).replace(/^-(0\.0*)$/, '$1')}${unit}`);

/** What the bridges of the rows lose in the run. The converter leaves out those of a zone with simplified thermal bridging. */
export function psiTotalText(bridges: readonly Element[], zones: readonly Zone[], bridgingFromAgeBand: boolean): string {
  if (bridgingFromAgeBand) return 'These values are not used: the age band gives the thermal bridging.';
  const simplified = new Set(zones.filter((zone) => zone.simplifiedThermalBridging).map(({ id }) => id));
  const used = bridges.filter(({ zoneId }) => !zoneId || !simplified.has(zoneId)) as (ThermalBridgeLinear | ThermalBridgePoint)[];
  if (used.length === 0) return 'These values are not used: simplified thermal bridging is on.';
  const known = used.flatMap((bridge) => heatLossOf(bridge) ?? []);
  const blank = used.length - known.length;
  const blankText = blank === 0 ? '' : `${blank} ${blank === 1 ? 'bridge has' : 'bridges have'} no value.`;
  if (known.length === 0) return blankText;
  const total = `${fixed(sumOf(known), 1, ' W/K')} in total${simplified.size > 0 ? ', without the zones with simplified thermal bridging' : ''}`;
  return blankText ? `${blankText} The others lose ${total}.` : total;
}

/** The distinct junctions of the model, the biggest heat loss first, and one row for its point bridges. */
export function psiRows(model: PsiModel, solver: GeometryDetailedJunctionSolverContribution | null): PsiRow[] {
  const elements = Object.values(model.elementsById);
  const plain = new Map<string, { code: string; psi: number | undefined; source: PsiSource; bridges: ThermalBridgeLinear[] }>();
  for (const bridge of elements) {
    if (bridge.type !== 'ThermalBridgeLinear') continue;
    const source = psiSourceOf(bridge, model, solver);
    const psi = source === 'Required' ? undefined : bridge.linear_thermal_transmittance;
    const code = codeOf(bridge);
    const key = `${code}|${psi?.toFixed(6)}|${source}`;
    const group = plain.get(key);
    if (group) group.bridges.push(bridge);
    else plain.set(key, { code, psi, source, bridges: [bridge] });
  }
  const rows = [...plain.values()].flatMap(({ code, psi, source, bridges }) =>
    ((solver?.groupAlike(bridges, model) ?? [bridges]) as ThermalBridgeLinear[][]).map((alike): PsiRow => ({
      bridges: alike, name: JUNCTION_PLAIN_NAMES[code] ?? 'No junction type', code, psi, source,
      length: sumOf(alike.map(linearTbSegmentLengthM)), heatLoss: sumOf(alike.map(heatLossOf)),
    })));
  const points = elements.filter((element) => element.type === 'ThermalBridgePoint');
  for (const source of ['Typed', 'Required'] as const) {
    const bridges = points.filter((point) => (heatLossOf(point) === undefined) === (source === 'Required'));
    if (bridges.length > 0) rows.push({ bridges, name: 'Point bridges', source, heatLoss: sumOf(bridges.map(heatLossOf)) });
  }
  return rows.sort((a, b) => (b.heatLoss ?? -1e9) - (a.heatLoss ?? -1e9));
}
