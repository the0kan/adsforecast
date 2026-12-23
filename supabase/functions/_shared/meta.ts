export type MetaTokenResponse = {
  access_token: string;
  token_type?: string;
  expires_in?: number;
};

export function loadMetaConfig(): {
  appId: string;
  appSecret: string;
  redirectUri: string;
  apiVersion: string;
  scopes: string;
  configId: string;
} {
  const appId = (Deno.env.get("META_APP_ID") || "").trim();
  const appSecret = (Deno.env.get("META_APP_SECRET") || "").trim();
  const redirectUri = (Deno.env.get("META_REDIRECT_URI") || "").trim();
  const apiVersion = (Deno.env.get("META_API_VERSION") || "v27.0").trim();
  const scopes = (Deno.env.get("META_SCOPES") || "ads_read").trim();
  const configId = (Deno.env.get("META_LOGIN_CONFIG_ID") || "").trim();
  if (!appId || !appSecret || !redirectUri || (configId && !/^\d+$/.test(configId)) ||
      !/^v\d+\.\d+$/.test(apiVersion)) throw new Error("CONFIG_MISSING");
  return { appId, appSecret, redirectUri, apiVersion, scopes, configId };
}

export function buildMetaOAuthUrl(state: string): string {
  const cfg = loadMetaConfig();
  const v = cfg.apiVersion.replace(/^v?/, "v");
  const url = new URL(`https://www.facebook.com/${v}/dialog/oauth`);
  url.searchParams.set("client_id", cfg.appId);
  url.searchParams.set("redirect_uri", cfg.redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("response_type", "code");
  if (cfg.configId) url.searchParams.set("config_id", cfg.configId);
  else url.searchParams.set("scope", cfg.scopes);
  return url.toString();
}

export async function exchangeCodeForToken(code: string): Promise<MetaTokenResponse> {
  const cfg = loadMetaConfig();
  const url = new URL(`https://graph.facebook.com/${cfg.apiVersion}/oauth/access_token`);
  url.searchParams.set("client_id", cfg.appId);
  url.searchParams.set("client_secret", cfg.appSecret);
  url.searchParams.set("redirect_uri", cfg.redirectUri);
  url.searchParams.set("code", code);
  const res = await fetch(url.toString(), { headers: { Accept: "application/json" } });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof data.access_token !== "string") {
    const err = new Error("meta_token_exchange_failed");
    (err as Error & { meta?: unknown }).meta = data;
    throw err;
  }
  return data as unknown as MetaTokenResponse;
}

export type MetaAdAccount = {
  id: string;
  name: string;
  currency: string;
  timezone_name: string;
};

type Connection = { meta_app_id?: string | null; token_expires_at?: string | null };

export function needsReconnect(connection: Connection): boolean {
  const appId = Deno.env.get("META_APP_ID")?.trim();
  return !appId || connection.meta_app_id !== appId ||
    (!!connection.token_expires_at && !(Date.parse(connection.token_expires_at) > Date.now()));
}

export function reportingWindow(since: string, until: string) {
  function parse(value: string) {
    const date = new Date(value + "T00:00:00Z");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== value) throw new Error("RANGE_INVALID");
    return date.getTime();
  }
  const end = parse(until);
  const days = (end - parse(since)) / 86400000 + 1;
  if (days < 1 || days > 180 || end > Date.now()) throw new Error("RANGE_INVALID");
  return { since, until, days };
}

export class MetaReadError extends Error {
  constructor(public reconnect: boolean) {
    super(reconnect ? "Meta authorization expired or was revoked. Reconnect Meta Ads." :
      "Could not load a complete report from Meta. Please retry.");
  }
}

// Rebuild requests from the original endpoint and cursor. Never follow token-bearing URLs.
async function readPages<T>(url: URL, accessToken: string): Promise<T[]> {
  const rows: T[] = [];
  const signal = AbortSignal.timeout(12000);
  for (let page = 0; page < 10; page++) {
    const res = await fetch(url, {
      headers: { Accept: "application/json", Authorization: "Bearer " + accessToken },
      signal, redirect: "error",
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(data?.data)) throw new MetaReadError(data?.error?.code === 190);
    rows.push(...data.data);
    if (!data.paging?.next) return rows;
    const after = data.paging?.cursors?.after;
    if (typeof after !== "string" || !after || after === url.searchParams.get("after")) break;
    url.searchParams.set("after", after);
  }
  throw new MetaReadError(false);
}

export async function fetchAdAccounts(accessToken: string): Promise<MetaAdAccount[]> {
  const cfg = loadMetaConfig();
  const url = new URL(`https://graph.facebook.com/${cfg.apiVersion}/me/adaccounts`);
  url.searchParams.set("fields", "id,name,account_id,currency,timezone_name");
  url.searchParams.set("limit", "100");
  return await readPages<MetaAdAccount>(url, accessToken);
}

const PURCHASE_ACTION_TYPES = new Set([
  "purchase",
  "offsite_conversion.fb_pixel_purchase",
  "omni_purchase",
  "onsite_conversion.purchase",
]);

function pickPurchaseMetric(actions: Array<{ action_type?: string; value?: string }> | undefined) {
  if (!Array.isArray(actions)) return 0;
  // Meta exposes the same conversion through several aliases (purchase,
  // omni_purchase and pixel purchase). Summing aliases multiplies revenue and
  // purchase counts. The largest equivalent value is the safest canonical row.
  return actions.reduce((best, item) => {
    if (!item.action_type || !PURCHASE_ACTION_TYPES.has(item.action_type)) return best;
    return Math.max(best, Number(item.value || 0) || 0);
  }, 0);
}

export type CampaignInsightRow = {
  estimatedProfit?: number;
  breakEvenRoas?: number;
  campaignId: string;
  campaignName: string;
  spend: number;
  purchases: number;
  purchaseValue: number;
  roas: number;
  cpc: number;
  ctr: number;
  impressions: number;
  clicks: number;
  dateStart: string | null;
  dateStop: string | null;
  currency: string;
};

export async function fetchCampaignInsights(
  accessToken: string,
  accountId: string,
  currency: string,
  range?: { since: string; until: string },
): Promise<CampaignInsightRow[]> {
  const cfg = loadMetaConfig();
  const clean = accountId.startsWith("act_") ? accountId : `act_${accountId}`;
  const url = new URL(`https://graph.facebook.com/${cfg.apiVersion}/${clean}/insights`);
  if (range) url.searchParams.set("time_range", JSON.stringify({ since: range.since, until: range.until }));
  else url.searchParams.set("date_preset", "last_30d");
  url.searchParams.set("level", "campaign");
  url.searchParams.set("limit", "500");
  url.searchParams.set(
    "fields",
    "campaign_id,campaign_name,spend,actions,action_values,cpc,ctr,clicks,impressions,date_start,date_stop",
  );
  const rows = await readPages<Record<string, unknown>>(url, accessToken);
  return rows.map((r) => {
    const actions = r.actions as Array<{ action_type?: string; value?: string }> | undefined;
    const actionValues = r.action_values as
      | Array<{ action_type?: string; value?: string }>
      | undefined;
    const purchases = pickPurchaseMetric(actions);
    const purchaseValue = pickPurchaseMetric(actionValues);
    const spend = Number(r.spend || 0) || 0;
    const roas = spend > 0 ? purchaseValue / spend : 0;
    return {
      campaignId: String(r.campaign_id || ""),
      campaignName: String(r.campaign_name || "Campaign"),
      spend,
      purchases,
      purchaseValue,
      roas,
      cpc: Number(r.cpc || 0) || 0,
      ctr: Number(r.ctr || 0) || 0,
      impressions: Number(r.impressions || 0) || 0,
      clicks: Number(r.clicks || 0) || 0,
      dateStart: typeof r.date_start === "string" ? r.date_start : null,
      dateStop: typeof r.date_stop === "string" ? r.date_stop : null,
      currency,
    };
  });
}


export async function fetchDailyInsights(accessToken: string, accountId: string, range?: { since: string; until: string }) {
  const { apiVersion } = loadMetaConfig();
  const clean = accountId.startsWith("act_") ? accountId : "act_" + accountId;
  const url = new URL(`https://graph.facebook.com/${apiVersion}/${clean}/insights`);
  url.searchParams.set("level", "account");
  url.searchParams.set("time_increment", "1");
  url.searchParams.set("fields", "date_start,spend,action_values");
  url.searchParams.set("limit", "200");
  if (range) url.searchParams.set("time_range", JSON.stringify({ since: range.since, until: range.until }));
  else url.searchParams.set("date_preset", "last_30d");
  const rows = await readPages<{ date_start: string; spend: string; action_values?: Array<{action_type?: string; value?: string}> }>(url, accessToken);
  return rows.map(row => ({
    date: row.date_start, spend: Number(row.spend) || 0, revenue: pickPurchaseMetric(row.action_values),
  })).sort((a, b) => a.date.localeCompare(b.date));
}
