// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { targetSchemaMode, type GeometrySchemaPort } from '../../../geometry-editor-host/src/schemaPort';
import type { Element } from '../geometry/types';
import type { ValidationResult } from '../geometry/validation/types';
import { getElementTypeDisplayName } from './displayNames';
import { atMostMessage } from './rangeMessage';
import { resolveFieldLabelContent } from './schemaDescriptionOverrides';

/** Vulcan's own limits for a bulk number whose element schema does not list the field it changes. */
export type BulkNumberBounds = { min?: number; max?: number; exclusiveMin?: boolean };

const boundsError = (key: string, value: number, { min, max, exclusiveMin }: BulkNumberBounds): string | undefined => {
  if (min !== undefined && (exclusiveMin ? value <= min : value < min)) {
    return `Enter a value of ${exclusiveMin ? 'more than' : 'at least'} ${min}.`;
  }
  if (max !== undefined && value > max) return atMostMessage(key, max);
  return undefined;
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Save's message without the element it names first (`validateElementCore`'s prefix). */
const withoutElementPrefix = (el: Element, message: string): string => {
  const name = typeof el.name === 'string' ? el.name.trim() : '';
  const prefix = `${name ? `${name} (${el.type})` : el.type}: `;
  return message.startsWith(prefix) ? message.slice(prefix.length) : message;
};

const elementName = (el: Element): string =>
  (typeof el.name === 'string' && el.name.trim()) || getElementTypeDisplayName(el.type);

/** Why the edit refuses this element, or undefined: Save's issue on the field the row edits, else `bounds`. */
function elementRefusal(
  port: GeometrySchemaPort,
  after: Element,
  key: string,
  value: number,
  validate: (el: Element) => ValidationResult,
  bounds?: BulkNumberBounds,
): string | undefined {
  const issue = validate(after).issues.find((item) => item.fieldKey === key);
  if (issue) return withoutElementPrefix(after, issue.message);
  if (!bounds) return undefined;
  const listed = port.availability === 'available'
    ? record(port.getElementSubschema(targetSchemaMode(port), after.type,
      port.getSchemaSubtypeForElementData(after.type, after as unknown as Record<string, unknown>))?.properties)
    : {};
  if (listed[key] !== undefined) return undefined;
  const error = boundsError(key, value, bounds);
  return error ? `${resolveFieldLabelContent(key, undefined, after.type)} — ${error}` : undefined;
}

/**
 * Why bulk edit refuses `value`, or undefined. Each selected element is checked as Save checks it
 * (`validate`, with the edit applied), on the field the row edits (`keyFor`) only: a value the edit
 * copies or leaves alone is not the assessor's to fix here. Where the element's schema does not list
 * that field (a window part, a light, shading), `bounds` checks the value. When only some elements
 * refuse, the message names the first of them.
 */
export function bulkNumberRefusal(
  port: GeometrySchemaPort,
  elements: readonly Element[],
  value: number,
  apply: (el: Element) => Element | null,
  validate: (el: Element) => ValidationResult,
  keyFor: (el: Element) => string,
  bounds?: BulkNumberBounds,
): string | undefined {
  let edited = 0;
  let refused: { el: Element; message: string } | undefined;
  let refusedCount = 0;
  for (const el of elements) {
    const after = apply(el);
    if (!after) continue;
    edited += 1;
    const message = elementRefusal(port, after, keyFor(el), value, validate, bounds);
    if (!message) continue;
    refusedCount += 1;
    refused ??= { el, message };
  }
  if (!refused) return undefined;
  return refusedCount === edited ? refused.message : `${elementName(refused.el)}: ${refused.message}`;
}
