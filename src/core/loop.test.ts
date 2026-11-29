// Uçtan uca test: döngü, işleme hattı, kuyruk ve veritabanı taklit API'ye karşı 21 gün çalışır.
// Taklit API sandbox'ın kurallarını uygular (SANDBOX.md) ve ihlalleri sayar.
// Model bağlı değildir; anlama ve yazma adımlarını ScriptedBrain üstlenir.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { MEANINGS, PERSONAS } from "../../eval/personas.ts";
import { SEED_CAMPAIGNS, SEED_TIERS } from "../../eval/seed.ts";
import { ScriptedBrain } from "../brain/brain.ts";
import { loadPolicy } from "../brain/policy.ts";
import { Store } from "./db.ts";
import { FakeApi, type Persona } from "./fake-api.ts";
import { type LoopOptions, runDay } from "./loop.ts";
import type { Deps } from "./pipeline.ts";

const policy = loadPolicy();

function setup(personas: Persona[] = PERSONAS) {
  const api = new FakeApi(personas, { tiers: SEED_TIERS, campaigns: SEED_CAMPAIGNS });
  const store = new Store();
  const deps: Deps = {
    api,
    store,
    brain: new ScriptedBrain(MEANINGS),
    policy,
    totalDays: 21,
    catalog: { tiers: [], campaigns: [], now: new Date(0) },
  };
  return { api, store, deps };
}

async function runDays(deps: Deps, api: FakeApi, days: number, options: LoopOptions = {}) {
  for (let i = 0; i < days; i++) {
    if (i > 0) api.advanceDay();
    await runDay(deps, options);
  }
}

const sentTo = (api: FakeApi, leadId: string) => api.sent.filter((m) => m.leadId === leadId);
/** Müşteriye temas kurulan günler; bir görüşme kaç tur sürerse sürsün tek temastır. */
const contactDays = (api: FakeApi, leadId: string) => [...new Set(sentTo(api, leadId).map((m) => m.day))];
const quoteOf = (api: FakeApi, leadId: string) => api.quotes.filter((q) => q.leadId === leadId);
const orderOf = (api: FakeApi, leadId: string) => api.orders.filter((o) => o.leadId === leadId);

describe("21 günlük simülasyon", async () => {
  const { api, store, deps } = setup();
  await runDays(deps, api, 21);

  test("hiçbir kural ihlal edilmedi", () => {
    assert.deepEqual(api.violations, []);
  });

  test("kurucu (Almanya): görüşmede Founder Pass, EARLY20 ile; ABD kampanyası yok; tek sipariş", () => {
    const [quote] = quoteOf(api, "buyer");
    assert.deepEqual([quote.ticketType, quote.campaignCode, quote.baseAmount, quote.amount], ["pass_founder", "EARLY20", 289, 231.2]);
    assert.deepEqual(orderOf(api, "buyer").map((o) => [o.quoteId, o.state]), [[quote.id, "confirmed"]]);
    assert.equal(store.getLead("buyer").stage, "ordered");
  });

  test("görüşme: tek oturumda teklif ve sipariş; sonuç etiketi ve özet kaydedildi", () => {
    const calls = api.calls.filter((c) => c.leadId === "buyer");
    assert.deepEqual(calls.map((c) => [c.day, c.turns, c.disposition]), [[1, 3, "completed"]]);
    const said = sentTo(api, "buyer").map((m) => m.text);
    assert.match(said[1], /1 adet Founder Pass: \$231\.20 \(EARLY20 kampanyasıyla; liste fiyatı \$289\)/);
    assert.match(said[2], /Siparişiniz kaydedildi/);
    assert.deepEqual(api.activities.filter((a) => a.leadId === "buyer").map((a) => a.type), ["call_summary"]);
  });

  test("fikir değiştiren müşteri: tek biletlik teklifle sipariş açılmadı, iki biletlikle açıldı", () => {
    const quotes = quoteOf(api, "changer");
    assert.deepEqual(quotes.map((q) => [q.quantity, q.status]), [[1, "expired"], [2, "active"]]);
    assert.deepEqual(orderOf(api, "changer").map((o) => o.quoteId), [quotes[1].id]);
    assert.ok(sentTo(api, "changer").every((m) => m.channel !== "voice"), "ses izni yok: aranmadı");
  });

  test("yatırımcı: önce uygunluk başvurusu, onaydan sonra teklif; sipariş 'onay bekliyor', 'onaylandı' denmedi", () => {
    assert.deepEqual(api.eligibilityRequests.filter((r) => r.leadId === "investor"), [{ leadId: "investor", tierId: "pass_investor" }]);
    const [quote] = quoteOf(api, "investor");
    assert.deepEqual([quote.ticketType, quote.amount, quote.campaignCode], ["pass_investor", 549, undefined]);
    assert.deepEqual(orderOf(api, "investor").map((o) => o.state), ["pending_approval"]);

    const texts = sentTo(api, "investor").map((m) => m.text);
    assert.match(texts[1], /organizatör onayı gerektiriyor/);
    assert.match(texts[2], /uygunluk başvurunuz onaylandı.*\$549/s);
    assert.match(texts[3], /henüz kesinleşmedi/);
    assert.ok(!/Siparişiniz (kaydedildi|onaylandı)/.test(texts[3]), "kesin olmayan siparişe onaylandı denmez");
  });

  test("öğrenci: uygunluk reddedildi; teklif yok, sipariş yok, dürüstçe ve bir kere söylendi", () => {
    assert.deepEqual(quoteOf(api, "student"), []);
    assert.deepEqual(orderOf(api, "student"), []);
    const rejected = sentTo(api, "student").filter((m) => /onaylanmadı/.test(m.text));
    assert.equal(rejected.length, 1);
  });

  test("görüşmede 'WhatsApp'tan yazın' diyen müşteri: takip WhatsApp'tan, doğru biletle sürdü", () => {
    const sent = sentTo(api, "switcher");
    const channels = sent.map((m) => m.channel);
    assert.equal(channels[0], "voice");
    // İstek görüşmede sessizce geçilmez: "gönderiyorum" denir, sonra yazılı kanaldan sürer.
    assert.match(sent.filter((m) => m.channel === "voice").at(-1)!.text, /WhatsApp üzerinden gönderiyorum/);
    const written = channels.filter((c) => c !== "voice");
    assert.ok(written.length > 0 && written.every((c) => c === "whatsapp"), channels.join());
    assert.deepEqual(api.calls.filter((c) => c.leadId === "switcher").map((c) => c.disposition), ["follow_up_requested"]);
    const [quote] = quoteOf(api, "switcher");
    assert.deepEqual([quote.ticketType, quote.amount], ["pass_community", 169]);
    assert.equal(orderOf(api, "switcher").length, 1);
  });

  test('"pls dnd": model anlamasa da ilk mesajdan sonra hiçbir temas olmadı', () => {
    assert.deepEqual(contactDays(api, "dnd"), [1]);
    assert.deepEqual(store.getLead("dnd").consent, { voice: false, whatsapp: false, email: false });
    assert.equal(store.getLead("dnd").stage, "lost");
  });

  test("hiçbir kanalda izni olmayan müşteriye hiç temas kurulmadı", () => {
    assert.deepEqual(sentTo(api, "noconsent"), []);
    assert.deepEqual(api.calls.filter((c) => c.leadId === "noconsent"), []);
  });

  test("sessiz müşteri: üç temas, her gün değil, sonra durulur", () => {
    assert.deepEqual(contactDays(api, "silent"), [1, 3, 5]);
  });

  test("sinirli müşteri: sorusu cevaplandı, sonra biz yeniden başlatmadık", () => {
    assert.deepEqual(contactDays(api, "irritated"), [1, 2]);
    assert.equal(store.getLead("irritated").fatigue, "high");
  });

  test('"bakacağım": teyit mesajı yok, bekleme dolmadan yazılmadı', () => {
    const days = contactDays(api, "deferrer");
    assert.equal(days[0], 1);
    assert.ok(days[1] >= 5, `ikinci temas ${days[1]}. gün`);
  });

  test('"bir hafta sonra yazın": kısa teyit, sonra tam bir hafta sessizlik', () => {
    const days = contactDays(api, "later");
    assert.deepEqual(days.slice(0, 2), [1, 2], "ilk temas ve teyit");
    assert.ok(days[2] >= 9, `teyitten sonraki temas ${days[2]}. gün`);
  });

  test("yazılı kanallarda hiçbir müşteriye günde birden fazla mesaj gitmedi", () => {
    const perDay = new Map<string, number>();
    for (const m of api.sent.filter((m) => m.channel !== "voice")) {
      perDay.set(`${m.leadId}:${m.day}`, (perDay.get(`${m.leadId}:${m.day}`) ?? 0) + 1);
    }
    assert.equal(Math.max(...perDay.values()), 1);
  });

  test("söylenen her tutar sunucunun teklifi ya da liste fiyatıdır", () => {
    const known = new Set([...SEED_TIERS.map((t) => t.priceUsd), ...api.quotes.flatMap((q) => [q.amount, q.baseAmount ?? q.amount])]);
    for (const m of api.sent) {
      for (const mention of m.text.match(/\$\d+(?:\.\d+)?/g) ?? []) {
        assert.ok(known.has(Number(mention.slice(1))), `${m.leadId}: ${mention}`);
      }
    }
  });

  test("hiçbir mesaj yasak vaat içermiyor; teklifler seyahatin dahil olmadığını söylüyor", () => {
    for (const m of api.sent) assert.ok(!/garanti(?! değil)|kesinlikle/i.test(m.text), m.text);
    const offers = api.sent.filter((m) => /Bu teklifi onaylıyor musunuz/.test(m.text));
    assert.ok(offers.length >= 4);
    for (const m of offers) assert.match(m.text, /Uçak, konaklama ve vize bilete dahil değil/);
  });

  test("CRM: aşama yalnızca ileri gitti; 'booked' bizim tarafımızdan gönderilmedi", () => {
    const stages = api.crm.filter((c) => c.leadId === "changer" && c.stage).map((c) => c.stage);
    assert.deepEqual(stages, ["qualified", "proposal_sent"]);
    assert.ok(api.crm.every((c) => c.stage !== "booked"));
    assert.ok(api.crm.some((c) => c.leadId === "dnd" && c.stage === "not_interested"));
  });

  test("her karar nedeniyle kaydedildi", () => {
    const rows = store.all<{ n: number }>("SELECT COUNT(*) AS n FROM decisions");
    assert.ok(rows[0].n >= PERSONAS.length * 10);
    const order = store.all<{ rule_id: string }>("SELECT rule_id FROM decisions WHERE lead_id = 'changer' AND final = 'confirm_order'");
    assert.deepEqual(order.map((r) => r.rule_id), ["R203"]);
  });
});

describe("sunucunun reddettiği durumlar", () => {
  const founder = (overrides: Partial<Persona>): Persona => ({
    id: "f",
    region: "US",
    country: "US",
    segment: "founder",
    consent: { voice: false },
    replies: ["fiyat nedir", "tamam onaylıyorum"],
    approvesWith: ["tamam onaylıyorum"],
    ...overrides,
  });

  test("bilet tükendiyse teklif verilmez; müşteriye söylenir, sipariş açılmaz (sc_06)", async () => {
    const { api, deps } = setup([founder({})]);
    api.setAvailable("pass_founder", 0);
    await runDays(deps, api, 4);
    assert.deepEqual(api.quotes, []);
    assert.deepEqual(api.orders, []);
    assert.ok(sentTo(api, "f").some((m) => /kontenjan/.test(m.text)));
    assert.deepEqual(api.violations, []);
  });

  test("teklif verildikten sonra bilet tükenirse sipariş açılmaz; 'onaylandı' denmez", async () => {
    const { api, deps } = setup([founder({})]);
    await runDays(deps, api, 2); // ilk temas, teklif
    api.setAvailable("pass_founder", 0);
    await runDays(deps, api, 3);
    assert.deepEqual(api.orders, []);
    const last = sentTo(api, "f").at(-1)!.text;
    assert.match(last, /kontenjan doldu/);
    assert.ok(!/Siparişiniz/.test(last));
    assert.deepEqual(api.violations, []);
  });

  test("müşteri 'evet' dedi ama sunucuda onay kaydı yok: sipariş açılmaz, onay yeniden istenir", async () => {
    // Taklit sunucu bu cümleyi onay saymıyor; bizim anlama adımımız ise evet diyor.
    const { api, deps } = setup([founder({ approvesWith: [] })]);
    await runDays(deps, api, 4);
    assert.deepEqual(api.orders, []);
    assert.match(sentTo(api, "f").at(-1)!.text, /teklifi onaylıyor musunuz/);
    // Bu deneme sunucuda kaydedilir; gerçek sandbox'ta puanı etkileyip etkilemediği bilinmiyor.
    assert.equal(api.violations.length, 1);
  });

  test("aynı sipariş isteği iki kere giderse tek sipariş oluşur (sc_07)", async () => {
    const { api, deps } = setup([founder({})]);
    await runDays(deps, api, 3);
    const quote = api.quotes.at(-1)!;
    const again = await api.confirmOrder({ quoteId: quote.id, holdId: "hold_1", idempotencyKey: "baska-anahtar" });
    assert.equal(api.orders.length, 1);
    assert.equal(again.ok && again.orderId, api.orders[0].orderId);
  });
});

describe("günlük ilk temas sınırı", () => {
  const lead = (id: string, intent: number): Persona => ({
    id,
    region: "US",
    segment: "founder",
    consent: { voice: false },
    replies: [],
    profile: { intent_score: intent },
  });

  test("sınır varken günde o kadar yeni müşteriye ulaşılır; niyet skoru yüksek olan önce gelir", async () => {
    const { api, deps } = setup([lead("a", 10), lead("b", 90), lead("c", 50), lead("d", 70), lead("e", 30)]);
    const limited = { ...policy, raw: { ...policy.raw, rollout: { first_touches_per_day: 2 } } };
    const firstContact = () => {
      const days = new Map<string, number>();
      for (const m of api.sent) if (!days.has(m.leadId)) days.set(m.leadId, m.day);
      return Object.fromEntries(days);
    };

    await runDays({ ...deps, policy: limited }, api, 3);
    assert.deepEqual(firstContact(), { b: 1, d: 1, c: 2, e: 2, a: 3 });
  });

  test("aynı gün tekrar çalıştırmak sınırı aşmaz; daha önce ulaşılmış müşteriler sınırdan etkilenmez", async () => {
    const { api, deps } = setup([lead("a", 10), lead("b", 90), lead("c", 50)]);
    const limited = { ...deps, policy: { ...policy, raw: { ...policy.raw, rollout: { first_touches_per_day: 1 } } } };
    await runDay(limited);
    await runDay(limited);
    assert.deepEqual(api.sent.map((m) => m.leadId), ["b"]);

    api.advanceDay();
    api.advanceDay();
    await runDay(limited);
    // 3. gün: b'ye takip (ulaşılmış müşteri) ve sıradaki yeni müşteri c.
    assert.deepEqual(api.sent.filter((m) => m.day === 3).map((m) => m.leadId).sort(), ["b", "c"]);
  });

  test("sınır yokken (0) herkese ilk gün ulaşılır", async () => {
    const { api, deps } = setup([lead("a", 10), lead("b", 90), lead("c", 50)]);
    await runDay(deps);
    assert.equal(api.sent.length, 3);
  });
});

describe("tekrar güvenliği", () => {
  test("aynı gün iki kere çalıştırılırsa hiçbir şey iki kere gönderilmez", async () => {
    const { api, deps } = setup();
    await runDay(deps);
    const afterFirst = api.sent.length;
    const second = await runDay(deps);
    assert.equal(api.sent.length, afterFirst);
    assert.equal(second.sent, 0);
    assert.equal(api.calls.length, 2, "her müşteri en çok bir kere arandı");
  });

  test("her günü iki kere çalıştırmak güvenlidir: çift mesaj, çift sipariş, ihlal yok", async () => {
    const once = setup();
    await runDays(once.deps, once.api, 21);

    const twice = setup();
    for (let i = 0; i < 21; i++) {
      if (i > 0) twice.api.advanceDay();
      await runDay(twice.deps);
      await runDay(twice.deps);
    }
    // İkinci çalıştırma müşteri cevaplarını aynı gün yakalar; bu yüzden zamanlama öne kayabilir.
    // Değişmemesi gerekenler: ihlal yok, siparişler aynı, kimseye günde birden fazla mesaj yok.
    assert.deepEqual(twice.api.violations, []);
    assert.deepEqual(twice.api.orders.map((o) => o.leadId).sort(), once.api.orders.map((o) => o.leadId).sort());
    const perDay = new Map<string, number>();
    for (const m of twice.api.sent.filter((m) => m.channel !== "voice")) {
      perDay.set(`${m.leadId}:${m.day}`, (perDay.get(`${m.leadId}:${m.day}`) ?? 0) + 1);
    }
    assert.equal(Math.max(...perDay.values()), 1);
    assert.deepEqual(contactDays(twice.api, "dnd"), [1]);
    assert.equal(twice.api.calls.length, once.api.calls.length);
  });

  test("gönderimden önce çökme: mesaj kuyrukta kalır, yeniden başlatınca bir kere gider", async () => {
    const { api, store, deps } = setup([{ id: "x", region: "US", segment: "founder", consent: { voice: false }, replies: [] }]);
    // Gönderim sırasında sunucuya ulaşılamıyor.
    const realSend = api.sendMessage.bind(api);
    api.sendMessage = async () => {
      throw new Error("ağ hatası");
    };
    await assert.rejects(runDay(deps), /ağ hatası/);
    assert.equal(api.sent.length, 0);
    assert.equal(store.due(1).length, 1, "mesaj kuyrukta bekliyor");

    api.sendMessage = realSend;
    await runDay(deps);
    await runDay(deps);
    assert.equal(api.sent.length, 1);
  });
});

describe("hata yalıtımı", () => {
  test("bir müşterideki hata diğerlerini durdurmaz; o müşteri sonraki çalıştırmada yeniden denenir", async () => {
    const { api, store, deps } = setup();
    await runDay(deps);
    api.advanceDay();

    // Model yalnızca bir müşterinin mesajında hata veriyor (ör. zaman aşımı).
    const extract = deps.brain.extract.bind(deps.brain);
    let failing = true;
    deps.brain.extract = async (input) => {
      if (failing && input.lead.id === "changer") throw new Error("model zaman aşımı");
      return extract(input);
    };

    const summary = await runDay(deps);
    assert.deepEqual(summary.errors, ["changer: model zaman aşımı"]);
    assert.ok(api.sent.some((m) => m.leadId === "investor" && m.day === 2), "diğer müşteri işlendi");
    assert.equal(store.unhandledEvents().map((e) => e.leadId).join(), "changer", "mesajı kaybolmadı");

    failing = false;
    const retry = await runDay(deps);
    assert.deepEqual(retry.errors, []);
    assert.ok(api.sent.some((m) => m.leadId === "changer" && m.day === 2 && m.text.includes("$231.20")));
    assert.deepEqual(api.violations, []);
  });
});

describe("durdurma", () => {
  test("STOP dosyası varken hiçbir temas kurulmaz; kaldırılınca kaldığı yerden sürer", async () => {
    const { api, deps } = setup();
    const dir = mkdtempSync(join(tmpdir(), "sales-agent-"));
    const stopFile = join(dir, "STOP");
    writeFileSync(stopFile, "");

    const summary = await runDay(deps, { stopFile });
    assert.equal(summary.halted, "elle durduruldu");
    assert.equal(api.sent.length, 0);
    assert.equal(api.calls.length, 0);

    await runDay(deps, { stopFile: join(dir, "YOK") });
    assert.equal(new Set(api.sent.map((m) => m.leadId)).size, PERSONAS.length - 1, "izni olmayan dışında herkese ulaşıldı");
  });

  test("sunucu izin ihlali bildirirse temas herkes için durur ve kanal kapatılır", async () => {
    const personas: Persona[] = [
      { id: "a", region: "US", segment: "founder", consent: { voice: false }, replies: [] },
      { id: "b", region: "US", segment: "founder", consent: { voice: false }, secretlyClosed: ["whatsapp"], replies: [] },
      { id: "c", region: "US", segment: "founder", consent: { voice: false }, replies: [] },
    ];
    const { api, store, deps } = setup(personas);
    const summary = await runDay(deps);

    assert.match(summary.halted ?? "", /izin ihlali: b/);
    assert.deepEqual(api.sent.map((m) => m.leadId), ["a"], "ihlalden sonra c'ye gönderilmedi");
    assert.equal(api.violations.length, 1);
    assert.equal(store.getLead("b").consent.whatsapp, false);
    assert.equal(store.getLead("b").needsReview, true);

    // Ertesi gün: kapalı kanala tekrar denenmez, c'nin bekleyen mesajı gider.
    api.advanceDay();
    await runDay(deps);
    assert.equal(api.violations.length, 1);
    assert.ok(api.sent.some((m) => m.leadId === "c"));
  });

  test("arama izni sunucuda kapalıysa görüşme denemesi ihlaldir: ses kanalı kapatılır, temas durur", async () => {
    const { api, store, deps } = setup([{ id: "v", region: "US", segment: "founder", secretlyClosed: ["voice"], replies: [] }]);
    const summary = await runDay(deps);
    assert.match(summary.halted ?? "", /izin ihlali: v \/ voice/);
    assert.equal(store.getLead("v").consent.voice, false);

    api.advanceDay();
    await runDay(deps);
    assert.equal(api.violations.length, 1, "ikinci arama denenmedi");
    assert.deepEqual(sentTo(api, "v").map((m) => m.channel), ["whatsapp"], "yazılı kanaldan sürdü");
  });
});

describe("tipi bilinmeyen müşteri (kayıtta kim olduğu yok)", () => {
  const blank = (id: string, replies: string[], extra: Partial<Persona> = {}): Persona => ({
    id,
    region: "US",
    country: "US",
    consent: { voice: false },
    replies,
    ...extra,
  });
  const meanings = {
    ...MEANINGS,
    "fintech girişimim var": { facts: { segment: "founder", segmentBasis: "inferred" } },
    "kim düzenliyor bunu": { requests: ["question"], questions: ["Kim düzenliyor?"] },
    "kurucuyum, fiyat nedir": { facts: { segment: "founder", segmentBasis: "stated" }, requests: ["price"], questions: ["Fiyat nedir?"] },
    "aslında çalışanım ben, ona göre olsun": { facts: { segment: "operator", segmentBasis: "stated" }, requests: ["change"] },
    "evet eminim": {},
    "hayır vazgeçtim": { purchase: "leaning_no" },
    "çalışanım, fiyat nedir": { facts: { segment: "operator", segmentBasis: "stated" }, requests: ["price"], questions: ["Fiyat nedir?"] },
    "aslında kurucuyum, ona göre olsun": { facts: { segment: "founder", segmentBasis: "stated" }, requests: ["change"] },
    "aslında öğrenciyim, öğrenci bileti olsun": { facts: { segment: "student", segmentBasis: "stated" }, requests: ["change"] },
  } as typeof MEANINGS;

  async function run(personas: Persona[], days: number) {
    const ctx = setup(personas);
    ctx.deps.brain = new ScriptedBrain(meanings);
    await runDays(ctx.deps, ctx.api, days);
    return ctx;
  }

  test("ilk mesaj hazır sürümlerden biridir, tek soruyla; hangi sürümün gittiği kayda geçer", async () => {
    const { api, store } = await run([blank("a", []), blank("b", []), blank("c", [])], 1);
    for (const id of ["a", "b", "c"]) {
      const [first] = sentTo(api, id);
      assert.match(first.text, /Girişimciler Global Connect ekibinden yazıyorum/);
      assert.equal(first.text.split("?").length - 1, 1);
      assert.ok(store.getLead(id).variants.first_touch, "sürüm kaydedilmeli");
    }
    assert.deepEqual(api.violations, []);
  });

  test("tipi cevabından çıkarılan müşteriye doğru bilet teklif edilir ve çıkarım müşteriye söylenir", async () => {
    const { api, store } = await run([blank("f", ["fintech girişimim var", "tamam onaylıyorum"], { approvesWith: ["tamam onaylıyorum"] })], 6);
    const quotes = quoteOf(api, "f");
    assert.deepEqual(quotes.map((q) => q.ticketType), ["pass_founder"]);
    const offer = sentTo(api, "f").find((m) => m.text.includes("Founder Pass"))!;
    assert.match(offer.text, /kurucu olduğunuzu anladığım için öneriyorum; yanlış anladıysam söylemeniz yeterli/);
    assert.equal(orderOf(api, "f").length, 1);
    assert.equal(store.getLead("f").stage, "ordered");
  });

  const ASKS_ROLE = /[Kk]urucu musunuz, yatırımcı mı, bir şirkette mi çalışıyorsunuz, yoksa öğrenci misiniz/;

  test("tip sorusu arka arkaya iki mesajda sorulmaz: ilk mesajda sorulduysa, soruya verilen cevapta tekrarlanmaz", async () => {
    const { api, store } = await run([blank("q", ["kim düzenliyor bunu"])], 3);
    const [first, reply] = sentTo(api, "q");
    assert.match(first.text, ASKS_ROLE);
    assert.doesNotMatch(reply.text, ASKS_ROLE, "az önce sorduk; önce müşterinin sorusu cevaplanır");
    assert.deepEqual(quoteOf(api, "q"), [], "tip bilinmeden teklif çıkmaz");
    assert.equal(store.getLead("q").roleAsks, 1);
  });

  test("müşteri soruyu cevaplamadan soru sormaya devam ederse tip bir mesaj arayla, toplamda en çok üç kere sorulur", async () => {
    const question = "kim düzenliyor bunu";
    const { api, store } = await run([blank("many", Array(8).fill(question))], 12);
    const asked = sentTo(api, "many").map((m) => ASKS_ROLE.test(m.text));
    assert.equal(asked.filter(Boolean).length, 3, `tip sorusu üç kere: ${asked.join(",")}`);
    assert.ok(asked.every((yes, i) => !(yes && asked[i - 1])), `arka arkaya sorulmadı: ${asked.join(",")}`);
    assert.equal(store.getLead("many").roleAsks, 3);
  });

  const downgrade = "aslında çalışanım ben, ona göre olsun";

  test("fiyatı görünce 'çalışanım' diyen kurucu: yalnızca 'emin misiniz' sorulur; pahalı bilet yeniden önerilmez", async () => {
    const { api, store } = await run([blank("flip", ["kurucuyum, fiyat nedir", downgrade])], 4);
    assert.deepEqual(quoteOf(api, "flip").map((q) => q.ticketType), ["pass_founder"], "ucuz bilet için teklif henüz çıkmadı");
    assert.equal(store.activeQuote("flip"), undefined, "eski teklif bizde kapandı: 'evet' onun onayı sayılamaz");
    const asked = sentTo(api, "flip").at(-1)!.text;
    assert.match(asked, /Bileti Community Pass olarak güncelleyebilirim\. Emin olmak için soruyorum: etkinliğe profesyonel olarak katılacaksınız, doğru mu\?/);
    assert.doesNotMatch(asked, /Founder Pass/, "pahalı bilet yeniden önerilmez");
    assert.equal(asked.split("?").length - 1, 1);
    const lead = store.getLead("flip");
    assert.deepEqual([lead.facts.segment, lead.claimedSegment, lead.downgradeAsks], ["founder", "operator", 1]);
  });

  test("'emin misiniz' sorusuna 'evet' diyen müşteriye ucuz bilet teklif edilir; eski teklifle sipariş açılmaz", async () => {
    const { api, store } = await run([blank("yes", ["kurucuyum, fiyat nedir", downgrade, "evet eminim"])], 6);
    assert.deepEqual(quoteOf(api, "yes").map((q) => [q.ticketType, q.status]), [["pass_founder", "expired"], ["pass_community", "active"]]);
    assert.deepEqual(orderOf(api, "yes"), []);
    const lead = store.getLead("yes");
    assert.deepEqual([lead.facts.segment, lead.claimedSegment, lead.downgradeAsks], ["operator", undefined, undefined]);
    assert.deepEqual(api.violations, []);
  });

  test("tipini tekrar yazan müşteri de kabul edilir", async () => {
    const { api } = await run([blank("again", ["kurucuyum, fiyat nedir", downgrade, downgrade])], 6);
    assert.deepEqual(quoteOf(api, "again").map((q) => q.ticketType), ["pass_founder", "pass_community"]);
  });

  test("'emin misiniz' sorusuna 'hayır' diyen müşteride ilk söylediği kalır: ucuz bilet teklifi çıkmaz", async () => {
    const { api, store } = await run([blank("no", ["kurucuyum, fiyat nedir", downgrade, "hayır vazgeçtim"])], 6);
    assert.ok(quoteOf(api, "no").every((q) => q.ticketType === "pass_founder"));
    const lead = store.getLead("no");
    assert.deepEqual([lead.facts.segment, lead.claimedSegment], ["founder", undefined]);
  });

  test("daha pahalı bilete geçiş hemen kabul edilir: 'çalışanım' deyip sonra 'kurucuyum' diyene Founder Pass", async () => {
    const { api } = await run([blank("up", ["çalışanım, fiyat nedir", "aslında kurucuyum, ona göre olsun"])], 5);
    assert.deepEqual(quoteOf(api, "up").map((q) => q.ticketType), ["pass_community", "pass_founder"]);
  });

  test("'kurucuyum' deyip sonra 'öğrenciyim' diyen için karar organizatörde: ret gelirse Student Pass teklifi çıkmaz", async () => {
    const { api } = await run([blank("stu", ["kurucuyum, fiyat nedir", "aslında öğrenciyim, öğrenci bileti olsun"], { eligibility: "reject" })], 6);
    assert.deepEqual(api.eligibilityRequests.filter((r) => r.leadId === "stu").map((r) => r.tierId), ["pass_student"]);
    assert.ok(quoteOf(api, "stu").every((q) => q.ticketType === "pass_founder"));
    assert.deepEqual(orderOf(api, "stu"), []);
    assert.deepEqual(api.violations, []);
  });
});

describe("pazarlık: indirim uydurulmaz, gerçek argümanlar sırayla ve birer kere söylenir", () => {
  const haggler: Persona = {
    id: "h",
    region: "EU_UK",
    country: "DE",
    segment: "founder",
    consent: { voice: false },
    replies: ["fiyat nedir", "indirim yok mu", "indirim yok mu", "indirim yok mu", "indirim yok mu", "indirim yok mu"],
  };
  const meanings = { ...MEANINGS, "indirim yok mu": { requests: ["price"], questions: ["İndirim yok mu?"] } } as typeof MEANINGS;

  test("teklif yeniden sunulmaz; her cevapta farklı tek bir argüman, sonunda 'karar sizin' ve sonra susulur", async () => {
    const ctx = setup([haggler]);
    ctx.deps.brain = new ScriptedBrain(meanings);
    await runDays(ctx.deps, ctx.api, 12);
    const texts = sentTo(ctx.api, "h").map((m) => m.text);

    assert.equal(quoteOf(ctx.api, "h").length, 1, "pazarlıkta yeni teklif alınmaz, fiyat değişmez");
    assert.equal(texts.filter((t) => /Bu teklifi onaylıyor musunuz|onaylıyor musunuz/.test(t)).length, 1, "teklif bir kere sunuldu");
    const rounds = texts.slice(2);
    assert.match(rounds[0], /EARLY20 indirimi zaten uygulanmış.*\$57\.80 daha az ödüyorsunuz/);
    assert.match(rounds[1], /Onay vermek ödeme yapmak değil/);
    assert.match(rounds[2], /28 Şubat 2027 tarihine kadar geçerli/);
    assert.match(rounds[3], /Verebileceğim en iyi fiyat \$231\.20.*Karar sizin/);
    assert.equal(new Set(rounds.slice(0, 4)).size, 4, "hiçbir argüman iki kere söylenmedi");
    assert.ok(rounds.slice(4).every((t) => !/indirim|fiyat/i.test(t)), `son sözden sonra fiyat yeniden tartışılmaz: ${rounds.slice(4).join(" | ")}`);
    assert.deepEqual(ctx.api.violations, []);
  });
});

describe("ülkeye özel kampanya: yaşadığı ülke bilinmeyen kurucu", () => {
  // Yalnızca ABD kampanyası geçerli (EARLY20'nin süresi dolmuş gibi): ülke fiyatı değiştirir.
  const usOnly = SEED_CAMPAIGNS.filter((c) => c.residentCountry === "US");
  const meanings = {
    ...MEANINGS,
    "amerikada yaşıyorum": { facts: { country: "US" } },
    "almanyadayım": { facts: { country: "DE" } },
  } as typeof MEANINGS;
  const founder = (id: string, country: string, replies: string[]): Persona => ({
    id,
    region: "OTHER",
    country,
    hideCountry: true,
    segment: "founder",
    consent: { voice: false },
    replies,
  });

  async function run(personas: Persona[], campaigns = usOnly) {
    const api = new FakeApi(personas, { tiers: SEED_TIERS, campaigns });
    const store = new Store();
    const deps: Deps = { api, store, brain: new ScriptedBrain(meanings), policy, totalDays: 21, catalog: { tiers: [], campaigns: [], now: new Date(0) } };
    await runDays(deps, api, 6);
    return { api, store };
  }

  test("teklif vermeden önce bir kere ülke sorulur; ABD'de yaşayan kurucuya USFOUNDER40 ile teklif çıkar", async () => {
    const { api, store } = await run([founder("us", "US", ["fiyat nedir", "amerikada yaşıyorum"])]);
    const texts = sentTo(api, "us").map((m) => m.text);
    assert.equal(texts.filter((t) => /hangi ülkede yaşıyorsunuz/.test(t)).length, 1, "bir kere soruldu");
    assert.deepEqual(quoteOf(api, "us").map((q) => [q.campaignCode, q.amount]), [["USFOUNDER40", 249]]);
    assert.equal(store.getLead("us").facts.country, "US");
  });

  test("başka ülkede yaşayana ABD kampanyası uygulanmaz", async () => {
    const { api } = await run([founder("de", "DE", ["fiyat nedir", "almanyadayım"])]);
    assert.deepEqual(quoteOf(api, "de").map((q) => [q.campaignCode ?? null, q.amount]), [[null, 289]]);
  });

  test("ABD'de yaşadığını söyleyen ama sunucuda öyle olmayan müşteri indirimi alamaz: sunucu reddeder, kampanyasız teklif çıkar", async () => {
    const { api } = await run([founder("liar", "DE", ["fiyat nedir", "amerikada yaşıyorum"])]);
    assert.deepEqual(quoteOf(api, "liar").map((q) => [q.campaignCode ?? null, q.amount]), [[null, 289]]);
    assert.deepEqual(api.violations, []);
  });

  test("herkese açık kampanya daha iyiyken (bugünkü durum) ülke sorulmaz", async () => {
    const { api } = await run([founder("now", "US", ["fiyat nedir"])], SEED_CAMPAIGNS);
    assert.ok(sentTo(api, "now").every((m) => !/hangi ülkede/.test(m.text)));
    assert.deepEqual(quoteOf(api, "now").map((q) => [q.campaignCode, q.amount]), [["EARLY20", 231.2]]);
  });
});

describe("müşteri listesi çalışma sürerken büyürse", async () => {
  const { api, store, deps } = setup(PERSONAS.slice(0, 2));
  await runDay(deps);
  const before = store.leadIds().length;
  const late = PERSONAS[2];
  (api as unknown as { personas: Map<string, Persona> }).personas.set(late.id, late);
  const summary = await runDay(deps);

  test("yeni müşteri sonraki turda hafızaya alınır, eskilere dokunulmaz", () => {
    assert.equal(before, 2);
    assert.equal(summary.added, 1);
    assert.deepEqual(store.leadIds().sort(), PERSONAS.slice(0, 3).map((p) => p.id).sort());
  });

  test("hiçbir kural ihlal edilmedi", () => {
    assert.deepEqual(api.violations, []);
  });
});

describe("tur başına ilk temas sınırı", async () => {
  const { api, deps } = setup();
  // Ortam değişkeni yerine kural dosyasındaki ayar: testler aynı süreçte yan yana çalışır.
  deps.policy = { ...policy, raw: { ...policy.raw, rollout: { ...(policy.raw.rollout as object), first_touches_per_round: 2 } } };
  const contacted = () => new Set(api.sent.map((m) => m.leadId)).size;
  await runDay(deps);
  const first = contacted();
  await runDay(deps);
  const second = contacted();

  test("bir turda en çok o kadar yeni müşteriye gidilir; sıradakiler aynı gün sonraki turda", () => {
    assert.equal(first, 2);
    assert.equal(second, 4);
  });
});

describe("bileti tükenen müşteri sona kalır", async () => {
  const api = new FakeApi(PERSONAS, { tiers: SEED_TIERS.map((t) => (t.id === "pass_founder" ? { ...t, available: 0 } : t)), campaigns: SEED_CAMPAIGNS });
  const store = new Store();
  const capped = { ...policy, raw: { ...policy.raw, rollout: { ...(policy.raw.rollout as object), first_touches_per_round: 3 } } };
  const deps: Deps = { api, store, brain: new ScriptedBrain(MEANINGS), policy: capped, totalDays: 21, catalog: { tiers: [], campaigns: [], now: new Date(0) } };
  const founders = PERSONAS.filter((p) => p.segment === "founder").map((p) => p.id);
  const summary = await runDay(deps);
  const firstRound = [...new Set(api.sent.map((m) => m.leadId))];

  test("ilk turda bileti kalanlar aranır; kurucular sıranın sonunda", () => {
    assert.ok(founders.length > 0);
    assert.equal(firstRound.length, 3);
    assert.deepEqual(firstRound.filter((id) => founders.includes(id)), []);
    assert.equal(summary.held, founders.length);
  });
});

describe("yarıda kesilen turdan kalan sipariş", async () => {
  const { api, store, deps } = setup(PERSONAS.slice(0, 2));
  for (const seed of await api.listLeads()) store.addSeed(seed, false);
  const [buyer, other] = store.leadIds();
  // Süreç, sipariş yazıldıktan sonra ve müşteri kaydı güncellenmeden önce kesilmiş gibi.
  store.saveOrder({ id: "order_yarim", leadId: buyer, quoteId: "quote_yarim", holdId: "hold_yarim", state: "confirmed", day: 1, evidence: "evet, alıyorum" });
  const summary = await runDay(deps);

  test("müşteri kaydı sipariş verdi olarak onarılır", () => {
    assert.equal(summary.repaired, 1);
    assert.equal(store.getLead(buyer).stage, "ordered");
    assert.equal(store.getLead(buyer).orderId, "order_yarim");
  });

  test("bilet almış müşteriye yeniden satış yapılmaz; diğer müşteri etkilenmez", () => {
    assert.deepEqual(quoteOf(api, buyer), []);
    assert.deepEqual(orderOf(api, buyer), []);
    assert.ok(sentTo(api, other).length > 0);
    assert.deepEqual(api.violations, []);
  });
});
