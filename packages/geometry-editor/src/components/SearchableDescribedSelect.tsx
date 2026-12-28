// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import './StandardDropdown.css';

export type SearchableDescribedOption = {
  value: string;
  label: string;
  description?: string;
  /** A short figure at the option's right (a library row's U). */
  aside?: string;
  /** The aside's unit, shown after it in a quieter size ('W/m²·K'). */
  asideUnit?: string;
  /** How the figure reads in the option's accessible name (`U 0.20`); defaults to `aside`. */
  asideLabel?: string;
  /** Extra text matched by search only (not shown). */
  searchText?: string;
};

type Section = {
  title?: string;
  options: SearchableDescribedOption[];
};

interface SearchableDescribedSelectProps {
  /** Id applied to the trigger button, for an external label's `htmlFor`. */
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  minWidth?: string;
  sections: Section[];
  searchable?: boolean;
  searchPlaceholder?: string;
  maxVisibleOptions?: number;
  /**
   * When true, each titled section gets a header that expands/collapses its options (reduces scrolling).
   * Search expands all sections with matches; with an empty search, only the section containing `value` starts expanded.
   */
  collapsibleSections?: boolean;
  /** Use when the control sits inside a high z-index modal (dropdown is portaled to `document.body`). */
  menuZIndex?: number;
  /** Renders below the scrollable options (e.g. compact “add custom” row). Stays inside the menu panel. */
  menuFooter?: React.ReactNode;
  /** Increment (e.g. after a footer action) to programmatically close the menu. */
  closeMenuSignal?: number;
  /** Use the shared native dropdown visual treatment while keeping the searchable portaled menu. */
  triggerVariant?: 'default' | 'standard';
  /** Match the shared control sizes when the trigger sits in a dense table. */
  triggerSize?: 'sm' | 'md' | 'lg';
  /** Minimum menu width in CSS pixels; the menu never exceeds the viewport. */
  menuMinWidth?: number;
  /** Accessibility state applied to the trigger button. */
  'aria-invalid'?: React.AriaAttributes['aria-invalid'];
  /** Ids describing the trigger button. */
  'aria-describedby'?: string;
  /** Ids providing the trigger button's accessible name. */
  'aria-labelledby'?: string;
  /** Accessible name for the trigger button, when no element exists for `aria-labelledby` to reference. */
  'aria-label'?: string;
  /** Opens the menu on mount. */
  defaultOpen?: boolean;
  /**
   * Keeps the menu inside the nearest ancestor matching this selector (a panel or a modal): at most
   * as wide as it, aligned to the trigger's left edge, else its right edge.
   */
  menuBoundsSelector?: string;
  /** Long option names wrap to two lines at regular weight, and every row keeps a tick slot so figures align. */
  wrapOptionLabels?: boolean;
  /** The listbox's accessible name when the trigger has no `aria-label` (the trigger then names the value). */
  listboxLabel?: string;
}

const focusOnMount = (node: HTMLElement | null) => node?.focus();
const scrollActiveOptionIntoView = (node: HTMLElement | null) =>
  node?.scrollIntoView?.({ block: 'nearest' });

/** Text as the search compares it: its words, with one space between them ("0.04" stays one, "50mm" is "50 mm"). */
const searchWords = (text: string) =>
  text.toLowerCase().replace(/[^\p{L}\p{N}.]+|\.(?!\d)/gu, ' ').replace(/(\d)(?=\p{L})/gu, '$1 ').trim();

/**
 * How well `option` matches the search: 2 with the whole phrase in its label, 1 with the phrase elsewhere or every word
 * in any order ("lightweight plaster" finds "Plaster (Lightweight)"), 0 not. A word of one or two characters is only
 * the start of a word of the name: a description's figures ("λ 1.13") hold most digits.
 */
function matchRank(option: SearchableDescribedOption, query: string): 0 | 1 | 2 {
  const phrase = searchWords(query);
  const name = searchWords(`${option.label} ${option.searchText || ''}`);
  const all = `${name} ${searchWords(`${option.value} ${option.description || ''}`)}`;
  if (` ${searchWords(option.label)}`.includes(` ${phrase}`)) return 2;
  if (phrase.length > 2 && all.includes(phrase)) return 1;
  // The words as typed: "35kw" is one, and can be in the description.
  return query.split(/\s+/).map(searchWords).every((word) => (word.length > 2 ? all.includes(word) : ` ${name}`.includes(` ${word}`))) ? 1 : 0;
}

export const SearchableDescribedSelect: React.FC<SearchableDescribedSelectProps> = ({
  id,
  value,
  onChange,
  placeholder = 'Select…',
  disabled = false,
  minWidth = '180px',
  sections,
  searchable = true,
  searchPlaceholder = 'Search…',
  maxVisibleOptions = 250,
  collapsibleSections = false,
  menuZIndex = 50,
  menuFooter,
  closeMenuSignal,
  triggerVariant = 'default',
  triggerSize = 'md',
  menuMinWidth = 560,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
  'aria-labelledby': ariaLabelledBy,
  'aria-label': ariaLabel,
  defaultOpen = false,
  menuBoundsSelector,
  wrapOptionLabels = false,
  listboxLabel,
}) => {
  const selectedValueId = useId();
  const listboxId = useId();
  const optionIdPrefix = useId();
  // Open or closed by the user; until then, as `defaultOpen` says.
  const [openChosen, setIsOpen] = useState<boolean | null>(null);
  const isOpen = openChosen ?? defaultOpen;
  const [searchQuery, setSearchQuery] = useState('');
  /** null until the keyboard or pointer moves: the current answer, else the first match. */
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [expandedSectionIndices, setExpandedSectionIndices] = useState<Set<number>>(() => new Set());
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const prevCloseMenuSignal = useRef<number | undefined>(undefined);
  const [menuPosition, setMenuPosition] = useState<{
    x: number;
    top?: number;
    bottom?: number;
    width: number;
    maxHeight: number;
  }>({
    x: 0,
    width: 0,
    maxHeight: 360,
  });
  const [isPositioned, setIsPositioned] = useState(false);

  const allOptions = useMemo(() => sections.flatMap((s) => s.options), [sections]);

  const selectedLabel = useMemo(() => {
    const found = allOptions.find((o) => o.value === value);
    return found?.label || value || '';
  }, [allOptions, value]);

  const normalizedNeedle = searchWords(searchQuery);

  const filteredSections = useMemo(() => {
    if (!searchable || !normalizedNeedle) return sections;
    return sections
      .map((s) => {
        const ranked = s.options.map((option) => ({ option, rank: matchRank(option, searchQuery) }))
          .filter(({ rank }) => rank > 0).sort((a, b) => b.rank - a.rank);
        return { ...s, options: ranked.map(({ option }) => option), rank: ranked[0]?.rank ?? 0 };
      })
      .filter((s) => s.rank > 0)
      .sort((a, b) => b.rank - a.rank);
  }, [sections, searchable, normalizedNeedle, searchQuery]);

  const totalFilteredCount = useMemo(
    () => filteredSections.reduce((acc, s) => acc + s.options.length, 0),
    [filteredSections],
  );

  const truncatedSections = useMemo(() => {
    if (!maxVisibleOptions || totalFilteredCount <= maxVisibleOptions) return filteredSections;
    let remaining = maxVisibleOptions;
    const out: Section[] = [];
    for (const s of filteredSections) {
      if (remaining <= 0) break;
      const take = s.options.slice(0, remaining);
      remaining -= take.length;
      if (take.length) out.push({ title: s.title, options: take });
    }
    return out;
  }, [filteredSections, maxVisibleOptions, totalFilteredCount]);

  const displaySections = useMemo(
    () => (collapsibleSections ? filteredSections : truncatedSections),
    [collapsibleSections, filteredSections, truncatedSections],
  );
  const selectedSectionIndices = useMemo(() => {
    const next = new Set<number>();
    sections.forEach((section, index) => {
      if (section.options.some((option) => option.value === value)) next.add(index);
    });
    return next;
  }, [sections, value]);
  const visibleExpandedSectionIndices = useMemo(
    () => normalizedNeedle
      ? new Set(filteredSections.map((_, index) => index))
      : expandedSectionIndices,
    [expandedSectionIndices, filteredSections, normalizedNeedle],
  );

  /** The options the arrow keys move through, in display order. */
  const navigableOptions = useMemo(
    () =>
      displaySections.flatMap((section, sectionIdx) =>
        !(collapsibleSections && section.title) || visibleExpandedSectionIndices.has(sectionIdx)
          ? section.options
          : [],
      ),
    [collapsibleSections, displaySections, visibleExpandedSectionIndices],
  );
  const navigableIndex = useMemo(
    () => new Map(navigableOptions.map((option, index) => [option, index])),
    [navigableOptions],
  );
  const activeIndexInRange =
    activeIndex === null
      ? Math.max(navigableOptions.findIndex((option) => option.value === value), 0)
      : Math.min(activeIndex, navigableOptions.length - 1);
  const activeOption = navigableOptions[activeIndexInRange];
  // By index: a value can hold spaces, and an id reference cannot.
  const activeOptionId = activeOption ? `${optionIdPrefix}-${activeIndexInRange}` : undefined;

  const closeMenu = useCallback(() => {
    setIsOpen(false);
    setSearchQuery('');
  }, []);

  /** Closes after a choice or Esc: the keyboard user carries on from the trigger. */
  const closeMenuToTrigger = useCallback(() => {
    closeMenu();
    triggerRef.current?.focus();
  }, [closeMenu]);

  const openMenu = () => {
    setSearchQuery('');
    setExpandedSectionIndices(selectedSectionIndices);
    setActiveIndex(null);
    setIsPositioned(false);
    setIsOpen(true);
  };

  const handleMenuKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (navigableOptions.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((activeIndexInRange + step + navigableOptions.length) % navigableOptions.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!activeOption) return;
      onChange(activeOption.value);
      closeMenuToTrigger();
    } else if (event.key === 'Tab' && !menuFooter && !collapsibleSections) {
      // Nothing else in the menu takes focus: Tab moves on from the trigger.
      closeMenuToTrigger();
    }
  };

  useEffect(() => {
    if (closeMenuSignal === undefined) return;
    if (prevCloseMenuSignal.current === undefined) {
      prevCloseMenuSignal.current = closeMenuSignal;
      return;
    }
    if (closeMenuSignal !== prevCloseMenuSignal.current) {
      prevCloseMenuSignal.current = closeMenuSignal;
      closeMenu();
    }
  }, [closeMenu, closeMenuSignal]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const t = event.target as Node;
      if (triggerRef.current && triggerRef.current.contains(t)) return;
      if (menuRef.current && menuRef.current.contains(t)) return;
      closeMenu();
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [closeMenu]);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenuToTrigger();
    };
    if (isOpen) {
      document.addEventListener('keydown', handleEscape);
      return () => document.removeEventListener('keydown', handleEscape);
    }
  }, [closeMenuToTrigger, isOpen]);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const viewportMargin = 12;
    const gap = 8;
    const preferredHeight = 460;
    const minComfortableHeight = 260;
    const container = menuBoundsSelector ? triggerRef.current.closest(menuBoundsSelector)?.getBoundingClientRect() : undefined;
    const floor = container ? Math.min(container.bottom, window.innerHeight - viewportMargin) : window.innerHeight - viewportMargin;
    const ceiling = container ? Math.max(container.top, viewportMargin) : viewportMargin;
    const spaceBelow = floor - rect.bottom - gap;
    const spaceAbove = rect.top - gap - ceiling;
    const openAbove = spaceBelow < minComfortableHeight && spaceAbove > spaceBelow;
    const available = Math.max(openAbove ? spaceAbove : spaceBelow, 160);
    const maxHeight = Math.min(preferredHeight, available);
    const bounds = container
      ? { left: Math.max(container.left, viewportMargin), right: Math.min(container.right, window.innerWidth - viewportMargin) }
      : { left: viewportMargin, right: window.innerWidth - viewportMargin };
    const width = Math.min(Math.max(rect.width, menuMinWidth), bounds.right - bounds.left);
    // From the trigger's left edge; in a container, one that would run past it aligns to the trigger's right edge.
    const anchored = container && rect.left + width > bounds.right ? rect.right - width : rect.left;
    const x = Math.min(Math.max(anchored, bounds.left), bounds.right - width);
    setMenuPosition({
      x,
      ...(openAbove
        ? { bottom: window.innerHeight - rect.top + gap }
        : { top: rect.bottom + gap }),
      width,
      maxHeight,
    });
    setIsPositioned(true);
  }, [menuBoundsSelector, menuMinWidth]);

  useEffect(() => {
    if (!isOpen) return;
    // Let layout settle before measuring.
    const t = window.setTimeout(updatePosition, 10);
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [isOpen, updatePosition]);

  const showEmpty = displaySections.length === 0;

  const toggleSection = (sectionIdx: number) => {
    setExpandedSectionIndices((prev) => {
      const next = new Set(prev);
      if (next.has(sectionIdx)) next.delete(sectionIdx);
      else next.add(sectionIdx);
      return next;
    });
  };

  const usesStandardTrigger = triggerVariant === 'standard';

  return (
    <div style={{ position: 'relative', minWidth }}>
      <button
        id={id}
        type="button"
        disabled={disabled}
        onClick={() => {
          if (isOpen) {
            closeMenu();
            return;
          }
          openMenu();
        }}
        onKeyDown={(event) => {
          if (!isOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            openMenu();
          }
        }}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-controls={isOpen ? listboxId : undefined}
        /* A button's role ignores aria-invalid (confirmed by react-doctor's
         * role-supports-aria-props check: screen readers get no help from
         * it here). The linked live description supplies the error to
         * assistive technology; this value drives the shared visual
         * invalid state only. */
        aria-describedby={ariaDescribedBy}
        aria-labelledby={ariaLabelledBy ? `${ariaLabelledBy} ${selectedValueId}` : undefined}
        aria-label={ariaLabel}
        ref={triggerRef}
        className={
          usesStandardTrigger
            ? `standard-dropdown standard-dropdown-${triggerSize} standard-dropdown-ghost ${
                ariaInvalid ? 'standard-dropdown-error ' : ''
              }${selectedLabel ? '' : 'placeholder-shown'}`
            : undefined
        }
        style={
          usesStandardTrigger
            ? {
                width: '100%',
                textAlign: 'left',
                cursor: disabled ? 'not-allowed' : 'pointer',
              }
            : {
                width: '100%',
                fontFamily: 'var(--font-family)',
                fontSize: 'var(--font-size-sm)',
                fontWeight: 'var(--font-weight-normal)',
                color: disabled ? 'var(--text-muted)' : 'var(--text-input)',
                backgroundColor: 'var(--bg-tertiary)',
                border: '1px solid var(--border-subtle)',
                height: 'var(--form-input-height)',
                borderRadius: 'var(--form-input-radius)',
                padding: 'var(--spacing-sm) var(--spacing-lg)',
                paddingRight: 'var(--spacing-xxxl)',
                cursor: disabled ? 'not-allowed' : 'pointer',
                transition: 'var(--transition-colors)',
                textAlign: 'left',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
              }
        }
        onMouseEnter={(e) => {
          if (!disabled && !usesStandardTrigger) {
            e.currentTarget.style.borderColor = 'var(--border-medium)';
            e.currentTarget.style.backgroundColor = 'var(--hover-bg)';
          }
        }}
        onMouseLeave={(e) => {
          if (!disabled && !usesStandardTrigger) {
            e.currentTarget.style.borderColor = 'var(--border-subtle)';
            e.currentTarget.style.backgroundColor = 'var(--bg-tertiary)';
          }
        }}
      >
        <span
          id={ariaLabelledBy ? selectedValueId : undefined}
          style={{
            display: 'block',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={selectedLabel || placeholder}
        >
          {selectedLabel || placeholder}
        </span>
        {!usesStandardTrigger && (
          <span aria-hidden="true" style={{ color: 'var(--text-secondary)', flexShrink: 0 }}>
            ▾
          </span>
        )}
      </button>

      {isOpen && !disabled && ReactDOM.createPortal(
        <div
          ref={menuRef}
          style={{
            position: 'fixed',
            left: isPositioned ? menuPosition.x : -9999,
            top: isPositioned ? menuPosition.top : -9999,
            bottom: isPositioned ? menuPosition.bottom : undefined,
            zIndex: menuZIndex,
            width: menuPosition.width,
            background: 'var(--bg-primary)',
            border: '1px solid var(--border)',
            borderRadius: 12,
            boxShadow: 'var(--shadow-elevated)',
            overflow: 'hidden',
            maxHeight: menuPosition.maxHeight,
            display: 'flex',
            flexDirection: 'column',
            opacity: isPositioned ? 1 : 0,
            pointerEvents: isPositioned ? 'auto' : 'none',
          }}
        >
          {searchable && (
            <div style={{ padding: 10, borderBottom: '1px solid var(--border)' }}>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  const nextQuery = e.target.value;
                  if (!nextQuery.trim()) setExpandedSectionIndices(selectedSectionIndices);
                  setSearchQuery(nextQuery);
                  setActiveIndex(null);
                }}
                onKeyDown={handleMenuKeyDown}
                placeholder={searchPlaceholder}
                autoFocus
                aria-label={searchPlaceholder}
                aria-controls={listboxId}
                aria-autocomplete="list"
                aria-activedescendant={activeOptionId}
                className="standard-input standard-input-sm standard-input-ghost"
                style={{ width: '100%' }}
              />
              {!collapsibleSections && totalFilteredCount > maxVisibleOptions && (
                <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text-secondary)' }}>
                  Showing first {maxVisibleOptions.toLocaleString()} of {totalFilteredCount.toLocaleString()} matches. Refine your search to
                  narrow it down.
                </div>
              )}
            </div>
          )}

          <div
            ref={searchable ? undefined : focusOnMount}
            id={listboxId}
            role="listbox"
            tabIndex={searchable ? undefined : -1}
            aria-label={ariaLabel ?? listboxLabel}
            aria-labelledby={ariaLabel || listboxLabel ? undefined : ariaLabelledBy}
            aria-activedescendant={searchable ? undefined : activeOptionId}
            onKeyDown={searchable ? undefined : handleMenuKeyDown}
            className="searchable-described-select__list"
            style={{ overflow: 'auto', flex: '1 1 auto', minHeight: 0 }}
          >
            {showEmpty ? (
              <div style={{ padding: 12, fontSize: 13, color: 'var(--text-secondary)' }}>
                No options match your search.
              </div>
            ) : (
              displaySections.map((section, sectionIdx) => {
                const useCollapsibleHeader = Boolean(collapsibleSections && section.title);
                const sectionExpanded = !useCollapsibleHeader || visibleExpandedSectionIndices.has(sectionIdx);
                return (
                  <div
                    key={sectionIdx}
                    role={section.title ? 'group' : undefined}
                    aria-label={section.title}
                    style={{ padding: '8px 0' }}
                  >
                    {section.title && !useCollapsibleHeader && (
                      <div
                        style={{
                          padding: '6px 12px',
                          fontSize: 11,
                          fontWeight: 700,
                          letterSpacing: 0.2,
                          textTransform: 'uppercase',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {section.title}
                      </div>
                    )}
                    {section.title && useCollapsibleHeader && (
                      <button
                        type="button"
                        onClick={() => toggleSection(sectionIdx)}
                        aria-expanded={sectionExpanded}
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          padding: '8px 12px',
                          fontSize: 11,
                          fontWeight: 700,
                          letterSpacing: 0.2,
                          textTransform: 'uppercase',
                          color: 'var(--text-secondary)',
                          background: 'transparent',
                          border: 'none',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          userSelect: 'none',
                        }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.background = 'var(--surface-control-hover)';
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.background = 'transparent';
                        }}
                      >
                        <span aria-hidden style={{ width: 14, flexShrink: 0, opacity: 0.85 }}>
                          {sectionExpanded ? '▼' : '▶'}
                        </span>
                        <span style={{ flex: 1, minWidth: 0 }}>{section.title}</span>
                        <span
                          style={{
                            fontWeight: 600,
                            opacity: 0.65,
                            fontSize: 10,
                            textTransform: 'none',
                            letterSpacing: 0,
                          }}
                        >
                          {section.options.length}
                        </span>
                      </button>
                    )}
                    {sectionExpanded &&
                      section.options.map((opt) => {
                        const isSelected = opt.value === value;
                        const isActive = opt === activeOption;
                        return (
                          <button
                            key={opt.value}
                            id={`${optionIdPrefix}-${navigableIndex.get(opt)}`}
                            ref={isActive && isPositioned ? scrollActiveOptionIntoView : undefined}
                            type="button"
                            role="option"
                            tabIndex={-1}
                            aria-selected={isSelected}
                            aria-label={opt.aside ? `${opt.label}, ${opt.asideLabel ?? opt.aside}` : undefined}
                            onMouseDown={(e) => e.preventDefault()}
                            onMouseMove={() => {
                              if (!isActive) setActiveIndex(navigableIndex.get(opt) ?? 0);
                            }}
                            onClick={() => {
                              onChange(opt.value);
                              closeMenuToTrigger();
                            }}
                            style={{
                              width: '100%',
                              textAlign: 'left',
                              padding: '10px 12px',
                              paddingLeft: useCollapsibleHeader ? 34 : 12,
                              background: isActive ? 'var(--hover-bg)' : isSelected ? 'var(--selected-bg)' : 'transparent',
                              border: 'none',
                              borderLeft: isSelected || isActive ? '2px solid var(--accent-primary)' : '2px solid transparent',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'flex-start',
                              justifyContent: 'space-between',
                              gap: 10,
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div
                                style={wrapOptionLabels ? {
                                  fontSize: 13,
                                  fontWeight: 400,
                                  lineHeight: 1.35,
                                  color: 'var(--text-primary)',
                                  overflow: 'hidden',
                                  display: '-webkit-box',
                                  WebkitBoxOrient: 'vertical',
                                  WebkitLineClamp: 2,
                                } : {
                                  fontSize: 13,
                                  fontWeight: 650,
                                  color: 'var(--text-primary)',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                                title={opt.label}
                              >
                                {opt.label}
                              </div>
                              {opt.description && (
                                <div
                                  style={{ marginTop: 2, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.35 }}
                                >
                                  {opt.description}
                                </div>
                              )}
                            </div>
                            {opt.aside && (
                              <div style={{ fontSize: 12, color: 'var(--text-secondary)', paddingTop: 2, flexShrink: 0, marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' }}>
                                {opt.aside}{opt.asideUnit ? <span style={{ fontSize: 10, marginLeft: 3, opacity: 0.8 }}>{opt.asideUnit}</span> : null}
                              </div>
                            )}
                            {(isSelected || wrapOptionLabels) && (
                              <div style={{ color: 'var(--accent-text)', paddingTop: 2, flexShrink: 0, width: wrapOptionLabels ? 12 : undefined }} aria-hidden="true">
                                {isSelected ? '✓' : null}
                              </div>
                            )}
                          </button>
                        );
                      })}
                  </div>
                );
              })
            )}
          </div>

          {menuFooter && (
            <div
              role="presentation"
              onMouseDown={(e) => e.stopPropagation()}
              style={{
                borderTop: '1px solid var(--border)',
                padding: '8px 10px',
                background: 'var(--bg-secondary)',
              }}
            >
              {menuFooter}
            </div>
          )}
        </div>
      , document.body)}
    </div>
  );
};
