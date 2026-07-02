/**
 * @file test-setup.ts
 * @description Test setup file for the client-side unit tests using Vitest and React Testing Library. This file configures the testing environment, including importing necessary libraries and performing cleanup after each test to ensure isolation between tests. The cleanup function from React Testing Library is called after each test to unmount components and clean up the DOM, preventing side effects from affecting other tests.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import "./i18n/index";
import i18n from "i18next";

// Node 22+ ships an experimental built-in `localStorage` (Web Storage API)
// that can shadow jsdom's implementation and, without a valid
// `--localstorage-file`, exposes a stub missing methods like `clear()`.
// Install a deterministic in-memory Storage so tests relying on
// localStorage (e.g. Tabby) behave identically across Node versions.
if (typeof globalThis.localStorage?.clear !== "function") {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => void store.delete(key),
    setItem: (key: string, value: string) => void store.set(key, String(value)),
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
}

// Force English locale for deterministic test assertions
// (LanguageDetector may pick up zh from the system environment)
beforeEach(() => {
  i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
});
