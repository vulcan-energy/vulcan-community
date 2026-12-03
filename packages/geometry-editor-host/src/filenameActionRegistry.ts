// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

export type FilenameActionContribution<HostContext, RenderResult> = Readonly<{
  id: string;
  order?: number;
  /**
   * `save` renders beside the Save button instead of with the leading actions;
   * `field` right after the filename field.
   */
  placement?: 'start' | 'field' | 'save';
  isAvailable?: (context: HostContext) => boolean;
  render: (context: HostContext) => RenderResult;
  /**
   * Replaces the Save button's icon and "Save" text while it returns a value
   * (null keeps both), so a host can make the button itself read as the save
   * status; it renders `SaveButtonIcon` to keep the icon agreeing with its text.
   * The first available contribution that returns a value wins.
   */
  renderSaveLabel?: (context: HostContext) => RenderResult | null;
  /**
   * Renders the Save button (`button`, label included) or, by returning null,
   * no Save button at all: for a host state where another control owns the
   * decision (a conflict bar). The first available contribution with it wins.
   */
  renderSaveButton?: (context: HostContext, button: RenderResult) => RenderResult | null;
  /**
   * The contribution shows the model's build errors itself (a host's run control), so the bar shows no Build Error
   * chip. The list opens from the contribution by the `open-build-errors` event, with `detail.anchor` to place it.
   */
  replacesBuildErrorChip?: boolean;
}>;

export type FilenameActionContributions<HostContext, RenderResult> = Readonly<{
  filenameActions: readonly FilenameActionContribution<HostContext, RenderResult>[];
}>;

function assertValidFilenameActions<HostContext, RenderResult>(
  filenameActions: readonly FilenameActionContribution<HostContext, RenderResult>[],
): void {
  const ids = new Set<string>();

  for (const action of filenameActions) {
    if (action.id.trim().length === 0) {
      throw new Error('Expected non-empty filename action contribution id');
    }
    if (action.order !== undefined && !Number.isFinite(action.order)) {
      throw new Error(
        `Expected finite filename action contribution order for id: ${action.id}`,
      );
    }
    if (ids.has(action.id)) {
      throw new Error(`Duplicate filename action contribution id: ${action.id}`);
    }
    ids.add(action.id);
  }
}

export function defineFilenameActionContributions<HostContext, RenderResult>(
  contributions: {
    filenameActions?: readonly FilenameActionContribution<HostContext, RenderResult>[];
  },
): FilenameActionContributions<HostContext, RenderResult> {
  const configuredActions = contributions.filenameActions ?? [];
  assertValidFilenameActions(configuredActions);
  const filenameActions = configuredActions.map((action) =>
    Object.freeze({ ...action }),
  );

  return Object.freeze({ filenameActions: Object.freeze(filenameActions) });
}

export function resolveFilenameActionContributions<HostContext, RenderResult>(
  contributions: FilenameActionContributions<HostContext, RenderResult>,
  context: HostContext,
): readonly FilenameActionContribution<HostContext, RenderResult>[] {
  const configuredActions = contributions.filenameActions;
  assertValidFilenameActions(configuredActions);
  const resolved = configuredActions
    .map((action, declarationIndex) => ({ action, declarationIndex }))
    .filter(({ action }) => action.isAvailable?.(context) ?? true)
    .sort(
      (left, right) =>
        (left.action.order ?? 0) - (right.action.order ?? 0) ||
        left.declarationIndex - right.declarationIndex,
    )
    .map(({ action }) => action);

  return Object.freeze(resolved);
}
