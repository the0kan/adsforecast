# Switching the Meta application

1. In Meta for Developers choose **Measure ad performance data with Marketing API**. Add the website domain and verify the privacy, terms and data deletion instruction URLs.
2. In Facebook Login for Business enable web OAuth and strict HTTPS redirects. Register exactly `https://<project-ref>.supabase.co/functions/v1/meta-callback`. Run the URI validator.
3. Create a General configuration using user access tokens and only `ads_read`. Record the configuration ID alongside the app ID in the target project's Edge Function secrets. Do not copy any credentials into Git or a support ticket.
4. Review the migration plan. Apply the nullable app binding column before deploying the functions. Existing rows without a matching app ID require a fresh connection. Do not change workspace encryption keys when switching Meta apps.
5. Update `META_APP_ID`, `META_APP_SECRET`, `META_LOGIN_CONFIG_ID`, `META_API_VERSION`, `META_REDIRECT_URI`, `META_SCOPES` and `FRONTEND_URL` together in Supabase. Use a supported API version and the same redirect value as in Meta. The login configuration supplies permissions when present.
6. In a workspace you manage, open Integrations, connect again and select an authorized account. Verify a fresh sync and compare a date window to Ads Manager. Declining consent or having no accounts leaves the previous database record intact. A successful authorization replaces the old token.
7. Test external access separately. App roles can test standard access. Complete Meta's applicable business verification, advanced access and review requirements before making the integration available to other organizations.

The campaign endpoint accepts `daily=1` to include account-level daily spend and purchase value. Missing daily data leaves the chart empty. An incomplete paginated campaign response cannot be reported as a successful sync.

Profitability uses the workspace's saved cost percentages. Owners and admins can save changes. Existing local-only values are not automatically copied across workspaces. Demo costs remain local to the browser. Forecasting and recommendations never change budgets.

Each new analysis records the Meta app ID and the selected ad account from the server-side workspace connection. The AI Analyst page shows only runs belonging to this workspace, app and account. The selected dates must match the displayed brief. History can include other dates for the same account. Runs saved before account attribution are retained without assigning them to a new account.

Deploy the account attribution migration before ai-analyze and ai-insights. The default Meta report covers 30 UTC calendar dates including today. Daily charts label only the dates returned by Meta.

Model providers receive numbered campaign aliases, dates and metrics. The server restores campaign names in the recommendations using the verified rows. Check the analysis payload's providerIssues field to distinguish provider unavailability from a completed model response. Only short categories and HTTP status codes are stored. No upstream error message or credential is needed.
