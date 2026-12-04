/**
 * Vitest setup file
 *
 * Polyfills browser APIs for Node.js test environment.
 */

// Polyfill IndexedDB - allows Dexie to work in tests
import "fake-indexeddb/auto";

// Polyfill WebSocket - required by nostr-tools relay code
import { WebSocket } from "ws";
globalThis.WebSocket = WebSocket as unknown as typeof globalThis.WebSocket;

// Polyfill localStorage - required by state management and accounts
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] || null,
    setItem: (key: string, value: string) => {
      store[key] = value.toString();
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    },
  };
})();
// Vitest 5 forwards writes on `globalThis` to the DOM environment, where jsdom
// and happy-dom expose `localStorage` as a getter only, so a plain assignment
// throws. Redefine the property instead — the same replacement v4 made.
Object.defineProperty(globalThis, "localStorage", {
  value: localStorageMock as Storage,
  configurable: true,
  writable: true,
});
