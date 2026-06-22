const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'electron', 'src', 'rt', 'electron-plugins.js');
if (!fs.existsSync(file)) {
  console.warn('[patch-electron-plugins] electron-plugins.js not found, skipping');
  process.exit(0);
}

let content = fs.readFileSync(file, 'utf8');

// Replace the entire module.exports block so that only 'NexoraLan' is exported.
// 'NexoraNexoraLan' (the name cap sync generates) is kept as a const for the
// require() call but must NOT appear as an export key — doing so would cause
// the Capacitor-Electron runtime to iterate it as a second plugin module and
// try to register duplicate IPC handlers, crashing with
// "Attempted to register a second handler for 'NexoraLan-*'".
if (!content.includes("module.exports = {\n  NexoraLan: NexoraNexoraLan,\n}")) {
  content = content.replace(
    /module\.exports\s*=\s*\{[\s\S]*?\};?/,
    `module.exports = {\n  NexoraLan: NexoraNexoraLan,\n};`
  );
  fs.writeFileSync(file, content);
  console.log('[patch-electron-plugins] Replaced module.exports — single NexoraLan key only');
} else {
  console.log('[patch-electron-plugins] Already patched, skipping');
}
