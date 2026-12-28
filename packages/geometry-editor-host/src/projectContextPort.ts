// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

type GeometryProjectKind = 'collection' | 'development';

export type GeometryProjectContextProject = Readonly<{
  id: string;
  name: string;
  kind: GeometryProjectKind;
  baseModelStems: readonly string[];
}>;

export type GeometryProjectContextSnapshot =
  | Readonly<{ status: 'unavailable' }>
  /** A workspace whose projects have not loaded yet. */
  | Readonly<{ status: 'loading' }>
  /** A workspace whose projects Vulcan could not read: `reason` says why. */
  | Readonly<{ status: 'error'; reason: string }>
  | Readonly<{
      status: 'ready';
      projects: readonly GeometryProjectContextProject[];
      selectedProjectId: string | null;
      geometryListFilter: 'all' | 'unassigned' | string;
    }>;

export interface GeometryProjectContextPort {
  getSnapshot(): GeometryProjectContextSnapshot;
  subscribe(listener: () => void): () => void;
  loadModelText(modelId: string): Promise<string>;
}
