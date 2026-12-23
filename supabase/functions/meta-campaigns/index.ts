import { handleOptions } from "../_shared/cors.ts";
import { jsonError, jsonOk } from "../_shared/response.ts";
import { requireBearerUser } from "../_shared/auth.ts";
import { getWorkspaceIdForAuthUser } from "../_shared/workspace.ts";
import { decryptAccessToken } from "../_shared/crypto.ts";
import { needsReconnect, MetaReadError, reportingWindow, fetchCampaignInsights, fetchDailyInsights } from "../_shared/meta.ts";

function reportingRange(req: Request): { since: string; until: string; days: number } {
  const url = new URL(req.url);
  const since = (url.searchParams.get("since") || "").trim();
  const until = (url.searchParams.get("until") || "").trim();
  if (!since && !until) {
    const end = new Date();
    const start = new Date(end.getTime() - 29 * 86400000);
    return reportingWindow(start.toISOString().slice(0, 10), end.toISOString().slice(0, 10));
  }
  return reportingWindow(since, until);
}

Deno.serve(async (req) => {
  const opt = handleOptions(req);
  if (opt) return opt;

  if (req.method !== "GET") {
    return jsonError(405, "INTERNAL_ERROR", "Method not allowed.");
  }

  const auth = await requireBearerUser(req);
  if (!auth.ok) return auth.response;

  try {
    const range = reportingRange(req);
    const workspaceId = await getWorkspaceIdForAuthUser(auth.admin, auth.user);
    const row = await auth.admin
      .from("meta_connections")
      .select("updated_at, meta_app_id, token_expires_at, access_token_encrypted, account_id, currency")
      .eq("workspace_id", workspaceId)
      .maybeSingle();

    if (!row.data?.access_token_encrypted) {
      return jsonError(400, "META_NO_TOKEN", "Connect Meta Ads before loading campaigns.");
    }

    const accountId = row.data.account_id;
    if (!accountId) {
      return jsonError(400, "META_NO_ACCOUNT", "Select a Meta ad account before loading campaigns.");
    }

    if (needsReconnect(row.data)) return jsonError(400, "META_TOKEN_INVALID", "Reconnect Meta Ads.");
    let accessToken: string;
    try {
      accessToken = await decryptAccessToken(row.data.access_token_encrypted);
    } catch {
      return jsonError(400, "META_TOKEN_INVALID", "Stored Meta token is invalid. Reconnect Meta.");
    }

    const currency = row.data.currency || "USD";

    let campaigns: Awaited<ReturnType<typeof fetchCampaignInsights>>;
    try {
      campaigns = await fetchCampaignInsights(accessToken, accountId, currency, range);
    } catch (e) {
      const msg = e instanceof MetaReadError ? e.message : "Could not load Meta data. Please retry.";
      if (e instanceof MetaReadError && e.reconnect) {
        await auth.admin.from("meta_connections").update({ token_expires_at: new Date().toISOString() })
          .eq("workspace_id", workspaceId).eq("updated_at", row.data.updated_at);
        return jsonError(400, "META_TOKEN_INVALID", msg);
      }
      await auth.admin.from("meta_sync_logs").insert({
        workspace_id: workspaceId,
        status: "error",
        message: msg.slice(0, 2000),
      });
      return jsonError(502, "META_API_ERROR", msg);
    }

    await auth.admin.from("meta_sync_logs").insert({
      workspace_id: workspaceId,
      status: "success",
      message: `campaigns:${campaigns.length};range:${range.since}:${range.until}`,
    });

    const daily = new URL(req.url).searchParams.get("daily") === "1"
      ? await fetchDailyInsights(accessToken, accountId, range).catch(() => null)
      : undefined;
    const filtered = campaigns.filter((c) => c.campaignId);
    return jsonOk({
      success: true,
      campaigns: filtered,
      daily,
      range,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg === "RANGE_INVALID") {
      return jsonError(422, "RANGE_INVALID", "Reporting range must use valid dates and contain between 1 and 180 days.");
    }
    if (msg === "CONFIG_MISSING") {
      return jsonError(500, "CONFIG_MISSING", "TOKEN_ENCRYPTION_SECRET or Supabase configuration is missing.");
    }
    return jsonError(500, "INTERNAL_ERROR", "Could not load campaign insights.");
  }
});
