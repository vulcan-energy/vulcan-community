// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ElementDraft, ElementType } from '../types';
import type { IssueFix } from '../../types/buildErrors';

/** Elements a missing-element CTA creates in one history step (Part F vents, auto-ducts). */
export interface BatchPlan {
  drafts: ElementDraft[];
  /** Display string e.g. "3 air vents (200 cm² total)". */
  summary: string;
}

export interface MissingElement {
  type: ElementType;
  zoneId?: string;
  requiredBy: 'schema' | 'fhs' | 'compliance';
  path: string;
  message: string;
  /** Short label shown on the Elements panel pill (e.g. “Space heating”, “Other outlet”). */
  pillQualifier?: string;
  /**
   * The run fails without it, whether or not the live target check says so (the FHS run's own
   * preprocessing checks more than the converter does). A row without it is recommended unless a
   * run blocker is at its path.
   */
  blocksRun?: boolean;
  /** The drawing tool the row starts: a roof is drawn with the Roof tool, not added as an element. */
  drawTool?: 'roof';
  /** The element the row is for (an MVHR, a cylinder): Save's verdict names it. */
  elementName?: string;
  /** When set, links this row to a zone field in the inspector (where supported). */
  fieldKey?: string;
  /**
   * When present, clicking the pill creates the listed elements in one batch (instead of a
   * single placeholder): Part F vent shortfalls and missing MVHR ductwork.
   */
  batchPlan?: BatchPlan;
}

/** `sizing`: heating sizing (heatingSizingWarnings); always a warning. */
export type ValidationSource = 'geometry' | 'schema' | 'fhs' | 'sizing';

export interface ValidationIssue {
  message: string;
  fieldKey?: string;
  /** Space-label issue metadata for row-level UI display/focus. */
  spaceLabelId?: string;
  spaceLabelIds?: string[];
  source: ValidationSource;
  /** The one action that resolves it, as a button beside the message. */
  fix?: IssueFix;
  /** The converter's code, for a code's fix button (`issueAction`). */
  code?: string;
}

export interface ValidationResult {
  hasIssues: boolean;
  issues: ValidationIssue[];
  hasWarnings: boolean;
  warnings: ValidationIssue[];
  hasMissingElements?: boolean;
  missingElements?: MissingElement[];
}

/**
 * Issues a host adds for a task the user chose to run (e.g. a private calculation). They show as
 * errors on their element or space label. `elementWarnings` show as warnings on their element and
 * do not block. `blockingWarnings` are existing warning messages the task cannot run past: those
 * show as errors, with the same wording.
 */
export type HostValidationFindings = Readonly<{
  elements?: Readonly<Record<string, readonly ValidationIssue[]>>;
  elementWarnings?: Readonly<Record<string, readonly ValidationIssue[]>>;
  spaceLabels?: Readonly<Record<string, readonly ValidationIssue[]>>;
  blockingWarnings?: readonly string[];
}>;

/**
 * Moves the host's blocking warnings into `issues` and adds its own issues. A host issue in a
 * warning's words replaces that warning (the host blocks on it).
 */
export function withHostFindings(
  issues: ValidationIssue[],
  warnings: ValidationIssue[],
  own: readonly ValidationIssue[] | undefined,
  blockingWarnings: readonly string[] | undefined,
): { issues: ValidationIssue[]; warnings: ValidationIssue[] } {
  if (!own?.length && !blockingWarnings?.length) return { issues, warnings };
  const blocking = new Set([...(blockingWarnings ?? []), ...(own ?? []).map((issue) => issue.message)]);
  return {
    issues: [...issues, ...warnings.filter((w) => blocking.has(w.message) && !own?.some((o) => o.message === w.message)), ...(own ?? [])],
    warnings: warnings.filter((w) => !blocking.has(w.message)),
  };
}

/**
 * A validation message as an element's own panel shows it: without the "Name (Type): " the check puts in front, as
 * the element is already named where it shows.
 */
export function compactElementMessage(message: string, element: { name?: string; type?: string } | null | undefined): string {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let compact = message.trim().replace(/\s+/g, ' ');
  if (element?.name) compact = compact.replace(new RegExp(`^'?${escape(element.name)}'?\\s*(?:\\([^)]*\\))?:\\s*`, 'i'), '');
  if (element?.type) compact = compact.replace(new RegExp(`^\\(?${escape(element.type)}\\)?:\\s*`, 'i'), '');
  // What is left starts the sentence; a field key or a quoted name keeps its case.
  return /^[a-z]+[\s']/.test(compact) ? compact.charAt(0).toUpperCase() + compact.slice(1) : compact;
}

/**
 * The converter's hot water or space heating link to a heat source while the model has none
 * (`report_unresolved_hot_water_links`, `report_unresolved_space_heat_links`): the "Heat source"
 * To add row shows it, with its add action.
 */
export const isNoHeatSourceLinkError = (item: { code?: string }): boolean =>
  item.code === 'E_HOT_WATER_NO_HEAT_SOURCE' || item.code === 'E_SPACE_HEAT_NO_HEAT_SOURCE';
