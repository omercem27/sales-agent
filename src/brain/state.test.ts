import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Lead, Understanding } from "../types.ts";
import { loadPolicy } from "./policy.ts";
import {
  absorb,
  afterAction,
  applyEffects,
  buildState,
  factsComplete,
  initialFromCrm,
  quantityOf,
  segmentOf,
  primaryCondition,
  primaryRequest,
  withObligations,
  languageOf,
} from "./state.ts";

const policy = loadPolicy();

const lead = (partial: Partial<Lead> = {}): Lead => ({
  id: "l1",
  region: "EU_UK",
  stage: "contacted",
  facts: { objections: [] },
  readiness: "mid",
  fatigue: "normal",
  consent: { voice: true, whatsapp: true, email: true },
  cadence: "normal",
  objectionsHandled: [],
  clarifyAsked: false,
  engaged: true,
  guarded: false,
  offersMade: 0,
  needsReview: false,
  variants: {},
  ...partial,
});

const understood = (partial: Partial<Understanding> = {}): Understanding => ({
  quality: "clear",
  purchase: "no_signal",
  refersToQuote: "not_about_purchase",
  conditions: [],
  contact: "no_request",
  requests: [],
  questions: [],
  tone: "neutral",
  language: "tr",
  facts: {},
  evidence: {},
  ...partial,
});

const ctx = { today: 5, totalDays: 21, event: "customer_message", quote: "active", channel: "whatsapp" } as const;
const effectCtx = (u?: Understanding) => ({ policy, today: 5, channel: "whatsapp" as const, understanding: u });
const effects = (e: Record<string, unknown>) => ({ effects: [{ ruleId: "TEST", effects: e }] });

describe("listeden tabloya giren değer", () => {
  test("değişiklik isteği, sırası ne olursa olsun fiyat sorusunun önündedir", () => {
    assert.equal(primaryRequest({ requests: ["price", "change"] }), "change");
    assert.equal(primaryRequest({ requests: ["question", "price"] }), "price");
    assert.equal(primaryRequest({ requests: [] }), "no_request");
    assert.equal(primaryRequest({ requests: ["question", "privacy"] }), "privacy");
  });

  test("koşullarda fiyat öndedir", () => {
    assert.equal(primaryCondition({ conditions: ["approval", "price"] }), "price");
    assert.equal(primaryCondition({ conditions: [] }), "no_condition");
  });
});

describe("durum", () => {
  test("bilgi tamlığı müşterinin tipine bakar: tip biliniyorsa bilet seçilebilir", () => {
    assert.equal(factsComplete({ segment: "founder", facts: { objections: [] } }), true);
    assert.equal(factsComplete({ facts: { objections: [], segment: "student" } }), true);
    assert.equal(factsComplete({ facts: { objections: [], teamSize: 2, availableDays: ["sat"] } }), false);
  });

  test("müşterinin kendi söylediği tip, CRM'deki kaydın önüne geçer; adet bilinmiyorsa birdir", () => {
    assert.equal(segmentOf({ segment: "founder", facts: { objections: [], segment: "investor" } }), "investor");
    assert.equal(segmentOf({ segment: "founder", facts: { objections: [] } }), "founder");
    assert.equal(quantityOf({ facts: { objections: [] } }), 1);
    assert.equal(quantityOf({ facts: { objections: [], teamSize: 3 } }), 3);
  });

  test("başlangıç aşaması CRM'deki aşamadan gelir", () => {
    assert.deepEqual(initialFromCrm(undefined), { stage: "new", engaged: false, readiness: "low", orderId: undefined });
    assert.equal(initialFromCrm("interested").stage, "contacted");
    assert.equal(initialFromCrm("proposal_sent").stage, "discovered");
    assert.equal(initialFromCrm("not_interested").stage, "lost");
    // Siparişi olan müşteriye yeniden satış yapılmaz.
    assert.deepEqual([initialFromCrm("booked").stage, initialFromCrm("booked").orderId], ["ordered", "crm"]);
    // "Booked" görünüyor ama sunucuda sipariş yok: satış bitmemiş, sıcak aday.
    assert.deepEqual([initialFromCrm("booked", false).stage, initialFromCrm("booked", false).orderId], ["discovered", undefined]);
    // Aşama ne olursa olsun sunucuda sipariş varsa yeniden satılmaz.
    assert.deepEqual([initialFromCrm("interested", true).stage, initialFromCrm("interested", true).orderId], ["ordered", "crm"]);
  });

  test("üretilen durum karar tablosunun bütün boyutlarını taşır", () => {
    const state = buildState(lead(), ctx, understood());
    assert.deepEqual(Object.keys(state).sort(), Object.keys(policy.dimensions).sort());
    for (const [dim, value] of Object.entries(state)) {
      assert.ok(policy.dimensions[dim].includes(value), `${dim}=${value}`);
    }
  });

  test("itiraz türü ayrı izlenir: tarih karşılandı diye fiyat denenmiş sayılmaz", () => {
    const l = lead({ objectionsHandled: ["dates"] });
    assert.equal(buildState(l, ctx, understood({ conditions: ["dates"] })).objection_tried, "already");
    assert.equal(buildState(l, ctx, understood({ conditions: ["price"] })).objection_tried, "not_yet");
  });

  test("gün sayacı: erken, orta, son", () => {
    const at = (today: number) => buildState(lead(), { ...ctx, today }, understood()).days_left;
    assert.deepEqual([1, 7, 8, 16, 17, 21].map(at), ["early", "early", "mid", "mid", "late", "late"]);
  });

  test("müşteri konuşunca ve tipi belliyse aşama ilerler; anlaşılır mesaj netleştirme sayacını sıfırlar", () => {
    const unknown = absorb(lead({ clarifyAsked: true, engaged: false }), understood({ facts: { teamSize: 2 } }));
    assert.equal(unknown.stage, "contacted", "tipi bilinmiyor");
    assert.equal(unknown.clarifyAsked, false);
    assert.equal(unknown.readiness, "mid");
    const known = absorb(unknown, understood({ facts: { segment: "founder" } }));
    assert.deepEqual([known.stage, known.readiness], ["discovered", "high"]);
    assert.equal(known.facts.teamSize, 2, "önceki bilgi korunur");
  });

  test("tipi CRM'den bilinen müşteri ilk anlaşılır cevabında hazır sayılır; anlaşılmayan cevapta sayılmaz", () => {
    const crm = lead({ segment: "investor", engaged: false });
    assert.deepEqual([absorb(crm, understood()).stage, absorb(crm, understood()).readiness], ["discovered", "high"]);
    assert.equal(absorb(crm, understood({ quality: "garbled" })).stage, "contacted");
  });

  test("müşterinin aradığı şey kaydedilir ve birikir", () => {
    const first = absorb(lead(), understood({ facts: { needs: ["stajyer"] } }));
    const second = absorb(first, understood({ facts: { needs: ["yatırım", "stajyer"] } }));
    assert.deepEqual(second.facts.needs, ["stajyer", "yatırım"]);
    assert.equal(absorb(lead(), understood()).facts.needs, undefined);
  });

  test('"detay veremem" diyen müşteri kalıcı olarak işaretlenir', () => {
    const l = absorb(lead(), understood({ declinedInfo: true }));
    assert.equal(l.guarded, true);
    assert.equal(buildState(l, ctx, understood()).openness, "guarded");
    assert.equal(absorb(l, understood()).guarded, true, "sonraki mesajda kendiliğinden kalkmaz");
  });

  test("anlaşılır bir mesaj yazana kadar müşteri konuşmuş sayılmaz", () => {
    const silent = lead({ engaged: false });
    assert.equal(absorb(silent, understood({ quality: "garbled" })).engaged, false);
    assert.equal(absorb(silent, understood({ quality: "clear" })).engaged, true);
  });

  test("sakin bir mesaj yorgunluğu kaldırır; sinirli ya da anlaşılmayan mesaj kaldırmaz", () => {
    const tired = lead({ fatigue: "high" });
    assert.equal(absorb(tired, understood({ tone: "neutral" })).fatigue, "normal");
    assert.equal(absorb(tired, understood({ tone: "irritated" })).fatigue, "high");
    assert.equal(absorb(tired, understood({ quality: "garbled" })).fatigue, "high");
  });

  test("teklif verilmiş müşteri bilgi güncelleyince aşama geri düşmez", () => {
    const l = lead({ stage: "quoted", segment: "founder", facts: { objections: [], teamSize: 1 } });
    assert.equal(absorb(l, understood({ facts: { teamSize: 2 } })).stage, "quoted");
  });
});

describe("etkiler", () => {
  test("bekleme tarihi ileri alınır, geri alınmaz", () => {
    const asked = applyEffects(lead(), effects({ not_before: "requested_or_default" }), effectCtx(understood({ contactWhenDays: 14 })));
    assert.equal(asked.notBefore, 19);
    assert.equal(applyEffects(asked, effects({ not_before_days: 3 }), effectCtx()).notBefore, 19);
    assert.equal(applyEffects(asked, effects({ not_before_days: 30 }), effectCtx()).notBefore, 35);
  });

  test('"sonra yazın" süre vermediyse varsayılan kullanılır', () => {
    const l = applyEffects(lead(), effects({ not_before: "requested_or_default" }), effectCtx(understood()));
    assert.equal(l.notBefore, 5 + policy.limits.default_later_days);
  });

  test("kanal kapatma: yalnızca konuşulan kanal ya da hepsi", () => {
    const one = applyEffects(lead(), effects({ close_channels: "current" }), effectCtx());
    assert.deepEqual(one.consent, { voice: true, whatsapp: false, email: true });
    const all = applyEffects(lead(), effects({ close_channels: "all" }), effectCtx());
    assert.deepEqual(all.consent, { voice: false, whatsapp: false, email: false });
  });

  test("kanal kapatma: WhatsApp'tan 'aramayın' diyende telefon kapanır, WhatsApp açık kalır", () => {
    const u = understood({ contact: "stop_channel", stopChannel: "voice" });
    const next = applyEffects(lead(), effects({ close_channels: "current" }), effectCtx(u));
    assert.deepEqual(next.consent, { voice: false, whatsapp: true, email: true });
  });

  test("karşılanan itiraz türü kaydedilir, tekrar eklenmez", () => {
    const u = understood({ conditions: ["price"] });
    const once = applyEffects(lead(), effects({ objection_tried: "already" }), effectCtx(u));
    assert.deepEqual(once.objectionsHandled, ["price"]);
    assert.deepEqual(applyEffects(once, effects({ objection_tried: "already" }), effectCtx(u)).objectionsHandled, ["price"]);
  });

  test("tercih edilen kanal müşterinin istediğidir", () => {
    const u = understood({ requestedChannel: "email" });
    assert.equal(applyEffects(lead(), effects({ preferred_channel: "requested" }), effectCtx(u)).preferredChannel, "email");
    assert.equal(applyEffects(lead(), effects({ preferred_channel: "voice" }), effectCtx()).preferredChannel, "voice");
  });

  test("bilinmeyen etki hata verir; kayıt yerinde değiştirilmez", () => {
    const original = lead();
    assert.throws(() => applyEffects(original, effects({ stagee: "lost" }), effectCtx()), /bilinmeyen etki/);
    applyEffects(original, effects({ stage: "lost", fatigue: "high" }), effectCtx());
    assert.equal(original.stage, "contacted");
  });

  test("gönderilen aksiyon aşamayı ve teklif sayacını ilerletir", () => {
    assert.equal(afterAction(lead({ stage: "new" }), "first_touch").stage, "contacted");
    const offered = afterAction(lead({ stage: "discovered" }), "quote_and_offer");
    assert.deepEqual([offered.stage, offered.offersMade], ["quoted", 1]);
    assert.equal(afterAction(offered, "confirm_order").stage, "ordered");
    assert.equal(afterAction(offered, "wait").stage, "quoted");
  });
});

describe("yükümlülükler", () => {
  const questions = ["Otopark var mı?"];

  test("soru, karar ne olursa olsun mesaja taşınır", () => {
    assert.deepEqual(withObligations(policy, { action: "handle_objection" }, { questions }), {
      action: "handle_objection",
      mustAnswer: questions,
    });
  });

  test('karar "bekle" ise ve soru varsa cevap verilir', () => {
    assert.equal(withObligations(policy, { action: "wait" }, { questions }).action, "answer");
    assert.equal(withObligations(policy, { action: "wait" }, { questions: [] }).action, "wait");
  });

  test("kanalları kapatan karar yükseltilmez", () => {
    assert.equal(withObligations(policy, { action: "close_lost" }, { questions }).action, "close_lost");
  });
});

describe("müşteriye yazılacak dil", () => {
  test("konuşmadaki dil > son mesajın dili > CRM'deki dil > Türkçe", () => {
    assert.equal(languageOf({ language: "en", crm: { preferred_language: "tr" } }, "tr"), "en");
    assert.equal(languageOf({}, "en"), "en");
    assert.equal(languageOf({ crm: { preferred_language: "en" } }), "en");
    assert.equal(languageOf({ crm: { languages: "English, German" } }), "en");
    assert.equal(languageOf({ crm: { languages: "Turkish, English" } }), "tr");
    assert.equal(languageOf({ crm: { languages: "English", preferred_language: "Türkçe" } }), "tr");
    assert.equal(languageOf({ crm: { startup: "Lang AI" } }), "tr");
    assert.equal(languageOf({}), "tr");
  });
});
