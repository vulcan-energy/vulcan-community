// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { StandardDropdown } from '../StandardDropdown';
import { StandardInput } from '../StandardInput';
import { DerivedSource, PresetSourceTag, SourceNote, type PresetSourceRef } from '../FieldSource';
import { metres, openingFieldLabel, styleLabel } from './windowOpeningSource';
import { useModelRulesReady } from '../../hooks/useModelRulesReady';
import {
  OPENING_ANGLE_KEY,
  OPENING_ANGLES,
  OPENING_STYLE_KEY,
  OPENING_STYLES,
  WIDTH_FRACTION_KEY,
  MODEL_RULES_PENDING_TEXT,
  isHingedStyle,
  type OpeningStyle,
} from '../../lib/windowOpenArea';
import type { OpeningChoice } from '../../lib/windowOpenings';

/**
 * The opening choices one opening shows, on a window with one opening and on each part of one with several: How it
 * opens and Opens to (one row), Width (a share of the window width) and Open area (the Approved Document O value, or
 * a typed one). The values the run takes come from `openingChoiceOf` and `openingTableArea` (lib/windowOpenings.ts);
 * the messages are the converter's, under each field (FieldIssueMessages finds the row by `fieldKey`).
 */

/** A 0-1 share in %, to one decimal place. */
const percent = (share: number) => Math.round(share * 1000) / 10;

const ONE_COLUMN = { display: 'grid', gap: 8, gridColumn: '1 / -1' } as const;
const TWO_COLUMNS = { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, gridColumn: '1 / -1' } as const;

/** Where a field's row is, for its message and Select: the window's own key, or a part's `window_part_list.<n>.<key>`. */
export type OpeningFieldKey = (key: string) => string;

/** The preset an opening follows, with the opening values it holds (`from <preset>`). */
export type OpeningPreset = Readonly<{ ref: PresetSourceRef; values: Readonly<Record<string, unknown>> }>;

/** How it opens | Opens to. Opens to shows only for a hinged part (a sash reads Table D9 at 90°). */
export function OpeningStyleRow({ own, shown, preset, idSuffix, fieldKey, onStyle, onAngle }: Readonly<{
  /** The choice the opening states itself. */
  own: OpeningChoice;
  /** The choice the run takes: its own, else its preset's. */
  shown: OpeningChoice;
  preset?: OpeningPreset;
  idSuffix: string;
  fieldKey: OpeningFieldKey;
  onStyle: (style: OpeningStyle | undefined) => void;
  onAngle: (angle: number | undefined) => void;
}>) {
  // Choosing How it opens reads the converter's old-rule check (it clears such a value): it waits for the rules.
  const ready = useModelRulesReady();
  const presetStyle = preset && typeof preset.values[OPENING_STYLE_KEY] === 'string' ? preset.values[OPENING_STYLE_KEY] as OpeningStyle : undefined;
  const presetAngle = preset && typeof preset.values[OPENING_ANGLE_KEY] === 'number' ? preset.values[OPENING_ANGLE_KEY] as number : undefined;
  const styleTag = preset && presetStyle ? (
    <PresetSourceTag preset={preset.ref} value={presetStyle} own={own.style ?? ''} shown={styleLabel(presetStyle)} fieldLabel="How it opens"
      onUse={() => onStyle(undefined)} />
  ) : undefined;
  const angleTag = preset && presetAngle !== undefined ? (
    <PresetSourceTag preset={preset.ref} value={presetAngle} own={own.angle ?? ''} unit="°" fieldLabel="Opens to"
      onUse={() => onAngle(undefined)} />
  ) : undefined;
  return (
    // A choice the preset gives is a line (UI conventions §3), which takes the row.
    <div data-message-row style={presetStyle || presetAngle !== undefined ? ONE_COLUMN : TWO_COLUMNS}>
      <div className="element-input" data-field-key={fieldKey(OPENING_STYLE_KEY)}>
        <StandardDropdown
          line={!!presetStyle}
          className={presetStyle && !own.style ? 'field-value--source' : ''}
          id={`window-opening-style-${idSuffix}`}
          label={openingFieldLabel(OPENING_STYLE_KEY)}
          labelExtra={styleTag}
          variant="ghost"
          size="md"
          value={own.style ?? ''}
          placeholder={styleLabel(presetStyle) ?? 'Choose'}
          disabled={!ready}
          hint={ready ? undefined : MODEL_RULES_PENDING_TEXT}
          options={OPENING_STYLES.map((option) => ({ value: option.value, label: option.label }))}
          onChange={(value) => onStyle((value || undefined) as OpeningStyle | undefined)}
        />
      </div>
      {isHingedStyle(shown.style) ? (
        <div className="element-input" data-field-key={fieldKey(OPENING_ANGLE_KEY)}>
          <StandardDropdown
            line={presetAngle !== undefined}
            className={presetAngle !== undefined && own.angle === undefined ? 'field-value--source' : ''}
            id={`window-opening-angle-${idSuffix}`}
            label={openingFieldLabel(OPENING_ANGLE_KEY)}
            labelExtra={angleTag}
            variant="ghost"
            size="md"
            value={own.angle === undefined ? '' : String(own.angle)}
            placeholder={presetAngle === undefined ? 'Choose' : `${presetAngle}°`}
            options={OPENING_ANGLES.map((angle) => ({ value: String(angle), label: `${angle}°` }))}
            onChange={(value) => onAngle(value ? Number(value) : undefined)}
          />
        </div>
      ) : <div />}
    </div>
  );
}

/**
 * Width: the opening's share of the window width, shown in % (stored 0-1). Blank is the equal share (or the preset's),
 * as the placeholder; the hover gives metres ("0.60 m of the 1.20 m window").
 */
export function WidthShareField({ own, preset, parts, windowWidth, idSuffix, fieldKey, onCommit }: Readonly<{
  own: number | undefined;
  preset?: OpeningPreset;
  parts: number;
  windowWidth: number | undefined;
  idSuffix: string;
  fieldKey: OpeningFieldKey;
  onCommit: (share: number | undefined) => void;
}>) {
  const presetShare = preset && typeof preset.values[WIDTH_FRACTION_KEY] === 'number' ? preset.values[WIDTH_FRACTION_KEY] as number : undefined;
  const equal = 1 / Math.max(parts, 1);
  const runs = own ?? presetShare ?? equal;
  const tag = preset && presetShare !== undefined
    ? <PresetSourceTag preset={preset.ref} value={percent(presetShare)} own={own === undefined ? '' : percent(own)} unit="%" fieldLabel="Part width" onUse={() => onCommit(undefined)} />
    : <DerivedSource derived={percent(equal)} current={own === undefined ? '' : percent(own)} info={<SourceNote>equal share</SourceNote>}
      useLabel="Use equal share" unit="%" fieldLabel="Part width" tolerance={1e-9} onUse={() => onCommit(undefined)} />;
  const hover = windowWidth !== undefined && windowWidth > 0
    ? `${metres(Math.round(runs * windowWidth * 100) / 100)} of the ${metres(windowWidth)} window`
    : undefined;
  return (
    <div className="element-input" data-field-key={fieldKey(WIDTH_FRACTION_KEY)}>
      <StandardInput
        id={`window-opening-width-${idSuffix}`}
        hint={hover}
        // The window has its own Width: this one's name says whose it is.
        aria-label="Width of the part that opens"
        line={presetShare !== undefined}
        key={String(own ?? '')}
        label={openingFieldLabel(WIDTH_FRACTION_KEY)}
        labelExtra={tag}
        type="text"
        inputMode="decimal"
        unit="%"
        variant="ghost"
        size="md"
        defaultValue={own === undefined ? '' : String(percent(own))}
        placeholder={String(percent(presetShare ?? equal))}
        onBlur={(event) => {
          const text = event.target.value.trim();
          const next = text === '' ? undefined : Number(text) / 100;
          if (next === own || (next !== undefined && !Number.isFinite(next))) return;
          onCommit(next);
        }}
      />
    </div>
  );
}
