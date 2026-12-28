// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  createContext,
  createElement,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  unavailableGeometrySchemaPort,
  type GeometrySchemaPort,
} from './schemaPort';
import {
  unavailableGeometryWorkspaceResourcePort,
  type GeometryWorkspaceResourcePort,
} from './workspaceResourcePort';
import {
  unavailableGeometrySourceComparisonPort,
  type GeometrySourceComparisonPort,
} from './sourceComparisonPort';

const GeometrySchemaPortContext = createContext<GeometrySchemaPort>(
  unavailableGeometrySchemaPort,
);

const GeometryWorkspaceResourcePortContext =
  createContext<GeometryWorkspaceResourcePort>(
    unavailableGeometryWorkspaceResourcePort,
  );

const GeometrySourceComparisonPortContext =
  createContext<GeometrySourceComparisonPort>(
    unavailableGeometrySourceComparisonPort,
  );

/** A website guide's path, such as `/docs/build-geometry-section-guide#edit-one-element`. */
export type GuidePath = `/docs/${string}#${string}`;

/** The full address of a guide on the host's website. A host with no website gives none, and help shows no link. */
export type GuideUrlPort = ((path: GuidePath) => string) | null;

const GuideUrlPortContext = createContext<GuideUrlPort>(null);

/**
 * A guide diagram's SVG markup, by its id, with its ids and styles kept to itself. The host owns the diagrams; a host
 * with none gives none, and help shows no diagram. With `part` (a field, `<Kind>:<key>`, or one of its options,
 * `<Kind>:<key>=<value>`), the diagram is cut to that part, so a field's help shows it large enough to read.
 */
export type GuideDiagramPort = ((id: string, part?: string) => string | null) | null;

const GuideDiagramPortContext = createContext<GuideDiagramPort>(null);

export type GeometryEditorServicePortsProviderProps = Readonly<{
  schemaPort: GeometrySchemaPort;
  workspaceResourcePort: GeometryWorkspaceResourcePort;
  sourceComparisonPort?: GeometrySourceComparisonPort;
  /** Where help's guide links go (`Tooltip`). */
  guideUrl?: GuideUrlPort;
  /** The diagrams help shows (`Tooltip`). */
  guideDiagram?: GuideDiagramPort;
  children: ReactNode;
}>;

/** Supplies per-host services without introducing an ambient mutable singleton. */
export function GeometryEditorServicePortsProvider({
  schemaPort,
  workspaceResourcePort,
  sourceComparisonPort = unavailableGeometrySourceComparisonPort,
  guideUrl = null,
  guideDiagram = null,
  children,
}: GeometryEditorServicePortsProviderProps): ReactElement {
  return createElement(
    GeometrySchemaPortContext.Provider,
    { value: schemaPort },
    createElement(
      GeometryWorkspaceResourcePortContext.Provider,
      { value: workspaceResourcePort },
      createElement(
        GeometrySourceComparisonPortContext.Provider,
        { value: sourceComparisonPort },
        createElement(GuideUrlPortContext.Provider, { value: guideUrl },
          createElement(GuideDiagramPortContext.Provider, { value: guideDiagram }, children)),
      ),
    ),
  );
}

const subscribeStaticSchema = (): (() => void) => () => {};
const staticSchemaRevision = (): number => 0;

export function useGeometrySchemaPort(): GeometrySchemaPort {
  const port = useContext(GeometrySchemaPortContext);
  const revision = useSyncExternalStore(
    port.subscribe ?? subscribeStaticSchema,
    port.getRevision ?? staticSchemaRevision,
    port.getRevision ?? staticSchemaRevision,
  );
  // Existing field memos depend on the port; a new snapshot refreshes them without
  // remounting the editor or discarding an in-progress input draft.
  return useMemo(() => ({ ...port, getRevision: () => revision }), [port, revision]);
}

export function useGeometryWorkspaceResourcePort(): GeometryWorkspaceResourcePort {
  return useContext(GeometryWorkspaceResourcePortContext);
}

export function useGeometrySourceComparisonPort(): GeometrySourceComparisonPort {
  return useContext(GeometrySourceComparisonPortContext);
}

export function useGuideUrlPort(): GuideUrlPort {
  return useContext(GuideUrlPortContext);
}

export function useGuideDiagramPort(): GuideDiagramPort {
  return useContext(GuideDiagramPortContext);
}
