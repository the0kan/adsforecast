import { buildMetaOAuthUrl, fetchCampaignInsights, fetchDailyInsights, fetchAdAccounts, needsReconnect, reportingWindow, MetaReadError } from "../supabase/functions/_shared/meta.ts";
import { applyWorkspaceCosts, ruleAnalysis } from "../supabase/functions/_shared/ai.ts";
import { corsHeaders } from "../supabase/functions/_shared/cors.ts";

function check(ok: unknown, detail = "Assertion failed"): asserts ok {
  if (!ok) throw new Error(detail);
}

for (const [k,v] of Object.entries({
  META_APP_ID: "123", META_APP_SECRET: "fixture-only", META_LOGIN_CONFIG_ID: "456",
  META_API_VERSION: "v27.0", META_REDIRECT_URI: "https://example.test/return",
})) Deno.env.set(k, v);

Deno.test("Business login uses config ID, existing code flow and no client secret", () => {
  const url = new URL(buildMetaOAuthUrl("fixture-state"));
  check(url.origin === "https://www.facebook.com" && url.pathname === "/v27.0/dialog/oauth");
  check(url.searchParams.get("config_id") === "456" && url.searchParams.get("state") === "fixture-state");
  check(url.searchParams.get("response_type") === "code" && !url.searchParams.has("scope"));
  check(!url.toString().includes("fixture-only"));
  check(corsHeaders()["Access-Control-Allow-Methods"].includes("PATCH"));
});

Deno.test("Legacy, expired and wrong-app credentials need fresh consent", () => {
  check(needsReconnect({}) && needsReconnect({ meta_app_id: "321" }));
  check(needsReconnect({meta_app_id:"123", token_expires_at:"2001-01-01"}));
  check(!needsReconnect({meta_app_id:"123",token_expires_at:null}));
});

Deno.test("Reporting rejects normalized, reversed, future and excessive windows", () => {
  check(reportingWindow("2024-02-29", "2024-03-01").days === 2);
  for (const [a,b] of [["2025-02-29","2025-03-05"],["2024-01-01","2023-12-31"],["2099-01-01","2099-02-01"],["2024-01-01","2024-12-31"]]) {
    let rejected = false;
    try { reportingWindow(a,b); } catch { rejected = true; }
    check(rejected);
  }
});

Deno.test("Daily and aggregate reporting count purchase aliases once, AI respects costs", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      check(url.origin === "https://graph.facebook.com" && !url.searchParams.has("access_token"));
      check(new Headers(init?.headers).get("authorization") === "Bearer fixture");
      if (url.searchParams.get("level") === "account") check(url.searchParams.get("time_increment")==="1");
      return Response.json({data:[{campaign_id:"42",campaign_name:"A", date_start:"2025-01-01",spend:"100",
        actions:[{action_type:"purchase",value:"4"}],action_values:["omni_purchase","purchase"].map(action_type=>({action_type,value:"400"}))}]});
    };
    const rows = await fetchCampaignInsights("fixture","act_1","USD");
    check(rows[0].roas === 4 && rows[0].purchaseValue === 400);
    check((await fetchDailyInsights("fixture","act_1"))[0].revenue === 400);
    for(const [cogs,action] of [[55,"scale"],[80,"review"]] as const){
      const modeled = applyWorkspaceCosts(rows,{cogs,fulfillment:7,fees:3});
      check(ruleAnalysis(modeled).recommendations[0].action === action);
    }
  } finally { globalThis.fetch = original; }
});

Deno.test("Account pagination preserves origin and fails on partial data", async () => {
  const original = globalThis.fetch;
  try {
    let fail = false;
    globalThis.fetch = async input => {
      const url = new URL(String(input));
      check(url.host === "graph.facebook.com");
      if (url.searchParams.has("after")) return fail
        ? Response.json({error:{code:190}}, {status:400}) : Response.json({data:[{id:"act_2"}]});
      return Response.json({data:[{id:"act_1"}],paging:{next:"https://example.test/",cursors:{after:"next"}}});
    };
    check((await fetchAdAccounts("fixture")).length === 2);
    fail = true;
    const err = await fetchAdAccounts("fixture").catch(e=>e);
    check(err instanceof MetaReadError && err.reconnect);
  } finally { globalThis.fetch = original; }
});
