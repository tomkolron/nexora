// Shared UI package barrel export
// Components, lib, contexts, and theme used by both app/ and frontend/

// ── Session adapter (must be configured before use) ───────────────────────────
export { configureSession } from './lib/mobileSession';
export type { SessionAdapter } from './lib/mobileSession';

// ── Theme ─────────────────────────────────────────────────────────────────────
export { default as theme } from './theme';

// ── Lib re-exports ────────────────────────────────────────────────────────────
// These are imported directly via path aliases in each app, not from this barrel.
// The barrel is primarily for the session adapter and future convenience.
