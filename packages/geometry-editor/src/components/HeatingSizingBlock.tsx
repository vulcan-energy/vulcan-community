// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { StatusPill } from './StatusPill';
import { EmitterSizingChart } from './EmitterSizingChart';
import { HeatSourceSizingBar } from './HeatSourceSizingBar';
import type { Element } from '../geometry/types';
import { cylinderSizingFor, heatSourceSizingsFor, systemSizingFor } from '../geometry/validation/validateElement';
import { selectHeatingSizing } from '../stores/geometryStore/slices/heatingSizingSlice';
import { useGeometryStore } from '../stores/geometryStore';
import { changedSinceCheck } from '../types/buildErrors';
import { openGlobalSettingsField } from '../lib/fieldSource';
import { cylinderView, emitterLineView, heatSourceView, sizingGate, systemView, type SizingNote } from '../lib/heatingSizingView';
import { readExtraJsonRecord } from './elementForms/formPrimitives';
import { rowDerivedDefaults } from '../lib/systemSchemaFlatten';
import { encodePointerToken } from '../lib/schemaRefResolver';
import type { TargetSystemDefaults } from '../types/buildErrors';
import './FieldSource.css';
import './HeatingSizing.css';

const Note = ({ note }: { note: SizingNote }) => (
  <p className="heating-sizing__dim">
    {note.text}
    {note.link ? <>{' '}<button type="button" className="field-source-note__link" onClick={() => openGlobalSettingsField(note.link!.settingsField)}>{note.link.text}</button></> : null}
  </p>
);

/** A radiator's output per metre and exponent: stated, else as the converter gives them (its type's). */
function radiatorPerMetre(element: Element, derived: TargetSystemDefaults['derived'] | undefined): { cPerM: number; n: number } | undefined {
  if (element.type !== 'WetEmitter' || element.subcategory !== 'radiator') return undefined;
  const extra = readExtraJsonRecord(element.extra_json);
  const fromType = rowDerivedDefaults(derived, `/Wet Emitters/${encodePointerToken(element.name)}`) ?? {};
  const value = (key: string) => (typeof extra[key] === 'number' ? extra[key] : fromType[key]);
  const cPerM = value('c_per_m');
  const n = value('n');
  return typeof cPerM === 'number' && typeof n === 'number' ? { cPerM, n } : undefined;
}

/**
 * The sizing block of a System (HeatSourceWet and HotWaterSource: bar, SpaceHeatSystem: chart) or WetEmitter (one line).
 * Renders nothing when there is nothing to say about the element.
 */
export function HeatingSizingBlock({ element, elements }: { element: Element | null; elements: readonly Element[] }) {
  const sizing = useGeometryStore(selectHeatingSizing);
  const derived = useGeometryStore((state) => state.targetValidation?.systemDefaults?.derived);
  // A result kept while the next model checks or computes may be for an older version of this element.
  const changed = useGeometryStore((state) => !!element && changedSinceCheck(state.targetValidation, state.elementsById, element.id));
  if (!element || changed || sizing.status === 'computing') return null;
  const gate = sizingGate(sizing);
  if (gate.kind === 'hidden') return null;
  const isHeatSource = element.type === 'System' && element.subcategory === 'HeatSourceWet';
  const isSystem = element.type === 'System' && element.subcategory === 'SpaceHeatSystem';
  const isCylinder = element.type === 'System' && element.subcategory === 'HotWaterSource';
  if (!isHeatSource && !isSystem && !isCylinder && element.type !== 'WetEmitter') return null;
  if (gate.kind === 'note') return element.type === 'WetEmitter' ? null : <div className="heating-sizing"><Note note={gate} /></div>;

  const { result } = gate;
  if (isCylinder) {
    const entry = cylinderSizingFor(result, element, elements);
    if (!entry) return null;
    const view = cylinderView(entry);
    return view.kind === 'note' ? <div className="heating-sizing"><Note note={view} /></div> : <HeatSourceSizingBar view={view} />;
  }
  if (isHeatSource) {
    const entries = heatSourceSizingsFor(result, element);
    if (entries.length === 0) return null;
    // A System holding several plants: one block each, headed by the plant's name.
    return entries.map((entry) => {
      const view = heatSourceView(entry, result);
      return (
        <div key={entry.name}>
          {entries.length > 1 ? <h4 className="heating-sizing__plant">{entry.name}</h4> : null}
          {view.kind === 'note' ? <div className="heating-sizing"><Note note={view} /></div> : <HeatSourceSizingBar view={view} />}
        </div>
      );
    });
  }
  const entry = systemSizingFor(result, element, elements);
  if (!entry) return null;
  if (isSystem) {
    const view = systemView(entry, result);
    return view.kind === 'note' ? <div className="heating-sizing"><Note note={view} /></div> : <EmitterSizingChart view={view} />;
  }
  const line = emitterLineView(entry, result, radiatorPerMetre(element, derived));
  if (!line) return null;
  return (
    <div className="heating-sizing">
      <StatusPill tone={line.pill.tone} labelOverride={line.pill.label} inline={false} />
      <p className="heating-sizing__sentence">{line.sentence}</p>
    </div>
  );
}
