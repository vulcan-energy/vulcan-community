// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  GeometryFilesMenuAction,
  GeometryFilesMenuDocument,
  GeometryFilesMenuEntry,
} from './geometryFilesMenuContracts';

export function modifiedTime(document: GeometryFilesMenuDocument): number | null {
  if (document.modifiedAt === null) return null;
  const time = Date.parse(document.modifiedAt);
  return Number.isFinite(time) ? time : null;
}

const byName = (left: GeometryFilesMenuDocument, right: GeometryFilesMenuDocument) =>
  left.fileName.localeCompare(right.fileName, undefined, { numeric: true, sensitivity: 'base' })
  // A folder copy before a same-named model that is not in the folder.
  || Number(Boolean(left.cloudOnly)) - Number(Boolean(right.cloudOnly))
  || left.id.localeCompare(right.id);

/**
 * The list order: the open model first, then the newest change first. Models
 * with no date (not in this folder) come last, by name.
 */
export function sortGeometryFilesDocuments(
  documents: readonly GeometryFilesMenuDocument[],
  activeDocumentId: string | null,
): GeometryFilesMenuDocument[] {
  return [...documents].sort((left, right) => {
    const pinned = Number(right.id === activeDocumentId) - Number(left.id === activeDocumentId);
    if (pinned !== 0) return pinned;
    const leftTime = modifiedTime(left);
    const rightTime = modifiedTime(right);
    if (leftTime !== rightTime) {
      if (leftTime === null) return 1;
      if (rightTime === null) return -1;
      return rightTime - leftTime;
    }
    return byName(left, right);
  });
}

const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const DAY_MONTH = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const DAY_MONTH_YEAR = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
export const FULL_DATE_TIME = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

/** "Today 14:02", "Yesterday 09:10", "15 Nov", or "15 Nov 2025" in another year. */
export function formatModifiedAt(time: number, now: Date = new Date()): string {
  const date = new Date(time);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (time >= startOfToday) return `Today ${TIME.format(date)}`;
  if (time >= startOfToday - 86_400_000) return `Yesterday ${TIME.format(date)}`;
  return date.getFullYear() === now.getFullYear() ? DAY_MONTH.format(date) : DAY_MONTH_YEAR.format(date);
}

/** Where a menu opens from its anchor: under it (a row's ⋯), above it (Import), or beside it (a submenu). */
export type GeometryFilesActionMenuPlacement = 'below-end' | 'above-end' | 'right-start';

const GAP = 4;
const EDGE = 8;

export const isMenuAction = (entry: GeometryFilesMenuEntry): entry is GeometryFilesMenuAction =>
  entry.kind === undefined || entry.kind === 'action';

/** The menu's place: inside the viewport, and for a row's menu above the anchor when it would pass `boundaryBottom`. */
export function placeActionMenu(
  anchor: DOMRect,
  size: Readonly<{ width: number; height: number }>,
  placement: GeometryFilesActionMenuPlacement,
  viewport: Readonly<{ width: number; height: number }>,
  boundaryBottom: number = viewport.height - EDGE,
): Readonly<{ left: number; top: number; above: boolean }> {
  let left: number;
  let top: number;
  let above = false;
  if (placement === 'right-start') {
    left = anchor.right + GAP;
    if (left + size.width > viewport.width - EDGE) left = anchor.left - GAP - size.width;
    top = Math.min(anchor.top - 6, viewport.height - EDGE - size.height);
  } else {
    left = anchor.right - size.width;
    const below = anchor.bottom + GAP;
    const over = anchor.top - GAP - size.height;
    above = placement === 'above-end'
      ? over >= EDGE || below + size.height > viewport.height - EDGE
      : below + size.height > boundaryBottom && over >= EDGE;
    top = above ? over : below;
  }
  return Object.freeze({
    left: Math.max(EDGE, Math.min(left, viewport.width - EDGE - size.width)),
    top: Math.max(EDGE, top),
    above,
  });
}
