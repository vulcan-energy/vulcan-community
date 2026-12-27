// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { compactElementMessage, type ValidationResult } from '../geometry/validation/types';
import { changedSinceCheck, type TargetValidation } from '../types/buildErrors';
import { withTargetIssues, type TargetIssue } from './buildErrorDisplay';
import { savedIssuesOn, type ConverterValidationError, type IssueModel } from './issueTarget';
import { fieldLabel } from './fieldPresentation';
import { followedElement, type FabricPreset } from './fabricPreset';
import { inExternalElement } from './hemieBundles';
import { hemieConstructionSetting, windowGlazingAsked } from './hemieFabric';
import { encodePointerToken } from './schemaRefResolver';
import type { FieldIssue } from '../components/FieldIssueMessages';

/** What an element's issues come from: the editor's own checks, the live target check and the saved file's check. */
export type ElementIssueSources = Readonly<{
  elementsById: Record<string, Element>;
  zones: IssueModel['zones'];
  validateElement: (element: Element, elementsById?: Record<string, Element>) => ValidationResult;
  targetValidation: TargetValidation | null;
  /** The target check's issues by element (`targetValidationIssues(...).elements`). */
  targetIssues: ReadonlyMap<string, readonly TargetIssue[]>;
  /** The saved file's converter errors, or none when no file is open. */
  savedErrors?: readonly ConverterValidationError[];
  /** An existing home's Fabric tab answers, and the presets its elements follow. */
  hemieSettings?: Readonly<Record<string, string>>;
  preset?: FabricPreset | null;
}>;

/** The converter's one error for the glazing fields that windows lack: on the Window row, or on the one window that lacks them. */
const NO_GLAZING = 'E_EPC_HEMIE_SETTINGS';
const WINDOW_ROW = `/Metadata/${hemieConstructionSetting('window')}`;
/**
 * A window's part of that error: a message on each field to choose. The converter decides that the run stops; its own
 * message, on the window as a whole, says the same.
 */
const askGlazing = (element: Element, { targetValidation, elementsById, hemieSettings, preset = null }: ElementIssueSources,
  issues: readonly TargetIssue[] | undefined): readonly TargetIssue[] | undefined => {
  if (element.type !== 'BuildingElementTransparent') return issues;
  const paths = [WINDOW_ROW, `/Window Elements/${encodePointerToken(element.name)}`];
  if (!targetValidation?.items?.some((item) => item.code === NO_GLAZING && paths.includes(item.path ?? ''))) return issues;
  return [
    ...(issues ?? []).filter((issue) => issue.code !== NO_GLAZING),
    ...windowGlazingAsked(followedElement(element, preset), hemieSettings, inExternalElement(element, Object.values(elementsById)))
      .map((fieldKey) => ({ message: `Choose the ${fieldLabel(fieldKey).toLowerCase()}.`, fieldKey, source: 'schema' as const })),
  ];
};

/**
 * An element's issues as the editors show them: its own checks with the target's (which wait for the check of the
 * element as it now is), its warnings less the sizing verdict (the Sizing block's own line), and, before any live
 * check, the saved file's.
 */
export const elementIssues = (element: Element, sources: ElementIssueSources) => {
  const { elementsById, zones, validateElement, targetValidation, targetIssues, savedErrors } = sources;
  const validation = withTargetIssues(
    validateElement(element, elementsById),
    askGlazing(element, sources, changedSinceCheck(targetValidation, elementsById, element.id) ? undefined : targetIssues.get(element.id)),
  );
  const warnings = validation.warnings.filter((warning) => warning.source !== 'sizing');
  // Target validation (live or from Save) supersedes the saved file's.
  const saved = targetValidation || !savedErrors || !element.name ? [] : savedIssuesOn(savedErrors, { zones, elements: [element] }, element.id);
  return { validation, warnings, saved };
};

/** The element's issues as messages under their fields (FieldIssueMessages), worded without its name. */
export const elementFieldIssues = (element: Element, { validation, warnings, saved }: ReturnType<typeof elementIssues>): FieldIssue[] => {
  const compact = (message: string) => compactElementMessage(message, element);
  return [
    ...(validation.hasIssues ? validation.issues : []).map((issue) => ({ message: compact(issue.message), fieldKey: issue.fieldKey, variant: 'error' as const })),
    ...warnings.map((warning) => ({ message: compact(warning.message), fieldKey: warning.fieldKey, variant: 'warning' as const })),
    ...saved.map((issue) => ({ message: `Saved: ${compact(issue.text)}`, fieldKey: issue.fieldKey, variant: 'warning' as const })),
  ];
};

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * A message with its element's own name as "it" ("It" at its start), as a grouped bulk message reads. Only the name
 * quoted or leading: another name that holds it ('Main Roof' beside a Roof) stays.
 */
export const withoutOwnName = (message: string, name?: string) => (!name ? message : message
  .replace(new RegExp(`^'?${escape(name)}'?(?=\\W)`), 'It')
  .split(`'${name}'`).join('it'));

/**
 * The issues of several elements, one message per distinct problem with how many of them have it ("All 8: Enter a
 * free area height.", "3 of 8: …"), in the order they are found. A message that names its own element ("Lower the
 * top of Roof A") groups with the same message on the others: it names the element only when one has it, and reads
 * "it" when several do.
 */
export const bulkFieldIssues = (perElement: readonly { name?: string; issues: readonly FieldIssue[] }[]): FieldIssue[] => {
  const total = perElement.length;
  const counts = new Map<string, { issue: FieldIssue; unnamed: string; count: number }>();
  for (const { name, issues } of perElement) {
    const seen = new Set<string>();
    for (const issue of issues) {
      const text = withoutOwnName(issue.message, name);
      const key = JSON.stringify([issue.variant, issue.fieldKey ?? '', text]);
      if (seen.has(key)) continue;
      seen.add(key);
      const group = counts.get(key);
      if (group) group.count += 1;
      else counts.set(key, { issue, unnamed: text, count: 1 });
    }
  }
  return [...counts.values()].map(({ issue, unnamed: text, count }) => ({
    ...issue, message: `${count === total ? `All ${total}` : `${count} of ${total}`}: ${count === 1 ? issue.message : text}`,
  }));
};
