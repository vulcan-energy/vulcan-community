// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useGeometrySchemaPort, useGeometryWorkspaceResourcePort } from '../../../geometry-editor-host/src/editorServicePorts';
import { presetFailureReason } from '../geometry/parameterLibraryCatalog';
import { upsertUserMaterial, type BundledAssemblyLibrary } from '../lib/assemblyLibrary';
import type { MaterialRow } from '../lib/assemblyTypes';
import { insulationChoices, insulationTypeOf, isInsulation, NOT_INSULATION } from '../lib/assemblyMassHeuristic';
import { isOwnMaterialId, ownMaterial } from '../lib/assemblyUserLibrary';
import { materialSections } from '../lib/materialList';
import { deleteMaterial, materialUse, replaceMaterial } from '../lib/ownMaterialChange';
import { OWN_MATERIAL_NUMBERS, ownNumberRefusal, readOwnNumber, type OwnMaterialNumber } from '../lib/ownMaterialNumbers';
import { showNotice } from '../lib/undoToast';
import { useGeometryStoreApi } from '../stores/geometryStore';
import { SearchableDescribedSelect } from './SearchableDescribedSelect';
import { StandardDropdown } from './StandardDropdown';
import { StandardInput } from './StandardInput';

type SelectProps = React.ComponentProps<typeof SearchableDescribedSelect>;

interface MaterialSelectProps extends Pick<SelectProps, 'aria-label' | 'aria-labelledby' | 'triggerVariant' | 'triggerSize'> {
  library: BundledAssemblyLibrary;
  value: string;
  /** What shows for a value that is in no list. */
  placeholder?: string;
  /** What only this place can be: an air gap, a cavity, the frame of a window. */
  otherSections?: SelectProps['sections'];
  /** A layer takes a heat capacity and no soil. */
  use: 'layer' | 'junction';
  /** `material`: the row of a material, and none for one of `otherSections`. */
  onChange: (value: string, material: MaterialRow | undefined) => void;
  /** Keeps a new material for the next wall and junction (`useKeepMaterial`). */
  onAdd: (material: MaterialRow) => void;
}

/** The one list of materials, with the form that adds one, and Edit beside the chosen one. */
export function MaterialSelect({ library, value, placeholder = 'Choose a material', otherSections, use, onChange, onAdd, ...trigger }: MaterialSelectProps) {
  const sections = useMemo(() => {
    const all = materialSections(library, value, use === 'junction');
    return [...all.filter((s) => s.startsOpen), ...(otherSections ?? []), ...all.filter((s) => !s.startsOpen)];
  }, [library, value, use, otherSections]);
  return (
    <SearchableDescribedSelect
      {...trigger}
      value={value}
      placeholder={placeholder}
      searchPlaceholder="Search name or λ"
      minWidth="100%"
      collapsibleSections
      menuZIndex={13000}
      sections={sections}
      isValueEditable={library.materialsById.has(value)}
      onChange={(next) => onChange(next, library.materialsById.get(next))}
      addNew={(name, close, edited) => {
        const material = library.materialsById.get(edited ?? '');
        return material && isOwnMaterialId(material.id)
          // One in use has no Delete, so this place goes blank only where the choice is not in the model yet.
          ? <EditMaterial material={material} library={library} use={use} onDone={close} onDelete={() => { if (material.id === value) onChange('', undefined); }} />
          : (
            <MaterialForm name={name} material={material} library={library} use={use} onSave={(added) => {
              onAdd(added);
              onChange(added.id, added);
              close();
            }} beside={material && <span style={besideStyle}>Vulcan adds it as your own material and uses it only here.</span>} />
          );
      }}
    />
  );
}

const besideStyle: React.CSSProperties = { fontSize: 12, color: 'var(--text-secondary)' };
const NUMBERS = Object.keys(OWN_MATERIAL_NUMBERS) as OwnMaterialNumber[];

/** Changes a material of the assessor's own wherever it is used, or deletes one that nothing uses. A saved build-up cannot let go of a material, so the text does not ask for that. */
function EditMaterial({ material, library, use, onDone, onDelete }: { material: MaterialRow; library: BundledAssemblyLibrary; use: 'layer' | 'junction'; onDone: () => void; onDelete: () => void }) {
  const store = useGeometryStoreApi();
  const port = useGeometryWorkspaceResourcePort();
  const schemaPort = useGeometrySchemaPort();
  const host = useMemo(() => ({ store, port, schemaPort }), [store, port, schemaPort]);
  /** Where the material is used, `null` where Vulcan cannot tell; undefined until it is read. */
  const [usedIn, setUsedIn] = useState<string | null>();
  useEffect(() => { materialUse(host, material).then(setUsedIn, () => setUsedIn(null)); }, [host, material]);
  if (usedIn === undefined) return null;
  return (
    <MaterialForm material={material} library={library} use={use}
      onSave={(next) => {
        if (next.id !== material.id) replaceMaterial(host, material, next, usedIn ?? '');
        onDone();
      }}
      beside={<>
        <button type="button" className="btn btn-ghost btn-small" disabled={usedIn !== ''} onClick={() => {
          deleteMaterial(host, material);
          onDelete();
          onDone();
        }}>Delete</button>
        {usedIn !== '' && <span style={besideStyle}>
          {usedIn === null ? 'Vulcan cannot read your saved junctions, so you cannot delete it.' : `Used in ${usedIn}. Save changes it there. You can delete it when nothing uses it.`}
        </span>}
      </>} />
  );
}

/** The values of a new material, or of `material`: one of the assessor's own, or one of the library that a new one starts from. */
function MaterialForm({ name: typed = '', material, library, use, onSave, beside }: {
  name?: string; material?: MaterialRow; library: BundledAssemblyLibrary; use: 'layer' | 'junction'; onSave: (material: MaterialRow) => void; beside?: React.ReactNode;
}) {
  const isOwn = !!material && isOwnMaterialId(material.id);
  const [name, setName] = useState(material?.name ?? typed);
  const [chosen, setInsulation] = useState(() => (isOwn ? material.insulation ?? NOT_INSULATION
    : isInsulation(material) ? insulationTypeOf(material!.id) : ''));
  const [texts, setTexts] = useState<Partial<Record<OwnMaterialNumber, string>>>(() => Object.fromEntries(NUMBERS.map((key) => [key, String(material?.[key] ?? '')])));
  const [isTried, setIsTried] = useState(false);
  const numbers = NUMBERS.map((key) => ({ key, read: readOwnNumber(key, texts[key] ?? '') }));
  const lambda = numbers.find(({ key }) => key === 'lambda_W_mK')?.read?.value;
  const choices = insulationChoices(lambda ?? 0);
  const type = choices.includes(chosen) ? chosen : '';
  const isWhole = name.trim() !== '' && (type !== '' || choices.length === 0) && numbers.every(({ read }) => read);
  const values = Object.fromEntries(numbers.flatMap(({ key, read }) => (read?.value === undefined ? [] : [[key, read.value]]))) as { lambda_W_mK: number; density_kg_m3?: number; specific_heat_J_kg_K?: number };
  // A density or a specific heat takes the place of a volumetric value.
  const volumetric = material?.density_kg_m3 === values.density_kg_m3 && material?.specific_heat_J_kg_K === values.specific_heat_J_kg_K ? material?.volumetric_heat_capacity_MJ_m3K : undefined;
  const next = ownMaterial({ name: name.trim(), insulation: type === NOT_INSULATION ? undefined : type || undefined, ...values, volumetric_heat_capacity_MJ_m3K: volumetric });
  // Two materials that are made one cannot be told apart again by Undo.
  const isTaken = isOwn && next.id !== material.id && library.materialsById.has(next.id);
  const save = () => {
    setIsTried(true);
    if (isWhole && !isTaken) onSave(next);
  };
  return (
    <form aria-label={material ? `Edit ${material.name}` : 'Add a material'} style={{ display: 'grid', gap: 8 }} onSubmit={(e) => {
      e.preventDefault();
      e.stopPropagation();
      save();
    }}>
      <StandardInput autoFocus size="sm" variant="ghost" label="Material name" value={name} onChange={(e) => setName(e.target.value)}
        error={!isTried ? undefined : !name.trim() ? 'Enter a name for the material.' : isTaken ? 'Another material has this name and these values. Change the name.' : undefined} />
      <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', alignItems: 'start' }}>
        {numbers.map(({ key, read }) => (
          <StandardInput key={key} type="text" inputMode="decimal" size="sm" variant="ghost" label={OWN_MATERIAL_NUMBERS[key].label} unit={OWN_MATERIAL_NUMBERS[key].unit}
            value={texts[key] ?? ''} onChange={(e) => setTexts({ ...texts, [key]: e.target.value })} error={isTried && !read ? ownNumberRefusal(key) : undefined} />
        ))}
      </div>
      {choices.length > 0 && (
        <StandardDropdown size="sm" variant="ghost" label="Type of insulation" placeholder="Choose" value={type} onChange={setInsulation}
          options={choices.map((value) => ({ value, label: value }))} error={isTried && !type ? 'Choose the type of insulation.' : undefined} />
      )}
      {use === 'layer'
        ? <div className="field-source-note" title="Enter the density and the specific heat capacity, or enter the element's heat capacity.">Enter density and specific heat, or neither.</div>
        : <div className="field-source-note" title="A wall, floor or roof also uses the density and the specific heat capacity.">A junction uses the conductivity only.</div>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <button type="submit" className="btn btn-primary btn-small">{isOwn ? 'Save' : 'Add material'}</button>
        {beside}
      </div>
    </form>
  );
}

/** Puts a new material in the open library at once, and in the workspace's own file. */
export function useKeepMaterial(): (material: MaterialRow) => void {
  const store = useGeometryStoreApi();
  const port = useGeometryWorkspaceResourcePort();
  return useCallback((material) => {
    const { bundledAssemblyLibrary: library, setBundledAssemblyLibrary } = store.getState();
    if (library) setBundledAssemblyLibrary({ ...library, materialsById: new Map(library.materialsById).set(material.id, material) });
    upsertUserMaterial(material, port).catch((error: unknown) => showNotice(
      `You can use ${material.name} in this model, but Vulcan did not save it for other models: ${presetFailureReason(error, 'Vulcan could not write the file')}.`, { at: 'page', error: true }));
  }, [port, store]);
}
