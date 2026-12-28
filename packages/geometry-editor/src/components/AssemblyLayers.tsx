// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { presetFailureReason } from '../geometry/parameterLibraryCatalog';
import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { DraftSafeNumberInput } from './DraftSafeNumberInput';
import { LayerEndRow, LayerRow, LayerRowName, LayerRows } from './LayerRow';
import { layerNumberInputStyle } from './layerRowStyle';
import { StandardDropdown } from './StandardDropdown';
import { StandardInput } from './StandardInput';
import { SearchableDescribedSelect, type SearchableDescribedOption } from './SearchableDescribedSelect';
import { CompactSegmentedControl } from './WindowDetailControls';
import { AssemblyLibraryPicker } from './AssemblyLibraryPicker';
import { useKeyedState } from '../hooks/useKeyedState';
import { useRowKeys } from '../hooks/useRowKeys';
import './GlobalButtonSystem.css';
import { moveLayerToGap } from '../lib/assemblyCalculator';
import {
  type AssemblyCavityVentilation,
  isExplicitWellVentilatedCavity,
  resolveAssemblyHeatTransferContext,
} from '../lib/assemblyCavityModel';
import {
  ISO6946_DEFAULT_INVERTED_ROOF_F_TIMES_X,
  ISO6946_DEFAULT_UK_PRECIPITATION_HEATING_SEASON_MM_PER_DAY,
} from '../lib/iso6946AnnexF';
import {
  defaultAnnexFAirVoidLevelForCavityType,
  ISO6946_ANNEX_F_AIR_VOID_EFFECT_LABELS,
  resolveAnnexFPrimaryCavityLayerIndex,
} from '../lib/annexFCavity';
import { loadBundledAssemblyLibrary, upsertUserAssembly, upsertUserMaterial, type BundledAssemblyLibrary } from '../lib/assemblyLibrary';
import {
  buildUserAssemblyExample,
  isOwnMaterialId,
  layersFromLibraryAssembly,
  layerWithOwnMaterial,
  libraryElementTypeForMode,
  libraryWithOwnMaterials,
  ownMaterials,
  withLayerMaterialProperties,
} from '../lib/assemblyUserLibrary';
import { computeLayersApply, envelopeInputs, libraryRowFigure, OWN_LAYERS_ID } from '../lib/multiSelectAssemblyApply';
import { buildAssemblyMaterialPickerSections } from '../lib/assemblyMaterialFabric';
import type {
  AssemblyElementMode,
  AssemblyLayer,
  AssemblyLayerCavity,
  AssemblyLayerSolid,
  ExternalDetailProfileLink,
  MaterialRow,
  RepeatingBridgeRow,
  VulcanAssemblyV1Envelope,
} from '../lib/assemblyTypes';
import type { GroundFloorType } from '../lib/groundFloor';
import type { GeometryWorkspaceResourcePort } from '../../../geometry-editor-host/src';
import { useGeometrySchemaPort } from '../../../geometry-editor-host/src/editorServicePorts';
import { targetRules } from '../../../geometry-editor-host/src/schemaPort';
import type {
  ExternalConstructionDetailProfile,
  ExternalDetailCataloguePort,
} from '../geometry/thermalBridge/externalDetailContracts';
import { Tooltip } from './Tooltip';

export interface AssemblyLayersProps {
  elementMode: AssemblyElementMode;
  /**
   * Pitch (degrees) from the element editor — drives ISO 13789 surface films for the U-value.
   * Edit pitch on the element.
   */
  elementPitchDeg: number;
  /** The element's layers (`vulcan_assembly_v1`, or the ones a typed value set aside). */
  appliedEnvelope?: VulcanAssemblyV1Envelope | null;
  /** Each edit's patch, as it is made: the element's values follow the layers. */
  onApply: (extraJsonPatch: Record<string, unknown>) => void;
  /** Host-owned access to the currently selected workspace. */
  workspaceResourcePort: GeometryWorkspaceResourcePort;
  /** The library as reloaded after a save, so the other pickers (Fabric tab, new elements) offer the saved row. */
  onLibrarySaved?: (library: BundledAssemblyLibrary) => void;
  /** Optional host-supplied recognised/manufacturer detail catalogue. */
  externalDetailCataloguePort?: ExternalDetailCataloguePort;
  /**
   * Wall or roof, from the element (`inferOpaqueSubtype`; a dormer's roofs section is a roof). For an opaque or
   * adjacent-conditioned element it picks the library rows, the library type a save files under, and the
   * inverted-roof correction.
   */
  opaqueSubtype: 'wall' | 'roof';
  /**
   * HEM ground `floor_type` when `elementMode` is ground. R_g split (`thermal_resist_insul`) is only meaningful for
   * suspended floors — when this is not `Suspended_floor`, the calculator uses a single construction R only.
   */
  groundFloorType?: GroundFloorType | null;
  /** The element's More, while it is open: the corrections and the detail profile show there. */
  moreSlot?: HTMLElement | null;
  /** With no layers yet, only the picker: the host shows the rows the element starts from (HEMIE's). */
  hideEmptyRows?: boolean;
}

function newBridgeId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `rb-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

/** The layers with `next` in place of the layer at `idx`. */
function withLayerAt(layers: AssemblyLayer[], idx: number, next: AssemblyLayer): AssemblyLayer[] {
  return layers.map((l, i) => (i === idx ? next : l));
}

function emptySolidLayer(): AssemblyLayer {
  return { kind: 'solid', materialId: '', thickness_m: 0.1 };
}

/** Studs, joists and rafters are timber, so a new repeating bridge starts as softwood. */
const DEFAULT_BRIDGE_MATERIAL_ID = 'mat.br443.timber_softwood';

/** A cavity is a material in the list: its value names its ventilation. */
const AIR_GAP_VALUE_PREFIX = 'air-gap:';
const AIR_GAPS: readonly { ventilation: AssemblyCavityVentilation; label: string }[] = [
  { ventilation: 'unventilated', label: 'Air gap, unventilated' },
  { ventilation: 'well_ventilated', label: 'Air gap, well ventilated' },
];
const airGapLabel = (layer: AssemblyLayerCavity) =>
  AIR_GAPS.find((gap) => gap.ventilation === (layer.ventilation ?? 'unventilated'))!.label;
const AIR_GAP_SECTION = {
  title: 'Air gaps',
  options: AIR_GAPS.map((gap): SearchableDescribedOption => ({ value: `${AIR_GAP_VALUE_PREFIX}${gap.ventilation}`, label: gap.label })),
};

/** A layer given another material: an air gap makes it a cavity, any other a solid layer, at the same thickness. */
function layerWithMaterial(layer: AssemblyLayer, value: string): AssemblyLayer {
  const thicknessM = layer.kind === 'solid' ? layer.thickness_m : layer.gap_thickness_m ?? 0;
  if (value.startsWith(AIR_GAP_VALUE_PREFIX)) {
    const ventilation = value.slice(AIR_GAP_VALUE_PREFIX.length) as AssemblyCavityVentilation;
    return layer.kind === 'cavity'
      ? { ...layer, ventilation }
      : { kind: 'cavity', ventilation, gap_thickness_m: thicknessM, surface_emissivity: 'high' };
  }
  return layer.kind === 'solid' ? { ...layer, materialId: value } : { kind: 'solid', materialId: value, thickness_m: thicknessM };
}

type BridgeMode = RepeatingBridgeRow['definition']['mode'];

/** A typed number above zero; a blank (or none) is undefined. */
function positive(text: string): number | undefined {
  const value = Number(text);
  return text.trim() !== '' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * A layer's rafters or studs: their material (softwood to start), and a fraction or a spacing
 * and width. The bridge exists once its numbers are given. A number left blank (on leaving the
 * field) removes it; while a field is being typed in, a partial value changes nothing.
 */
function RaftersOrStuds({ label, bridge, sections, defaultMaterialId, onChange }: {
  label: string;
  bridge: RepeatingBridgeRow | undefined;
  sections: React.ComponentProps<typeof SearchableDescribedSelect>['sections'];
  defaultMaterialId: string;
  onChange: (bridge: RepeatingBridgeRow | undefined) => void;
}) {
  const definition = bridge?.definition;
  // How the bridge is given, and a spacing or width typed before the other: the bridge keeps
  // its old numbers until the new way's are complete.
  const [pending, setPending] = useState<{ materialId: string; mode: BridgeMode; spacingMm?: number; widthMm?: number }>(
    { materialId: defaultMaterialId, mode: definition?.mode ?? 'framing_fraction' },
  );
  const materialId = bridge?.bridgeMaterialId ?? pending.materialId;
  const mode = pending.mode;
  const spacingMm = definition?.mode === 'spacing_width' ? toMm(definition.spacing_m) : pending.spacingMm;
  const widthMm = definition?.mode === 'spacing_width' ? toMm(definition.width_m) : pending.widthMm;
  const make = (next: RepeatingBridgeRow['definition']): RepeatingBridgeRow =>
    ({ id: bridge?.id ?? newBridgeId(), bridgeMaterialId: materialId, definition: next });
  const remove = () => { if (bridge) onChange(undefined); };
  const setSpacingWidth = (spacing: number | undefined, width: number | undefined) => {
    setPending({ ...pending, spacingMm: spacing, widthMm: width });
    if (spacing && width) onChange(make({ mode: 'spacing_width', spacing_m: spacing / 1000, width_m: width / 1000 }));
  };
  // Leaving a spacing or width blank: the bridge goes, and the other number stays to finish it again.
  const clearSpacingWidth = (spacing: number | undefined, width: number | undefined) => {
    setPending({ ...pending, spacingMm: spacing, widthMm: width });
    if (definition?.mode === 'spacing_width') remove();
  };
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <div className="element-label">Rafters or studs</div>
      <div style={{ display: 'grid', gridTemplateColumns: mode === 'framing_fraction' ? '1fr 1fr' : '1fr 1fr 1fr', gap: 8 }}>
        <SearchableDescribedSelect
          aria-label={`${label} rafters or studs material`}
          value={materialId}
          placeholder="Choose"
          searchPlaceholder="Filter materials…"
          minWidth="100%"
          collapsibleSections
          menuZIndex={pickerMenuZ}
          sections={sections}
          onChange={(bridgeMaterialId) => {
            if (bridge) onChange({ ...bridge, bridgeMaterialId });
            else setPending({ ...pending, materialId: bridgeMaterialId });
          }}
        />
        {mode === 'framing_fraction' ? (
          <DraftSafeNumberInput
            aria-label={`${label} framing fraction`}
            placeholder="fraction"
            step={0.01}
            min={0}
            max={1}
            value={definition?.mode === 'framing_fraction' ? definition.framingFraction : ''}
            onChange={(e) => {
              const fraction = positive(e.target.value);
              if (fraction !== undefined) onChange(make({ mode: 'framing_fraction', framingFraction: fraction }));
            }}
            onBlur={(e) => { if (positive(e.target.value) === undefined && definition?.mode === 'framing_fraction') remove(); }}
            style={fullWidthNumberStyle}
          />
        ) : (
          <>
            <DraftSafeNumberInput aria-label={`${label} spacing (mm)`} placeholder="spacing mm" min={1} value={spacingMm ?? ''}
              onChange={(e) => { const v = positive(e.target.value); if (v !== undefined) setSpacingWidth(v, widthMm); }}
              onBlur={(e) => { if (positive(e.target.value) === undefined) clearSpacingWidth(undefined, widthMm); }}
              style={fullWidthNumberStyle} />
            <DraftSafeNumberInput aria-label={`${label} width (mm)`} placeholder="width mm" min={1} value={widthMm ?? ''}
              onChange={(e) => { const v = positive(e.target.value); if (v !== undefined) setSpacingWidth(spacingMm, v); }}
              onBlur={(e) => { if (positive(e.target.value) === undefined) clearSpacingWidth(spacingMm, undefined); }}
              style={fullWidthNumberStyle} />
          </>
        )}
      </div>
      <CompactSegmentedControl<BridgeMode>
        ariaLabel={`${label} rafters or studs given by`}
        value={mode}
        options={[{ value: 'framing_fraction', label: 'Fraction' }, { value: 'spacing_width', label: 'Spacing and width' }]}
        onChange={(next) => setPending({ ...pending, mode: next })}
      />
    </div>
  );
}

/** One value of an own material, stated on leaving the field. `read` gives undefined for text that it refuses: the text stays, with `refusal` under it. */
function OwnMaterialField<T>({ row, material, label, unit, value, refusal, read, onChange }: {
  row: string;
  /** The id of the material: another one (Undo, a pick, a value of it that changed) ends the text. */
  material: string;
  label: string;
  unit?: string;
  value: string | number | undefined;
  refusal: string;
  read: (text: string) => { value: T } | undefined;
  onChange: (value: T) => void;
}) {
  const [draft, setDraft] = useKeyedState<{ text: string; refused: boolean } | null>(material, null);
  return (
    <StandardInput type="text" inputMode={unit ? 'decimal' : undefined} label={label} aria-label={`${row} ${label.toLowerCase()}`} unit={unit}
      variant="ghost" size="sm" value={draft?.text ?? value ?? ''} error={draft?.refused ? refusal : undefined}
      onChange={(event) => setDraft({ text: event.target.value, refused: false })}
      onBlur={() => {
        if (!draft) return;
        const next = read(draft.text.trim());
        setDraft(next ? null : { ...draft, refused: true });
        if (next && next.value !== value) onChange(next.value);
      }} />
  );
}

/** The most is above any building material, metals included. A λ of 40 for 0.04 is under it: a warning says so (`pushFarOutWarnings`). */
const OWN_MATERIAL_NUMBERS = {
  lambda_W_mK: { label: 'Thermal conductivity', noun: 'a thermal conductivity', unit: 'W/m·K', most: 500 },
  density_kg_m3: { label: 'Density', noun: 'a density', unit: 'kg/m³', most: 20000 },
  specific_heat_J_kg_K: { label: 'Specific heat capacity', noun: 'a specific heat capacity', unit: 'J/kg·K', most: 10000 },
};

/** The name and values of the assessor's own material. A blank density or specific heat is not known: the layers then give no heat capacity. */
function OwnMaterialFields({ label, material, onChange }: { label: string; material: MaterialRow; onChange: (material: MaterialRow) => void }) {
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <OwnMaterialField row={label} material={material.id} label="Material name" value={material.name} refusal="Enter a name for the material."
        read={(text) => (text ? { value: text } : undefined)} onChange={(name) => onChange({ ...material, name })} />
      <div style={{ display: 'grid', gap: 8, gridTemplateColumns: '1fr 1fr', alignItems: 'start' }}>
        {(['lambda_W_mK', 'density_kg_m3', 'specific_heat_J_kg_K'] as const).map((property) => {
          const { label: name, noun, unit, most } = OWN_MATERIAL_NUMBERS[property];
          return (
            <div key={property} style={property === 'lambda_W_mK' ? { gridColumn: '1 / -1' } : undefined}>
              <OwnMaterialField<number | undefined> row={label} material={material.id} label={name} unit={unit} value={material[property]}
                refusal={`Enter ${noun} above 0, up to ${most} ${unit}, with a point for decimals.`}
                read={(text) => {
                  const value = positive(text);
                  if (value === undefined ? text !== '' || property === 'lambda_W_mK' : value > most) return undefined;
                  return { value };
                }}
                onChange={(value) => onChange({
                  ...material,
                  // A density or a specific heat takes the place of a volumetric value.
                  ...(property === 'lambda_W_mK' ? {} : { volumetric_heat_capacity_MJ_m3K: undefined }),
                  [property]: value,
                })} />
            </div>
          );
        })}
      </div>
      {(material.density_kg_m3 === undefined || material.specific_heat_J_kg_K === undefined) && material.volumetric_heat_capacity_MJ_m3K === undefined && (
        <div className="field-source-note" title="Enter the density and the specific heat capacity, or enter the element's heat capacity.">Enter both, or the element&apos;s heat capacity.</div>
      )}
    </div>
  );
}

const pickerMenuZ = 13000;

/** A number with no trailing zeros, at most 4 decimals. */
const short = (value: number) => String(Number(value.toFixed(4)));
/** To 0.1 mm: a plasterboard is 12.5 mm. The name of a build-up keeps whole mm: saved junctions find their wall by it. */
const toMm = (metres: number) => Math.round(metres * 10_000) / 10;

const fullWidthNumberStyle: React.CSSProperties = { ...layerNumberInputStyle, width: '100%', boxSizing: 'border-box' };

const assemblyFieldActionStyle: React.CSSProperties = {
  minHeight: 'var(--form-input-height)',
  height: 'var(--form-input-height)',
  borderRadius: 'var(--form-input-radius)',
};

function externalDetailProfileLink(
  profile: ExternalConstructionDetailProfile,
): ExternalDetailProfileLink {
  return {
    source: profile.source,
    profileId: profile.id,
    label: profile.label,
  };
}

function coerceExternalDetailProfileLink(
  raw: unknown,
  externalDetailCataloguePort?: ExternalDetailCataloguePort,
): ExternalDetailProfileLink | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const source = typeof r.source === 'string' ? r.source.trim() : '';
  const profileId = typeof r.profileId === 'string' ? r.profileId.trim() : '';
  if (!source || !profileId) return null;
  const profile = externalDetailCataloguePort?.getProfile({ source, profileId, label: profileId });
  if (profile) return externalDetailProfileLink(profile);
  const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim() : profileId;
  return { source, profileId, label };
}

/** What the user edits: the layers and the corrections they carry. */
interface AssemblyDraft {
  layers: AssemblyLayer[];
  externalDetailProfile: ExternalDetailProfileLink | null;
  /** When several cavity layers exist, which drives Annex F ΔU_g (inside → outside order in list). */
  annexFPrimaryCavityLayerIndex: number | null;
  /** Fasteners per m² and each one's χ: a blank (0) means none. */
  annexNf: number;
  annexChi: number;
  /** An inverted roof: its drainage factor f×x is given (a blank means none). */
  annexInvertedRoof: boolean;
  /** Heating-season rainfall, mm per day; undefined: the default. */
  annexPMm: number | undefined;
  annexFTimesX: number;
}

/**
 * An element's layers, inline in its panel, inside to outside: the library picker, one row per
 * layer (a click opens it) and the corrections. Every edit applies at once (`onApply`), so the
 * element's U-value, heat capacity and mass distribution follow the layers, with undo.
 */
export const AssemblyLayers: React.FC<AssemblyLayersProps> = ({
  elementMode,
  elementPitchDeg,
  appliedEnvelope = null,
  onApply,
  workspaceResourcePort,
  onLibrarySaved,
  externalDetailCataloguePort,
  opaqueSubtype,
  groundFloorType = null,
  moreSlot = null,
  hideEmptyRows = false,
}) => {
  const annexFieldId = useId();
  // The target takes areal heat capacity as a number or as a class on its own scale.
  // The rule follows the target alone, not the model settings, so the layers need no store.
  const arealHeatCapacityInput = targetRules(useGeometrySchemaPort(), {}).arealHeatCapacity;

  const supportsExternalDetails = externalDetailCataloguePort !== undefined;
  const initialDraft = useMemo(() => {
    const { layers, primaryCavityLayerIndex, annex } = envelopeInputs(appliedEnvelope);
    return {
      layers,
      /** A saved stack shows its errors at once; a blank one waits for the first edit. */
      fromSaved: layers.length > 0,
      externalDetailProfile: supportsExternalDetails
        ? coerceExternalDetailProfileLink(
            appliedEnvelope?.assemblySnapshot?.externalDetailProfile,
            externalDetailCataloguePort,
          )
        : null,
      primaryCavityLayerIndex,
      nf: annex.nf,
      chi: annex.chi,
      invertedRoof: annex.invertedRoof,
      // The default shows as the field's placeholder, not as a typed value.
      precipitation: annex.pMm === ISO6946_DEFAULT_UK_PRECIPITATION_HEATING_SEASON_MM_PER_DAY ? undefined : annex.pMm,
      fTimesX: annex.fTimesX,
    };
  }, [
    appliedEnvelope,
    externalDetailCataloguePort,
    supportsExternalDetails,
  ]);
  const draftResetKey = useMemo(() => JSON.stringify({
    appliedEnvelope,
    supportsExternalDetails,
  }), [appliedEnvelope, supportsExternalDetails]);

  const [workspaceLibrary, setLibrary] = useState<BundledAssemblyLibrary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useKeyedState<AssemblyDraft>(draftResetKey, {
    layers: initialDraft.layers,
    externalDetailProfile: initialDraft.externalDetailProfile,
    annexFPrimaryCavityLayerIndex: initialDraft.primaryCavityLayerIndex,
    annexNf: initialDraft.nf,
    annexChi: initialDraft.chi,
    annexInvertedRoof: initialDraft.invertedRoof,
    annexPMm: initialDraft.precipitation,
    annexFTimesX: initialDraft.fTimesX,
  });
  const { layers, externalDetailProfile, annexNf, annexChi, annexInvertedRoof, annexPMm, annexFTimesX } = draft;
  const library = useMemo(() => workspaceLibrary && libraryWithOwnMaterials(workspaceLibrary, layers), [workspaceLibrary, layers]);
  // Row keys by position: an applied edit that re-reads the layers as new objects keeps every row (`useRowKeys`).
  const layerRowKeys = useRowKeys(layers.length);
  const [layersEdited, setLayersEdited] = useKeyedState(draftResetKey, false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  /** The row open for its material, bridges and Remove. */
  const [openRow, setOpenRowState] = useState<number | null>(null);
  /**
   * The open row whose "+ Rafters or studs" was clicked: its bridge fields show though it has none
   * yet. Another open row, or rows moved, removed or replaced, clear it.
   */
  const [bridgesRow, setBridgesRow] = useState<number | null>(null);
  const setOpenRow = (row: number | null) => {
    setOpenRowState(row);
    setBridgesRow(null);
  };
  const [saveBusy, setSaveBusy] = useState(false);
  const [dragLayerIdx, setDragLayerIdx] = useState<number | null>(null);
  /** Gap index 0…n while dragging (line before row `k`, or after last when `n`). */
  const [dropInsertAt, setDropInsertAt] = useState<number | null>(null);
  const reloadLibrary = useCallback(async () => {
    const lib = await loadBundledAssemblyLibrary(workspaceResourcePort);
    setLibrary(lib);
    onLibrarySaved?.(lib);
  }, [onLibrarySaved, workspaceResourcePort]);

  useEffect(() => {
    let cancel = false;
    loadBundledAssemblyLibrary(workspaceResourcePort)
      .then((lib) => {
        if (!cancel) {
          setLibrary(lib);
          setLoadError(null);
        }
      })
      .catch((e: unknown) => {
        if (!cancel) {
          setLoadError(`The build-up library did not load: ${presetFailureReason(e, 'Vulcan could not read it. Try again')}.`);
        }
      });
    return () => {
      cancel = true;
    };
  }, [workspaceResourcePort]);

  const libraryElementType = useMemo(
    () => libraryElementTypeForMode(elementMode, opaqueSubtype),
    [elementMode, opaqueSubtype],
  );

  const materialSectionsByLayer = useMemo(() => {
    if (!library) return [];
    return layers.map((L) =>
      buildAssemblyMaterialPickerSections(
        library,
        elementMode,
        L.kind === 'solid' ? L.materialId : undefined,
      ),
    );
  }, [library, elementMode, layers]);

  const defaultBridgeMaterialId = useMemo(
    () => (library?.materialsById.has(DEFAULT_BRIDGE_MATERIAL_ID) ? DEFAULT_BRIDGE_MATERIAL_ID : ''),
    [library],
  );

  const libraryAssemblyOptions = useMemo(() => {
    if (!library) return [];
    return library.examples.filter((ex) => ex.elementType === libraryElementType);
  }, [library, libraryElementType]);

  /** The library row these layers are, so the picker keeps its name until the layers change. */
  const chosenAssemblyId = useMemo(() => {
    if (!library) return '';
    // The stored layers carry their materials' properties; a library row's take the same ones.
    const stamped = (rows: AssemblyLayer[]) => JSON.stringify(withLayerMaterialProperties(rows, library.materialsById));
    const current = stamped(layers);
    const row = libraryAssemblyOptions.find((ex) =>
      stamped(layersFromLibraryAssembly(ex, library.materialsById, library.cavityResistanceByType)) === current);
    return row?.id ?? '';
  }, [library, libraryAssemblyOptions, layers]);

  const externalDetailProfiles = useMemo(
    () => externalDetailCataloguePort?.listProfiles() ?? [],
    [externalDetailCataloguePort],
  );

  const externalDetailProfileSections = useMemo(() => {
    if (!supportsExternalDetails) return [];
    const bySystem = new Map<string, ExternalConstructionDetailProfile[]>();
    for (const profile of externalDetailProfiles) {
      if (profile.elementType !== 'wall') continue;
      const title = `${profile.sourceShortName} · ${profile.systemName}`;
      const list = bySystem.get(title) ?? [];
      list.push(profile);
      bySystem.set(title, list);
    }
    return [...bySystem.entries()].map(([title, profiles]) => ({
      title,
      options: profiles.map((profile) => ({
        value: profile.id,
        label: profile.optionLabel ?? profile.label,
        description: profile.description ?? `${profile.junctions.length} details`,
        searchText: profile.label,
      })),
    }));
  }, [externalDetailProfiles, supportsExternalDetails]);

  const selectedExternalDetailProfile = useMemo(
    () => externalDetailCataloguePort?.getProfile(externalDetailProfile),
    [externalDetailCataloguePort, externalDetailProfile],
  );

  /**
   * Everything a draft of the layers gives: what the rows show, and the patch an edit applies
   * (null while the layers are incomplete).
   */
  const computeAssembly = (draft: AssemblyDraft) => {
    const {
      layers, externalDetailProfile, annexFPrimaryCavityLayerIndex,
      annexNf, annexChi, annexInvertedRoof, annexPMm, annexFTimesX,
    } = draft;
    const useSuspendedGroundVoidSplit = elementMode === 'BuildingElementGround' && groundFloorType === 'Suspended_floor'
      && layers.some((L) => L.kind === 'cavity' && isExplicitWellVentilatedCavity(L));
    const annexFPrimaryCavityResolved = resolveAnnexFPrimaryCavityLayerIndex(layers, annexFPrimaryCavityLayerIndex);
    // The U-value, resistance and heat capacity are the converter's (Rust, through the host's WASM).
    const applied = library
      ? computeLayersApply({
          layers,
          library,
          elementMode,
          pitchDeg: elementPitchDeg,
          assemblyId: OWN_LAYERS_ID,
          arealHeatCapacity: arealHeatCapacityInput,
          groundFloorType,
          isRoof: opaqueSubtype === 'roof',
          primaryCavityLayerIndex: annexFPrimaryCavityLayerIndex,
          annex: { nf: annexNf, chi: annexChi, invertedRoof: annexInvertedRoof, pMm: annexPMm ?? ISO6946_DEFAULT_UK_PRECIPITATION_HEATING_SEASON_MM_PER_DAY, fTimesX: annexFTimesX },
          externalDetailProfile: supportsExternalDetails ? externalDetailProfile : null,
        })
      : null;
    /**
     * Each layer's own R, quiet in its row, while the rows are the calculated layers. A
     * well-ventilated cavity ends them: the rows inside it have R, the cavity and the rows outside none.
     */
    const seriesR = applied?.fabric?.detail.layer_resistances ?? [];
    const layerSeriesR: readonly (number | undefined)[] = useSuspendedGroundVoidSplit
      || seriesR.length !== resolveAssemblyHeatTransferContext(layers, elementPitchDeg).effectiveLayers.length
      ? [] : seriesR;
    const assemblyApplyErrors = applied?.errors ?? [];
    const showApplyErrors = assemblyApplyErrors.length > 0 && (layersEdited || initialDraft.fromSaved);
    const patch = applied?.patch ?? null;
    return {
      useSuspendedGroundVoidSplit, layerSeriesR, annexFPrimaryCavityResolved,
      assemblyApplyErrors, showApplyErrors, stackValidForApply: patch !== null, patch,
    };
  };
  const {
    useSuspendedGroundVoidSplit, layerSeriesR, annexFPrimaryCavityResolved,
    assemblyApplyErrors, showApplyErrors, stackValidForApply,
  } = computeAssembly(draft);

  /** An edit: the draft changes, and applies to the element at once when the layers are complete. */
  const edit = (changes: Partial<AssemblyDraft>) => {
    setSaveMessage(null);
    const next = { ...draft, ...changes };
    setDraft(next);
    const { patch } = computeAssembly(next);
    if (patch) onApply(patch);
  };
  const setLayers = (next: AssemblyLayer[] | ((previous: AssemblyLayer[]) => AssemblyLayer[])) => {
    setLayersEdited(true);
    const changed = typeof next === 'function' ? next(draft.layers) : next;
    // A layer given another material takes that one's values at once: it keeps none of an own material's.
    edit({ layers: library ? withLayerMaterialProperties(changed, library.materialsById) : changed });
  };
  const setExternalDetailProfile = (externalDetailProfile: ExternalDetailProfileLink | null) => edit({ externalDetailProfile });
  const setAnnexNf = (annexNf: number) => edit({ annexNf });
  const setAnnexChi = (annexChi: number) => edit({ annexChi });
  const setAnnexPMm = (annexPMm: number | undefined) => edit({ annexPMm });
  /** A blank drainage factor: no inverted roof. */
  const setAnnexFTimesX = (fTimesX: number | undefined) => edit(fTimesX === undefined
    ? { annexInvertedRoof: false, annexFTimesX: ISO6946_DEFAULT_INVERTED_ROOF_F_TIMES_X }
    : { annexInvertedRoof: true, annexFTimesX: fTimesX });

  const handleSaveToLibrary = async () => {
    if (!library || assemblyApplyErrors.length > 0 || !stackValidForApply) return;
    setSaveBusy(true);
    setSaveMessage(null);
    try {
      const lt = libraryElementTypeForMode(elementMode, opaqueSubtype);
      const ex = buildUserAssemblyExample(
        layers,
        elementMode,
        lt,
        library.materialsById,
        library.cavityRows,
        supportsExternalDetails ? externalDetailProfile : null,
      );
      // The saved build-up names its materials by id, so the library gets the own ones first.
      for (const material of ownMaterials(layers)) await upsertUserMaterial(material, workspaceResourcePort);
      await upsertUserAssembly(ex, workspaceResourcePort);
      await reloadLibrary();
      setSaveMessage('Saved to your build-ups');
    } catch (e: unknown) {
      setSaveMessage(`The build-up was not saved: ${presetFailureReason(e, 'Vulcan could not write the file. Try again')}.`);
    } finally {
      setSaveBusy(false);
    }
  };

  /** A new layer at the inside (0) or the outside end, open to pick its material. */
  const addLayer = (at: number) => {
    layerRowKeys.added(at);
    setLayers([...layers.slice(0, at), emptySolidLayer(), ...layers.slice(at)]);
    setOpenRow(at);
  };
  const endRow = (label: 'Inside' | 'Outside', at: number) => <LayerEndRow label={label} onAdd={() => addLayer(at)} />;
  /**
   * The open row's conductivity and the sum that gives its R ("λ 1.05 W/m·K · R = 0.2 m ÷ 1.05 =
   * 0.19"); only λ when the row's R is not that sum (studs, or no R shown).
   */
  const layerLambda = (layer: AssemblyLayer): number | undefined => {
    if (layer.kind !== 'solid') return undefined;
    const lambda = library?.materialsById.get(layer.materialId)?.lambda_W_mK;
    return typeof lambda === 'number' && lambda > 0 ? lambda : undefined;
  };
  /** "R = 0.2 m ÷ 1.05 = 0.19": only for a plain layer (studs combine their R otherwise). */
  const rSum = (layer: AssemblyLayer, r: number | undefined): string | null => {
    const lambda = layerLambda(layer);
    if (layer.kind !== 'solid' || lambda === undefined || layer.repeatingBridges?.length || r === undefined
      || Math.abs(r - layer.thickness_m / lambda) >= 0.005) return null;
    return `R = ${short(layer.thickness_m)} m ÷ ${short(lambda)} = ${r.toFixed(2)}`;
  };
  const conductivityLine = (layer: AssemblyLayer, r: number | undefined) => {
    const lambda = layerLambda(layer);
    if (lambda === undefined) return null;
    const sum = rSum(layer, r);
    return <div className="field-source-note" data-layer-conductivity>{`λ ${short(lambda)} W/m·K${sum ? ` · ${sum}` : ''}`}</div>;
  };
  /** An own material shows its fields; another is the start of one: its values stay until they are changed. */
  const materialEditor = (layer: AssemblyLayerSolid, label: string, setLayer: (next: AssemblyLayer) => void) => {
    if (!layer.materialId) return <div className="field-source-note">Not listed? Pick the nearest and edit it.</div>;
    const material = library?.materialsById.get(layer.materialId);
    if (!material) return null;
    const setMaterial = (next: MaterialRow) => setLayer(layerWithOwnMaterial(layer, next));
    return isOwnMaterialId(material.id)
      ? <OwnMaterialFields label={label} material={material} onChange={setMaterial} />
      : <div><button type="button" className="field-source-note__link" onClick={() => setMaterial(material)}>Edit material</button></div>;
  };
  const layerName = (layer: AssemblyLayer): string => {
    if (layer.kind === 'cavity') return airGapLabel(layer);
    const material = library?.materialsById.get(layer.materialId);
    return material?.shortName || material?.name || layer.materialId || 'Choose a material';
  };

  return (
    // A go-to lands here once the layers show, not on the space they load into.
    <div data-assembly-layers data-field-key={library ? 'vulcan_assembly_v1' : undefined} style={{ color: 'var(--text-primary)' }}>
          {loadError && (
            <div style={{ color: 'var(--error-text)', marginBottom: 10, fontSize: 13 }}>{loadError}</div>
          )}

          {library && (
            <div style={{ marginBottom: 12 }}>
              <div className="element-label" style={{ marginBottom: 6 }}>Layers</div>
              <AssemblyLibraryPicker
                library={library}
                elementType={libraryElementType}
                figure={(row) => libraryRowFigure(row, library, elementMode, elementPitchDeg, {
                  arealHeatCapacity: arealHeatCapacityInput,
                  groundFloorType,
                  isRoof: opaqueSubtype === 'roof',
                })}
                value={chosenAssemblyId}
                menuZIndex={pickerMenuZ}
                onSave={() => void handleSaveToLibrary()}
                saveDisabled={saveBusy || assemblyApplyErrors.length > 0 || !stackValidForApply}
                onPick={(row) => {
                  if (!row) return;
                  const next = layersFromLibraryAssembly(
                    row,
                    library.materialsById,
                    library.cavityResistanceByType,
                  );
                  if (next.length === 0) return;
                  setLayersEdited(true);
                  setBridgesRow(null);
                  // A library row carries no fasteners, inverted roof or main-cavity pick: clear them
                  // so the U applied is the U the option showed.
                  edit({
                    layers: next,
                    annexNf: 0,
                    annexChi: 0,
                    annexInvertedRoof: false,
                    annexFTimesX: ISO6946_DEFAULT_INVERTED_ROOF_F_TIMES_X,
                    annexFPrimaryCavityLayerIndex: null,
                    externalDetailProfile: coerceExternalDetailProfileLink(row.externalDetailProfile, externalDetailCataloguePort),
                  });
                }}
              />
              {elementMode === 'BuildingElementGround' && groundFloorType === 'Suspended_floor' && (
                <div className="field-source-note" data-suspended-floor-note title="A suspended floor takes only layers with a ventilated void.">Only layers with a ventilated void apply.</div>
              )}
              {saveMessage && (
                <div
                  style={{
                    fontSize: 12,
                    marginTop: 6,
                    padding: '8px 10px',
                    borderRadius: 6,
                    background: saveMessage.startsWith('Saved')
                      ? 'var(--success-bg)'
                      : 'var(--error-bg)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {saveMessage}
                </div>
              )}
            </div>
          )}

          {!(hideEmptyRows && layers.length === 0) && <div style={{ marginBottom: 12 }}>
          <LayerRows>
          {endRow('Inside', 0)}
          {layers.map((layer, idx) => {
            const n = layers.length;
            const label = `Layer ${idx + 1}`;
            const insertAt = (e: React.DragEvent<HTMLDivElement>) => {
              const rect = e.currentTarget.getBoundingClientRect();
              return e.clientY < rect.top + rect.height / 2 ? idx : idx + 1;
            };
            const setLayer = (next: AssemblyLayer) => setLayers(withLayerAt(layers, idx, next));
            return (
            <LayerRow
              key={layerRowKeys.keys[idx]}
              label={label}
              active={openRow === idx}
              r={layerSeriesR[idx]}
              rTitle={(() => { const sum = rSum(layer, layerSeriesR[idx]); return sum ? `${sum} m²·K/W` : undefined; })()}
              drag={{
                dragging: dragLayerIdx === idx,
                index: idx,
                count: n,
                insertLine: dropInsertAt === idx ? 'above' : dropInsertAt === n && idx === n - 1 ? 'below' : undefined,
                onDragStart: (e) => {
                  setDragLayerIdx(idx);
                  e.dataTransfer.setData('text/plain', String(idx));
                  e.dataTransfer.effectAllowed = 'move';
                },
                onDragEnd: () => {
                  setDragLayerIdx(null);
                  setDropInsertAt(null);
                },
                onDragOver: (e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  setDropInsertAt(insertAt(e));
                },
                onDrop: (e) => {
                  e.preventDefault();
                  const from = parseInt(e.dataTransfer.getData('text/plain'), 10);
                  setDragLayerIdx(null);
                  setDropInsertAt(null);
                  if (!Number.isFinite(from)) return;
                  setBridgesRow(null);
                  const gap = insertAt(e);
                  if (from >= 0 && from < n && gap !== from && gap !== from + 1) layerRowKeys.moved(from, gap > from ? gap - 1 : gap);
                  setLayers((prev) => moveLayerToGap(prev, from, gap));
                },
                onMove: (step) => {
                  setBridgesRow(null);
                  layerRowKeys.moved(idx, idx + step);
                  // A gap index: one place up is the gap above this layer, one place down the gap under the next.
                  setLayers((prev) => moveLayerToGap(prev, idx, step < 0 ? idx - 1 : idx + 2));
                },
              }}
              thickness={layer.kind === 'solid' ? {
                valueMm: toMm(layer.thickness_m),
                blankRefusal: `Enter a thickness in mm for ${label}. A blank thickness is not used.`,
                onChange: (mm) => {
                  if (mm !== undefined) setLayer({ ...layer, thickness_m: mm / 1000 });
                },
              } : {
                valueMm: layer.gap_thickness_m === undefined ? '' : toMm(layer.gap_thickness_m),
                onChange: (mm) => setLayer({ ...layer, gap_thickness_m: mm === undefined ? undefined : mm / 1000 }),
              }}
              details={openRow === idx && library ? (
                <div style={{ display: 'grid', gap: 10, margin: '6px 0 6px' }}>
                  {conductivityLine(layer, layerSeriesR[idx])}
                  {layer.kind === 'solid' && materialEditor(layer, label, setLayer)}
                  {layer.kind === 'cavity' && (
                    <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
                      <StandardDropdown
                        label="Surface emissivity"
                        aria-label="Cavity emissivity"
                        value={layer.surface_emissivity ?? 'high'}
                        onChange={(value) => setLayer({ ...layer, surface_emissivity: value as 'high' | 'low' })}
                        options={[{ value: 'high', label: 'High emissivity' }, { value: 'low', label: 'Low emissivity' }]}
                        variant="ghost"
                        size="md"
                      />
                      {!useSuspendedGroundVoidSplit && (() => {
                        // Annex F's air-gap effect counts on one cavity, the main one: choosing it on
                        // another cavity's row makes that one the main cavity.
                        const main = idx === annexFPrimaryCavityResolved;
                        const suggestedLevel = defaultAnnexFAirVoidLevelForCavityType(layer.cavityType ?? '', library.cavityRows);
                        return (
                          <StandardDropdown
                            label="Optional extra air-gap effect"
                            aria-label="Optional extra air-gap effect"
                            value={!main ? 'none' : layer.annexFAirVoidLevelOverride === undefined ? 'suggested' : String(layer.annexFAirVoidLevelOverride)}
                            onChange={(v) => {
                              if (v === 'none') return;
                              const next: AssemblyLayerCavity = { ...layer, annexFAirVoidLevelOverride: Number(v) as 0 | 1 | 2 };
                              if (v === 'suggested') delete next.annexFAirVoidLevelOverride;
                              setLayersEdited(true);
                              edit({
                                layers: withLayerAt(layers, idx, next),
                                ...(main ? {} : { annexFPrimaryCavityLayerIndex: idx }),
                              });
                            }}
                            options={[
                              ...(!main ? [{ value: 'none', label: 'On another air gap' }] : []),
                              { value: 'suggested', label: `Use suggested (${ISO6946_ANNEX_F_AIR_VOID_EFFECT_LABELS[suggestedLevel]})` },
                              ...([0, 1, 2] as const).filter((level) => level !== suggestedLevel).map((level) => ({ value: String(level), label: ISO6946_ANNEX_F_AIR_VOID_EFFECT_LABELS[level] })),
                            ]}
                            variant="ghost"
                            size="md"
                          />
                        );
                      })()}
                    </div>
                  )}
                  {layer.kind === 'solid' && !layer.repeatingBridges?.length && bridgesRow !== idx && (
                    <div>
                      <button type="button" className="field-source-note__link" onClick={() => setBridgesRow(idx)}>+ Rafters or studs</button>
                    </div>
                  )}
                  {layer.kind === 'solid' && (layer.repeatingBridges?.length || bridgesRow === idx) && (() => {
                    const bridges = layer.repeatingBridges ?? [];
                    const sections = buildAssemblyMaterialPickerSections(library, elementMode, undefined);
                    const setBridge = (bidx: number, bridge: RepeatingBridgeRow | undefined) => {
                      const next = bridge
                        ? (bridges.length ? bridges.map((b, j) => (j === bidx ? bridge : b)) : [bridge])
                        : bridges.filter((_, j) => j !== bidx);
                      const solid: typeof layer = { ...layer, repeatingBridges: next };
                      if (!next.length) delete solid.repeatingBridges;
                      setLayer(solid);
                    };
                    return (bridges.length ? bridges : [undefined]).map((bridge, bidx) => (
                      // The first is keyed by place, not by its bridge: a bridge made or removed mid-typing keeps the field and its focus.
                      <RaftersOrStuds key={bidx === 0 ? 'first' : bridge!.id} label={label} bridge={bridge} sections={sections}
                        defaultMaterialId={defaultBridgeMaterialId} onChange={(next) => setBridge(bidx, next)} />
                    ));
                  })()}
                  <div>
                    <button
                      type="button"
                      className="btn btn-ghost btn-ghost--danger btn-small"
                      style={assemblyFieldActionStyle}
                      onClick={() => {
                        layerRowKeys.removed(idx);
                        setLayers(layers.filter((_, i) => i !== idx));
                        setOpenRow(null);
                      }}
                    >
                      Remove layer
                    </button>
                  </div>
                </div>
              ) : undefined}
            >
              {openRow === idx && library ? <>
                {/* Open, the name is its material picker: the name shows once. */}
                <Tooltip tier="hint">
                  <button type="button" className="layer-row__close" aria-label={`Close ${label}`} aria-expanded
                    onClick={() => setOpenRow(null)}>▴</button>
                </Tooltip>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <SearchableDescribedSelect
                    aria-label={`${label} material`}
                    value={layer.kind === 'cavity' ? `${AIR_GAP_VALUE_PREFIX}${layer.ventilation ?? 'unventilated'}` : layer.materialId}
                    placeholder="Choose a material"
                    searchPlaceholder="Filter materials…"
                    minWidth="100%"
                    triggerVariant="standard"
                    triggerSize="sm"
                    collapsibleSections
                    menuZIndex={pickerMenuZ}
                    sections={[AIR_GAP_SECTION, ...(materialSectionsByLayer[idx] ?? [])]}
                    onChange={(value) => setLayer(layerWithMaterial(layer, value))}
                  />
                </div>
              </> : (
                <LayerRowName name={layerName(layer)} open={openRow === idx} italic={layer.kind === 'cavity'}
                  onToggle={() => setOpenRow(openRow === idx ? null : idx)} />
              )}
            </LayerRow>
            );
          })}

          {endRow('Outside', layers.length)}
          </LayerRows>
          </div>}

          {moreSlot && createPortal(
            <div data-assembly-more style={{ display: 'grid', gap: 12 }}>
              {(elementMode === 'BuildingElementOpaque' || elementMode === 'BuildingElementAdjacentConditionedSpace') && (
                <>
                  <div style={{ display: 'grid', gap: 6 }}>
                    <div className="element-label">Fasteners</div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      <label htmlFor={`${annexFieldId}-nf`} style={{ display: 'grid', gap: 4, fontSize: 12 }}>
                        <span>How many per square metre of face?</span>
                        <DraftSafeNumberInput id={`${annexFieldId}-nf`} min={0} step={0.01} value={annexNf || ''}
                          onChange={(e) => {
                            // A blank means no fasteners. A number below zero is refused with the build-up's errors.
                            const text = e.target.value.trim();
                            setAnnexNf(text === '' ? 0 : Number(text));
                          }} style={fullWidthNumberStyle} />
                      </label>
                      <label htmlFor={`${annexFieldId}-chi`} style={{ display: 'grid', gap: 4, fontSize: 12 }}>
                        <span title="Thermal loss characteristic per fastener (ISO 6946 symbol χ)">Heat loss per fastener (W/m²K)</span>
                        <DraftSafeNumberInput id={`${annexFieldId}-chi`} min={0} step={0.001} value={annexChi || ''}
                          onChange={(e) => {
                            const text = e.target.value.trim();
                            setAnnexChi(text === '' ? 0 : Number(text));
                          }} style={fullWidthNumberStyle} />
                      </label>
                    </div>
                  </div>
                  {opaqueSubtype === 'roof' && (
                    <div style={{ display: 'grid', gap: 6 }}>
                      <div className="element-label">Inverted roof</div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <label htmlFor={`${annexFieldId}-fx`} style={{ display: 'grid', gap: 4, fontSize: 12 }}>
                          <span title="From manufacturer or national tables; ISO 6946 uses symbol f×x">Drainage / system factor (f×x)</span>
                          <DraftSafeNumberInput id={`${annexFieldId}-fx`} min={0} step={0.001} value={annexInvertedRoof ? annexFTimesX : ''}
                            onChange={(e) => {
                              const text = e.target.value.trim();
                              const value = Number(text);
                              if (text === '') setAnnexFTimesX(undefined);
                              else if (Number.isFinite(value) && value >= 0) setAnnexFTimesX(value);
                            }}
                            style={fullWidthNumberStyle} />
                        </label>
                        <label htmlFor={`${annexFieldId}-p`} style={{ display: 'grid', gap: 4, fontSize: 12 }}>
                          <span title="A blank uses the default: a UK heating-season average. Replace it with project or national data when you have it.">Heating-season rainfall (mm per day)</span>
                          <DraftSafeNumberInput id={`${annexFieldId}-p`} min={0} step={0.1} value={annexPMm ?? ''}
                            placeholder={`${ISO6946_DEFAULT_UK_PRECIPITATION_HEATING_SEASON_MM_PER_DAY} (UK default)`}
                            onChange={(e) => {
                              // A blank uses the default. A number below zero is refused with the build-up's errors.
                              const text = e.target.value.trim();
                              setAnnexPMm(text === '' ? undefined : Number(text));
                            }} style={fullWidthNumberStyle} />
                        </label>
                      </div>
                    </div>
                  )}
                </>
              )}
              {supportsExternalDetails && (
                <div style={{ display: 'grid', gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
                    <span className="element-label">Detail profile</span>
                    {selectedExternalDetailProfile ? (
                      <span style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                        {selectedExternalDetailProfile.sourceShortName} · {selectedExternalDetailProfile.systemName}
                      </span>
                    ) : null}
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <SearchableDescribedSelect
                        aria-label="Detail profile"
                        value={selectedExternalDetailProfile?.id ?? ''}
                        placeholder="Not linked"
                        searchPlaceholder="Search detail profiles…"
                        minWidth="100%"
                        menuZIndex={pickerMenuZ}
                        collapsibleSections
                        sections={externalDetailProfileSections}
                        onChange={(profileId) => {
                          const profile = externalDetailCataloguePort?.getProfile(profileId);
                          setExternalDetailProfile(profile ? externalDetailProfileLink(profile) : null);
                        }}
                      />
                    </div>
                    {selectedExternalDetailProfile && (
                      <button type="button" className="btn btn-ghost btn-small" onClick={() => setExternalDetailProfile(null)}>
                        Remove link
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>,
            moreSlot,
          )}


          {showApplyErrors && (
            <div
              data-assembly-actions
              role="alert"
              style={{
                marginBottom: 12,
                color: 'var(--validation-error-text)',
                fontSize: 12,
              }}
            >
              {assemblyApplyErrors.map((error) => <div key={error}>{error}</div>)}
            </div>
          )}
    </div>
  );
};
