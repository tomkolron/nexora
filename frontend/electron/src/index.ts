import type { CapacitorElectronConfig } from '@capacitor-community/electron';
import { getCapacitorElectronConfig, setupElectronDeepLinking } from '@capacitor-community/electron';
import type { MenuItemConstructorOptions } from 'electron';
import { app, ipcMain, shell, MenuItem, WebContents } from 'electron';
import electronIsDev from 'electron-is-dev';
import unhandled from 'electron-unhandled';
import { autoUpdater } from 'electron-updater';

import { ElectronCapacitorApp, setupContentSecurityPolicy, setupReloadWatcher } from './setup';

// Graceful handling of unhandled errors.
unhandled();

// Enforce single instance so `second-instance` (Windows deep-link) fires on the
// existing process, and so macOS `open-url` reliably targets this instance.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// Define our menu templates (these are optional)
const trayMenuTemplate: (MenuItemConstructorOptions | MenuItem)[] = [new MenuItem({ label: 'Quit App', role: 'quit' })];
const appMenuBarMenuTemplate: (MenuItemConstructorOptions | MenuItem)[] = [
  { role: process.platform === 'darwin' ? 'appMenu' : 'fileMenu' },
  { role: 'editMenu' },
  { role: 'viewMenu' },
];

// Get Config options from capacitor.config
const capacitorFileConfig: CapacitorElectronConfig = getCapacitorElectronConfig();

// Initialize our app. You can pass menu templates into the app here.
// const myCapacitorApp = new ElectronCapacitorApp(capacitorFileConfig);
const myCapacitorApp = new ElectronCapacitorApp(capacitorFileConfig, trayMenuTemplate, appMenuBarMenuTemplate);

// If deeplinking is enabled then we will set it up here.
if (capacitorFileConfig.electron?.deepLinkingEnabled) {
  setupElectronDeepLinking(myCapacitorApp, {
    customProtocol: capacitorFileConfig.electron.deepLinkingCustomProtocol ?? 'mycapacitorapp',
  });
}

// If we are in Dev mode, use the file watcher components.
if (electronIsDev) {
  setupReloadWatcher(myCapacitorApp);
}

// Run Application
(async () => {
  // Wait for electron app to be ready.
  await app.whenReady();
  // Register the custom URL scheme so the OS delivers deep-links to this process.
  // Must be called after app is ready on macOS.
  app.setAsDefaultProtocolClient('com.nexora.app');
  console.log('[auth] protocol registered:', app.isDefaultProtocolClient('com.nexora.app'));
  // Security - Set Content-Security-Policy based on whether or not we are in dev mode.
  setupContentSecurityPolicy(myCapacitorApp.getCustomURLScheme());
  // Initialize our app, build windows, and load content.
  await myCapacitorApp.init();
  // Check for updates if we are in a packaged app.
  autoUpdater.checkForUpdatesAndNotify();
})();

// Handle when all of our windows are close (platforms have their own expectations).
app.on('window-all-closed', function () {
  // On OS X it is common for applications and their menu bar
  // to stay active until the user quits explicitly with Cmd + Q
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// When the dock icon is clicked.
app.on('activate', async function () {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (myCapacitorApp.getMainWindow().isDestroyed()) {
    await myCapacitorApp.init();
  }
});

// ── OAuth deep-link flow ──────────────────────────────────────────────────────
// Forward shell.openExternal calls from the renderer (used by LoginSignup).
ipcMain.handle('open-external-url', (_event, url: string) => {
  shell.openExternal(url);
});

// ── MQTT (main-process TCP) ───────────────────────────────────────────────────
// The renderer's browser-bundled mqtt.js cannot complete the MQTT WebSocket
// handshake reliably from a custom scheme. We run MQTT in the main process
// (full Node.js / TCP access) and relay events to the renderer via IPC.

let _mqttClient: any = null;
let _mqttSender: WebContents | null = null;

function _wsToMqttUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === 'ws:') return `mqtt://${u.hostname}:${u.port === '9001' ? '1883' : (u.port || '1883')}`;
    if (u.protocol === 'wss:') return `mqtts://${u.hostname}:${u.port && u.port !== '443' ? u.port : '8883'}`;
  } catch {}
  return url;
}

ipcMain.handle('mqtt-connect', async (event, opts: { url: string; username: string; password: string; clientId: string }) => {
  if (_mqttClient) { try { _mqttClient.end(true); } catch {} _mqttClient = null; }
  _mqttSender = event.sender;

  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mqttLib = require('mqtt');
  const tcpUrl = _wsToMqttUrl(opts.url);
  console.log(`[MQTT] connecting to ${tcpUrl} as ${opts.username}`);
  _mqttClient = mqttLib.connect(tcpUrl, {
    username: opts.username,
    password: opts.password,
    clientId: opts.clientId,
    clean: true,
    reconnectPeriod: 5000,
  });

  _mqttClient.on('connect', () => {
    console.log('[MQTT] connected');
    _mqttClient.subscribe(`home/${opts.username}/#`, (err: Error | null) => {
      if (err) console.error('[MQTT] subscribe error:', err);
    });
    if (_mqttSender && !_mqttSender.isDestroyed()) _mqttSender.send('mqtt-connected', true);
  });
  _mqttClient.on('message', (topic: string, payload: Buffer) => {
    if (_mqttSender && !_mqttSender.isDestroyed()) _mqttSender.send('mqtt-message', topic, payload.toString());
  });
  _mqttClient.on('error', (err: Error) => {
    console.error('[MQTT] error:', err.message);
    if (_mqttSender && !_mqttSender.isDestroyed()) _mqttSender.send('mqtt-connected', false);
  });
  _mqttClient.on('close', () => {
    if (_mqttSender && !_mqttSender.isDestroyed()) _mqttSender.send('mqtt-connected', false);
  });
});

ipcMain.handle('mqtt-publish', async (_event, topic: string, message: string) => {
  _mqttClient?.publish(topic, message);
});

ipcMain.handle('mqtt-end', async () => {
  try { _mqttClient?.end(true); } catch {}
  _mqttClient = null;
  _mqttSender = null;
});

// macOS / Linux: the OS delivers the deep-link URL via this event.
app.on('open-url', (event, url) => {
  event.preventDefault();
  myCapacitorApp.getMainWindow()?.webContents.send('deep-link', url);
});

// Windows: a second Electron instance is spawned; the URL is in argv.
app.on('second-instance', (_event, argv) => {
  const url = argv.find((arg: string) => arg.startsWith('com.nexora.app://'));
  if (url) myCapacitorApp.getMainWindow()?.webContents.send('deep-link', url);
  // Bring the existing window to front.
  const win = myCapacitorApp.getMainWindow();
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});
