// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useMemo, useSyncExternalStore } from 'react';
import type { GeometryDocumentHostPort } from '../../../geometry-document/src';
import { buildErrorListItems } from '../lib/buildErrorDisplay';
import { useGeometryStore } from '../stores/geometryStore';
import type { BuildErrorItem } from '../types/buildErrors';

/**
 * The Run blockers list's items: the live target check once the model is started, with the last save's own items
 * (`reported`). A new model with nothing drawn or entered yet (never saved, unchanged) is not started: its live check's
 * errors (every required value of an empty model) do not shout. The one owner of that gate: the File bar and the
 * Fabric tab's dot both read it.
 */
export function useRunBlockerListItems(documentHost: GeometryDocumentHostPort, reported: readonly BuildErrorItem[]): readonly BuildErrorItem[] {
  const snapshot = useSyncExternalStore(documentHost.subscribe, documentHost.getSnapshot, documentHost.getSnapshot);
  const live = useGeometryStore((state) => state.targetValidation?.items);
  const notStarted = snapshot.document.persistedRevision === null && !snapshot.document.isDirty;
  return useMemo(() => buildErrorListItems(reported, notStarted ? undefined : live), [reported, live, notStarted]);
}
