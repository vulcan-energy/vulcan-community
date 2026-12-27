// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The roof outlines of models whose cuts all work: a cut that fails (`OutlineProblem`) fails the test.
import { roofOutline as roofOutlineOrProblem, storeyOutline as storeyOutlineOrProblem, type OutlineProblem, type StoreyOutline } from '../roofPart';

const drawn = <T extends StoreyOutline | null>(outline: T | OutlineProblem): T => {
  if (outline && 'problem' in outline) throw new Error(outline.problem);
  return outline;
};

export const storeyOutline = (...args: Parameters<typeof storeyOutlineOrProblem>) => drawn(storeyOutlineOrProblem(...args));
export const roofOutline = (...args: Parameters<typeof roofOutlineOrProblem>) => drawn(roofOutlineOrProblem(...args));
