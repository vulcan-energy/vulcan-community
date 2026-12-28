// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  GeometryProductCatalogueContribution,
  GeometryProductSlot,
  GeometryProductSlotContext,
} from '../../../geometry-editor-host/src/inspectorContributions';
import { useGeometryStore } from '../stores/geometryStore';
import { ValidationPill } from './ValidationIndicator';
import { changedSinceCheck } from '../types/buildErrors';

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * What the chip says for a slot with a product. A slot with none has no chip: the conversion's
 * error on the same path says what to pick, and it is the one message for that fault.
 */
function productSlotChip(slot: GeometryProductSlot): { text: string; title: string } | null {
  if (slot.product_id == null) return null;
  const name = slot.label ?? `Product ${slot.product_id}`;
  return {
    text: slot.source === 'default' ? `${name} · default` : name,
    title: `${name}. ${sentence(slot.rule)}.`,
  };
}

type Props = {
  element: Readonly<Record<string, unknown>> & { id?: string; name?: string };
  productCatalogue: GeometryProductCatalogueContribution | null;
  onPatchExtraJson: GeometryProductSlotContext['onPatchExtraJson'];
};

/**
 * The product slots of the element, as the selected target's last conversion reports them: each one a field of
 * the form, under the element's type, with the host's product picker. A slot with a product the picker does not
 * name (`pickerShowsProduct`) also has a source chip above the pickers. The chips wait for the check of the element as it now is; the pickers stay, so picking a
 * product does not hide them. Nothing renders for a target whose conversion reports no slots.
 */
export function ProductSlotChips({ element, productCatalogue, onPatchExtraJson }: Props) {
  const slots = useGeometryStore((state) => state.targetValidation?.productSlots);
  const changed = useGeometryStore((state) => typeof element.id === 'string' && changedSinceCheck(state.targetValidation, state.elementsById, element.id));
  const own = element.name ? (slots ?? []).filter((slot) => slot.row === element.name) : [];
  if (!own.length) return null;
  const chips = own.flatMap((slot) => {
    const chip = productSlotChip(slot);
    return chip && !productCatalogue?.pickerShowsProduct?.(slot, element) ? [{ slot, chip }] : [];
  });
  return (
    <>
      {!changed && chips.length > 0 && (
        <div className="element-editor-pill-row">
          {chips.map(({ slot, chip }) => <ValidationPill key={slot.path} message={chip.text} hint={chip.title} variant="info" />)}
        </div>
      )}
      {productCatalogue?.renderProductSlot && own.map((slot) => (
        // A slot on the row's own object (a Wet Emitter's type) is the row's product_id field, and a heat network's is the
        // plant's supply field, which the form leaves to the picker: its message sits here.
        <div key={slot.path} className="element-input"
          data-field-key={slot.path === slot.row_path ? 'product_id' : /\/(EnergySupply(?:_heat_network)?)$/.exec(slot.path)?.[1]}>
          <div style={{ flex: 1, minWidth: 0 }}>{productCatalogue.renderProductSlot!({ slot, element, onPatchExtraJson })}</div>
        </div>
      ))}
    </>
  );
}
