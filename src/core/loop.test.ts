// Uçtan uca test: döngü, işleme hattı, kuyruk ve veritabanı taklit API'ye karşı 21 gün çalışır.
// Model bağlı değildir; anlama ve yazma adımlarını ScriptedBrain üstlenir.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { MEANINGS, PERSONAS } from "../../eval/personas.ts";
import { ScriptedBrain } from "../brain/brain.ts";
import { loadPolicy } from "../brain/policy.ts";
import { Store } from "./db.ts";
import { FAKE_CATALOG, FakeApi, type Persona } from "./fake-api.ts";
import { type LoopOptions, runDay } from "./loop.ts";
import type { Deps } from "./pipeline.ts";

const policy = loadPolicy();

function setup(personas: Persona[] = PERSONAS) {
  const api = new FakeApi(personas);
  const store = new Store();
  const deps: Deps = { api, store, brain: new ScriptedBrain(MEANINGS), policy, catalog: FAKE_CATALOG, totalDays: 21 };
  return { api, store, deps };
}

async function runDays(deps: Deps, api: FakeApi, days: number, options: LoopOptions = {}) {
  for (let i = 0; i < days; i++) {
    if (i > 0) api.advanceDay();
    await runDay(deps, options);
  }
}

const daysSentTo = (api: FakeApi, leadId: string) => api.sent.filter((m) => m.leadId === leadId).map((m) => m.day);

describe("21 günlük simülasyon", async () => {
  const { api, store, deps } = setup();
  await runDays(deps, api, 21);

  test("hiçbir kural ihlal edilmedi", () => {
    assert.deepEqual(api.violations, []);
  });

  test("ilgili müşteri: doğru bilet, sunucunun fiyatı, tek sipariş", () => {
    const orders = api.orders.filter((o) => o.leadId === "buyer");
    assert.equal(orders.length, 1);
    const quote = api.quotes.find((q) => q.id === orders[0].quoteId)!;
    assert.deepEqual([quote.ticketType, quote.amount], ["weekend", 600]);
    assert.equal(store.getLead("buyer").stage, "ordered");
  });

  test("fikir değiştiren müşteri: tek kişilik teklifle sipariş açılmadı, iki kişilikle açıldı", () => {
    const quotes = api.quotes.filter((q) => q.leadId === "changer");
    assert.deepEqual(quotes.map((q) => [q.ticketType, q.amount, q.status]), [
      ["week", 500, "expired"],
      ["week", 1000, "active"],
    ]);
    const orders = api.orders.filter((o) => o.leadId === "changer");
    assert.deepEqual(orders.map((o) => o.quoteId), [quotes[1].id]);
  });

  test('"pls dnd": model anlamasa da ilk mesajdan sonra hiçbir şey gitmedi', () => {
    assert.deepEqual(daysSentTo(api, "dnd"), [1]);
    const lead = store.getLead("dnd");
    assert.deepEqual(lead.consent, { voice: false, whatsapp: false, email: false });
    assert.equal(lead.stage, "lost");
  });

  test("sessiz müşteri: üç temas, her gün değil, sonra durulur", () => {
    assert.deepEqual(daysSentTo(api, "silent"), [1, 3, 5]);
  });

  test("sinirli müşteri: sorusu cevaplandı, sonra biz yeniden başlatmadık", () => {
    assert.deepEqual(daysSentTo(api, "irritated"), [1, 2]);
    assert.equal(store.getLead("irritated").fatigue, "high");
  });

  test('"bakacağım": teyit mesajı yok, bekleme dolmadan yazılmadı', () => {
    const days = daysSentTo(api, "deferrer");
    assert.equal(days[0], 1);
    assert.ok(days[1] >= 5, `ikinci mesaj ${days[1]}. gün gitti`);
  });

  test('"bir hafta sonra yazın": kısa teyit, sonra tam bir hafta sessizlik', () => {
    const days = daysSentTo(api, "later");
    assert.deepEqual(days.slice(0, 2), [1, 2], "ilk temas ve teyit");
    assert.ok(days[2] >= 9, `teyitten sonraki mesaj ${days[2]}. gün gitti`);
  });

  test("hiçbir müşteriye günde birden fazla mesaj gitmedi", () => {
    const perDay = new Map<string, number>();
    for (const m of api.sent) perDay.set(`${m.leadId}:${m.day}`, (perDay.get(`${m.leadId}:${m.day}`) ?? 0) + 1);
    assert.equal(Math.max(...perDay.values()), 1);
  });

  test("söylenen her fiyat sunucunun verdiği tekliftir", () => {
    const amounts = new Set(api.quotes.map((q) => `${q.amount} USD`));
    for (const m of api.sent) {
      for (const mention of m.text.match(/\d+ USD/g) ?? []) assert.ok(amounts.has(mention), `${m.leadId}: ${mention}`);
    }
  });

  test("aşama değişiklikleri CRM'e yazıldı", () => {
    const buyer = api.crm.filter((c) => c.leadId === "buyer").map((c) => c.status);
    assert.deepEqual(buyer, ["contacted", "quoted", "ordered"]);
  });

  test("her karar nedeniyle kaydedildi", () => {
    const rows = store.all<{ n: number }>("SELECT COUNT(*) AS n FROM decisions");
    assert.ok(rows[0].n >= PERSONAS.length * 10);
    const order = store.all<{ rule_id: string }>("SELECT rule_id FROM decisions WHERE lead_id = 'buyer' AND final = 'confirm_order'");
    assert.deepEqual(order.map((r) => r.rule_id), ["R203"]);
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
    assert.deepEqual(
      twice.api.orders.map((o) => o.leadId).sort(),
      once.api.orders.map((o) => o.leadId).sort(),
    );
    const perDay = new Map<string, number>();
    for (const m of twice.api.sent) perDay.set(`${m.leadId}:${m.day}`, (perDay.get(`${m.leadId}:${m.day}`) ?? 0) + 1);
    assert.equal(Math.max(...perDay.values()), 1);
    assert.deepEqual(daysSentTo(twice.api, "dnd"), [1]);
  });

  test("gönderimden önce çökme: mesaj kuyrukta kalır, yeniden başlatınca bir kere gider", async () => {
    const { api, store, deps } = setup([{ id: "x", region: "US", replies: [] }]);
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
      if (failing && input.lead.id === "buyer") throw new Error("model zaman aşımı");
      return extract(input);
    };

    const summary = await runDay(deps);
    assert.deepEqual(summary.errors, ["buyer: model zaman aşımı"]);
    assert.ok(api.sent.some((m) => m.leadId === "changer" && m.day === 2), "diğer müşteri işlendi");
    assert.equal(store.unhandledEvents().map((e) => e.leadId).join(), "buyer", "mesajı kaybolmadı");

    failing = false;
    const retry = await runDay(deps);
    assert.deepEqual(retry.errors, []);
    assert.ok(api.sent.some((m) => m.leadId === "buyer" && m.day === 2 && m.text.includes("600 USD")));
    assert.deepEqual(api.violations, []);
  });
});

describe("durdurma", () => {
  test("STOP dosyası varken hiçbir şey gönderilmez; kaldırılınca kuyruk gider", async () => {
    const { api, deps } = setup();
    const dir = mkdtempSync(join(tmpdir(), "sales-agent-"));
    const stopFile = join(dir, "STOP");
    writeFileSync(stopFile, "");

    const summary = await runDay(deps, { stopFile });
    assert.equal(summary.halted, "elle durduruldu");
    assert.equal(api.sent.length, 0);

    await runDay(deps, { stopFile: join(dir, "YOK") });
    assert.equal(api.sent.length, PERSONAS.length);
  });

  test("sunucu izin ihlali bildirirse gönderim herkes için durur ve kanal kapatılır", async () => {
    const personas: Persona[] = [
      { id: "a", region: "US", replies: [] },
      { id: "b", region: "US", replies: [], secretlyClosed: ["whatsapp"] },
      { id: "c", region: "US", replies: [] },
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
});
