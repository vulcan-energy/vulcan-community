// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element, Floor } from '../geometry/types';
import type { TargetSystemDefaults } from '../types/buildErrors';
import { WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR } from './overrideProvenance';
import { encodePointerToken } from './schemaRefResolver';

/** The window's storey (canvas floor), by its points, else its floor. */
export function resolveElementStorey(
  element: Pick<Element, 'coordinates' | 'floorId'>,
  floors: Pick<Floor, 'id' | 'zIndex'>[] = [],
): number | undefined {
  const z = element.coordinates?.[0]?.z;
  if (typeof z === 'number' && Number.isFinite(z)) {
    return Math.floor(z);
  }

  const floorId = typeof element.floorId === 'string' ? element.floorId.trim() : '';
  if (!floorId) return undefined;

  const floor = floors.find((f) => f.id === floorId);
  if (floor) return floor.zIndex;

  const numeric = Number(floorId);
  return Number.isFinite(numeric) ? Math.floor(numeric) : undefined;
}

function readExtraJson(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * The security risk that the converter gives a window nobody chose one for (`storey_security_risk`): Yes on the building's ground floor
 * (`ground`, `groundFloors`) or below it.
 */
export const storeySecurityRisk = (element: Pick<Element, 'coordinates' | 'floorId'>, floors: Pick<Floor, 'id' | 'zIndex'>[], ground: number): boolean =>
  (resolveElementStorey(element, floors) ?? Infinity) <= ground;

/**
 * Whether the user chose a window's security risk, from its typed flag and its saved marker: the flag,
 * else the marker while no flag is typed (a typed false is a reset to the default).
 */
export function securityRiskChosen(flag: unknown, marker: unknown): boolean {
  const { positiveSense } = WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR;
  return flag === positiveSense || (flag === undefined && marker === positiveSense);
}

/** `securityRiskChosen` for a window element. */
export function isSecurityRiskChosen(element: Element): boolean {
  return securityRiskChosen(element[WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.flag], readExtraJson(element.extra_json)[WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.key]);
}

/** The mark of an earlier editor. It went on values that nobody picked too, so it shows no choice. */
export const OLD_SECURITY_RISK_MARK = '_window_security_risk_user_override';

/** A window's extra_json, or a dormer's window values, with no security risk unless `chosen`, and with no old mark; `extra` itself when it has neither. */
export function withoutUnchosenRisk<T extends Readonly<Record<string, unknown>>>(extra: T, chosen: boolean): T {
  const gone = [OLD_SECURITY_RISK_MARK, ...(chosen ? [] : [WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.key, 'security_risk'])].filter((key) => extra[key] !== undefined);
  return gone.length ? Object.fromEntries(Object.entries(extra).filter(([key]) => !gone.includes(key))) as T : extra;
}

/**
 * The element with no security risk of its own, unless the assessor chose one: the converter then gives it (`targetSecurityRisk`).
 * A choice is only what its writer marks as one (the field, one window or several; a dormer's; a copy or carry of a chosen
 * one): a value alone is never read as a choice.
 */
export function withoutUnchosenSecurityRisk(element: Element): Element {
  if (element.type !== 'BuildingElementTransparent') return element;
  const extra = readExtraJson(element.extra_json);
  const kept = withoutUnchosenRisk(extra, isSecurityRiskChosen(element));
  return kept === extra ? element : { ...element, extra_json: kept };
}

/** A window's fields that follow something else while blank, or while not chosen. */
export type WindowSourceField = 'u_value' | 'g_value' | 'frame_area_fraction' | 'security_risk';
/** A value a window takes, and what gives it ("the glazing type"); no `from` is the target's default. */
export type WindowSource<F extends WindowSourceField = WindowSourceField> = Readonly<{ value: F extends 'security_risk' ? boolean : number; from?: string }>;

/**
 * The value a window takes for `field` when it states none, and what gives it, as the converter works it out
 * (`hemie.rs` `window_construction`, `hemie_security.rs`): for the blank field, and for the chip that goes back to it when
 * the window states its own. The one owner, on one window or several. Undefined where the run takes none, such as the
 * g-value of a window in a party wall.
 */
export function windowSourceValue<F extends WindowSourceField>(
  derived: TargetSystemDefaults['derived'] | undefined,
  element: Element,
  field: F,
): WindowSource<F> | undefined {
  const path = `/Window Elements/${encodePointerToken(element.name)}`;
  const found = derived?.find((d) => d.path === path && d.field === field);
  return typeof found?.value === (field === 'security_risk' ? 'boolean' : 'number') ? { value: found!.value, from: found!.from } as WindowSource<F> : undefined;
}

/** The security risk the target derives for a window the user has not chosen (`hemie_security.rs`), with its source. */
export function targetSecurityRisk(
  derived: TargetSystemDefaults['derived'] | undefined,
  element: Element,
): WindowSource<'security_risk'> | undefined {
  return isSecurityRiskChosen(element) ? undefined : windowSourceValue(derived, element, 'security_risk');
}

/** The security risk a window shows, and the run takes: the target's value for one not chosen, else the stored value. */
export function shownSecurityRisk(element: Element, target: Readonly<{ value: boolean }> | undefined): boolean | undefined {
  if (target) return target.value;
  const stored = readExtraJson(element.extra_json).security_risk;
  return typeof stored === 'boolean' ? stored : undefined;
}
