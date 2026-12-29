// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/// <reference types="vitest/globals" />
import '@testing-library/jest-dom/vitest';
import { vi } from 'vitest';
import { registerFakeModelRules } from './packages/geometry-editor/src/lib/__tests__/fakeModelRules';

registerFakeModelRules();

// jsdom implements the document, not the layout and media APIs browsers layer on top of
// it. Each shim below stands in for one of those, and exists because a module under test
// calls it during render rather than because the private harness happens to define it.

// Canvas panels and the resizable inspector observe their own box to lay out. A function, not an
// arrow, because the code under test calls it with `new` (vitest 4+ refuses to construct an arrow).
globalThis.ResizeObserver = vi.fn().mockImplementation(function () {
  return { observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() };
});

// The element type menu scrolls the picked type into view when it opens; jsdom has no layout,
// so it does not implement scrollIntoView. A node-environment suite has no Element.
if (typeof Element !== 'undefined') Element.prototype.scrollIntoView = vi.fn();

// The theme store reads the OS colour-scheme preference on first render.
if (typeof globalThis.matchMedia === 'undefined') {
  globalThis.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

// Web Locks (Chromium has them; jsdom does not): one request after the other for each name, which is all that the editor uses.
if (!globalThis.navigator.locks) {
  const last = new Map<string, Promise<unknown>>();
  Object.defineProperty(globalThis.navigator, 'locks', { configurable: true, value: {
    request: (name: string, run: () => Promise<unknown>) => {
      const done = (last.get(name) ?? Promise.resolve()).then(run, run);
      last.set(name, done);
      return done;
    },
  } });
}
