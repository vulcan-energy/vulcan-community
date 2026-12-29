// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

export type GeometrySourceComparisonInfoItem = Readonly<{
  message: string;
  fieldKey?: string;
}>;

export type GeometrySourceComparisonElementInfo = Readonly<{
  items: readonly GeometrySourceComparisonInfoItem[];
  fieldIndicators: Readonly<Record<string, readonly string[]>>;
  derivedBadge?: Readonly<{ label: string }>;
}>;

type GeometrySourceComparisonZoneInfo = Readonly<{
  items: readonly GeometrySourceComparisonInfoItem[];
  fieldIndicators: Readonly<Record<string, readonly string[]>>;
}>;

export type GeometrySourceComparisonGlobalInfo = Readonly<{
  fieldIndicators: Readonly<Record<string, readonly string[]>>;
  sectionItems: Readonly<Record<string, readonly string[]>>;
}>;

export type GeometrySourceComparisonMissingItem = Readonly<{
  id: string;
  elementType: string;
  name?: string;
  zoneId?: string;
  message: string;
  canAssign: boolean;
  drawMode: 'line' | 'polygon';
}>;

/**
 * A value the host asks the user to check on site; the To check group lists it until marked Checked.
 */
export type GeometrySourceComparisonCheckItem = Readonly<{
  id: string;
  label: string;
  detail: string;
  message: string;
  /** The elements the row is about, where it is about more than the one it opens. */
  elementIds?: readonly string[];
  /**
   * Where the row goes: the element or zone it is about (a roof part's member opens the part), at the element's field
   * `fieldKey`; the Global Settings field; or, where the model has none of what it asks about, the tool that places one.
   */
  target?: Readonly<{ elementId?: string; zoneId?: string; fieldKey?: string; field?: string; draw?: Readonly<{ type: string; mode: 'line' | 'point' | 'door' }> }>;
}>;

type GeometrySourceComparisonAssignment = Readonly<{
  label: string;
  sourceName: string;
}>;

export type GeometrySourceComparisonSnapshot = Readonly<{
  revision: number;
  inputRevision: number;
}>;

export interface GeometrySourceComparisonPort {
  readonly availability: 'available' | 'unavailable';
  readonly label: string;
  getSnapshot(): GeometrySourceComparisonSnapshot;
  subscribe(listener: () => void): () => void;
  refresh(defaultsJson: unknown | null): void;
  elementInfo(elementId: string): GeometrySourceComparisonElementInfo | null;
  zoneInfo(zoneId: string): GeometrySourceComparisonZoneInfo | null;
  globalInfo(): GeometrySourceComparisonGlobalInfo | null;
  listMissingItems(query: string): readonly GeometrySourceComparisonMissingItem[];
  candidateElementTypes(itemId: string): readonly string[];
  prefillMissingItem(itemId: string): Readonly<Record<string, unknown>> | null;
  assignMissingItem(itemId: string, elementId: string): Promise<void>;
  assignmentForElement(elementName: string): GeometrySourceComparisonAssignment | null;
  unassignElement(elementName: string): Promise<void>;
  /** Values to check on site (the To check group); none when absent. */
  listCheckItems?(): readonly GeometrySourceComparisonCheckItem[];
  markChecked?(id: string): void;
}

const EMPTY_SNAPSHOT: GeometrySourceComparisonSnapshot = Object.freeze({
  revision: 0,
  inputRevision: 0,
});

export const unavailableGeometrySourceComparisonPort: GeometrySourceComparisonPort =
  Object.freeze({
    availability: 'unavailable',
    label: 'comparison',
    getSnapshot: () => EMPTY_SNAPSHOT,
    subscribe: () => () => undefined,
    refresh: () => undefined,
    elementInfo: () => null,
    zoneInfo: () => null,
    globalInfo: () => null,
    listMissingItems: () => [],
    candidateElementTypes: () => [],
    prefillMissingItem: () => null,
    assignMissingItem: async () => undefined,
    assignmentForElement: () => null,
    unassignElement: async () => undefined,
  });
