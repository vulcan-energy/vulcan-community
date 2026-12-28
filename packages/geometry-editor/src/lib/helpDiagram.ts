// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Marks a field's part in a guide diagram the host passes (`GuideDiagramPort`). A part is each element whose
// `data-help` names the field; a choice field's chosen option is the element whose `data-option` is
// `<field>=<value>`, and its other options fade even inside the part. Every other shape fades. The fade is opacity
// alone, so the diagram keeps its theme colours. Text never fades: a faded label would fall below 4.5:1 contrast
// (it would need 0.86 opacity or more in the light themes, which is no fade). The other options of the choice and the
// chosen one have classes of their own: a drawing shown whole fades the others less (Tooltip.css).

export const FADED_CLASS = 'help-diagram__faded';
const OPTION_CLASS = 'help-diagram__option';
const CHOSEN_CLASS = 'help-diagram__chosen';

const NOT_DRAWN = new Set(['defs', 'style', 'title', 'desc', 'marker', 'pattern']);

/** Fades all but `part` (and its chosen `option`); returns false, fading nothing, when the diagram has no such part. */
export function markDiagramPart(svg: Element, part: string, option?: string): boolean {
  const chosen = option === undefined ? undefined : `${part}=${option}`;
  const isPart = (element: Element) => (element.getAttribute('data-help') ?? '').split(/\s+/).includes(part)
    || (chosen !== undefined && element.getAttribute('data-option') === chosen);
  const isOtherOption = (element: Element) => {
    const value = element.getAttribute('data-option');
    return chosen !== undefined && value !== null && value.startsWith(`${part}=`) && value !== chosen;
  };
  for (const name of [FADED_CLASS, OPTION_CLASS, CHOSEN_CLASS]) for (const element of svg.querySelectorAll(`.${name}`)) element.classList.remove(name);
  const parts = [...svg.querySelectorAll('[data-help], [data-option]')].filter(isPart);
  if (!parts.length) return false;
  const fade = (element: Element) => {
    if (element.tagName.toLowerCase() === 'text') return;
    if (!element.querySelector('text')) element.classList.add(FADED_CLASS);
    else for (const child of [...element.children]) if (!NOT_DRAWN.has(child.tagName.toLowerCase())) fade(child);
  };
  const walk = (node: Element, inPart: boolean) => {
    for (const child of [...node.children]) {
      if (NOT_DRAWN.has(child.tagName.toLowerCase())) continue;
      if (isOtherOption(child)) fade(child);
      else if (inPart || isPart(child)) walk(child, true);
      else if (parts.some((element) => child.contains(element))) walk(child, false);
      else fade(child);
    }
  };
  walk(svg, false);
  for (const element of svg.querySelectorAll('[data-option]')) {
    if (isOtherOption(element)) element.classList.add(OPTION_CLASS);
    else if (chosen !== undefined && element.getAttribute('data-option') === chosen) element.classList.add(CHOSEN_CLASS);
  }
  return true;
}
