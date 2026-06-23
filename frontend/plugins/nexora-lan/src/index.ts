import { registerPlugin } from '@capacitor/core';
import type { NexoraLanPlugin } from './definitions';
import { NexoraLanWeb } from './web';

const NexoraLan = registerPlugin<NexoraLanPlugin>('NexoraLan', {
  web: () => Promise.resolve(new NexoraLanWeb()),
});

export * from './definitions';
export { NexoraLan };
