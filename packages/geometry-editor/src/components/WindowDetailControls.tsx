// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { YES_NO_OPTIONS } from '../lib/yesNoOptions';
import { Tooltip } from './Tooltip';

export const WINDOW_DETAIL_ROW_MARGIN = (compact: boolean) => (compact ? '6px 0' : '10px 0');

const compactButtonBase: React.CSSProperties = {
  border: 'var(--border-width-thin) solid var(--border-subtle)',
  borderRadius: 'var(--radius-sm)',
  background: 'transparent',
  color: 'var(--text-secondary)',
  fontSize: '12px',
  fontWeight: 500,
  lineHeight: 1,
  cursor: 'pointer',
};

export function WindowDetailSection({
  fieldKey,
  label,
  actions,
  children,
  compact = false,
}: {
  fieldKey?: string;
  label: React.ReactNode;
  actions?: React.ReactNode;
  children?: React.ReactNode;
  compact?: boolean;
}) {
  return (
    <div
      data-field-key={fieldKey}
      style={{
        width: '100%',
        minWidth: 0,
        margin: WINDOW_DETAIL_ROW_MARGIN(compact),
        boxSizing: 'border-box',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          flexWrap: 'wrap',
          minWidth: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>{label}</div>
        {actions ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>{actions}</div>
        ) : null}
      </div>
      {children ? <div style={{ marginTop: compact ? '6px' : '8px', minWidth: 0 }}>{children}</div> : null}
    </div>
  );
}

export function CompactSwitch({
  checked,
  onChange,
  label,
  unsupported,
  hideLabel,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  /** Why the switch cannot be turned on, which it says. One that is on can be turned off. */
  unsupported?: string;
  /** The label shows beside the switch elsewhere (a menu row): the switch keeps it as its name only. */
  hideLabel?: boolean;
}) {
  const blocked = !!unsupported && !checked;
  return (
    <Tooltip tier="hint" text={unsupported ?? (hideLabel ? label : null)}>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={hideLabel ? label : undefined}
      aria-disabled={blocked || undefined}
      onClick={() => { if (!blocked) onChange(!checked); }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        border: 'none',
        background: 'transparent',
        color: 'var(--text-secondary)',
        padding: 0,
        cursor: blocked ? 'not-allowed' : 'pointer',
        opacity: blocked ? 0.5 : 1,
        fontSize: '12px',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: '26px',
          height: '14px',
          borderRadius: '999px',
          border: 'var(--border-width-thin) solid var(--border-subtle)',
          background: checked ? 'var(--accent-primary)' : 'transparent',
          position: 'relative',
          display: 'inline-block',
          transition: 'var(--transition-all)',
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: '2px',
            left: checked ? '14px' : '2px',
            width: '8px',
            height: '8px',
            borderRadius: '50%',
            background: checked ? 'var(--text-on-accent)' : 'var(--text-secondary)',
            transition: 'var(--transition-all)',
          }}
        />
      </span>
      {!hideLabel && <span>{label}</span>}
    </button>
    </Tooltip>
  );
}

/** A group's name: its own words, or (`labelledBy`) the id of the field label that names it. */
export type GroupName = { ariaLabel: string; labelledBy?: undefined } | { labelledBy: string; ariaLabel?: undefined };

export function CompactSegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  labelledBy,
  compact = false,
  onPreview,
}: {
  value: T;
  /** A label may carry a marker after its words, such as a plan pill. */
  options: Array<{ value: T; label: React.ReactNode; disabled?: boolean; title?: string }>;
  onChange: (value: T) => void;
  /**
   * The choice under the pointer or keyboard focus, before it is picked, or null when it leaves
   * (`usePreviewChoice`). The option chosen now, or one that is disabled, previews nothing.
   */
  onPreview?: (value: T | null) => void;
  /**
   * Sized to its text, for a toggle inline beside a label or in a section header. Without it
   * the control is a form row: it fills its column, each option an equal share, at input height.
   */
  compact?: boolean;
} & GroupName) {
  const fullWidth = !compact;
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      // A field's issue outlines the whole control (fieldControl, lib/fieldKey.ts).
      data-segmented-control=""
      style={{
        display: fullWidth ? 'flex' : 'inline-flex',
        width: fullWidth ? '100%' : undefined,
        boxSizing: 'border-box',
        gap: fullWidth ? 2 : undefined,
        padding: fullWidth ? 2 : undefined,
        alignItems: 'center',
        border: 'var(--border-width-thin) solid var(--border-subtle)',
        borderRadius: 'var(--radius-lg)',
        overflow: 'hidden',
        minHeight: fullWidth ? '36px' : '26px',
      }}
    >
      {options.map((option, index) => {
        const active = option.value === value;
        // A thin rule between two unchosen options, so a row with nothing chosen still reads as equal halves.
        const ruled = index > 0 && !active && options[index - 1]!.value !== value;
        return (
          <Tooltip key={option.value} tier="hint" text={option.title ?? null}>
          <button
            type="button"
            onClick={() => { if (!option.disabled) { onPreview?.(null); onChange(option.value); } }}
            {...(onPreview ? {
              onPointerEnter: () => onPreview(active || option.disabled ? null : option.value),
              onFocus: () => onPreview(active || option.disabled ? null : option.value),
              onPointerLeave: () => onPreview(null),
              onBlur: () => onPreview(null),
            } : {})}
            aria-pressed={active}
            aria-disabled={option.disabled || undefined}
            style={fullWidth ? {
              flex: '1 1 0',
              minWidth: 0,
              border: 'none',
              borderRadius: 'var(--radius-md)',
              background: active ? 'var(--row-highlight-bg)' : 'transparent',
              boxShadow: active ? 'inset 0 0 0 1px var(--row-highlight-border)' : ruled ? '-2px 0 0 -1px var(--border-subtle)' : 'none',
              color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
              // Four choices fit a 360 px panel on one line each.
              padding: '8px 2px',
              // A line break in a label makes two lines (a roof pitch: its name over its angle).
              whiteSpace: 'pre',
              fontSize: '12px',
              fontWeight: 500,
              lineHeight: 1.2,
              cursor: option.disabled ? 'not-allowed' : 'pointer',
              opacity: option.disabled ? 0.5 : 1,
            } : {
              border: 'none',
              borderLeft: option === options[0] ? 'none' : 'var(--border-width-thin) solid var(--border-subtle)',
              background: active ? 'var(--hover-bg)' : 'transparent',
              color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
              padding: '5px 9px',
              fontSize: '12px',
              fontWeight: active ? 600 : 500,
              lineHeight: 1,
              cursor: option.disabled ? 'not-allowed' : 'pointer',
              opacity: option.disabled ? 0.5 : 1,
            }}
          >
            {option.label}
          </button>
          </Tooltip>
        );
      })}
    </div>
  );
}


/**
 * A Yes/No answer as two segments; undefined chooses neither. Picking the answer shown does nothing. `yesBlocked` says
 * why Yes cannot be chosen (No can always be).
 */
export function YesNoControl({ value, onChange, yesBlocked, ...name }: {
  value: boolean | undefined;
  onChange: (value: boolean) => void;
  yesBlocked?: string;
} & GroupName) {
  return (
    <CompactSegmentedControl<'yes' | 'no' | ''>
      {...name}
      value={value === undefined ? '' : value ? 'yes' : 'no'}
      // Yes says why it cannot run; once on, it can still be turned off.
      options={yesBlocked
        ? [{ value: 'yes', label: 'Yes', disabled: value !== true, title: yesBlocked }, YES_NO_OPTIONS[1]!]
        : YES_NO_OPTIONS}
      onChange={(next) => { if ((next === 'yes') !== value) onChange(next === 'yes'); }}
    />
  );
}

export function WindowDetailCollectionShell({
  children,
  empty,
  addLabel,
  onAdd,
  canAdd = true,
}: {
  children?: React.ReactNode;
  empty: React.ReactNode;
  addLabel: string;
  onAdd: () => void;
  canAdd?: boolean;
}) {
  const hasItems = React.Children.count(children) > 0;
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'stretch',
        minWidth: 0,
        border: 'var(--border-width-thin) solid var(--border-subtle)',
        borderRadius: 'var(--radius-lg)',
        background: 'transparent',
        overflow: 'hidden',
        minHeight: 'var(--form-input-height)',
      }}
    >
      <div
        style={{
          display: 'flex',
          gap: '4px',
          // The cards wrap onto more rows: the inspector is narrow, and a scrolled row hides them.
          flexWrap: 'wrap',
          minWidth: 0,
          flex: 1,
          padding: 'var(--spacing-xs)',
        }}
      >
        {hasItems ? children : (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              flex: '0 0 auto',
              fontSize: '12px',
              color: 'var(--text-secondary)',
              padding: '0 var(--spacing-md)',
              whiteSpace: 'nowrap',
            }}
          >
            {empty}
          </div>
        )}
      </div>
      <Tooltip tier="hint">
      <button
        type="button"
        onClick={onAdd}
        disabled={!canAdd}
        aria-label={addLabel}
        style={{
          flex: '0 0 auto',
          width: '38px',
          border: 'none',
          borderLeft: 'var(--border-width-thin) solid var(--border-subtle)',
          background: 'transparent',
          color: canAdd ? 'var(--text-secondary)' : 'var(--text-muted)',
          fontSize: '18px',
          lineHeight: 1,
          cursor: canAdd ? 'pointer' : 'not-allowed',
        }}
      >
        +
      </button>
      </Tooltip>
    </div>
  );
}

export function WindowDetailChip({
  children,
  onClick,
  hint,
  minWidth = 98,
  maxWidth = 170,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  /** The chip's note on hover and focus (`Tooltip tier="hint"`). */
  hint?: string;
  minWidth?: number;
  maxWidth?: number;
}) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tooltip tier="hint" text={hint ?? null}>
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      style={{
        flex: '0 0 auto',
        textAlign: 'left',
        border: 'var(--border-width-thin) solid var(--border-subtle)',
        borderRadius: 'var(--radius-sm)',
        background: 'transparent',
        color: 'var(--text-primary)',
        padding: '4px 8px',
        minWidth: `min(${minWidth}px, 100%)`,
        maxWidth: `min(${maxWidth}px, 100%)`,
        minHeight: 'calc(var(--form-input-height) - 10px)',
        cursor: onClick ? 'pointer' : 'default',
        boxSizing: 'border-box',
      }}
    >
      {children}
    </Tag>
    </Tooltip>
  );
}

export function WindowDetailMiniButton({
  children,
  onClick,
  ariaLabel,
  ariaExpanded,
  style,
}: {
  children: React.ReactNode;
  onClick: () => void;
  ariaLabel?: string;
  ariaExpanded?: boolean;
  style?: React.CSSProperties;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      aria-expanded={ariaExpanded}
      style={{
        ...compactButtonBase,
        minHeight: '26px',
        padding: '5px 8px',
        ...style,
      }}
    >
      {children}
    </button>
  );
}
