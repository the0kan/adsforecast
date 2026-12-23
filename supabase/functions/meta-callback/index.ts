import { handleOptions } from "../_shared/cors.ts";
import { encryptAccessToken } from "../_shared/crypto.ts";
import {
  exchangeCodeForToken,
  fetchAdAccounts,
  loadMetaConfig,
} from "../_shared/meta.ts";
import { getSupabaseAdmin } from "../_shared/supabase.ts";
import { verifyMetaOAuthState } from "../_shared/auth.ts";
import { assertWorkspaceAccess } from "../_shared/workspace.ts";

function frontendBase(): string {
  return (Deno.env.get("FRONTEND_URL") || "https://adsforecast.com").replace(/\/$/, "");
}

function redirect(meta: string): Response {
  const url = `${frontendBase()}/integrations.html?meta=${encodeURIComponent(meta)}`;
  return Response.redirect(url, 302);
}

Deno.serve(async (req) => {
  const opt = handleOptions(req);
  if (opt) return opt;

  if (req.method !== "GET") {
    return redirect("oauth_error");
  }

  const u = new URL(req.url);
  if (u.searchParams.get("error")) {
    return redirect("denied");
  }

  const code = u.searchParams.get("code") || "";
  const stateRaw = u.searchParams.get("state") || "";
  if (!code || !stateRaw) {
    return redirect("oauth_error");
  }

  let admin: ReturnType<typeof getSupabaseAdmin>;
  try {
    admin = getSupabaseAdmin();
    loadMetaConfig();
  } catch {
    return redirect("oauth_error");
  }

  const state = await verifyMetaOAuthState(stateRaw).catch(() => null);
  if (!state) {
    return redirect("oauth_error");
  }

  const { data: authRow } = await admin.auth.admin.getUserById(state.uid);
  if (!authRow?.user) {
    return redirect("oauth_error");
  }

  const allowed = await assertWorkspaceAccess(admin, authRow.user, state.ws);
  if (!allowed) {
    return redirect("oauth_error");
  }

  let token: Awaited<ReturnType<typeof exchangeCodeForToken>>;
  try {
    token = await exchangeCodeForToken(code);
  } catch {
    return redirect("oauth_error");
  }

  let encrypted: string;
  try {
    encrypted = await encryptAccessToken(token.access_token);
  } catch {
    return redirect("oauth_error");
  }

  const expiresAt = token.expires_in
    ? new Date(Date.now() + token.expires_in * 1000).toISOString()
    : null;

  // Verify access before replacing a working connection. Persist one atomic snapshot.
  let accounts;
  try {
    accounts = await fetchAdAccounts(token.access_token);
  } catch {
    return redirect("accounts-error");
  }
  if (!accounts.length) return redirect("no-accounts");
  const selected = accounts.length === 1 ? accounts[0] : null;
  const now = new Date().toISOString();
  const store = await admin.from("meta_connections").upsert({
    workspace_id: state.ws,
    meta_app_id: loadMetaConfig().appId,
    access_token_encrypted: encrypted,
    token_type: token.token_type || "bearer",
    token_expires_at: expiresAt,
    account_id: selected?.id ?? null,
    account_name: selected?.name ?? null,
    currency: selected?.currency ?? null,
    timezone_name: selected?.timezone_name ?? null,
    status: selected ? "connected" : "pending",
    updated_at: now,
    connected_at: now,
  }, { onConflict: "workspace_id" });
  if (store.error) return redirect("oauth_error");
  return redirect(selected ? "connected" : "select-account");
});
