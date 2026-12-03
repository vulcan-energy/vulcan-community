// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StateCreator } from 'zustand';
import type { GuideOverlay, GuideOverlaySource } from '../../../geometry/guideOverlay';
import {
  resolveGuideOverlayForFloor,
  resolveGuideOverlaySourceForFloor,
  type GuideOverlayByFloor,
  type GuideOverlaySourceByFloor,
} from '../../../geometry/guideOverlayByFloor';
import type { GeometryState } from '../../geometryStore';
import type { OpenedDevelopment } from '../../../lib/developmentContextShading';
import type { BundledAssemblyLibrary } from '../../../lib/assemblyLibrary';
import { fillLayerMaterialProperties } from '../../../lib/assemblyUserLibrary';
import { refitDerivedFabricValues } from '../../../lib/assemblyFabric';
import { openedNotice } from './ioSlice';
import type { CreationDefaultAssemblyIds } from '../../../lib/multiSelectAssemblyApply';
import type { FabricPreset, UnusableFabricPreset } from '../../../lib/fabricPreset';
import type { ExternalDetailProfileLink } from '../../../lib/assemblyTypes';
import { checkJunctionPsiDefaultsCsv, junctionPsiFileLabel, JUNCTION_PSI_TABLE_37_EVERYWHERE, type JunctionPsiFileProblem } from '../../../lib/junctionPsiDefaultsCsv';
import type { GeometryWorkspaceResourcePort } from '../../../../../geometry-editor-host/src/workspaceResourcePort';
import { targetRules, type GeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';

export interface MetadataSlice {
  defaultsPath?: string;
  setDefaultsPath: (path: string | undefined) => void;
  /** Loaded defaults JSON from this editor's defaultsPath file. */
  defaultsJson: any | null;
  setDefaultsJson: (json: any | null) => void;
  defaultsLoading: boolean;
  setDefaultsLoading: (loading: boolean) => void;
  /** Host-defined metadata rows preserved without giving the public editor feature semantics. */
  hostDocumentMetadata: Readonly<Record<string, string>>;
  setHostDocumentMetadataValue: (key: string, value: string | undefined) => void;
  /** Property postcode written to SAP report metadata; it does not select native SAP climate data. */
  propertyPostcode?: string;
  setPropertyPostcode: (postcode: string | undefined) => void;
  /** Shared-model identity row `ModelId`; opaque uuid. */
  modelId?: string;
  /** Returns `modelId`, generating and storing one first if absent. */
  ensureModelId: () => string;
  /** Shared-model base version row `ModelVersion`; excluded from the content hash. */
  modelVersion?: number;
  /** Ignores anything but `undefined` or a non-negative safe integer. */
  setModelVersion: (version: number | undefined) => void;
  /** Clears `modelId` and `modelVersion`, so a duplicate mints a new id via `ensureModelId`. */
  resetModelId: () => void;
  // Guide Overlay (floorplan tracing) — per-floor records with inherit-from-below semantics.
  // `guideOverlay` / `guideOverlaySource` are denormalized views of the active floor (resolved
  // via `currentFloorZ`); `*ByFloor` maps hold the source of truth.
  guideOverlay: GuideOverlay | null;
  guideOverlaySource: GuideOverlaySource | null;
  guideOverlayByFloor: GuideOverlayByFloor;
  guideOverlaySourceByFloor: GuideOverlaySourceByFloor;
  setGuideOverlay: (overlay: GuideOverlay | null) => void;
  setGuideOverlaySource: (source: GuideOverlaySource | null) => void;
  updateGuideOverlay: (updates: Partial<GuideOverlay>) => void;
  clearGuideOverlay: () => void;
  /** Drop the active floor's own overlay record so it falls back to inheritance. */
  resetGuideOverlayForActiveFloor: () => void;
  /** The plots of the model's Development project it leaves out of its shading (Metadata rows DevelopmentLeftOut). */
  developmentLeftOutStems: readonly string[];
  /**
   * The Development project's other plots as the open (or New model) read them, or null. Not part
   * of the document: the editor's sync takes them, so the copies change after an open only with
   * the model's own edits.
   */
  openedDevelopment: OpenedDevelopment | null;
  /** Workspace CSV of junction_type to linear psi (W/m.K); geometry CSV metadata row JunctionPsiDefaultsPath. */
  junctionPsiDefaultsPath?: string;
  setJunctionPsiDefaultsPath: (path: string | undefined) => void;
  junctionPsiDefaultsMap: Record<string, number>;
  junctionPsiDefaultsLoading: boolean;
  /** Read failure only. */
  junctionPsiDefaultsError: string | null;
  /** Lines of a loaded file that leave a value out or override one, each with what Vulcan does. */
  junctionPsiDefaultsProblems: JunctionPsiFileProblem[];
  /** Codes in a loaded file that are not Table 3.7 junction types. */
  junctionPsiDefaultsUnused: string[];
  /** Optional external detail profile used as the preferred psi source for detailed linear thermal bridges. */
  detailedBridgePsiProfile: ExternalDetailProfileLink | null;
  setDetailedBridgePsiProfile: (profile: ExternalDetailProfileLink | null | undefined) => void;
  creationDefaultAssemblyIds: CreationDefaultAssemblyIds;
  setCreationDefaultAssemblyIds: (
    patch: Partial<Record<'wall' | 'roof' | 'ground_floor', string | undefined>>,
  ) => void;
  /** The fabric preset the Fabric tab picked (Metadata row FabricPreset); null for the defaults file's own fabric. */
  fabricPreset: FabricPreset | null;
  /** A FabricPreset row that is not a valid preset: saved as written, not used (the converter refuses it, E068). */
  fabricPresetUnusable: UnusableFabricPreset | null;
  bundledAssemblyLibrary: BundledAssemblyLibrary | null;
  setBundledAssemblyLibrary: (lib: BundledAssemblyLibrary | null) => void;
  bundledAssemblyLibraryLoading: boolean;
  setBundledAssemblyLibraryLoading: (loading: boolean) => void;
  bundledAssemblyLibraryError: string | null;
  setBundledAssemblyLibraryError: (message: string | null) => void;
}

export type GeometryStoreSlice = StateCreator<GeometryState, [], [], MetadataSlice>;

export type MetadataSliceOptions = Readonly<{
  defaultDefaultsPath: string | undefined;
  workspaceResourcePort: GeometryWorkspaceResourcePort;
  /** The target, whose scale a build-up's areal heat capacity takes. */
  schemaPort: GeometrySchemaPort;
}>;

/** Recompute the active-floor denormalized fields from the by-floor maps + currentFloorZ. */
const computeActiveOverlayView = (
  byFloor: GuideOverlayByFloor,
  sourceByFloor: GuideOverlaySourceByFloor,
  floorZ: number,
): { guideOverlay: GuideOverlay | null; guideOverlaySource: GuideOverlaySource | null } => ({
  guideOverlay: resolveGuideOverlayForFloor(byFloor, floorZ).value,
  guideOverlaySource: resolveGuideOverlaySourceForFloor(sourceByFloor, floorZ).value,
});

export const createMetadataSlice = (
  options: MetadataSliceOptions,
): GeometryStoreSlice => (set, get) => {
  let junctionPsiDefaultsLoadVersion = 0;

  return {
  defaultsPath: options.defaultDefaultsPath,
  defaultsJson: null,
  defaultsLoading: false,
  creationDefaultAssemblyIds: {} as CreationDefaultAssemblyIds,
  fabricPreset: null,
  fabricPresetUnusable: null,
  bundledAssemblyLibrary: null as BundledAssemblyLibrary | null,
  bundledAssemblyLibraryLoading: false,
  bundledAssemblyLibraryError: null as string | null,
  setBundledAssemblyLibrary: (lib: BundledAssemblyLibrary | null) => {
    set({
      bundledAssemblyLibrary: lib,
      ...(lib != null ? { bundledAssemblyLibraryError: null } : {}),
    });
    if (!lib) return;
    // Build-ups saved before they stored their materials' properties take them now (a load with
    // the library already here fills them itself, in its open notice).
    const fill = fillLayerMaterialProperties(Object.values(get().elementsById), lib.materialsById);
    if (fill.lines.length > 0) set({ elementsById: { ...get().elementsById, ...fill.changed } });
    // With their materials' values, layers give their U-value and heat capacity: stored copies follow (as on open).
    const derived = refitDerivedFabricValues(
      Object.values(get().elementsById),
      targetRules(options.schemaPort, get().complianceSettings).arealHeatCapacity,
    );
    if (Object.keys(derived.changed).length > 0) set({ elementsById: { ...get().elementsById, ...derived.changed } });
    const lines = [...fill.lines, ...derived.lines];
    if (lines.length > 0) set({ lateLoadNotice: openedNotice(lines, [])[0] });
  },
  setBundledAssemblyLibraryLoading: (loading: boolean) => set({ bundledAssemblyLibraryLoading: loading }),
  setBundledAssemblyLibraryError: (message: string | null) => set({ bundledAssemblyLibraryError: message }),
  setCreationDefaultAssemblyIds: (patch: Partial<Record<'wall' | 'roof' | 'ground_floor', string | undefined>>) => {
    set((state) => {
      const next: CreationDefaultAssemblyIds = { ...state.creationDefaultAssemblyIds };
      (['wall', 'roof', 'ground_floor'] as const).forEach((key) => {
        if (!(key in patch)) return;
        const v = patch[key];
        if (v === undefined || v === '') {
          delete next[key];
        } else {
          next[key] = v;
        }
      });
      return { creationDefaultAssemblyIds: next };
    });
  },
  setDefaultsLoading: (loading: boolean) => set({ defaultsLoading: loading }),
  hostDocumentMetadata: {},
  propertyPostcode: undefined,
  modelId: undefined,
  modelVersion: undefined,
  guideOverlay: null,
  guideOverlaySource: null,
  guideOverlayByFloor: {} as GuideOverlayByFloor,
  guideOverlaySourceByFloor: {} as GuideOverlaySourceByFloor,
  setDefaultsPath: (path) => set({ defaultsPath: path }),
  // Defaults arrive after the user's action; the Metadata rows they fill are the editor's write.
  setDefaultsJson: (json) => get().writeAs('default', () => set({ defaultsJson: json })),
  setHostDocumentMetadataValue: (key, value) => set((state) => {
    const next = { ...state.hostDocumentMetadata };
    const normalized = value?.trim();
    if (normalized) next[key] = normalized;
    else delete next[key];
    return { hostDocumentMetadata: next };
  }),
  setPropertyPostcode: (postcode) => set({ propertyPostcode: postcode }),
  ensureModelId: () => {
    const existing = get().modelId;
    if (existing) return existing;
    const modelId = crypto.randomUUID();
    set({ modelId });
    return modelId;
  },
  setModelVersion: (version) => {
    if (version !== undefined && !(Number.isSafeInteger(version) && version >= 0)) return;
    set({ modelVersion: version });
  },
  resetModelId: () => set({ modelId: undefined, modelVersion: undefined }),
  setGuideOverlay: (overlay: GuideOverlay | null) => {
    set((state) => {
      const floorZ = state.currentFloorZ ?? 0;
      const nextByFloor: GuideOverlayByFloor = { ...state.guideOverlayByFloor };
      if (overlay) {
        nextByFloor[floorZ] = overlay;
      } else {
        delete nextByFloor[floorZ];
      }
      const view = computeActiveOverlayView(nextByFloor, state.guideOverlaySourceByFloor, floorZ);
      return { guideOverlayByFloor: nextByFloor, ...view };
    });
  },
  setGuideOverlaySource: (source: GuideOverlaySource | null) => {
    set((state) => {
      const floorZ = state.currentFloorZ ?? 0;
      const nextByFloor: GuideOverlaySourceByFloor = { ...state.guideOverlaySourceByFloor };
      if (source) {
        nextByFloor[floorZ] = source;
      } else {
        delete nextByFloor[floorZ];
      }
      const view = computeActiveOverlayView(state.guideOverlayByFloor, nextByFloor, floorZ);
      return { guideOverlaySourceByFloor: nextByFloor, ...view };
    });
  },
  updateGuideOverlay: (updates) => {
    set((state) => {
      const floorZ = state.currentFloorZ ?? 0;
      // Materialize from inheritance on first write so partial patches don't quietly mutate
      // the floor-below record.
      const resolved = resolveGuideOverlayForFloor(state.guideOverlayByFloor, floorZ);
      if (!resolved.value) return state;
      const next: GuideOverlay = { ...resolved.value, ...updates } as GuideOverlay;
      const nextByFloor: GuideOverlayByFloor = { ...state.guideOverlayByFloor, [floorZ]: next };
      const view = computeActiveOverlayView(nextByFloor, state.guideOverlaySourceByFloor, floorZ);
      return { guideOverlayByFloor: nextByFloor, ...view };
    });
  },
  clearGuideOverlay: () => {
    set({
      guideOverlay: null,
      guideOverlaySource: null,
      guideOverlayByFloor: {} as GuideOverlayByFloor,
      guideOverlaySourceByFloor: {} as GuideOverlaySourceByFloor,
    });
  },
  resetGuideOverlayForActiveFloor: () => {
    set((state) => {
      const floorZ = state.currentFloorZ ?? 0;
      const ownsOverlay = Object.prototype.hasOwnProperty.call(state.guideOverlayByFloor, floorZ);
      const ownsSource = Object.prototype.hasOwnProperty.call(state.guideOverlaySourceByFloor, floorZ);
      if (!ownsOverlay && !ownsSource) return state;
      const nextOverlayByFloor: GuideOverlayByFloor = { ...state.guideOverlayByFloor };
      const nextSourceByFloor: GuideOverlaySourceByFloor = { ...state.guideOverlaySourceByFloor };
      delete nextOverlayByFloor[floorZ];
      delete nextSourceByFloor[floorZ];
      const view = computeActiveOverlayView(nextOverlayByFloor, nextSourceByFloor, floorZ);
      return {
        guideOverlayByFloor: nextOverlayByFloor,
        guideOverlaySourceByFloor: nextSourceByFloor,
        ...view,
      };
    });
  },

  developmentLeftOutStems: [],
  openedDevelopment: null,
  junctionPsiDefaultsPath: undefined,
  junctionPsiDefaultsMap: {} as Record<string, number>,
  junctionPsiDefaultsLoading: false,
  junctionPsiDefaultsError: null as string | null,
  junctionPsiDefaultsProblems: [] as JunctionPsiFileProblem[],
  junctionPsiDefaultsUnused: [] as string[],
  detailedBridgePsiProfile: null,
  setDetailedBridgePsiProfile: (profile) => {
    if (!profile?.source?.trim() || !profile.profileId?.trim()) {
      set({ detailedBridgePsiProfile: null });
      return;
    }
    set({
      detailedBridgePsiProfile: {
        source: profile.source.trim(),
        profileId: profile.profileId.trim(),
        label: profile.label?.trim() || profile.profileId.trim(),
      },
    });
  },
  setJunctionPsiDefaultsPath: (path: string | undefined) => {
    const loadVersion = ++junctionPsiDefaultsLoadVersion;
    const trimmed = path?.trim();
    if (!trimmed) {
      set({
        junctionPsiDefaultsPath: undefined,
        junctionPsiDefaultsMap: {},
        junctionPsiDefaultsLoading: false,
        junctionPsiDefaultsError: null,
        junctionPsiDefaultsProblems: [],
        junctionPsiDefaultsUnused: [],
      });
      return;
    }
    set({
      junctionPsiDefaultsPath: trimmed,
      // A retained path may now resolve against a different workspace. Never
      // expose the previous workspace's values while the replacement loads.
      junctionPsiDefaultsMap: {},
      junctionPsiDefaultsLoading: true,
      junctionPsiDefaultsError: null,
      junctionPsiDefaultsProblems: [],
      junctionPsiDefaultsUnused: [],
    });
    options.workspaceResourcePort
      .readText(trimmed)
      .then((text) => {
        if (loadVersion !== junctionPsiDefaultsLoadVersion) return;
        // A hand-edited file keeps the values of its good lines; each line it leaves out is named.
        const { values, problems, unused } = checkJunctionPsiDefaultsCsv(text);
        set({
          junctionPsiDefaultsMap: values,
          junctionPsiDefaultsLoading: false,
          junctionPsiDefaultsError: null,
          junctionPsiDefaultsProblems: problems,
          junctionPsiDefaultsUnused: unused,
        });
      })
      // A file not in the folder and a file Vulcan cannot read need different actions.
      .catch(() => options.workspaceResourcePort.exists(trimmed).catch(() => true).then((present) => {
        if (loadVersion !== junctionPsiDefaultsLoadVersion) return;
        const label = junctionPsiFileLabel(trimmed);
        set({
          junctionPsiDefaultsMap: {},
          junctionPsiDefaultsLoading: false,
          junctionPsiDefaultsError: present
            ? `Vulcan cannot read the ψ file "${label}". ${JUNCTION_PSI_TABLE_37_EVERYWHERE}`
            : `The ψ file "${label}" is not in your workspace folder. ${JUNCTION_PSI_TABLE_37_EVERYWHERE}`,
          junctionPsiDefaultsProblems: [],
          junctionPsiDefaultsUnused: [],
        });
      }));
  },
  };
};
