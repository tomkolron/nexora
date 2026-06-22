import { registerPlugin } from '@capacitor/core';
import type { NexoraLanPlugin } from './definitions';
import { NexoraLanWeb } from './web';

const NexoraLan = registerPlugin<NexoraLanPlugin>('NexoraLan', {
  // On Electron, CapacitorCustomPlatform.plugins.NexoraLan holds the IPC stubs
  // wired by electron-rt.js preload. Without this key Capacitor falls through
  // to the web no-op and the UDP socket never opens.
  electron: () => Promise.resolve((window as any).CapacitorCustomPlatform.plugins.NexoraLan),
  web: () => Promise.resolve(new NexoraLanWeb()),
});

export * from './definitions';
export { NexoraLan };
