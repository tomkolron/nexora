require('./rt/electron-rt');

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronBridge', {
  // OAuth deep-link
  openExternal: (url: string) => ipcRenderer.invoke('open-external-url', url),
  onDeepLink: (cb: (url: string) => void) => {
    ipcRenderer.on('deep-link', (_: unknown, url: string) => cb(url));
  },

  // MQTT bridge (main-process TCP, relayed via IPC)
  mqtt: {
    connect: (url: string, username: string, password: string, clientId: string) =>
      ipcRenderer.invoke('mqtt-connect', { url, username, password, clientId }),
    publish: (topic: string, message: string) =>
      ipcRenderer.invoke('mqtt-publish', topic, message),
    end: () => ipcRenderer.invoke('mqtt-end'),
    onConnected: (cb: (connected: boolean) => void) => {
      const handler = (_: unknown, connected: boolean) => cb(connected);
      ipcRenderer.on('mqtt-connected', handler);
      return () => ipcRenderer.removeListener('mqtt-connected', handler);
    },
    onMessage: (cb: (topic: string, payload: string) => void) => {
      const handler = (_: unknown, topic: string, payload: string) => cb(topic, payload);
      ipcRenderer.on('mqtt-message', handler);
      return () => ipcRenderer.removeListener('mqtt-message', handler);
    },
  },
});
