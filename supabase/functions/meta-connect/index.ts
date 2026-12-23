import { needsReconnect, MetaReadError, fetchAdAccounts } from "../_shared/meta.ts";
import { decryptAccessToken } from "../_shared/crypto.ts";
import { handleOptions } from "../_shared/cors.ts";
import { jsonError, jsonOk } from "../_shared/response.ts";
import { requireBearerUser } from "../_shared/auth.ts";
import { getWorkspaceIdForAuthUser } from "../_shared/workspace.ts";

type Body = {
  accountId?: string;
  accountName?: string;
  currency?: string;
  timezoneName?: string;
};

Deno.serve(async (req) => {
  const opt = handleOptions(req);
  if (opt) return opt;

  if (req.method !== "POST") {
    return jsonError(405, "INTERNAL_ERROR", "Method not allowed.");
  }

  const auth = await requireBearerUser(req);
  if (!auth.ok) return auth.response;

  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return jsonError(400, "INTERNAL_ERROR", "Invalid JSON body.");
  }

  const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
  if (!accountId) {
    return jsonError(400, "META_NO_ACCOUNT", "accountId is required.");
  }

  try {
    const workspaceId = await getWorkspaceIdForAuthUser(auth.admin, auth.user);
    const existing = await auth.admin
      .from("meta_connections")
      .select("id, updated_at, access_token_encrypted, meta_app_id, token_expires_at")
      .eq("workspace_id", workspaceId)
      .maybeSingle();

    if (!existing.data?.id) {
      return jsonError(400, "META_NO_TOKEN", "Connect Meta Ads before selecting an account.");
    }

    if (needsReconnect(existing.data)) return jsonError(400, "META_TOKEN_INVALID", "Reconnect Meta Ads.");
    const token = await decryptAccessToken(existing.data.access_token_encrypted);
    const accounts = await fetchAdAccounts(token);
    const account = accounts.find(row => row.id === accountId);
    if (!account) return jsonError(403, "META_NO_ACCOUNT", "Choose an available Meta ad account.");
    const now = new Date().toISOString();
    const upd = await auth.admin
      .from("meta_connections")
      .update({
        account_id: accountId,
        account_name: account.name || null,
        currency: account.currency || null,
        timezone_name: account.timezone_name || null,
        status: "connected",
        connected_at: now,
        updated_at: now,
      })
      .eq("workspace_id", workspaceId)
      .eq("updated_at", existing.data.updated_at)
      .select(
        "account_id, account_name, currency, timezone_name, status, connected_at, updated_at",
      )
      .single();

    if (upd.error || !upd.data) {
      return jsonError(500, "INTERNAL_ERROR", "Could not save the selected ad account.");
    }

    const c = upd.data;
    return jsonOk({
      success: true,
      connection: {
        accountId: c.account_id,
        accountName: c.account_name,
        currency: c.currency,
        timezoneName: c.timezone_name,
        status: c.status,
        connectedAt: c.connected_at,
        updatedAt: c.updated_at,
      },
    });
  } catch (e) {
    if (e instanceof MetaReadError) return jsonError(e.reconnect ? 400 : 502, "META_API_ERROR", e.message);
    return jsonError(500, "INTERNAL_ERROR", "Could not connect the selected account.");
  }
});
