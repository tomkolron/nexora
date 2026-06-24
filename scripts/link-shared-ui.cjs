#!/usr/bin/env node
/*
 * Points shared/ui/node_modules at the CALLING consumer's node_modules.
 *
 * @nexora/ui is consumed as TypeScript source (via Next `transpilePackages` +
 * a webpack alias to ../shared/ui/src). Its source files import bare packages
 * (react, @chakra-ui/react, swr, …). For `tsc` to resolve those while
 * type-checking shared/ui source, shared/ui needs a node_modules to walk into.
 *
 * We deliberately do NOT add `react`/`next` to the consumer tsconfig `paths`:
 * Next injects tsconfig paths into webpack, and forcing `react` to
 * ./node_modules/react makes the RSC layer resolve React's `react-server`
 * export (react.shared-subset.js — hooks deref null) into client pages, which
 * crashes with "Cannot read properties of null (reading 'useEffect')".
 *
 * Instead we symlink shared/ui/node_modules -> <consumer>/node_modules, exactly
 * like the frontend Dockerfile does. Run from a consumer dir (frontend/ or app/).
 */
const fs = require('fs');
const path = require('path');

const consumer = process.cwd();
const target = path.join(consumer, 'node_modules');
const link = path.resolve(consumer, '..', 'shared', 'ui', 'node_modules');

if (!fs.existsSync(target)) {
  console.warn(`[link-shared-ui] ${target} missing; run install first. Skipping.`);
  process.exit(0);
}

try {
  const st = fs.lstatSync(link);
  if (st.isSymbolicLink() || st.isFile()) fs.unlinkSync(link);
  else fs.rmSync(link, { recursive: true, force: true });
} catch {
  /* nothing to remove */
}

fs.symlinkSync(target, link, 'junction');
console.log(`[link-shared-ui] ${link} -> ${target}`);
