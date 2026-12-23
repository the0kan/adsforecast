"""Cross-page costs, live daily reporting and reconnect UI, isolated from providers."""
import os
from urllib.parse import parse_qs, urlparse
from datetime import date
from playwright.sync_api import sync_playwright

base = os.environ.get("ADSFORECAST_BASE_URL", "http://127.0.0.1:5173")
costs = {"cogs": 55, "fees": 3, "fulfillment": 7}
syncs = []
periods = []
expired = False


def api(route):
    req = route.request
    endpoint = req.url.split("/")[-1].split("?")[0]
    if req.method == "OPTIONS":
        route.fulfill(status=204, headers={"Access-Control-Allow-Origin": "*",
                      "Access-Control-Allow-Headers": "authorization,content-type",
                      "Access-Control-Allow-Methods": "GET,POST,PATCH"})
        return
    if endpoint == "workspace-bootstrap":
        data = {"workspace": {"id": "test"}, "membership": {"role": "owner"},
                "settings": {"profit_model": costs}}
    elif endpoint == "account-center":
        assert req.method == "PATCH"
        fields = req.post_data_json
        assert fields.pop("section") == "profit_model"
        costs.update(fields)
        data = {"success": True}
    elif endpoint == "ai-insights":
        params = parse_qs(urlparse(req.url).query)
        start = date.fromisoformat(params["since"][0])
        end = date.fromisoformat(params["until"][0])
        periods.append((end - start).days + 1)
        data = {"run": None, "recommendations": [], "history": []}
    elif endpoint == "meta-connection":
        data = {"reconnectRequired": True, "connection": None} if expired else {
            "connection": {"accountId": "act_1", "currency": "USD", "status": "connected"}}
    elif endpoint == "meta-campaigns":
        syncs.append(req.url)
        data = {"campaigns": [
            {"campaignId": "1", "campaignName": "A", "spend": 300, "purchases": 10, "purchaseValue": 1000},
            {"campaignId": "2", "campaignName": "B", "spend": 50, "purchases": 5, "purchaseValue": 250}],
            "daily": [{"date": "2026-01-01", "spend": 350, "revenue": 1250}]}
    else:
        raise AssertionError(endpoint)
    route.fulfill(json=data, headers={"Access-Control-Allow-Origin": "*"})


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page()
    page.set_default_timeout(7000)
    page.route("https://esm.sh/**", lambda route: route.fulfill(content_type="application/javascript",
        body='export function createClient(){return {auth:{getSession:async()=>({data:{session:{access_token:"test-session",user:{id:"local",email:"user@example.test"}}}})}}}'))
    page.route("**/functions/v1/**", api)
    page.goto(base + "/profitability.html?demo=1")
    page.locator("#profit-winning-list li").first.wait_for()
    page.fill("#profit-model-cogs", "85")
    page.click("#profit-model-form button[type=submit]")
    page.get_by_text("No profitable campaigns in the current dataset yet.").wait_for()
    page.goto(base + "/overview.html?demo=1")
    page.get_by_text("No profitable campaigns in this period.").wait_for()
    assert "Core SKUs" in page.inner_text(".overview-driver--risk")
    assert not syncs
    page.goto(base + "/overview.html")
    page.wait_for_selector(".performance-chart__svg")
    assert "daily=1" in syncs[-1]
    assert "$50" in page.inner_text(".overview-driver--top")
    assert "Sample data" not in page.inner_text("#overview-chart")
    page.goto(base + "/profitability.html")
    page.locator("#profit-winning-list li").first.wait_for()
    page.fill("#profit-model-cogs", "70")
    page.click("#profit-model-form button[type=submit]")
    page.get_by_text("Profit model saved to this workspace.").wait_for()
    assert costs["cogs"] == 70
    page.goto(base + "/overview.html")
    page.get_by_text("No profitable campaigns in this period.").wait_for()
    assert "$100" in page.inner_text(".overview-driver--risk")
    page.goto(base + "/integrations.html")
    before = len(syncs)
    page.click("#meta-refresh-now-btn")
    page.get_by_text("Sync complete.").wait_for()
    assert len(syncs) == before + 1
    page.goto(base + "/insights.html")
    page.get_by_text("No analysis for this account and reporting period.").wait_for()
    assert periods == [30]
    page.select_option("#ai-period-select", "7d")
    page.wait_for_url("**/insights.html?period=7d")
    page.get_by_text("No analysis for this account and reporting period.").wait_for()
    assert periods == [30, 7]
    assert "since=" in syncs[-1] and "until=" in syncs[-1]
    expired = True
    page.goto(base + "/integrations.html")
    page.get_by_text("Your Meta authorization has changed", exact=False).wait_for()
    assert page.locator("#meta-connect-start-btn").is_visible()
    browser.close()

print("Reporting, workspace costs and Meta reconnect checks passed.")
