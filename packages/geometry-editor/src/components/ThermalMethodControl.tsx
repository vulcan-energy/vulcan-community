// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ThermalEntry } from '../lib/thermalMethod';
import { resolveFieldPresentation } from '../lib/fieldPresentation';
import { FieldLabelRow } from './FieldSource';
import { FieldHelpWords } from './ResolvedFieldLabel';
import { CompactSegmentedControl } from './WindowDetailControls';

/**
 * "Thermal values from": how this element's U-value is known, as one choice: Age band, U-value, R-value, Layers. Only
 * the chosen entry's inputs show; switching clears the old method's values in one undo step, each named on the entry's
 * hint, and sets a build-up aside (`thermalEntrySwitchPatch`).
 */
export function ThermalMethodControl({ elementType, methods, value, source, onChange }: {
  /** The element's kind: its help text (`_vulcan_ui_thermal_method`). */
  elementType: string;
  methods: readonly { value: ThermalEntry; label: string; title?: string }[];
  value: ThermalEntry;
  /** Where all of the values come from, when they are another wall's. */
  source?: React.ReactNode;
  onChange: (entry: ThermalEntry) => void;
}) {
  return (
    <div className="element-editor-section-spacer" data-thermal-method={value} style={{ display: 'grid', gap: 6 }}>
      <FieldLabelRow labelExtra={source}
        label={<FieldHelpWords presentation={resolveFieldPresentation({ mode: 'fhs', propertyKey: '_vulcan_ui_thermal_method', elementType })} words="Thermal values from" />} />
      <CompactSegmentedControl ariaLabel="Thermal values from" value={value} options={[...methods]} onChange={onChange} />
    </div>
  );
}
