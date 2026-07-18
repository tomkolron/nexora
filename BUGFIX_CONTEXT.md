# Bug Fix Context: "Application error" blank white screen

## The Problem
All environments show "Application error: a client-side exception has occurred" — blank white screen instead of the app.
Affects: web (local + prod), Tauri desktop, Tauri mobile.

## Root Cause Identified (confirmed via Playwright)

**Two separate bugs:**

### Bug 1 — React "Invalid hook call" / null dispatcher (web + Tauri production)
```
TypeError: Cannot read properties of null (reading 'useEffect')
    at CapacitorInit (./src/app/CapacitorInit.tsx:20:53)
```
The last commit (86436e0) restructured the layout using `next/dynamic(() => ..., { ssr: false })` wrapping `ProvidersInner`. In **Next.js 14.2.35 App Router**, this pattern corrupts the React dispatcher for the **entire dynamically-loaded subtree** — even child components like `CapacitorInit` inside `ChakraProvider`. Moving hooks to a child component does NOT fix it.

The dispatcher is null because Next.js uses **layer-specific React aliases** (`createRSCAliases` in `webpack-config.js`). The dynamically imported chunk gets the **wrong React instance** (Next.js's compiled RSC React vs. the browser React), causing the null dispatcher. This is a known Next.js 14.x bug with `dynamic(ssr:false)` in App Router.

### Bug 2 — Tauri dev CSP blocks eval
`tauri.conf.json` has `script-src 'self'` with no `'unsafe-eval'`. Next.js dev mode uses `eval-source-map` in webpack. The Tauri webview CSP blocks this → entire JS fails → "Application error".

## What Was Changed in the Broken Commit (86436e0)
- `frontend/src/app/layout.tsx` → converted to Server Component (removed `'use client'`)
- Created `frontend/src/app/Providers.tsx` → `dynamic(() => import('./ProvidersInner'), { ssr: false })`
- Created `frontend/src/app/ProvidersInner.tsx` → ChakraProvider + Capacitor deep-link handler
- Same pattern applied to `app/src/app/` (Tauri)
- Added `'use client'` to `shared/ui/src/components/BulkToolbar.tsx`, `Section.tsx`, `contexts/ThemeContext.tsx`

## What We've Already Done (partially, DO NOT REVERT)
1. ✅ `frontend/src/app/CapacitorInit.tsx` — CREATED (extracted Capacitor useRouter/useEffect here)
2. ✅ `frontend/src/app/ProvidersInner.tsx` — simplified (no more hooks, just ChakraProvider + `<CapacitorInit />`)
3. ✅ `shared/ui/src/components/Footer.tsx` — added `'use client'`
4. ✅ `shared/ui/src/components/AddButton.tsx` — added `'use client'`
5. ✅ `shared/ui/src/components/PasswordPolicy.tsx` — added `'use client'`
6. ✅ `app/src-tauri/tauri.conf.json` — added `'unsafe-eval'` to `script-src` (fixes Tauri dev CSP)
7. ⚠️ `frontend/src/app/Providers.tsx` — CHANGED to direct import (no dynamic) → still broken, 500 on server
8. ⚠️ `app/src/app/Providers.tsx` — CHANGED to useState/useEffect mounted guard pattern

## Current Broken State
After all changes so far, the app STILL crashes with the same error, now hitting **server-side too** (500). The error now appears in both server and browser:

```
Warning: Invalid hook call.
TypeError: Cannot read properties of null (reading 'useEffect')
    at CapacitorInit (./src/app/CapacitorInit.tsx:20:53)
GET / 500 in 4920ms
```

**This means there are truly TWO React instances in the bundle** (not just a `next/dynamic` rendering issue). Even without `dynamic`, `CapacitorInit` gets a different React than the renderer.

## The Real Root Cause (React Duplicate Instance)

Next.js uses **webpack layers** with **layer-specific React aliases** (`createRSCAliases` in `next/dist/build/webpack-config.js`). The layers are:
- `reactServerComponents` — uses `next/dist/compiled/react` (RSC version)
- `serverSideRendering` — uses `next/dist/compiled/react`  
- `appPagesBrowser` — uses the user's `react` package

The webpack config in `frontend/next.config.js` does:
```js
config.resolve.alias = {
  ...config.resolve.alias,  // spreads Next.js aliases
  '@emotion/react': require.resolve('@emotion/react'),
  '@nexora/ui': path.resolve(__dirname, '../shared/ui/src'),
};
config.resolve.modules = [
  path.resolve(__dirname, 'node_modules'),
  ...(config.resolve.modules || ['node_modules']),
];
```

The `@nexora/ui` alias points `shared/ui/src/` into the bundle. Files in `shared/ui/src/` import `react`. The question is which React layer they get. Because `shared/ui` is resolved via an alias (not a normal package), it may get compiled into the wrong webpack layer, receiving the compiled SSR React (`next/dist/compiled/react`) while the component rendering context uses the browser React.

## What Needs to Be Done Next

### Option A (Recommended): Fix the webpack config to deduplicate React
Add explicit React aliases in `next.config.js` to ensure ONLY ONE React is used:

```js
// In frontend/next.config.js webpack function:
config.resolve.alias = {
  ...config.resolve.alias,
  // Force all React imports to the same instance
  'react': require.resolve('react'),
  'react-dom': require.resolve('react-dom'),
  'react/jsx-runtime': require.resolve('react/jsx-runtime'),
  'react/jsx-dev-runtime': require.resolve('react/jsx-dev-runtime'),
  '@emotion/react': require.resolve('@emotion/react'),
  '@nexora/ui': path.resolve(__dirname, '../shared/ui/src'),
};
```

The critical part is adding `react`, `react-dom`, `react/jsx-runtime`, `react/jsx-dev-runtime` AFTER spreading Next.js's aliases, so they take precedence.

### Option B: Move Capacitor init out of the layout entirely
Instead of `CapacitorInit` in `ProvidersInner`, add it as a component within a specific page (like a ClientLayout that wraps all authenticated pages). This avoids putting any hook-using code in the layout tree.

### Option C: Restore Providers.tsx with dynamic but fix the React duplication
Once the webpack React alias is fixed, the `dynamic(ssr:false)` approach might work again — but only after fixing the duplicate React problem first.

## Files Currently Modified (git status)
```
M frontend/src/app/error.tsx           ← user's pre-existing change (fine)
M frontend/src/app/Providers.tsx       ← now uses direct import (no dynamic)
M frontend/src/app/ProvidersInner.tsx  ← simplified, uses CapacitorInit
M app/src/app/Providers.tsx            ← uses mounted guard pattern
M app/src-tauri/tauri.conf.json       ← added 'unsafe-eval'
M shared/ui/src/components/Footer.tsx          ← added 'use client'
M shared/ui/src/components/AddButton.tsx       ← added 'use client'
M shared/ui/src/components/PasswordPolicy.tsx  ← added 'use client'
?? frontend/src/components/ErrorPage.tsx       ← user's pre-existing file (fine)
?? frontend/src/app/CapacitorInit.tsx          ← NEW: extracted Capacitor init
?? scripts/build_tauri_prod_apk               ← user's pre-existing file
```

## Key Files to Read
- `frontend/next.config.js` — webpack config with the alias issue
- `frontend/src/app/Providers.tsx` — currently direct import
- `frontend/src/app/ProvidersInner.tsx` — simplified version
- `frontend/src/app/CapacitorInit.tsx` — new file with Capacitor hooks
- `app/src/app/Providers.tsx` — mounted guard pattern
- `app/src-tauri/tauri.conf.json` — CSP with unsafe-eval added

## How to Test
```bash
cd /Users/tom/dev/nexora/frontend
npm run dev  # starts at localhost:3001

# In separate terminal, run playwright test:
node /tmp/pw-test/test.js  # playwright is installed at /tmp/pw-test/
# Should show no PAGEERROR entries if fixed
```

## Next.js Version
14.2.35 — this specific version has known issues with `dynamic(ssr:false)` and App Router.

## The Original Prerender Crash (why dynamic was added)
The original code crashed with "Cannot read properties of null (reading 'useState')" during `next build` static export. This was caused by shared/ui components (`BulkToolbar`, `Section`, `ThemeContext`, `Footer`, `AddButton`, `PasswordPolicy`) using Chakra hooks WITHOUT `'use client'` directive. Now that `'use client'` is added to all of them, `dynamic(ssr:false)` is no longer needed for that reason. The only remaining concern is `ChakraProvider`'s `EnvironmentProvider` accessing `document.body` during SSG in the Tauri static export — but this can be handled differently.
