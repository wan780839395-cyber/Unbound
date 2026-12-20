import { registerPlugin } from '@capacitor/core';
import type { UnboundBridgePlugin } from './definitions.js';
import type { UnboundBridgeWeb } from './web.js';

let webSingleton: Promise<UnboundBridgeWeb> | null = null;

const UnboundBridge = registerPlugin<UnboundBridgePlugin>('UnboundBridge', {
  web: () => {
    if (!webSingleton) {
      webSingleton = import('./web.js').then((m) => new m.UnboundBridgeWeb());
    }
    return webSingleton;
  },
});

export * from './definitions.js';
export { UnboundBridge };
