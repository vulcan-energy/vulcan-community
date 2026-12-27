// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getGeometryCanvasOverlaySafeTopPx } from '../hooks/usePanelLayout';
import ReactDOM from 'react-dom';
import type { ElementType } from '../geometry/types';
import {
  getElementTypeMenuOption,
  getElementTypeMenuSections,
  ELEMENT_TYPE_ORDER,
  type ElementTypeSectionId,
} from '../lib/elementTypeMetadata';
import './ElementTypePicker.css';
import { placeBelowAnchor, type PopoverPlacement } from '../lib/anchoredPopover';
import { Tooltip } from './Tooltip';

type ElementTypePickerProps = {
  /** None when the picker chooses a type for something new. */
  value: ElementType | null;
  options: readonly ElementType[];
  /** The types the target does not take, each with the converter's reason: listed, not to pick, with the reason under the name. */
  refused?: Readonly<Partial<Record<ElementType, { reason: string }>>>;
  /** Shown on the trigger in place of the type's own name (a Systems row that is not a plant). */
  valueLabel?: string;
  onChange: (type: ElementType) => void;
  disabled?: boolean;
  /**
   * Why the picker cannot be used yet (the target's refused choices are not read), with this as its
   * tooltip; `retry` set (a failed read), opening it asks again instead of listing types.
   */
  waiting?: { reason: string; retry?: () => void };
  /** Called when the list opens: after a failed read of the target's whole refused list, it asks again (`useTargetChoicesRetry`). */
  onOpen?: () => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  triggerClassName?: string;
  /** Entries that are not element types (a bay, a conservatory), listed after the type they draw. */
  extraOptions?: readonly ElementTypePickerExtra[];
};

export type ElementTypePickerExtra = {
  key: string;
  label: string;
  subtitle: string;
  /** Listed after this type, in its section. */
  after: ElementType;
  selected: boolean;
  onSelect: () => void;
};

type MenuPosition = PopoverPlacement & { width: number };

/** The group of the last type picked for something new: "+ Element" opens on it next time. */
let lastNewTypeSectionId: ElementTypeSectionId | undefined;

const MENU_MARGIN = 8;
const MENU_MIN_WIDTH = 390;
const MENU_MAX_WIDTH = 480;

export function ElementTypePicker({
  value,
  options,
  refused,
  onChange,
  disabled: disabledProp = false,
  waiting,
  onOpen,
  placeholder = 'Choose',
  ariaLabel = 'Element type',
  className,
  triggerClassName,
  valueLabel,
  extraOptions = [],
}: ElementTypePickerProps) {
  const disabled = disabledProp || (!!waiting && !waiting.retry);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const sections = useMemo(
    () => getElementTypeMenuSections(refused ? ELEMENT_TYPE_ORDER.filter((type) => options.includes(type) || refused[type]) : options),
    [options, refused],
  );
  const selectedOption = value ? getElementTypeMenuOption(value) : null;
  const selectedSection = value ? sections.find((section) => section.types.includes(value)) : undefined;
  const lastNewSection = value === null ? sections.find((section) => section.id === lastNewTypeSectionId) : undefined;
  const openingSectionId = selectedSection?.id ?? lastNewSection?.id;

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') return;
    const rect = trigger.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const width = Math.min(
      MENU_MAX_WIDTH,
      Math.max(MENU_MIN_WIDTH, rect.width),
      viewportWidth - MENU_MARGIN * 2,
    );
    // The shared placement: below the trigger, or above it when below is short, sized to that side.
    // Never above the canvas's safe top, in viewport coordinates: the host's header and nav sit over that.
    const canvas = trigger.closest<HTMLElement>('.geometry-canvas');
    const placed = placeBelowAnchor(rect, { width, gap: 4, minTop: (canvas?.getBoundingClientRect().top ?? 0) + getGeometryCanvasOverlaySafeTopPx(canvas) });
    setPosition({ ...placed, maxHeight: Math.min(520, placed.maxHeight), width });
  }, []);

  useLayoutEffect(() => {
    if (open) updatePosition();
  }, [open, updatePosition]);

  // Every group is listed; the menu opens at the picked type's group (or the last one picked from).
  const positioned = position !== null;
  useLayoutEffect(() => {
    const menuNode = menuRef.current;
    if (!open || !positioned || !openingSectionId || !menuNode) return;
    const sectionNode = menuNode.querySelector<HTMLElement>(`[data-section-id="${openingSectionId}"]`);
    if (!sectionNode) return;
    menuNode.scrollTop = sectionNode.offsetTop;
    // A picked type low in a long group may still be off-screen after the jump to its heading.
    sectionNode.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [open, positioned, openingSectionId]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, updatePosition]);

  const extraSelected = extraOptions.some((extra) => extra.selected);
  const close = () => {
    setOpen(false);
    const focusTrigger = () => triggerRef.current?.focus();
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(focusTrigger);
    } else {
      setTimeout(focusTrigger, 0);
    }
  };

  const rootClasses = ['element-type-picker', className].filter(Boolean).join(' ');
  const triggerClasses = [
    'standard-dropdown',
    'standard-dropdown-ghost',
    'element-type-picker__trigger',
    triggerClassName,
  ].filter(Boolean).join(' ');

  const menu = open && position && typeof document !== 'undefined'
    ? ReactDOM.createPortal(
        <div
          ref={menuRef}
          className="element-type-picker__menu"
          role="listbox"
          aria-label={ariaLabel}
          style={{
            top: position.top,
            bottom: position.bottom,
            left: position.left,
            width: position.width,
            maxHeight: position.maxHeight,
          }}
        >
          {sections.map((section) => {
            const headingId = `element-type-picker-section-${section.id}`;
            return (
              <div className="element-type-picker__section" key={section.id} role="group" aria-labelledby={headingId} data-section-id={section.id}>
                <div className="element-type-picker__section-heading" id={headingId}>
                  {section.label}
                </div>
                <div className="element-type-picker__options">
                  {section.types.map((type) => {
                    const option = getElementTypeMenuOption(type);
                    const reason = options.includes(type) ? undefined : refused?.[type]?.reason;
                    if (reason) return <PickerOption key={type} label={option.label} subtitle={reason} selected={false} />;
                    const picked = () => {
                      if (value === null) lastNewTypeSectionId = section.id;
                      close();
                    };
                    return (
                      <Fragment key={type}>
                        <PickerOption label={option.label} subtitle={option.subtitle} selected={type === value && !extraSelected} onClick={() => { onChange(type); picked(); }} />
                        {extraOptions.flatMap((extra) => (extra.after !== type ? [] : [
                          <PickerOption key={extra.key} label={extra.label} subtitle={extra.subtitle} selected={extra.selected} onClick={() => { extra.onSelect(); picked(); }} />,
                        ]))}
                      </Fragment>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>,
        document.body,
      )
    : null;

  return (
    <div className={rootClasses}>
      <Tooltip tier="hint" text={waiting?.reason ?? null}>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClasses}
        // Off while the target is checked, and focusable so its hint says why.
        aria-disabled={disabled || undefined}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (disabled) return;
          if (waiting?.retry) return waiting.retry();
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        <span className="element-type-picker__trigger-label">
          {valueLabel ?? (selectedOption?.label || placeholder)}
        </span>
      </button>
      </Tooltip>
      {menu}
    </div>
  );
}

/** One type in the list; with no `onClick` it cannot be picked. */
function PickerOption({ label, subtitle, selected, onClick }: { label: string; subtitle: string; selected: boolean; onClick?: () => void }) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      aria-disabled={!onClick || undefined}
      className={`element-type-picker__option${selected ? ' is-selected' : ''}`}
      onClick={onClick}
    >
      <span className="element-type-picker__option-text">
        <span className="element-type-picker__option-label">{label}</span>
        <span className="element-type-picker__option-subtitle">{subtitle}</span>
      </span>
    </button>
  );
}
