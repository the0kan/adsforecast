import { handleOptions } from "../_shared/cors.ts";
import { jsonError, jsonOk } from "../_shared/response.ts";
import { requireBearerUser } from "../_shared/auth.ts";
import { getWorkspaceIdForAuthUser } from "../_shared/workspace.ts";
import { decryptAccessToken } from "../_shared/crypto.ts";
import { needsReconnect, MetaReadError, fetchAdAccounts } from "../_shared/meta.ts";

Deno.serve(async (req) => {
  const opt = handleOptions(req);
  if (opt) return opt;

  if (req.method !== "GET") {
    return jsonError(405, "INTERNAL_ERROR", "Method not allowed.");
  }

  const auth = await requireBearerUser(req);
  if (!auth.ok) return auth.response;

  try {
    const workspaceId = await getWorkspaceIdForAuthUser(auth.admin, auth.user);
    const row = await auth.admin
      .from("meta_connections")
      .select("updated_at, meta_app_id, token_expires_at, access_token_encrypted")
      .eq("workspace_id", workspaceId)
      .maybeSingle();

    if (!row.data?.access_token_encrypted) {
      return jsonError(400, "META_NO_TOKEN", "Connect Meta Ads first to load ad accounts.");
    }

    if (needsReconnect(row.data)) return jsonError(400, "META_TOKEN_INVALID", "Reconnect Meta Ads.");
    let accessToken: string;
    try {
      accessToken = await decryptAccessToken(row.data.access_token_encrypted);
    } catch {
      return jsonError(400, "META_TOKEN_INVALID", "Stored Meta token could not be decrypted. Reconnect Meta.");
    }

    let accounts: Awaited<ReturnType<typeof fetchAdAccounts>>;
    try {
      accounts = await fetchAdAccounts(accessToken);
    } catch (e) {
      const msg = e instanceof MetaReadError ? e.message : "Could not load Meta data. Please retry.";
      if (e instanceof MetaReadError && e.reconnect) {
        await auth.admin.from("meta_connections").update({ token_expires_at: new Date().toISOString() })
          .eq("workspace_id", workspaceId).eq("updated_at", row.data.updated_at);
        return jsonError(400, "META_TOKEN_INVALID", msg);
      }
      return jsonError(502, "META_API_ERROR", msg);
    }

    return jsonOk({
      success: true,
      accounts: accounts.map((a) => ({
        id: a.id,
        name: a.name,
        currency: a.currency || "",
        timezone_name: a.timezone_name || "",
      })),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg === "CONFIG_MISSING") {
      return jsonError(500, "CONFIG_MISSING", "TOKEN_ENCRYPTION_SECRET or Supabase configuration is missing.");
    }
    return jsonError(500, "INTERNAL_ERROR", "Could not load Meta ad accounts.");
  }
});
