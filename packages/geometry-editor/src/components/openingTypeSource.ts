// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createContext } from 'react';
import type { Element } from '../geometry/types';
import { windowSections } from '../lib/hemieBundles';

/** Each drawn window's id, with the id of the window its opening type was copied from. Kept while the model is open, not saved. */
export type OpeningTypeSources = Readonly<Record<string, string>>;

/** True when this section of both windows has the same opening type. */
export const sameOpeningType = (window: Element, source: Element, section: number): boolean => {
  const type = windowSections(window)[section]?.windowType;
  return !!type && windowSections(source)[section]?.windowType === type;
};

export const OpeningTypeSourceContext = createContext<Readonly<{
  /** The window this section's opening type came from, while it is there and has the same type. */
  sourceOf: (window: Element, section: number) => Element | undefined;
  select: (window: Element) => void;
}> | null>(null);
