// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  GeometryProjectContextPort,
  GeometryProjectContextProject,
  GeometryProjectContextSnapshot,
} from '../../../geometry-editor-host/src';
import type { ProjectShadingOnOpen, ProjectShadingProject } from './developmentContextShading';
import type { Element, Floor, SpaceLabel, Zone } from '../geometry/types';
import { parseCsvToGeometry, type ParsedCsvMetadata } from '../geometry/io/parseCsvToGeometry';
import { runOpenFix } from '../geometry/io/openFixes';
import {
  applyFloorBaseHeightOverrides,
  applyFloorHeightOverrides,
  deriveFloorsFromElements,
} from './floorDerivation';
import { modelRulesSettled } from './windowOpenArea';
import { typedCeilingHeightsOnOpen } from './zoneDerivation';

export type DevelopmentContextProject = GeometryProjectContextProject;
type GeometryListFilter = Extract<
  GeometryProjectContextSnapshot,
  { status: 'ready' }
>['geometryListFilter'];

export interface DevelopmentContextModel {
  stem: string;
  elements: Element[];
  zones: Zone[];
  floors: Floor[];
  spaceLabels: SpaceLabel[];
  metadata: ParsedCsvMetadata;
}

export function normalizeBaseModelStem(value: string | null | undefined): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return '';
  const withoutQuery = trimmed.split(/[?#]/)[0] ?? trimmed;
  const parts = withoutQuery.split(/[\\/]/);
  const filename = parts[parts.length - 1] ?? withoutQuery;
  return filename.endsWith('.csv') ? filename.slice(0, -4) : filename;
}

export function resolveDevelopmentContextProject(args: {
  projects: readonly DevelopmentContextProject[];
  selectedProjectId: string | null;
  geometryListFilter: GeometryListFilter;
  currentStem: string;
  draftProjectContextId?: string | null;
}): DevelopmentContextProject | null {
  const draftProject = args.draftProjectContextId
    ? args.projects.find((project) => project.id === args.draftProjectContextId)
    : undefined;
  if (draftProject?.kind === 'development') return draftProject;

  const currentStem = normalizeBaseModelStem(args.currentStem);
  if (!currentStem || currentStem === 'draft_model') return null;

  const isDevelopmentProjectForCurrentStem = (project: DevelopmentContextProject | undefined): project is DevelopmentContextProject =>
    Boolean(
      project &&
      project.kind === 'development' &&
      project.baseModelStems.some((stem) => normalizeBaseModelStem(stem) === currentStem)
    );

  const selected = args.selectedProjectId
    ? args.projects.find((project) => project.id === args.selectedProjectId)
    : undefined;
  if (isDevelopmentProjectForCurrentStem(selected)) return selected;

  const geometryFilterProject =
    args.geometryListFilter !== 'all' && args.geometryListFilter !== 'unassigned'
      ? args.projects.find((project) => project.id === args.geometryListFilter)
      : undefined;
  if (isDevelopmentProjectForCurrentStem(geometryFilterProject)) return geometryFilterProject;

  const matchingDevelopmentProjects = args.projects.filter(isDevelopmentProjectForCurrentStem);
  return matchingDevelopmentProjects.length === 1 ? matchingDevelopmentProjects[0] : null;
}

export function resolveNewModelDevelopmentContextProjectId(args: {
  projects: readonly DevelopmentContextProject[];
  selectedProjectId: string | null;
  geometryListFilter: GeometryListFilter;
  currentStem: string;
  draftProjectContextId?: string | null;
}): string | null {
  return resolveDevelopmentContextProject(args)?.id ?? null;
}

export function getDevelopmentContextStems(
  project: DevelopmentContextProject,
  currentStem: string,
): string[] {
  const normalizedCurrent = normalizeBaseModelStem(currentStem);
  const seen = new Set<string>();
  const stems: string[] = [];
  for (const rawStem of project.baseModelStems) {
    const stem = normalizeBaseModelStem(rawStem);
    if (!stem || stem === normalizedCurrent || seen.has(stem)) continue;
    seen.add(stem);
    stems.push(stem);
  }
  return stems;
}

export function parseDevelopmentContextModel(stem: string, csvContent: string): DevelopmentContextModel {
  const parsed = parseCsvToGeometry(csvContent);
  // Neighbour models are read-only snapshots (no store, no `loadFromCSV`), so — unlike the primary
  // editor model — nothing else applies `FloorHeightOverride` metadata rows onto the derived
  // floors. Without this, a neighbour dwelling's typed storey height was silently dropped and
  // context shading fell back to the wall-derived height instead.
  const typedFloors = applyFloorHeightOverrides(
    deriveFloorsFromElements(parsed.elements),
    parsed.metadata.floorHeightOverrides,
  );
  // An older neighbour file holds a typed storey height; the editor holds a ceiling height. Read it
  // as the open does (typedCeilingHeightsOnOpen), so a neighbour's storeys stand where its own open puts them.
  const floors = parsed.metadata.typedHeightIsCeiling
    ? typedFloors
    : runOpenFix('typedCeilingHeightsOnOpen', parsed.metadata.vulcanWriter, () => typedCeilingHeightsOnOpen(typedFloors, typedFloors, parsed.elements).floors, typedFloors);
  const floorsWithBaseOverrides = applyFloorBaseHeightOverrides(
    floors,
    parsed.metadata.floorBaseHeightOverrides,
  );
  return {
    stem: normalizeBaseModelStem(stem),
    elements: parsed.elements,
    zones: parsed.zones,
    floors: floorsWithBaseOverrides,
    spaceLabels: parsed.spaceLabels,
    metadata: parsed.metadata,
  };
}

/**
 * Reads the other plots of every model in `project` but `currentStem`, as saved. A plot that
 * cannot be read is listed in `errors` and gives no shading.
 */
export async function loadDevelopmentContextModels(
  port: Pick<GeometryProjectContextPort, 'loadModelText'>,
  project: DevelopmentContextProject,
  currentStem: string,
): Promise<{ models: DevelopmentContextModel[]; errors: { stem: string; error: unknown }[] }> {
  const results = await Promise.all(getDevelopmentContextStems(project, currentStem).map(async (stem) => {
    try {
      // A plot's storeys are read with the converter's rules.
      await modelRulesSettled();
      return { model: parseDevelopmentContextModel(stem, await port.loadModelText(stem)) };
    } catch (error) {
      return { error: { stem, error } };
    }
  }));
  return {
    models: results.flatMap((result) => result.model ? [result.model] : []),
    errors: results.flatMap((result) => result.error ? [result.error] : []),
  };
}

/**
 * The Development project `stem` is a plot of: the one that lists it, whatever the assessor has
 * selected. A plot two Development projects list (an older workspace) has none, and `refusal`
 * says why. A plot can be in one Development project only (Manage projects refuses a second).
 */
export function developmentProjectOf(
  projects: readonly DevelopmentContextProject[],
  stem: string,
): { project: DevelopmentContextProject | null; refusal?: string } {
  const plot = normalizeBaseModelStem(stem);
  const holding = projects.filter((project) => project.kind === 'development'
    && project.baseModelStems.some((one) => normalizeBaseModelStem(one) === plot));
  if (holding.length <= 1) return { project: holding[0] ?? null };
  return {
    project: null,
    refusal: `${plot} is a plot in ${holding.length} Development projects: ${holding.map((project) => project.name).join(', ')}. Remove it from one, then open it again.`,
  };
}

/** The open's line when Vulcan could not read the workspace's projects. */
const PROJECTS_UNREAD_NOTE = 'Vulcan could not read the projects. The shading from other plots stays as saved.';

/** The port's projects once they have loaded: an open waits for them, so it never misses a plot's project. */
function settledProjectContext(port: GeometryProjectContextPort): Promise<GeometryProjectContextSnapshot> {
  const now = port.getSnapshot();
  if (now.status !== 'loading') return Promise.resolve(now);
  return new Promise((resolve) => {
    const unsubscribe = port.subscribe(() => {
      const next = port.getSnapshot();
      if (next.status === 'loading') return;
      unsubscribe();
      resolve(next);
    });
  });
}

/** The projects as an open and a run check them: each with its plots' stems. */
export function projectShadingProjects(projects: readonly GeometryProjectContextProject[]): ProjectShadingProject[] {
  return projects.map(({ id, name, kind, baseModelStems }) => ({ id, name, kind, plotStems: baseModelStems.map(normalizeBaseModelStem) }));
}

/**
 * What an open needs to know of the model's projects (projectShadingOnOpen): the Development
 * project the model is a plot of, with its other plots read now, and the Collections. A new model
 * (`draftProjectId`) takes the Development project it is drawn in. Undefined when the host has no
 * projects: the open then leaves the model's shading as saved.
 */
export async function readProjectShadingForOpen(
  port: GeometryProjectContextPort,
  stem: string,
  draftProjectId?: string | null,
): Promise<ProjectShadingOnOpen | undefined> {
  const snapshot = await settledProjectContext(port);
  // Without the projects, the copies stay as saved, and the open says so.
  if (snapshot.status === 'error') return { notes: [PROJECTS_UNREAD_NOTE] };
  if (snapshot.status !== 'ready') return undefined;
  const activeStem = normalizeBaseModelStem(stem);
  const projects = projectShadingProjects(snapshot.projects);
  const draft = draftProjectId ? snapshot.projects.find((project) => project.id === draftProjectId && project.kind === 'development') : undefined;
  const { project, refusal } = draft ? { project: draft } : developmentProjectOf(snapshot.projects, activeStem);
  // A plot in two Development projects keeps its copies as saved until one is chosen.
  if (refusal) return { notes: [refusal] };
  if (!project) return { projects, plotStem: activeStem };
  const { models, errors } = await loadDevelopmentContextModels(port, project, activeStem);
  return {
    development: { projectId: project.id, activeStem, contextModels: models, unreadStems: errors.map((error) => error.stem) },
    projects,
  };
}
