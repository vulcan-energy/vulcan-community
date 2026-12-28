// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';

/**
 * A label in a menu drawn in a portal: a click on it works its control, and stops at the label, so it reaches no
 * element under the menu or the document listener that closes the menu. Its control takes the keys, so the label
 * needs no key handler of its own. Lint checks it as a label (`labelComponents` in eslint.config.js).
 */
export function ContainedClickLabel(props: Omit<React.LabelHTMLAttributes<HTMLLabelElement>, 'onClick'>) {
  // react-doctor-disable-next-line react-doctor/label-has-associated-control -- the one place a label stops a click; each use wraps its control
  return <label {...props} onClick={(event) => event.stopPropagation()} />; // eslint-disable-line jsx-a11y/click-events-have-key-events, jsx-a11y/label-has-associated-control -- the one place a label stops a click; each use is checked as a label
}
