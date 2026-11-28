// İstemci, sahte bir ağ katmanıyla sınanır: hiçbir gerçek istek atılmaz.
// Burada doğrulanan, sözleşmede yazan adreslerin, başlıkların ve hata kurallarının doğru uygulanmasıdır.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { idempotencyKey, SandboxClient, SandboxError } from "./sandbox-client.ts";

type Call = { method: string; url: string; headers: Record<string, string>; body?: unknown };
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };

function setup(replies: Reply[]) {
  const calls: Call[] = [];
  const waits: number[] = [];
  const client = new SandboxClient({
    baseUrl: "https://sandbox.test/api/v1/",
    apiKey: "sbx_team_test",
    sleep: async (ms) => void waits.push(ms),
    fetch: async (url, init) => {
      calls.push({
        method: init.method ?? "GET",
        url,
        headers: init.headers as Record<string, string>,
        body: init.body ? JSON.parse(init.body as string) : undefined,
      });
      const reply = replies.shift() ?? { body: {} };
      return new Response(reply.body === undefined ? "" : JSON.stringify(reply.body), {
        status: reply.status ?? 200,
        headers: reply.headers,
      });
    },
  });
  return { client, calls, waits };
}

const error = (code: string, retryable = false) => ({ error: { code, message: "x", request_id: "req_1", retryable } });

describe("istek biçimi", () => {
  test("kimlik başlığı, adres ve gövde", async () => {
    const { client, calls } = setup([{ body: { quote_id: "q1", final_price_usd: 231.2 } }]);
    const quote = await client.createQuote({ lead_id: "lead_014", tier_id: "pass_founder", campaign_code: "EARLY20" }, "k1");

    assert.equal(quote.final_price_usd, 231.2);
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url, "https://sandbox.test/api/v1/quotes");
    assert.equal(calls[0].headers.Authorization, "Bearer sbx_team_test");
    assert.equal(calls[0].headers["Idempotency-Key"], "k1");
    assert.deepEqual(calls[0].body, { lead_id: "lead_014", tier_id: "pass_founder", campaign_code: "EARLY20" });
  });

  test("sipariş: teklif, hold ve müşteri onayı birlikte gider", async () => {
    const { client, calls } = setup([{ body: { order_id: "o1", state: "confirmed_mock" } }]);
    await client.confirmOrder({ quote_id: "q1", hold_id: "h1", approval_id: "a1" }, "lead_014:order");
    assert.equal(calls[0].url, "https://sandbox.test/api/v1/orders/confirm");
    assert.deepEqual(calls[0].body, { quote_id: "q1", hold_id: "h1", approval_id: "a1" });
  });

  test("mesaj: alıcı adresi gönderilmez, yalnızca müşteri ve kanal", async () => {
    const { client, calls } = setup([{ status: 202, body: { message_id: "m1", status: "queued" } }]);
    await client.sendMessage({ lead_id: "lead_014", channel: "email", subject: "Konu", text: "Merhaba" }, "k");
    assert.deepEqual(Object.keys(calls[0].body as object).sort(), ["channel", "lead_id", "subject", "text"]);
  });

  test("sesli oturum: başlat, konuş, bitir", async () => {
    const { client, calls } = setup([
      { status: 202, body: { simulation_id: "sim_1", state: "in_progress", next: { speaker: "customer", text: "Evet, buyrun." } } },
      { body: { state: "in_progress", next: { speaker: "customer", text: "Fiyat nedir?" } } },
      { body: { state: "completed" } },
    ]);
    const started = await client.startSimulation({ lead_id: "lead_014" }, "s1");
    const answer = await client.sayInSimulation(started.simulation_id, "Merhaba", "s1:t1");
    await client.endSimulation(started.simulation_id, "follow_up_requested", "s1:end");

    assert.equal(started.next?.text, "Evet, buyrun.");
    assert.equal(answer.next?.text, "Fiyat nedir?");
    assert.deepEqual(calls[0].body, { mode: "ai_to_ai_voice", lead_id: "lead_014" });
    assert.equal(calls[1].url, "https://sandbox.test/api/v1/simulations/sim_1/turns");
    assert.deepEqual(calls[2].body, { disposition: "follow_up_requested" });
  });

  test("müşteri güncelleme: sürüm If-Match olarak gider", async () => {
    const { client, calls } = setup([{ body: { deal_stage: "contacted" }, headers: { ETag: '"3"' } }, { body: {} }]);
    const { version } = await client.lead("lead_014");
    await client.updateLead("lead_014", { deal_stage: "interested" }, "k", version);
    assert.equal(version, "3");
    assert.equal(calls[1].method, "PATCH");
    assert.equal(calls[1].headers["If-Match"], '"3"');
  });

  test("sayfalı liste sonuna kadar okunur", async () => {
    const { client, calls } = setup([
      { body: { data: [{ lead_id: "a" }], next_cursor: "c2", has_more: true } },
      { body: { data: [{ lead_id: "b" }], next_cursor: null, has_more: false } },
    ]);
    const leads = await client.leads();
    assert.deepEqual(leads.map((l) => l.lead_id), ["a", "b"]);
    assert.match(calls[0].url, /limit=200/);
    assert.match(calls[1].url, /cursor=c2/);
  });

  test("olaylar imleçle çekilir", async () => {
    const { client, calls } = setup([{ body: { data: [], next_cursor: "c9", has_more: false, poll_after_ms: 2000 } }]);
    const page = await client.events("c8", "message.received");
    assert.equal(page.poll_after_ms, 2000);
    assert.match(calls[0].url, /after=c8/);
    assert.match(calls[0].url, /types=message\.received/);
  });
});

describe("hata kuralları", () => {
  test("izin ihlali tekrar denenmez ve tanınır", async () => {
    const { client, calls } = setup([{ status: 403, body: error("OPTED_OUT") }]);
    await assert.rejects(client.sendMessage({ lead_id: "lead_009", channel: "whatsapp", text: "x" }, "k"), (e: SandboxError) => {
      assert.equal(e.code, "OPTED_OUT");
      assert.equal(e.isConsentViolation, true);
      assert.equal(e.requestId, "req_1");
      return true;
    });
    assert.equal(calls.length, 1, "kapalı kanala ikinci deneme yapılmaz");
  });

  test("doğrulama ve iş kuralı hataları tekrar denenmez", async () => {
    for (const [status, code] of [[422, "GUEST_CONFIRMATION_MISSING"], [409, "TIER_SOLD_OUT"], [409, "HOLD_EXPIRED"], [422, "DISCOUNT_NOT_COMBINABLE"]] as const) {
      const { client, calls } = setup([{ status, body: error(code) }]);
      await assert.rejects(client.createHold("q1", "k"), (e: SandboxError) => e.code === code && !e.isConsentViolation);
      assert.equal(calls.length, 1, code);
    }
  });

  test("kota aşımında Retry-After kadar beklenir ve aynı anahtarla tekrar denenir", async () => {
    const { client, calls, waits } = setup([
      { status: 429, body: error("RATE_LIMITED", true), headers: { "Retry-After": "3" } },
      { status: 429, body: error("TEAM_BUSY", true), headers: { "Retry-After": "1" } },
      { body: { hold_id: "h1" } },
    ]);
    const hold = await client.createHold("q1", "lead_014:hold:q1");
    assert.equal(hold.hold_id, "h1");
    assert.deepEqual(waits, [3000, 1000]);
    assert.deepEqual(calls.map((c) => c.headers["Idempotency-Key"]), Array(3).fill("lead_014:hold:q1"));
  });

  test("sunucu meşgulse ve süre vermediyse artan aralıklarla denenir, sonra vazgeçilir", async () => {
    const busy = { status: 503, body: error("TEMPORARILY_OVERLOADED", true) };
    const { client, calls, waits } = setup([busy, busy, busy, busy, busy]);
    await assert.rejects(client.createHold("q1", "k"), (e: SandboxError) => e.code === "TEMPORARILY_OVERLOADED");
    assert.equal(calls.length, 5);
    assert.deepEqual(waits, [500, 1000, 2000, 4000]);
  });

  test("gövdesi bozuk hata da anlamlı bir hataya çevrilir", async () => {
    const { client } = setup([{ status: 404, body: undefined }]);
    await assert.rejects(client.quote("yok"), (e: SandboxError) => e.code === "HTTP_404" && e.status === 404 && !e.retryable);
  });

  test("kota başlıkları saklanır", async () => {
    const { client } = setup([{ body: {}, headers: { "X-RateLimit-Remaining": "41", "X-RateLimit-Limit": "60" } }]);
    await client.me();
    assert.deepEqual(client.rateLimit, { "x-ratelimit-limit": "60", "x-ratelimit-remaining": "41" });
  });
});

describe("Idempotency-Key", () => {
  test("aynı parçalar aynı anahtarı verir; boşluk ve ASCII dışı karakter içermez", () => {
    assert.equal(idempotencyKey("lead_014", 3, "quote"), "lead_014:3:quote");
    assert.equal(idempotencyKey("müşteri 1", "sipariş"), "m__teri_1:sipari_");
    assert.match(idempotencyKey("a b\tc"), /^[\x21-\x7E]+$/);
  });

  test("255 karakteri geçmez; boş olamaz", () => {
    assert.equal(idempotencyKey("x".repeat(400)).length, 255);
    assert.throws(() => idempotencyKey(""));
  });
});

describe("ağ kesintisi", () => {
  test("bağlantı koparsa istek beklenip yeniden denenir; sınır aşılırsa hata yükselir", async () => {
    let calls = 0;
    const flaky = new SandboxClient({
      baseUrl: "https://example.test/api/v1",
      apiKey: "sbx_team_x",
      maxRetries: 2,
      sleep: async () => undefined,
      fetch: async () => {
        calls++;
        if (calls < 3) throw new TypeError("fetch failed");
        return new Response(JSON.stringify({ team_id: "t" }), { status: 200 });
      },
    });
    assert.deepEqual(await flaky.me(), { team_id: "t" });
    assert.equal(calls, 3);

    const dead = new SandboxClient({ baseUrl: "https://example.test/api/v1", apiKey: "k", maxRetries: 1, sleep: async () => undefined, fetch: async () => { throw new TypeError("fetch failed"); } });
    await assert.rejects(() => dead.me(), /fetch failed/);
  });
});
