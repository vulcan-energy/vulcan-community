// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { equivalentAreaOnOpen, OLD_EQUIVALENT_AREA_KEY } from '../equivalentAreaOnOpen';

const window = (id: string, fields: Record<string, unknown>, extra: Record<string, unknown>) => ({
  id, name: id, type: 'BuildingElementTransparent', width: 1.2, height: 1.3, free_area_height: 1.1, ...fields, extra_json: extra,
}) as unknown as Element;

describe('equivalentAreaOnOpen', () => {
  it('moves a saved equivalent area into a blank or old-rule open area, keeps a typed one, and lists each change', () => {
    const byId = {
      W1: window('W1', {}, { [OLD_EQUIVALENT_AREA_KEY]: 0.62 }),
      W2: window('W2', { max_window_open_area: 1.32 }, { [OLD_EQUIVALENT_AREA_KEY]: 0.8, other: 1 }),
      W3: window('W3', { max_window_open_area: 0.5 }, { [OLD_EQUIVALENT_AREA_KEY]: 0.4 }),
      W4: window('W4', { max_window_open_area: 0.5 }, { [OLD_EQUIVALENT_AREA_KEY]: 0.5 }),
      W5: window('W5', { max_window_open_area: 0.5 }, {}),
    };
    // W2's 1.32 m² is 1.20 × 1.10, the rule an earlier Vulcan wrote.
    const { lines, changed } = equivalentAreaOnOpen(byId, (element) => element.id === 'W2');
    expect(lines).toEqual([
      'W1 open area is now 0.62 m², because Vulcan now uses the open area as the overheating equivalent area',
      'W2 open area changed from 1.32 m² to 0.8 m², because Vulcan now uses the open area as the overheating equivalent area',
      'W3 overheating equivalent area (0.4 m²) is left out, because the open area (0.5 m²) is the equivalent area now',
    ]);
    expect(changed.W1).toMatchObject({ max_window_open_area: 0.62, extra_json: {} });
    expect(changed.W2).toMatchObject({ max_window_open_area: 0.8, extra_json: { other: 1 } });
    expect(changed.W3).toMatchObject({ max_window_open_area: 0.5, extra_json: {} });
    // The same value: the key goes, with no line.
    expect(changed.W4).toMatchObject({ max_window_open_area: 0.5, extra_json: {} });
    expect(changed.W5).toBeUndefined();
  });

  it("settles each part's saved value on its own part", () => {
    const byId = { W1: window('W1', {}, { window_part_list: [
      { free_area_height: 0.5, mid_height: 1, [OLD_EQUIVALENT_AREA_KEY]: 0.3 },
      { free_area_height: 0.5, mid_height: 1, max_window_open_area: 0.25, [OLD_EQUIVALENT_AREA_KEY]: 0.2 },
      { free_area_height: 0.5, mid_height: 1, max_window_open_area: 0 },
    ] }) };
    const { lines, changed } = equivalentAreaOnOpen(byId, () => true);
    expect(lines).toEqual([
      'W1 opening 1 open area is now 0.3 m², because Vulcan now uses the open area as the overheating equivalent area',
      'W1 opening 2 overheating equivalent area (0.2 m²) is left out, because the open area (0.25 m²) is the equivalent area now',
    ]);
    expect((changed.W1!.extra_json as { window_part_list: unknown[] }).window_part_list).toEqual([
      { free_area_height: 0.5, mid_height: 1, max_window_open_area: 0.3 },
      { free_area_height: 0.5, mid_height: 1, max_window_open_area: 0.25 },
      { free_area_height: 0.5, mid_height: 1, max_window_open_area: 0 },
    ]);
  });
});
