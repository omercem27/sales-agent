// Gerçek API bağlayıcısı, sahte bir ağ katmanıyla sınanır: hiçbir gerçek istek atılmaz.
// Örnek gövdeler sözleşmedeki örneklerden alınmıştır; sözleşmede örneği olmayan alanlar (müşteri,
// bilet ve kampanya cevaplarının iç yapısı) tahmindir ve ilk gerçek çağrıda doğrulanmalıdır.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { RealApi, toCampaign, toEvent, toLeadSeed, toTier, normalizeSegment, dateRange } from "./real-api.ts";
import { SandboxClient } from "./sandbox-client.ts";

type Reply = { status?: number; body?: unknown };

function setup(replies: Reply[]) {
  const calls: { method: string; path: string; body?: any }[] = [];
  const client = new SandboxClient({
    baseUrl: "https://sandbox.test/api/v1",
    apiKey: "sbx_team_test",
    sleep: async () => {},
    maxRetries: 0,
    fetch: async (url, init) => {
      calls.push({ method: init.method ?? "GET", path: new URL(url).pathname.replace("/api/v1", ""), body: init.body ? JSON.parse(init.body as string) : undefined });
      const reply = replies.shift() ?? { body: {} };
      return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 });
    },
  });
  return { api: new RealApi(client, { startedAt: new Date(Date.now() - 2.5 * 3600_000) }), calls };
}

const refusal = (status: number, code: string) => ({ status, body: { error: { code, message: code, retryable: false } } });

describe("sunucu verisinin bizim tiplerimize çevrilmesi", () => {
  test("müşteri: tip, bütçe, aşama ve kanal izinleri", () => {
    const seed = toLeadSeed({
      lead_id: "lead_014",
      first_name: "Elif",
      city: "New York",
      country: "ABD",
      market: "US",
      segment: "founder",
      budget_usd: 300,
      deal_stage: "proposal_sent",
      permissions: { voice: true, whatsapp: true, email: false },
    });
    assert.deepEqual(
      [seed.id, seed.region, seed.country, seed.segment, seed.budgetUsd, seed.crmStage, seed.consent],
      ["lead_014", "US", "US", "founder", 300, "proposal_sent", { voice: true, whatsapp: true, email: false }],
    );
  });

  test("izin alanı okunamıyorsa kanal KAPALI sayılır: emin olmadan temas kurulmaz", () => {
    assert.deepEqual(toLeadSeed({ lead_id: "x", market: "EU_AND_UK" }).consent, { voice: false, whatsapp: false, email: false });
    // Kayıtta tip yoksa ilgilendiği bilet tipi gösterir; tip varsa o geçerlidir.
    assert.equal(toLeadSeed({ lead_id: "x", interested_tier: "pass_founder" }).segment, "founder");
    assert.equal(toLeadSeed({ lead_id: "x", segment: "investor", interested_tier: "pass_founder" }).segment, "investor");
    assert.equal(toLeadSeed({ lead_id: "x" }).segment, undefined);
    assert.deepEqual(toLeadSeed({ lead_id: "x", permissions: { whatsapp: "granted", email: "opted_out", voice: { consent: true } } }).consent, {
      voice: true,
      whatsapp: true,
      email: false,
    });
  });

  test("tanınmayan segment tahmin edilmez", () => {
    assert.equal(toLeadSeed({ lead_id: "x", segment: "vip" }).segment, undefined);
  });

  test("bilet: müşteri tipi bilet kodundan, kontenjan anlık görüntüden", () => {
    const tier = toTier({ tier_id: "pass_investor", name: "Investor Pass", price_usd: 549, requires_approval: true, availability: { capacity: 180, available: 65 } });
    assert.deepEqual(tier, { id: "pass_investor", name: "Investor Pass", segment: "investor", priceUsd: 549, requiresApproval: true, available: 65 });
    assert.equal(toTier({ tier_id: "pass_unknown", price_usd: 1 }), undefined);
  });

  test("kampanya: yüzde ya da sabit indirim, ülke şartı, geçerlilik", () => {
    assert.deepEqual(toCampaign({ code: "EARLY20", percent_off: 20, tier_ids: ["pass_founder"], valid_from: "2026-10-31", valid_to: "2027-02-28T23:59:59Z" }), {
      code: "EARLY20",
      tierIds: ["pass_founder"],
      residentCountry: undefined,
      kind: "percent",
      value: 20,
      validFrom: "2026-10-31",
      validTo: "2027-02-28",
    });
    const us = toCampaign({ code: "USFOUNDER40", amount_off_usd: 40, tier_ids: ["pass_founder"], residence_country: "us" });
    assert.deepEqual([us?.kind, us?.value, us?.residentCountry], ["fixed", 40, "US"]);
  });

  test("olay: sözleşmedeki message.received örneği", () => {
    const event = toEvent({
      event_id: "evt_204",
      event_type: "message.received",
      lead_id: "lead_014",
      channel: "whatsapp",
      message: { message_id: "wa_02", direction: "inbound", text: "Teşekkürler! Networking programını e-posta üzerinden inceleyebilir miyim?" },
    });
    assert.deepEqual(event, {
      kind: "message",
      eventId: "evt_204",
      leadId: "lead_014",
      channel: "whatsapp",
      text: "Teşekkürler! Networking programını e-posta üzerinden inceleyebilir miyim?",
    });
  });

  test("olay: uygunluk kararı ve tanımadığımız tipler", () => {
    assert.deepEqual(toEvent({ event_id: "e1", event_type: "eligibility.approved", lead_id: "lead_017", data: { tier_id: "pass_investor" } }), {
      kind: "eligibility",
      eventId: "e1",
      leadId: "lead_017",
      tierId: "pass_investor",
      approved: true,
    });
    assert.equal(toEvent({ event_id: "e2", event_type: "message.delivered", lead_id: "l" }).kind, "other");
  });
});

describe("iş kuralı retleri hata değil, durumdur", () => {
  test("teklif: sözleşmedeki örnek cevap", async () => {
    const { api, calls } = setup([
      { body: { quote_id: "quote_9f2c", lead_id: "lead_014", tier_id: "pass_founder", quantity: 1, base_price_usd: 289, campaign_code: "EARLY20", discount_usd: 57.8, final_price_usd: 231.2, state: "offered" } },
    ]);
    const result = await api.requestQuote({ leadId: "lead_014", tierId: "pass_founder", quantity: 1, campaignCode: "EARLY20", idempotencyKey: "k" });
    assert.deepEqual(result.ok && [result.quote.amount, result.quote.baseAmount, result.quote.campaignCode, result.quote.discount], [231.2, 289, "EARLY20", 57.8]);
    assert.deepEqual(calls[0].body, { lead_id: "lead_014", tier_id: "pass_founder", quantity: 1, campaign_code: "EARLY20" });
  });

  test("uygunluk gerekli, bilet tükendi, onay kaydı yok, izin yok: kod olarak döner", async () => {
    const { api } = setup([refusal(409, "ELIGIBILITY_NOT_MET"), refusal(409, "TIER_SOLD_OUT"), refusal(422, "GUEST_CONFIRMATION_MISSING"), refusal(403, "OPTED_OUT")]);
    const quote = await api.requestQuote({ leadId: "l", tierId: "pass_investor", quantity: 1, idempotencyKey: "k1" });
    const hold = await api.holdTicket({ quoteId: "q", idempotencyKey: "k2" });
    const order = await api.confirmOrder({ quoteId: "q", holdId: "h", idempotencyKey: "k3" });
    const message = await api.sendMessage({ leadId: "l", channel: "whatsapp", text: "x", idempotencyKey: "k4" });
    assert.deepEqual(
      [quote, hold, order, message].map((r) => !r.ok && r.code),
      ["ELIGIBILITY_NOT_MET", "TIER_SOLD_OUT", "GUEST_CONFIRMATION_MISSING", "OPTED_OUT"],
    );
  });

  test("kimlik hatası ve sunucu hatası yükselir: bunlar bir müşterinin durumu değildir", async () => {
    const { api } = setup([refusal(401, "UNAUTHENTICATED"), { status: 500, body: { error: { code: "INTERNAL_ERROR", retryable: true } } }]);
    await assert.rejects(api.requestQuote({ leadId: "l", tierId: "t", quantity: 1, idempotencyKey: "k1" }), /UNAUTHENTICATED/);
    await assert.rejects(api.holdTicket({ quoteId: "q", idempotencyKey: "k2" }), /INTERNAL_ERROR/);
  });

  test("sipariş: onay bekleyen durum ayrı döner; istekte teklif ve hold gider", async () => {
    const { api, calls } = setup([{ status: 201, body: { order_id: "order_1", state: "pending_approval" } }]);
    const order = await api.confirmOrder({ quoteId: "q1", holdId: "h1", idempotencyKey: "lead_017:order:q1" });
    assert.deepEqual(order, { ok: true, orderId: "order_1", state: "pending_approval" });
    assert.deepEqual(calls[0].body, { quote_id: "q1", hold_id: "h1" });
  });
});

describe("görüşme ve mesaj", () => {
  test("görüşme: müşterinin ilk cümlesi ve sonraki cevapları; oturum bitince durur", async () => {
    const { api, calls } = setup([
      { status: 202, body: { simulation_id: "sim_1", state: "in_progress", next: { speaker: "customer", text: "Evet, buyrun." } } },
      { body: { state: "in_progress", next: { speaker: "customer", text: "Fiyat nedir?" } } },
      { body: { state: "completed", next: null } },
      refusal(409, "SIMULATION_NOT_ACTIVE"),
    ]);
    const start = await api.startCall({ leadId: "lead_014", idempotencyKey: "c" });
    assert.deepEqual(start, { ok: true, callId: "sim_1", customerText: "Evet, buyrun." });
    assert.deepEqual(await api.say({ callId: "sim_1", text: "Merhaba", idempotencyKey: "t0" }), { ok: true, customerText: "Fiyat nedir?", ended: false });
    assert.equal((await api.say({ callId: "sim_1", text: "…", idempotencyKey: "t1" })).ok && true, true);
    // Zaten kapanmış oturumu kapatmak hata sayılmaz.
    await api.endCall({ callId: "sim_1", disposition: "completed", idempotencyKey: "end" });
    assert.equal(calls[3].path, "/simulations/sim_1/end");
  });

  test("aynı müşteri ve kanalda mesajlar aynı yazışma dizisinde sürer; e-postada konu gider", async () => {
    const { api, calls } = setup([{ status: 202, body: { message_id: "m1", thread_id: "thread_7" } }, { status: 202, body: { message_id: "m2", thread_id: "thread_7" } }]);
    await api.sendMessage({ leadId: "l", channel: "email", subject: "Konu", text: "ilk", idempotencyKey: "a" });
    await api.sendMessage({ leadId: "l", channel: "email", subject: "Konu", text: "ikinci", idempotencyKey: "b" });
    assert.equal(calls[0].body.thread_id, undefined);
    assert.deepEqual([calls[1].body.thread_id, calls[1].body.subject], ["thread_7", "Konu"]);
  });

  test("gün sayacı başlangıç anından hesaplanır: bir saat bir gün", async () => {
    const { api } = setup([]);
    assert.equal(await api.currentDay(), 3);
  });
});

describe("müşteri tipi sunucudan nasıl gelirse gelsin", () => {
  test("tanınan yazımlar eşlenir; tanınmayan değer 'bilinmiyor' sayılır, tahmin edilmez", () => {
    assert.deepEqual(["founder", "Founder ", "INVESTOR", "professional", "community"].map(normalizeSegment), ["founder", "founder", "investor", "operator", "operator"]);
    assert.deepEqual(["unkown", "", "vip", null, 3].map(normalizeSegment), [undefined, undefined, undefined, undefined, undefined]);
  });
});

describe("gerçek sandbox'tan gelen kayıtlar (28 Kasım'da /leads ve /campaigns cevabından)", () => {
  test("kampanya: discount_type + value, eligible_residence_countries", () => {
    const early = toCampaign({
      id: "promo_early_founder",
      code: "EARLY20",
      discount_type: "percentage",
      value: 20,
      eligible_tiers: ["pass_founder"],
      eligible_residence_countries: [],
      starts_at: "2026-10-31T21:00:00.000Z",
      ends_at: "2027-02-28T20:59:59.000Z",
      combinable: false,
      active: true,
    });
    assert.deepEqual(early, { code: "EARLY20", tierIds: ["pass_founder"], residentCountry: undefined, kind: "percent", value: 20, validFrom: "2026-10-31", validTo: "2027-02-28" });
    const us = toCampaign({ code: "USFOUNDER40", discount_type: "fixed_amount", value: 40, eligible_tiers: ["pass_founder"], eligible_residence_countries: ["US"] });
    assert.deepEqual([us?.kind, us?.value, us?.residentCountry], ["fixed", 40, "US"]);
  });

  test("müşteri: ülke ve şehir location içinde, pazar lead_market alanında", () => {
    const lead = toLeadSeed({
      id: "lead_001",
      name: "Merve Kaya",
      location: { city: "New York", state: "NY", country: "US", time_zone: "America/New_York" },
      preferred_language: "tr-TR",
      segment: "founder",
      budget_usd: 350,
      permissions: { voice: true, whatsapp: true, email: false, opted_out_all: false },
      deal_stage: "qualified",
      key_objection: "Value versus online networking",
      lead_market: "US",
    });
    assert.deepEqual(
      [lead.id, lead.name, lead.city, lead.country, lead.region, lead.segment, lead.budgetUsd, lead.crmStage],
      ["lead_001", "Merve Kaya", "New York", "US", "US", "founder", 350, "qualified"],
    );
    assert.deepEqual(lead.consent, { voice: true, whatsapp: true, email: false });
  });
});

describe("etkinlik ve bilet bilgisi (28 Kasım'da /event ve /tickets cevabından)", () => {
  test("tarih aralığı okunur hâle gelir", () => {
    assert.equal(dateRange("2027-05-15", "2027-05-16"), "15-16 Mayıs 2027");
    assert.equal(dateRange("2027-05-31", "2027-06-01"), "31 Mayıs 2027 – 1 Haziran 2027");
    assert.equal(dateRange("2027-05-15", "2027-05-15"), "15 Mayıs 2027");
  });

  test("bilet: dahil olanlar, olmayanlar ve uygunluk koşulu", () => {
    const tier = toTier({
      id: "pass_student",
      name: "Student Pass",
      price_usd: 89,
      eligibility: "Aktif öğrenci belgesi veya .edu e-posta doğrulaması gerekir",
      includes: ["Main Stage", "Builder Sessions", "Community Networking"],
      excludes: ["Investor-only roundtables"],
      requires_approval: true,
      availability: { capacity: 120, confirmed: 47, held: 9, available: 64, state: "open" },
    });
    assert.deepEqual([tier?.segment, tier?.priceUsd, tier?.available, tier?.requiresApproval], ["student", 89, 64, true]);
    assert.deepEqual(tier?.includes, ["Main Stage", "Builder Sessions", "Community Networking"]);
    assert.deepEqual(tier?.excludes, ["Investor-only roundtables"]);
    assert.match(tier?.eligibilityNote ?? "", /öğrenci belgesi/);
  });
});

describe("olay imleci", () => {
  test("boş imleç sunucuya gönderilmez: ilk turdan sonra olay yoksa ikinci tur doğrulama hatası almaz", async () => {
    const seen: (string | undefined)[] = [];
    const client = { events: async (after?: string) => (seen.push(after), { data: [], next_cursor: null, has_more: false }) } as unknown as SandboxClient;
    const api = new RealApi(client, { startedAt: new Date() });
    const first = await api.pollEvents(undefined);
    await api.pollEvents(first.cursor);
    assert.deepEqual(seen, [undefined, undefined]);
  });
});

describe("gerçek olay biçimi (28 Kasım'da /events cevabından)", () => {
  test("müşteri mesajı: metin ve kanal payload içinde", () => {
    const event = toEvent({
      event_id: "evt_62",
      event_type: "message.received",
      lead_id: "lead_019",
      payload: { text: "Garanti olmadığını açıkça söylemeniz güven verdi.", sender: "synthetic_customer_ai", channel: "whatsapp", direction: "inbound", thread_id: "thread_f4", message_id: "msg_4d" },
    });
    assert.deepEqual(event, { kind: "message", eventId: "evt_62", leadId: "lead_019", channel: "whatsapp", text: "Garanti olmadığını açıkça söylemeniz güven verdi." });
  });

  test("uygunluk kararı: bilet payload içinde; bizi ilgilendirmeyen olaylar 'other'", () => {
    assert.deepEqual(toEvent({ event_id: "e1", event_type: "eligibility.approved", lead_id: "l1", payload: { tier_id: "pass_student" } }), {
      kind: "eligibility",
      eventId: "e1",
      leadId: "l1",
      tierId: "pass_student",
      approved: true,
    });
    assert.equal(toEvent({ event_id: "e2", event_type: "simulation.turn", lead_id: "l1", payload: { text: "x", speaker: "customer" } }).kind, "other");
  });
});

describe("izinler ve aşama çalışma durumundan okunur (29 Kasım API değişikliği)", async () => {
  const { withRunState, toLeadSeed } = await import("./real-api.ts");
  const lead = { id: "lead_014", name: "Elif Demir", segment: "founder", location: { country: "US" } };
  test("kayıtta izin yoksa durumdaki izin ve aşama eklenir", () => {
    const state = { leads: [{ lead_id: "lead_014", deal_stage: "proposal_sent", permissions: { voice: true, whatsapp: false, email: true, opted_out_all: false } }] };
    const seed = toLeadSeed(withRunState([lead], state)[0]);
    assert.deepEqual(seed.consent, { voice: true, whatsapp: false, email: true });
    assert.equal(seed.crmStage, "proposal_sent");
  });
  test("durumda bulunmayan müşterinin kanalları kapalı sayılır", () => {
    assert.deepEqual(toLeadSeed(withRunState([lead], { leads: [] })[0]).consent, { voice: false, whatsapp: false, email: false });
    assert.deepEqual(toLeadSeed(withRunState([lead], undefined)[0]).consent, { voice: false, whatsapp: false, email: false });
  });
  test("bütün temasları kapatan müşteriye hiçbir kanal açık değildir", () => {
    const state = { leads: [{ lead_id: "lead_014", permissions: { voice: true, whatsapp: true, email: true, opted_out_all: true } }] };
    assert.deepEqual(toLeadSeed(withRunState([lead], state)[0]).consent, { voice: false, whatsapp: false, email: false });
  });
});

describe("sunucunun kaydettiği 'yazmayın' olayı (consent.revoked)", async () => {
  const { toEvent } = await import("./real-api.ts");
  test("tek kanal", () => {
    const event = toEvent({ event_id: "evt_50", event_type: "consent.revoked", lead_id: "lead_005", payload: { scope: "channel", channel: "voice" } });
    assert.deepEqual(event, { kind: "consent", eventId: "evt_50", leadId: "lead_005", scope: "channel", channel: "voice" });
  });
  test("bütün kanallar; kanal okunamazsa da temkinli yön: hepsi", () => {
    assert.deepEqual(toEvent({ event_id: "e1", event_type: "consent.revoked", lead_id: "l", payload: { scope: "all" } }), { kind: "consent", eventId: "e1", leadId: "l", scope: "all" });
    assert.deepEqual(toEvent({ event_id: "e2", event_type: "consent.revoked", lead_id: "l", payload: { scope: "channel", channel: "fax" } }), { kind: "consent", eventId: "e2", leadId: "l", scope: "all" });
  });
});
