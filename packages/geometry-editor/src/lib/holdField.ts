// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** The nearest ancestor that scrolls: the form. */
export const scrollerOf = (node: HTMLElement): HTMLElement | null => {
  let scroller = node.parentElement;
  while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  return scroller;
};

/**
 * Measures where a field is before a change; the result, called after the change, puts it back there. The form scrolls
 * by the difference; where the scroll ends, space above or below takes the rest, and the next change above uses that
 * space first. The space above goes once it is scrolled out of view (`trimHeldSpace`), whatever form asked for it.
 */
export const holdField = (field: Element, scroller: HTMLElement): (() => void) => {
  const top = field.getBoundingClientRect().top;
  return () => {
    if (!field.isConnected) return;
    const moved = () => field.getBoundingClientRect().top - top;
    const pad = (side: 'paddingTop' | 'paddingBottom', by: number) => {
      scroller.dataset.fieldsHeld = '';
      scroller.style[side] = `${Math.max(0, parseFloat(getComputedStyle(scroller)[side]) + by)}px`;
    };
    if (moved() > 0 && scroller.style.paddingTop) pad('paddingTop', -Math.min(moved(), parseFloat(scroller.style.paddingTop)));
    scroller.scrollTop += moved();
    const rest = moved();
    if (rest <= -1) {
      pad('paddingTop', -rest);
      scroller.addEventListener('scrollend', trimHeldSpace);
    }
    else if (rest >= 1) {
      pad('paddingBottom', rest);
      scroller.scrollTop += rest;
    }
  };
};

/** The space `holdField` left above goes once it is scrolled out of view: nothing on the screen moves. */
function trimHeldSpace(this: HTMLElement) {
  const { scrollTop } = this;
  if (scrollTop < parseFloat(this.style.paddingTop)) return;
  this.removeEventListener('scrollend', trimHeldSpace);
  const top = this.scrollHeight;
  this.style.paddingTop = '';
  this.scrollTop = scrollTop - (top - this.scrollHeight);
}

/** Takes away the space `holdField` left in a form's own scrollers, when it closes: another panel keeps its own. */
export const clearHeldSpace = (scrollers: ReadonlySet<HTMLElement>) => {
  for (const scroller of scrollers) {
    scroller.removeEventListener('scrollend', trimHeldSpace);
    scroller.style.removeProperty('padding-top');
    scroller.style.removeProperty('padding-bottom');
    delete scroller.dataset.fieldsHeld;
  }
};
