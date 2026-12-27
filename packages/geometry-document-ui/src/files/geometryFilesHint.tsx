// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createContext, useContext, type ReactElement } from 'react';

/**
 * The host's hint on a control, as a render function (the editor's `Tooltip tier="hint"`): a short note on hover and focus that also
 * describes the control. With no `text`, the hint is the control's `aria-label`; `null` is no hint now. This package
 * holds no tooltip of its own, so the host passes the one the app uses everywhere (`GeometryFilesMenuProps.hint`).
 */
export type GeometryFilesHint = (props: { text?: string | null; children: ReactElement<{ 'aria-label'?: string }> }) => ReactElement;

const HintContext = createContext<GeometryFilesHint | null>(null);

export const GeometryFilesHintProvider = HintContext.Provider;

export function Hint(props: { text?: string | null; children: ReactElement<{ 'aria-label'?: string }> }): ReactElement {
  const HostHint = useContext(HintContext);
  if (!HostHint) throw new Error('The files menu needs its host\'s hint: pass `hint` to GeometryFilesMenu.');
  // The host's hint is a render function, called here, not a component made in this render.
  return HostHint(props);
}
