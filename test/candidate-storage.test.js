import assert from "node:assert/strict";
import test from "node:test";

async function loadStorage() {
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-key";
  return import(`../lib/storage.js?candidate-storage=${Date.now()}-${Math.random()}`);
}

test("recordSignalCandidates persists selected and rejected candidates together", async () => {
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(null, { status: 201 });
  };
  try {
    const { recordSignalCandidates } = await loadStorage();
    const rows = [
      { candidate_key: "a", selected: true },
      { candidate_key: "b", selected: false, rejection_reason: "below_quality_floor" }
    ];
    await recordSignalCandidates(rows);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/rest\/v1\/signal_candidates$/);
    assert.deepEqual(JSON.parse(calls[0].options.body), rows);
    assert.match(calls[0].options.headers.Prefer, /resolution=merge-duplicates/);
  } finally {
    global.fetch = originalFetch;
  }
});

test("fetchDailyQuotaState reads persisted selections for one UTC day", async () => {
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    assert.match(url, /daily_signal_selections/);
    assert.match(url, /selection_day=eq\.2026-01-02/);
    return Response.json([{ candidate_key: "a", direction: "LONG" }]);
  };
  try {
    const { fetchDailyQuotaState } = await loadStorage();
    assert.deepEqual(await fetchDailyQuotaState("2026-01-02"), [{ candidate_key: "a", direction: "LONG" }]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("recordDailyQuotaSelections persists all newly selected rows", async () => {
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(null, { status: 201 });
  };
  try {
    const { recordDailyQuotaSelections } = await loadStorage();
    const rows = [{ selection_day: "2026-01-02", candidate_key: "a", direction: "LONG" }];
    await recordDailyQuotaSelections(rows);
    assert.match(calls[0].url, /\/rest\/v1\/daily_signal_selections$/);
    assert.deepEqual(JSON.parse(calls[0].options.body), rows);
  } finally {
    global.fetch = originalFetch;
  }
});
