// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { plantPartWords } from '../lib/fieldPresentation';
import { heldRefusedPlantFields, refusedPlantField, withoutPlantField, type UnsupportedChoice } from '../lib/unsupportedChoices';

/**
 * The parts of a System row's plants that the target refuses whatever their value (an existing building's heat pump
 * boiler, `unsupported.rs`). Where the form would offer to add one, it says why it cannot; a plant that states one
 * (a saved model) gets a button that removes it, the fix the converter's error on it names.
 */
export function RefusedPlantParts({
  choices,
  subcategory,
  extraJson,
  absentParts,
  onPatchExtraJson,
}: {
  choices: readonly UnsupportedChoice[];
  subcategory: string;
  extraJson: Record<string, unknown>;
  /** The optional parts the form would offer to add (`listAbsentOptionalPlantParts`). */
  absentParts: readonly { plant: string; part: string }[];
  onPatchExtraJson: (fn: (base: Record<string, unknown>) => Record<string, unknown>) => void;
}) {
  // Where the form would offer "Add boiler": why it does not.
  const reasons = [...new Set(absentParts.flatMap(({ part }) => {
    const reason = refusedPlantField(choices, subcategory, part);
    return reason ? [`Vulcan does not offer a ${plantPartWords(part)} here. ${reason}`] : [];
  }))];
  const held = heldRefusedPlantFields(choices, subcategory, extraJson);
  if (!reasons.length && !held.length) return null;
  const several = Object.keys(extraJson[subcategory] ?? {}).length > 1;
  return (
    <div style={{ display: 'grid', gap: 6, marginBottom: 'var(--spacing-md)' }} data-refused-plant-parts>
      {reasons.map((reason) => <div key={reason} className="element-editor-message">{reason}</div>)}
      {held.map(({ plant, field, reason }) => (
        <div key={`${plant}/${field}`} style={{ display: 'grid', gap: 4, justifyItems: 'start' }}>
          <div className="element-editor-message">{reason}</div>
          <button
            type="button"
            className="btn btn-ghost btn-ghost--danger btn-small"
            onClick={() => onPatchExtraJson((base) => withoutPlantField(base, subcategory, plant, field))}
          >
            {`Remove ${plantPartWords(field)}${several ? ` from ${plant}` : ''}`}
          </button>
        </div>
      ))}
    </div>
  );
}
