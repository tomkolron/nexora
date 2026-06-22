// Platform-agnostic session interface.
// Each app (app/, frontend/) provides its own implementation and calls
// `configureSession()` once at startup.

export interface SessionAdapter {
  isNative(): boolean;
  storeSessionToken(token: string): Promise<void>;
  getSessionToken(): Promise<string | null>;
  clearSessionToken(): Promise<void>;
}

let adapter: SessionAdapter = {
  isNative: () => false,
  storeSessionToken: async () => {},
  getSessionToken: async () => null,
  clearSessionToken: async () => {},
};

/** Call once at app startup to provide the platform-specific session backend. */
export function configureSession(a: SessionAdapter) {
  adapter = a;
}

export const isNative = () => adapter.isNative();

export async function storeSessionToken(token: string): Promise<void> {
  return adapter.storeSessionToken(token);
}

export async function getSessionToken(): Promise<string | null> {
  return adapter.getSessionToken();
}

export async function clearSessionToken(): Promise<void> {
  return adapter.clearSessionToken();
}
