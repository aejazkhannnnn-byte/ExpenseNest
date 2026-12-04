# ExpenseNest project instructions

## Project overview

- ExpenseNest is a React single-page application built with Vite. It supports English and Gujarati, PWA installation, local-first financial data, optional Supabase cloud sync, family sharing, feedback, activity history, and a separate admin portal.
- The app uses JavaScript and JSX with ES modules. It does not have a TypeScript or component-library setup.
- The Supabase project is configured through `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. Never add credentials or service-role keys to source files.
- `src/main.jsx` owns top-level routing: `/admin` renders the admin portal, `/privacy-policy`, `/about`, and `/contact` render info pages, and all other paths render `AuthenticatedApp`.

## Before making changes

- Inspect the closest existing implementation and reuse its helpers, naming, and state patterns.
- Read `src/App.jsx` for the main user experience before changing transaction, account, budget, recurring, goal, report, or analytics behavior. Keep changes focused; this is a large monolithic component.
- Preserve existing route behavior, storage keys, and public component props unless the request explicitly requires a migration.
- Do not refactor unrelated code or replace working custom UI patterns with a new library.

## Commands

- Install dependencies with `npm install`.
- Start the local app with `npm run dev`.
- Run the test suite with `npm test`.
- Run a single Node test file with `node --test tests/languageSettings.test.js`.
- Create a production build with `npm run build`.
- Run the smallest relevant test and `npm run build` after a code change. No lint script is configured.

## React and JavaScript conventions

- Use functional React components and hooks. Keep state and event handlers near the component that owns them.
- Import JSX components with explicit file extensions where the surrounding code does.
- Preserve cleanup and mounted-state guards in asynchronous effects, subscriptions, intervals, and timers.
- Do not introduce unsupported state updates after unmount or after an auth/session has changed.
- Handle storage access defensively: browser storage and browser APIs can be unavailable or restricted.
- Use `async`/`await` for Supabase calls and return useful, user-facing errors. Fail optional activity or preference sync without blocking core financial behavior.

## Data and persistence

- Financial data is local-first. The browser storage keys are defined around the constants in `src/App.jsx`, `src/cloudSync.js`, and `src/sharedPreferences.js`.
- When adding persistent application data:
  - Add the storage key and read/write behavior consistently.
  - Add cloud-sync handling in `src/cloudSync.js` so the value is included in `getLocalExpenseData()` and `applyExpenseData()`.
  - Update backup/import/export behavior if the data is part of user financial records.
- Shared preferences use `src/sharedPreferences.js`, `expensenest:preferences-changed`, timestamped merged values, and cross-tab `storage` events. Add a preference through `DEFAULT_SHARED_PREFERENCES`, `SHARED_PREFERENCE_STORAGE_KEYS`, validation, and `STORAGE_KEYS` in `src/cloudSync.js`.
- Cloud data uses the Supabase `user_data` table and is owned by the authenticated user. Do not bypass `loadCloudData()` and `saveCloudData()` for ordinary app data sync.
- Resolve local versus cloud preference conflicts only through the existing timestamp merge logic.
- Family, feedback, activity, and admin features may use direct Supabase tables or RPC functions. Use existing wrappers in `src/FamilySharing.jsx`, `src/feedbackConversations.js`, `src/activityLog.js`, or `src/admin/` when available.

## Authentication and security

- `src/AuthenticatedApp.jsx` verifies the signed-in account with `is_account_allowed()` and must remain the gate before loading private finance data.
- Preserve account-suspension behavior. Do not weaken RLS policies or revoke protections to make a feature work.
- Supabase SQL changes belong in `supabase/*.sql` or `supabase/migrations/` and must retain RLS, ownership checks, suspended-account guards, and appropriate grants.
- Edge or RPC implementations must validate the current authenticated user and enforce authorization; never trust a user ID supplied only by the client.
- Do not log auth tokens, Supabase keys, personal financial records, or full user data.
- Treat CSV import, backup restore, family data, feedback, and admin actions as untrusted input. Validate types, required values, and lengths before state or database updates.

## Localization, formatting, themes, and accessibility

- Support both English and Gujarati. Add reusable Gujarati text to `src/gujaratiLocalization.js` and render user-facing text through `translateForCurrentLanguage()` where the surrounding screen already localizes strings.
- Use `src/dateFormatting.js` for dates and `src/currency.js` for currency and privacy-mask formatting. Do not add separate hard-coded currency formatting or locale logic.
- Preserve the `expenseNestSharedPreferences` behavior for language, currency, theme, density, date format, week start, privacy mode, and motion preference.
- Keep changes compatible with light/dark themes, compact/comfortable density, reduced motion, narrow 320px layouts, and the existing Noto Sans Gujarati font setup.
- Use semantic HTML and accessible names for icon-only controls. Preserve keyboard focus styles and visible loading, success, and error states.
- Use existing CSS variables and design tokens when available. Main visual styles live in `src/style.css`, `src/design-tokens.css`, and feature CSS files such as `src/admin/*.css` and `src/components/*.css`.

## Supabase and SQL

- Add a table, RPC, or policy only when the feature requires server-side shared or protected data.
- Reuse migration setup comments and SQL naming conventions in the existing files. Prefer idempotent `drop policy`/`create policy`, `create or replace function`, and explicit grants used by neighboring migrations.
- After SQL changes, update the relevant setup or reference SQL file and the code's missing-migration error handling when applicable.
- The app routes all Supabase access through `src/supabase.js`; do not create a second Supabase client.
- Supabase errors that identify missing migrations or tables should be converted to clear setup guidance when the existing pattern does so.

## Testing

- Tests use Node's built-in test runner (`node:test`) and are stored in `tests/`.
- Extend `tests/languageSettings.test.js` or add a focused test for behavior that can be isolated from React. Mock browser globals only when required, as that test currently mocks `window`, `localStorage`, and `CustomEvent`.
- Add or update tests for language normalization, preference validation/merge behavior, date/currency formatting, and data transformations.
- Test the relevant UI behavior manually for auth, cloud sync, family sharing, admin access, theme, language, and mobile layout when those areas change.

## PWA and deployment

- PWA configuration is in `vite.config.js`. Keep the existing manifest, icons, service-worker auto-update behavior, and public assets unless the change explicitly requires otherwise.
- `vercel.json` rewrites every path to `index.html`; preserve this for client-side routes.
- Keep assets under `public/` or referenced imports under `src/` and update the PWA include list when a new mandatory offline asset is added.
