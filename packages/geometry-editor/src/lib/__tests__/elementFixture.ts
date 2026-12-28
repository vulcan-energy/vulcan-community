// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../../geometry/types';

/** One element variant with only the fields a test needs: each field it gives is checked against that variant. */
export type ElementFixtureFields<Member extends Element = Element> = Member extends Element ? Partial<Member> & Pick<Member, 'type'> : never;

/**
 * A test element. The one cast stands for the fields the test leaves out, which the code under test does
 * not read.
 */
export function elementFixture(fields: ElementFixtureFields): Element {
  return fields as Element;
}
