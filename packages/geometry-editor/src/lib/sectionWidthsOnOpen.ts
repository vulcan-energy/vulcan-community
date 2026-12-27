// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';
import { readExtraJsonRecord } from './groundSuspendedFabricSync';
import { openNoticeLeftOut } from './openNoticeLine';

/**
 * Opening a model: a window with one glazing section has no section width (`withWindowSections`). An earlier editor
 * kept the width of the section left when the others were removed, and HEM:EPC refuses a run with it.
 */
export function sectionWidthsOnOpen(elements: readonly Element[]): { lines: string[]; changed: Record<string, Element> } {
  const lines: string[] = [];
  const changed: Record<string, Element> = {};
  for (const window of elements) {
    if (window.type !== 'BuildingElementTransparent') continue;
    const extra = readExtraJsonRecord(window.extra_json);
    if (!Array.isArray(extra.window_sections) || extra.window_sections.length !== 1) continue;
    const { width_fraction: width, ...section } = readExtraJsonRecord(extra.window_sections[0]);
    if (width === undefined) continue;
    changed[window.id] = { ...window, extra_json: { ...extra, window_sections: [section] } } as Element;
    lines.push(openNoticeLeftOut({
      what: `The section width of ${window.name}`,
      ...(typeof width === 'number' && { before: `${Math.round(width * 1000) / 10}%` }),
      why: 'its one glazing section is the whole window',
    }));
  }
  return { lines, changed };
}
