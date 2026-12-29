// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The one tooltip (UI_Conventions §6, §8). Three tiers:
// - hint: a short note on a control that takes focus. It opens on hover or keyboard focus, Esc hides it, and it has no link.
//   Its text is the control's `aria-label` unless `text` or `content` is given.
// - field, panel: help opened from a field's label or a panel's title, which is the trigger. Hover opens it after
//   0.5 s; a ring fills for 2 s and turns into ×, which locks it, so the pointer can move in and follow its link.
//   A click, Enter or Space locks it at once; × or Esc closes it and returns focus. It floats over the page: no
//   panel grows for it.

import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import './Tooltip.css';
import { clickOnActivationKey } from '../lib/keyActivation';
import { useGuideDiagramPort, useGuideUrlPort, type GuidePath } from '../../../geometry-editor-host/src/editorServicePorts';
import { PANEL_HELP, type HelpDiagram, type PanelHelpId } from '../lib/helpRegistry';
import { markDiagramPart } from '../lib/helpDiagram';

export const HOVER_OPEN_MS = 500;
export const LOCK_MS = 2000;
/** The time the pointer has to cross from a trigger into its tip. */
const CROSS_MS = 150;

type Position = 'top' | 'bottom' | 'left' | 'right';

interface HintProps {
  tier: 'hint';
  /** The control. With no `text` or `content`, its `aria-label` is the hint. */
  children: React.ReactElement<{ 'aria-label'?: string }>;
  /** The hint, when it is not the control's name. `null`: nothing to say now (a reason that applies only while the
   * control is off); the control keeps its place, so it does not mount again and lose focus when a hint comes. */
  text?: string | null;
  /** A hint with more than words (a workspace note in markdown). */
  content?: React.ReactNode;
  position?: Position;
  maxWidth?: number;
}

interface HelpProps {
  tier: 'field' | 'panel';
  /** The label's or title's words: the trigger. */
  label: React.ReactNode;
  /** The help. */
  text: React.ReactNode;
  guide?: GuidePath;
  /** The topic diagram with this part marked, when the host has the diagram (`GuideDiagramPort`). */
  diagram?: HelpDiagram;
  position?: Position;
}

export type TooltipProps = HintProps | HelpProps;

export function Tooltip(props: TooltipProps): React.ReactElement {
  return props.tier === 'hint' ? <HintTip {...props} /> : <HelpTip {...props} />;
}

/** A panel title whose words open the panel's help (`PANEL_HELP`). */
export function PanelTitleHelp({ id, title, guide }: { id: PanelHelpId; title: string;
  /** The target's own guide, in place of the panel's. */
  guide?: GuidePath }): React.ReactElement {
  const help: { lead: string; text: string; guide: GuidePath; diagram?: HelpDiagram } = PANEL_HELP[id];
  return (
    <Tooltip tier="panel" label={title} guide={guide ?? help.guide} diagram={help.diagram}
      text={<p><strong className="help-tip__lead">{help.lead}</strong> {help.text}</p>} />
  );
}

/** Adds `id` to the `aria-describedby` of the element `target` finds while `on`, and takes back only that id. */
function useDescribedBy(on: boolean, target: () => HTMLElement | null, id: string) {
  useEffect(() => {
    const element = on ? target() : null;
    if (!element) return undefined;
    const add = () => {
      const tokens = (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
      if (!tokens.includes(id)) element.setAttribute('aria-describedby', [...tokens, id].join(' '));
    };
    add();
    // The control's own render may write its aria-describedby again (a field message comes or goes): add the id back.
    const watch = typeof MutationObserver === 'undefined' ? null : new MutationObserver(add);
    watch?.observe(element, { attributes: true, attributeFilter: ['aria-describedby'] });
    return () => {
      watch?.disconnect();
      const left = (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((token) => token && token !== id);
      if (left.length) element.setAttribute('aria-describedby', left.join(' '));
      else element.removeAttribute('aria-describedby');
    };
  }, [on, target, id]);
}

/**
 * Each element named by the label's words is named by the words alone. The trigger is named "Help: <words>", and that
 * element would otherwise read it. These elements are: the label's control; each heading, column header or summary
 * that holds the words; each fieldset, table or figure whose legend, caption or figcaption holds them; and each element
 * whose `aria-labelledby` points at a node that holds them. An element with its own `aria-label` keeps it.
 */
function useNamedByWords(trigger: () => HTMLElement | null, control: () => HTMLElement | null, wordsId: string) {
  useEffect(() => {
    const words = trigger();
    if (!words) return undefined;
    const changed: Array<{ element: Element; before: string | null }> = [];
    const point = (element: Element | null | undefined, from?: string) => {
      if (!element || element.hasAttribute('aria-label')) return;
      const before = element.getAttribute('aria-labelledby');
      if (from === undefined && before !== null) return;
      const after = from === undefined ? wordsId : before!.split(/\s+/).map((id) => (id === from ? wordsId : id)).join(' ');
      changed.push({ element, before });
      element.setAttribute('aria-labelledby', after);
    };
    point(control());
    // Every wrapper named by its content, not only the nearest (a heading in a summary): a legend, caption or
    // figcaption names its fieldset, table or figure, not itself.
    const named = 'h1, h2, h3, h4, h5, h6, th, [role="columnheader"], summary, legend, caption, figcaption';
    for (let holder = words.closest(named); holder; holder = holder.parentElement?.closest(named) ?? null) {
      point(holder.matches('legend, caption, figcaption') ? holder.parentElement : holder);
    }
    for (let node = words.parentElement; node && node !== document.body; node = node.parentElement) {
      if (!node.id) continue;
      document.querySelectorAll(`[aria-labelledby~="${CSS.escape(node.id)}"]`).forEach((element) => point(element, node!.id));
    }
    return () => changed.reverse().forEach(({ element, before }) => {
      if (before === null) element.removeAttribute('aria-labelledby');
      else element.setAttribute('aria-labelledby', before);
    });
  }); // After each render: a control that mounts again is pointed at the words again.
}

/** Places the open tip beside its anchor, inside the viewport. It is hidden until placed. */
function useTipPlacement(anchor: () => Element | null, tip: () => HTMLDivElement | null, open: boolean, position: Position) {
  useLayoutEffect(() => {
    const box = tip();
    if (!open || !box) return undefined;
    const update = () => {
      const target = anchor();
      if (!target) return;
      const a = target.getBoundingClientRect();
      const t = box.getBoundingClientRect();
      // The other side when the asked side has no room, so the tip does not cover its own label.
      const side = position === 'right' && a.right + 8 + t.width > window.innerWidth - 8 && a.left - 8 - t.width >= 8 ? 'left'
        : position === 'left' && a.left - 8 - t.width < 8 && a.right + 8 + t.width <= window.innerWidth - 8 ? 'right'
          : position === 'bottom' && a.bottom + 8 + t.height > window.innerHeight - 8 && a.top - 8 - t.height >= 8 ? 'top'
            : position === 'top' && a.top - 8 - t.height < 8 && a.bottom + 8 + t.height <= window.innerHeight - 8 ? 'bottom'
              : position;
      let x = side === 'right' ? a.right + 8 : side === 'left' ? a.left - t.width - 8 : a.left + a.width / 2 - t.width / 2;
      let y = side === 'bottom' ? a.bottom + 8 : side === 'top' ? a.top - t.height - 8 : a.top + a.height / 2 - t.height / 2;
      x = Math.max(8, Math.min(x, window.innerWidth - t.width - 8));
      y = Math.max(8, Math.min(y, window.innerHeight - t.height - 8));
      box.dataset.side = side;
      box.style.left = `${x}px`;
      box.style.top = `${y}px`;
      box.style.visibility = 'visible';
    };
    update();
    // The tip's words can change while it is open (a note that loads): place it again at its new size.
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    resized?.observe(box);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      resized?.disconnect();
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [anchor, tip, open, position]);
}

/**
 * Esc while a tip is open. Help closes and keeps the key (a modal under it stays). A hint closes and passes the key
 * on: it shows whenever its control has focus, so keeping the key would take a second Esc to close the menu or modal
 * the control is in.
 */
function useEscape(open: boolean, onEscape: () => void, keep = true) {
  const latest = useRef(onEscape);
  useEffect(() => { latest.current = onEscape; });
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (keep) {
        event.stopPropagation();
        event.preventDefault();
      }
      latest.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, keep]);
}

/** Gives the control to the ref its caller set on it. */
function passRef(ref: React.Ref<HTMLElement> | undefined, node: HTMLElement | null) {
  if (typeof ref === 'function') ref(node);
  else if (ref) (ref as React.RefObject<HTMLElement | null>).current = node;
}

/** The element a hint describes: the control itself, or the one control inside it (a label that holds its tick). */
const HINT_CONTROL = 'button, a[href], input, select, textarea, [tabindex]';

function HintTip({ children, text, content, position = 'bottom', maxWidth = 320 }: HintProps) {
  const name = children.props['aria-label'];
  const body = content ?? (text === null ? null : text ?? name);
  if (body === undefined) throw new Error('A hint needs words: give the control an aria-label, or give the hint text.');
  // A hint's words describe the control at all times, not only while the tip shows: a reason on a control that is
  // `aria-disabled` is read on focus, with no hover. A hint that repeats the name adds nothing; a note (`content`)
  // is too long to read on each focus, so it only shows.
  const describes = typeof text === 'string' && text !== name;
  // The hint adds no element around the control: the control keeps its place in the page's layout and selectors.
  const [control, setControl] = useState<HTMLElement | null>(null);
  const childRef = (children.props as { ref?: React.Ref<HTMLElement> }).ref;
  const takeControl = useCallback((node: HTMLElement | null) => {
    setControl(node);
    passRef(childRef, node);
  }, [childRef]);
  const controlRef = useRef<HTMLElement | null>(null);
  useEffect(() => { controlRef.current = control; }, [control]);
  const tipRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const tipId = useId();
  const wordsId = `${tipId}-words`;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Hover (on the control or the tip) and focus each hold the hint open: it closes when neither does (WCAG 1.4.13).
  const held = useRef({ hovered: false, focused: false });

  // A control that does not take the ref would show no hint: say so once the first render has settled.
  useEffect(() => {
    const check = setTimeout(() => {
      if (!controlRef.current) throw new Error('A hint\'s control must take its ref: give the element, or the component\'s element, the ref.');
    });
    return () => clearTimeout(check);
  }, []);
  useEffect(() => {
    if (!control) return undefined;
    const now = held.current;
    const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
    const later = (next: boolean, ms: number) => { clear(); timer.current = setTimeout(() => setOpen(next), ms); };
    const onEnter = () => { now.hovered = true; if (!now.focused) later(true, HOVER_OPEN_MS); };
    const onLeave = (event: MouseEvent) => {
      if (tipRef.current?.contains(event.relatedTarget as Node | null)) return;
      now.hovered = false;
      if (!now.focused) later(false, CROSS_MS);
    };
    // Focus from the keyboard opens the hint; focus a click gives, or that a menu hands back as it closes, does not
    // (the pointer has the hover delay), so choosing from a menu does not leave a tip over its control.
    const onFocusIn = (event: FocusEvent) => {
      if (!(event.target as HTMLElement).matches(':focus-visible')) return;
      now.focused = true; clear(); setOpen(true);
    };
    const onFocusOut = () => { now.focused = false; if (!now.hovered) { clear(); setOpen(false); } };
    // A press closes the hint, so it does not cover the menu the control opens. One on a control that is off stays: it says why.
    const onPress = () => { if (control.getAttribute('aria-disabled') !== 'true') { clear(); setOpen(false); } };
    // Native listeners, so the control's own handlers stay as they are.
    control.addEventListener('mouseenter', onEnter);
    control.addEventListener('mouseleave', onLeave);
    control.addEventListener('focusin', onFocusIn);
    control.addEventListener('focusout', onFocusOut);
    control.addEventListener('click', onPress);
    return () => {
      clear();
      control.removeEventListener('mouseenter', onEnter);
      control.removeEventListener('mouseleave', onLeave);
      control.removeEventListener('focusin', onFocusIn);
      control.removeEventListener('focusout', onFocusOut);
      control.removeEventListener('click', onPress);
    };
  }, [control]);
  useEscape(open, () => setOpen(false), false);
  useDescribedBy(describes, useCallback(() => {
    const target = control?.matches(HINT_CONTROL) ? control : control?.querySelector<HTMLElement>(HINT_CONTROL) ?? null;
    // A hint that is the control's own words (a label cut short on screen) shows them whole, and is not read twice.
    const words = target?.getAttribute('aria-label') ?? target?.textContent?.trim();
    return words === text ? null : target;
  }, [text, control]), wordsId);
  useTipPlacement(useCallback(() => control, [control]), useCallback(() => tipRef.current, []), open, position);

  const keepOpen = () => { held.current.hovered = true; if (timer.current) clearTimeout(timer.current); };
  const leaveTip = () => {
    held.current.hovered = false;
    if (!held.current.focused) timer.current = setTimeout(() => setOpen(false), CROSS_MS);
  };
  return (
    <>
      {React.cloneElement(children as React.ReactElement<{ ref?: React.Ref<HTMLElement> }>, { ref: takeControl })}
      {/* Outside the control's row or sentence, so the words are not read or copied as its text, only as its
          description. */}
      {describes ? ReactDOM.createPortal(<span id={wordsId} className="tooltip-sr-only" hidden>{text}</span>, document.body) : null}
      {open && body !== null ? ReactDOM.createPortal(
        <div ref={tipRef} id={tipId} role="tooltip" className="tooltip tooltip-hint"
          style={{ maxWidth }} onMouseEnter={keepOpen} onMouseLeave={leaveTip}>
          {typeof body === 'string' ? <span className="tooltip-direct-content">{body}</span> : body}
        </div>,
        document.body,
      ) : null}
    </>
  );
}

/** The help tip open now: opening another closes it. */
let closeOpenHelp: (() => void) | null = null;

const BOXES = ':is(input, select, textarea, button, [tabindex="0"]):not(:disabled, .help-trigger, [data-values-toggle])';

/** The boxes that a field's help label is for: the one it names, else those of the smallest row round it, where it is the row's only help. A panel's heading is for none. */
function boxesOf(label: Element): Element[] {
  if (label.getAttribute('data-tier') !== 'field') return [];
  const named = label.closest('label')?.control;
  if (named?.matches(BOXES)) return [named];
  let row = label.parentElement;
  while (row && !row.querySelector(BOXES)) row = row.parentElement;
  return row && row.querySelectorAll('.help-trigger').length === 1 ? [...row.querySelectorAll(BOXES)] : [];
}

/** F1 opens the help of the box that has the focus, which keeps it, so typing goes on there; F1 again goes into the open help, to its guide link. */
globalThis.document?.addEventListener('keydown', (event) => {
  const box = document.activeElement;
  if (event.key !== 'F1' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !box) return;
  const label = [...document.querySelectorAll<HTMLElement>('.help-trigger')].find((each) => each === box || boxesOf(each).includes(box));
  if (!label && !box.closest('.help-tip')) return;
  event.preventDefault();
  // Only a locked tip has ×; one open under the pointer locks first.
  const locked = label?.getAttribute('aria-expanded') === 'true' ? document.querySelector('.help-tip__close')?.closest('.help-tip') : null;
  const inside = locked?.querySelector<HTMLElement>('a, button');
  if (inside) inside.focus();
  else label?.click();
});

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The host's diagram, with the field's part (and its chosen option) kept and the rest faded. A choice the diagram does
 * not mark (none chosen, or one it does not draw) shows unfaded, and a line says so.
 */
function HelpTipDiagram({ markup, diagram }: { markup: string; diagram: HelpDiagram }) {
  const box = useRef<HTMLDivElement>(null);
  const [unmarked, setUnmarked] = useState(false);
  useLayoutEffect(() => {
    const parsed = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
    // The host gives an SVG; anything else is a host fault, not a diagram to leave out quietly.
    if (parsed.nodeName !== 'svg') throw new Error(`Help diagram ${diagram.id} is not an SVG`);
    if (!box.current) return;
    const svg = document.importNode(parsed, true);
    setUnmarked(!markDiagramPart(svg, diagram.part, diagram.option));
    box.current.replaceChildren(svg);
  }, [markup, diagram.id, diagram.part, diagram.option]);
  return (
    <>
      <div ref={box} className="help-tip__diagram" />
      {unmarked ? (
        <p className="help-tip__diagram-note">
          {diagram.option === undefined ? 'Choose a value to see it on the diagram.' : 'The diagram does not show the value you chose.'}
        </p>
      ) : null}
    </>
  );
}

function HelpTip({ tier, label, text, guide, diagram, position = tier === 'panel' ? 'bottom' : 'right' }: HelpProps) {
  const [state, setState] = useState<'closed' | 'open' | 'locked'>('closed');
  const [still, setStill] = useState(false);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const timers = useRef<{ open?: ReturnType<typeof setTimeout>; lock?: ReturnType<typeof setTimeout>; hide?: ReturnType<typeof setTimeout> }>({});
  const tipId = useId();
  const textId = `${tipId}-text`;
  const wordsId = `${tipId}-words`;
  const guideUrl = useGuideUrlPort();
  const diagramPort = useGuideDiagramPort();
  /** The control whose `<label>` holds the words: the help describes it, and Tab past the tip goes to it. */
  const control = useCallback(() => (triggerRef.current?.closest('label')?.control as HTMLElement | null | undefined) ?? null, []);

  const clearTimers = () => {
    Object.values(timers.current).forEach((timer) => { if (timer) clearTimeout(timer); });
    timers.current = {};
  };
  const close = useCallback((returnFocus: boolean) => {
    clearTimers();
    setState('closed');
    // To its box, as a press on any label does, so that a number typed next is not lost.
    if (returnFocus && triggerRef.current) ((boxesOf(triggerRef.current)[0] as HTMLElement | undefined) ?? triggerRef.current).focus();
  }, []);
  const show = (locked: boolean) => {
    clearTimers();
    if (closeOpenHelp && closeOpenHelp !== closeSelf.current) closeOpenHelp();
    closeOpenHelp = closeSelf.current;
    setStill(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    setState(locked ? 'locked' : 'open');
    if (!locked) timers.current.lock = setTimeout(() => setState((now) => (now === 'open' ? 'locked' : now)), LOCK_MS);
  };
  const closeSelf = useRef(() => close(false));
  useEffect(() => () => {
    clearTimers();
    if (closeOpenHelp === closeSelf.current) closeOpenHelp = null;
  }, []);

  const open = state !== 'closed';
  useEscape(open, () => {
    const active = document.activeElement;
    close(!!active && (triggerRef.current === active || !!tipRef.current?.contains(active)));
  });
  // A locked tip closes on a press outside it and its trigger.
  useEffect(() => {
    if (state !== 'locked') return undefined;
    const onPress = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !tipRef.current?.contains(target)) close(false);
    };
    document.addEventListener('pointerdown', onPress, true);
    return () => document.removeEventListener('pointerdown', onPress, true);
  }, [state, close]);
  useDescribedBy(open, control, textId);
  useNamedByWords(useCallback(() => triggerRef.current, []), control, wordsId);
  // "Help: Roof": the trigger says what it does, and is not a second "Roof" button. The words can be any node, so
  // the name is read from them after each render; the elements they name keep the words alone (`useNamedByWords`).
  useEffect(() => {
    const trigger = triggerRef.current;
    const words = trigger?.querySelector(`[id="${CSS.escape(wordsId)}"]`)?.textContent?.trim();
    if (trigger && words) trigger.setAttribute('aria-label', `Help: ${words}`);
    // Tab goes from box to box: a stop on a box's label took the next number typed. F1 opens its help from the box.
    if (trigger) trigger.tabIndex = boxesOf(trigger).length ? -1 : 0;
  });
  useTipPlacement(useCallback(() => triggerRef.current, []), useCallback(() => tipRef.current, []), open, position);

  const leave = () => {
    if (timers.current.open) clearTimeout(timers.current.open);
    if (state === 'open') timers.current.hide = setTimeout(() => close(false), CROSS_MS);
  };
  const stay = () => { if (timers.current.hide) clearTimeout(timers.current.hide); };
  const onTriggerKey = (event: React.KeyboardEvent<HTMLSpanElement>) => {
    if (event.key === 'Tab' && !event.shiftKey && state === 'locked') {
      const first = tipRef.current?.querySelector<HTMLElement>(FOCUSABLE);
      if (first) { event.preventDefault(); first.focus(); }
      return;
    }
    // A key on a label is no shortcut of the page: Backspace would delete the element, 0 zoom the plan.
    if (!['Escape', 'F1'].includes(event.key) && !event.ctrlKey && !event.metaKey) event.stopPropagation();
    clickOnActivationKey(event);
  };
  const onTipKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const items = [...(tipRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    if (event.shiftKey && document.activeElement === items[0]) {
      event.preventDefault();
      triggerRef.current?.focus();
    } else if (!event.shiftKey && document.activeElement === items[items.length - 1]) {
      // Past the tip, focus goes on as it would from the trigger: to the control the label names.
      event.preventDefault();
      close(true);
    }
  };
  const href = guide && guideUrl ? guideUrl(guide) : null;
  // A field's help shows its diagram cut to the field's part (its chosen option's, for a choice); a panel's shows it whole.
  const cut = diagram && tier === 'field' ? (diagram.option === undefined ? diagram.part : `${diagram.part}=${diagram.option}`) : undefined;
  const diagramMarkup = open && diagram && diagramPort ? diagramPort(diagram.id, cut) : null;

  return (
    <>
      <span
        ref={triggerRef}
        role="button"
        tabIndex={0}
        data-tier={tier}
        className={`help-trigger${open ? ' help-trigger--open' : ''}`}
        aria-expanded={open}
        aria-describedby={open ? textId : undefined}
        onClick={(event) => {
          // A label's own click would focus or toggle its control: the label's words open help instead.
          event.preventDefault();
          if (state === 'locked') close(true);
          else show(true);
        }}
        onKeyDown={onTriggerKey}
        onMouseEnter={() => {
          stay();
          if (state === 'closed') timers.current.open = setTimeout(() => show(false), HOVER_OPEN_MS);
        }}
        onMouseLeave={leave}
      >
        <span id={wordsId}>{label}</span>
      </span>
      {open ? ReactDOM.createPortal(
        // A dialog, not a tooltip: it holds a link and a button. It is not modal, and only its words describe the control.
        <div ref={tipRef} id={tipId} role="dialog" aria-label="Help" className={`tooltip help-tip help-tip--${tier}${diagramMarkup ? ' help-tip--diagram' : ''}`}
          onMouseEnter={stay} onMouseLeave={leave} onKeyDown={onTipKey}>
          <div id={textId} className="help-tip__text">{text}</div>
          {diagramMarkup && diagram ? <HelpTipDiagram markup={diagramMarkup} diagram={diagram} /> : null}
          {href ? (
            <a className="help-tip__guide" href={href} target="_blank" rel="noopener noreferrer">
              Read more in the guide<span aria-hidden="true"> ↗</span>
            </a>
          ) : null}
          {state === 'locked' ? (
            <button type="button" className="help-tip__corner help-tip__close" aria-label="Close help" onClick={() => close(true)}>×</button>
          ) : (
            <span className={`help-tip__corner help-tip__ring${still ? ' help-tip__ring--still' : ''}`} aria-hidden="true" data-testid="help-ring">
              <svg width="18" height="18" viewBox="0 0 18 18">
                <circle className="help-tip__ring-track" cx="9" cy="9" r="7" fill="none" strokeWidth="2" />
                <circle className="help-tip__ring-fill" cx="9" cy="9" r="7" fill="none" strokeWidth="2" pathLength={100} />
              </svg>
            </span>
          )}
        </div>,
        document.body,
      ) : null}
    </>
  );
}
