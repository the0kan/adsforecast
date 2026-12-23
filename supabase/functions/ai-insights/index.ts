import { needsReconnect, reportingWindow } from "../_shared/meta.ts";
import { handleOptions } from "../_shared/cors.ts";
import { jsonError, jsonOk } from "../_shared/response.ts";
import { requireBearerUser } from "../_shared/auth.ts";
import { ensureWorkspaceBootstrap } from "../_shared/workspace.ts";

Deno.serve(async (req) => {
  const opt = handleOptions(req);
  if (opt) return opt;
  if (req.method !== "GET") {
    return jsonError(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
  }
  const auth = await requireBearerUser(req);
  if (!auth.ok) return auth.response;
  try {
    const bundle = await ensureWorkspaceBootstrap(auth.admin, auth.user);
    const workspaceId = bundle.workspace.id;
    const connection = await auth.admin.from("meta_connections")
      .select("meta_app_id, account_id, token_expires_at")
      .eq("workspace_id", workspaceId).maybeSingle();
    if (connection.error) return jsonError(500, "INSIGHTS_LOAD_FAILED", "Could not verify the connected account.");
    const account = connection.data;
    if (!account?.account_id || needsReconnect(account)) {
      return jsonOk({ success: true, run: null, recommendations: [], history: [] });
    }
    const fields = "id,status,provider,model,period_start,period_end,campaign_count,executive_summary,analysis_payload,error_code,created_at,completed_at";
    const scopedRuns = () => auth.admin.from("ai_analysis_runs")
      .select(fields)
      .eq("workspace_id", workspaceId)
      .eq("meta_app_id", account.meta_app_id)
      .eq("meta_account_id", account.account_id);
    const params = new URL(req.url).searchParams;
    let latest = scopedRuns().eq("status", "completed");
    if (params.has("since") || params.has("until")) {
      const range = reportingWindow(params.get("since") || "", params.get("until") || "");
      latest = latest.eq("period_start", range.since).eq("period_end", range.until);
    }
    const [run, history] = await Promise.all([
      latest.order("created_at", { ascending: false }).limit(1).maybeSingle(),
      scopedRuns().order("created_at", { ascending: false }).limit(6),
    ]);
    if (run.error || history.error) {
      return jsonError(500, "INSIGHTS_LOAD_FAILED", "Could not load AI analysis history.");
    }
    if (!run.data) {
      return jsonOk({ success: true, run: null, recommendations: [], history: history.data || [] });
    }
    const recs = await auth.admin
      .from("ai_recommendations")
      .select("id,campaign_id,campaign_name,action,severity,confidence,title,rationale,evidence,created_at")
      .eq("workspace_id", workspaceId)
      .eq("run_id", run.data.id)
      .order("confidence", { ascending: false });
    if (recs.error) {
      return jsonError(500, "INSIGHTS_LOAD_FAILED", "Could not load AI recommendations.");
    }
    return jsonOk({
      success: true,
      run: run.data,
      recommendations: recs.data || [],
      history: history.data || [],
    });
  } catch (error) {
    if (error instanceof Error && error.message === "RANGE_INVALID") {
      return jsonError(422, "RANGE_INVALID", "Select a valid reporting period.");
    }
    return jsonError(500, "INTERNAL_ERROR", "Could not load AI recommendations.");
  }
});
