# AdsForecast Publish Checklist

Use this checklist before each production release.

## 1) Frontend release on Vercel

- Verify the production project and capture its current deployment for rollback.
- Run `npm run verify`. Provide the browser-safe `SUPABASE_PUBLISHABLE_KEY` through the local release environment.
- Run `npm run build`. Deploy only `dist/release` to the existing AdsForecast project. The build directory is regenerated each time. Keep Vercel link metadata outside it.
- Test the preview before promoting it. Check the live domain, policy pages, login, workspace settings and dashboard.
- Follow [Meta reconnection](meta-reconnect.md) when changing Meta applications.

## 2) Supabase Edge Functions

Verify the linked project, compare migrations, inspect the dry run and apply only the intended changes. Deploy all affected functions, including consumers of shared modules. Run the linked checks described in the README.

## 3) Supabase Secrets

Use the Supabase Edge Function Secrets dashboard for provider credentials, state signing and token encryption. Follow the [Meta app switch guide](meta-reconnect.md). Do not put secret values in commands, source files or screenshots.

## 4) Backend health

Verify that `GET /functions/v1/backend-health` reports a connected database and that the browser preflight for `account-center` allows PATCH.

## 5) Auth and Workspace Tests

1. Open `signup.html`.
2. Create account.
3. If email confirmation is enabled, verify email then sign in.
4. On sign in, verify `workspace-bootstrap` returns 200.
5. Confirm redirect to `overview.html`.
6. Confirm `overview.html` does not show "Sign in required".

## 6) Integration Tests

1. Open `integrations.html`.
2. Start Meta OAuth.
3. Return from callback and select account if prompted.
4. Verify:
   - `meta-connection` returns 200
   - `meta-accounts` returns 200
   - `meta-campaigns` returns 200 or a controlled message

## 7) Browser Console and Network

Check production pages for:

- no uncaught JS errors
- no CORS failures
- no 401 loops after login
- no missing module imports

## 8) Visual QA

Verify responsive layouts at:

- 1200px
- 900px
- 600px
- 375px

Pages to verify:

- marketing (`index`)
- auth (`login`, `signup`)
- app (`overview`, `campaigns`, `insights`, `profitability`, `integrations`, `profile`, `settings`)
- legal (`privacy`, `terms`, `data-deletion`)
- admin (`control-center`)

## 9) Rollback Package

Keep a zip of previous working release with:

- all HTML
- all CSS
- all root JS
- release timestamp in filename

If issues appear after release, roll back frontend bundle first, then investigate backend/functions logs.
