# KRST Budget

## Project structure

- `models/` contains reusable budget logic, Supabase browser configuration, and the app version.
- `views/` contains the app stylesheets.
- `controllers/` contains authentication, app behavior, and version display wiring.
- `index.html` stays at the repository root as the static hosting entry point.
- `supabase/` contains the database schema and Edge Function.

The app currently displays **Version 1.0.0** on the sign-in screen and in the signed-in sidebar. Update `models/version.js` when preparing a new version.

## Supabase setup

1. Apply `supabase/schema.sql` in the SQL Editor for the project configured in `models/supabase-config.js`.
2. Deploy the account removal Edge Function from the repository root, replacing the placeholder with the project reference:

   ```sh
   supabase functions deploy delete-account --project-ref YOUR_PROJECT_REF
   ```

   Supabase injects the project URL, anon key, and service role key into deployed Edge Functions. Never put the service role key in browser config.
3. Add the local development URL and deployed app URL to Authentication -> URL Configuration -> Redirect URLs. Password recovery links return to the same app URL.

Account deletion removes the user’s personal workspace. In shared workspaces it keeps shared records, removes transaction attribution, deletes private wallets owned by that account and their transactions, and transfers shared wallet ownership to a remaining admin. If the departing user was the only admin, another member is promoted.

Currency is configured per workspace and changes display formatting only. Existing amounts are not converted. Time zone is configured per user and controls the app’s current date and recurring reminder due dates.

## Budget helper

The Budget helper is available from a floating button after sign-in. It runs in the browser and uses simple matching rules to answer common questions about workspace balances, spending, and budgets. It is not a generative AI chatbot and does not call an external AI service. No AI API key or Edge Function deployment is required.

## Statistics, CSV import, and reminders

- **Statistics** shows six months of spending bars and an income-versus-spending trend, plus selected-month budget-versus-actual comparisons and a spending-by-category list. Transfers are excluded from spending totals.
- **Import CSV** is available from Transactions for workspace editors. Use columns `Date`, `Type`, `Amount`, `Wallet`, and optionally `Category`, `Note`. Dates must use `YYYY-MM-DD`; wallet and category names must match active workspace entries. KRST CSV exports include `Transfer ID` and `Direction` columns so both legs of a transfer can be imported together. The review screen reports invalid rows and skips exact duplicates by default.
- **Recurring reminders** show an in-app alert when an active reminder is due, overdue, or within seven days of its due date while the app is open. A monthly budget check-in gives a supportive or practical spending update. No email or push provider is used.
- **Offline transaction queue** stores new expenses, income, and complete transfer pairs in browser IndexedDB when offline. It retries on reconnect and when the app opens; queued rows show waiting, synced, or needs-attention status. Editing and deleting still require a connection. Up to 15 recently synced entries remain on the device as status history.

## Automated checks

Run the built-in Node.js test suite from the project root:

```sh
node --test
```

These checks cover CSV parsing/import validation, paired transfers, duplicate handling, monthly summaries, and source wiring for sign-in, transaction operations, workspace policies, and exports. They do not replace a live Supabase end-to-end test.
