// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Element } from '../geometry/types';
import { useTargetRules } from '../hooks/useTargetRules';
import { targetValidationIssues } from '../lib/buildErrorDisplay';
import { bulkFieldIssues, elementFieldIssues, elementIssues, withoutOwnName } from '../lib/elementIssues';
import { fabricPresetForTarget } from '../lib/fabricPreset';
import { usesEpcGlobalValues } from '../lib/globalSettingsValidation';
import { useGeometryStore, useGeometryStoreApi } from '../stores/geometryStore';
import type { IssueAction, IssueRefusal } from '../lib/buildErrorDisplay';
import { amendUndoToast, changeWithUndo, showNotice } from '../lib/undoToast';
import { elementIssueActions } from '../lib/elementIssueActions';
import { FieldIssueMessages } from './FieldIssueMessages';

const NO_ERRORS: readonly never[] = [];

/**
 * The issues of the elements in the bulk editor's tab, from the same checks as the single editor's
 * (`elementIssues`): one message per distinct problem with its count, under its row, and the count badges beside the
 * title.
 */
export const BulkFieldIssues: React.FC<{
  elements: readonly Element[];
  root: HTMLElement | null;
  badgeSlot: HTMLElement | null;
  /** The open file, whose saved check shows before any live one. */
  documentFileName?: string;
}> = ({ elements, root, badgeSlot, documentFileName }) => {
  const targetRules = useTargetRules();
  const epcForm = usesEpcGlobalValues(targetRules.requiredMetadataRows);
  const { elementsById, zones, targetValidation, savedErrors, validateElement, hostValidationFindings, heatingSizing, hemieSettings, fabricPreset } = useGeometryStore(
    useShallow((s) => ({
      elementsById: s.elementsById,
      zones: s.zones,
      targetValidation: s.targetValidation,
      savedErrors: documentFileName ? s.csvValidationCache[documentFileName]?.wasmValidation?.errors ?? NO_ERRORS : undefined,
      validateElement: s.validateElement,
      hostValidationFindings: s.hostValidationFindings,
      heatingSizing: s.heatingSizing,
      hemieSettings: s.complianceSettings.hemieSettings,
      fabricPreset: s.fabricPreset,
    })),
  );
  const store = useGeometryStoreApi();
  const epc = targetRules.constructionBands;
  const { issues, fixes } = useMemo(() => {
    void hostValidationFindings; // validateElement reads it and heatingSizing from the store
    void heatingSizing;
    const targetIssues = targetValidationIssues(targetValidation, { zones, elements: Object.values(elementsById) }, { epcForm }).elements;
    const preset = fabricPresetForTarget(fabricPreset, targetRules);
    const each = elements.map((element) => ({ element, issues: elementIssues(element, { elementsById, zones, validateElement, targetValidation, targetIssues, savedErrors, hemieSettings, preset }) }));
    return {
      issues: bulkFieldIssues(each.map(({ element, issues: found }) => ({ name: element.name, issues: elementFieldIssues(element, found) }))),
      // Each element's fix buttons, as its single editor offers them (`elementIssueActions`).
      fixes: each.map(({ element, issues: found }) => ({ element,
        actions: elementIssueActions(store, element, { issues: found.validation.issues, warnings: found.warnings }, epc) })),
    };
  }, [elements, elementsById, epc, epcForm, fabricPreset, heatingSizing, hemieSettings, hostValidationFindings, savedErrors, store, targetRules, targetValidation, validateElement, zones]);
  // A grouped message reads "it" for each element's own name: its button runs the fix of every element whose own
  // message, so read, is the group's, in one undo step.
  const actions = new Map<string, IssueAction>(issues.flatMap((issue) => {
    const text = issue.message.replace(/^(All \d+|\d+ of \d+): /, '');
    const runs = fixes.flatMap(({ element, actions: own }) => [...own].flatMap(([message, action]) =>
      (message === text || withoutOwnName(message, element.name) === text ? [{ element, action }] : [])));
    if (!runs.length) return [];
    const { label } = runs[0]!.action;
    const done = runs.length === 1 ? `${label}: '${runs[0]!.element.name}'.` : `${label}: ${runs.length} elements.`;
    return [[issue.message, { label, run: () => {
      // Each fix returns why it changed nothing; the run says it in one notice, with the last reason.
      let skipped = 0;
      let last: IssueRefusal | undefined;
      const id = changeWithUndo(store, done, () => store.getState().allOrNothing(() => {
        for (const { action } of runs) {
          const refused = action.run();
          if (refused) { skipped += 1; last = refused; }
        }
      }));
      if (!last) return;
      const notice = runs.length === 1 ? last.why : `Vulcan did not change ${skipped} of ${runs.length} elements: ${last.why}`;
      // The toast counts what it changed.
      const changed = runs.length - skipped;
      if (id === null || !amendUndoToast(id, { message: `${label}: ${changed} ${changed === 1 ? 'element' : 'elements'}. ${notice}` })) showNotice(notice, { error: !last.plain });
    } }] as const];
  }));
  return <FieldIssueMessages root={root} badgeSlot={badgeSlot} issues={issues} actions={actions} />;
};
