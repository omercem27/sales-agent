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
  primaryCondition,
  primaryRequest,
  withObligations,
} from "./state.ts";
import { chooseTicket, type TicketType } from "./ticket.ts";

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
  test("stand bilgisi olmadan da bilgi tamam sayılır", () => {
    assert.equal(factsComplete({ objections: [], availableDays: ["sat"], teamSize: 2 }), true);
    assert.equal(factsComplete({ objections: [], availableDays: ["sat"] }), false);
    assert.equal(factsComplete({ objections: [], availableDays: [], teamSize: 2 }), false);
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

  test("bilgiler tamamlanınca aşama ilerler; anlaşılır mesaj netleştirme sayacını sıfırlar", () => {
    const partial = absorb(lead({ clarifyAsked: true }), understood({ facts: { availableDays: ["sat", "sun"] } }));
    assert.equal(partial.stage, "contacted");
    assert.equal(partial.clarifyAsked, false);
    const full = absorb(partial, understood({ facts: { teamSize: 3 } }));
    assert.equal(full.stage, "discovered");
    assert.deepEqual(full.facts.availableDays, ["sat", "sun"], "önceki bilgi korunur");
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
    const l = lead({ stage: "quoted", facts: { objections: [], availableDays: ["sat"], teamSize: 1 } });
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

describe("bilet seçimi", () => {
  const catalog: TicketType[] = [
    { id: "week", days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], booth: false },
    { id: "weekend", days: ["sat", "sun"], booth: false },
    { id: "weekend_booth", days: ["sat", "sun"], booth: true },
  ];
  const pick = (facts: Parameters<typeof chooseTicket>[0]) => chooseTicket(facts, catalog)?.id ?? null;

  test("hafta sonu gelebilen müşteriye hafta sonu bileti", () => {
    assert.equal(pick({ availableDays: ["sat", "sun"] }), "weekend");
    assert.equal(pick({ availableDays: ["sun"] }), "weekend");
  });

  test("iki gün ama hafta içi: hafta sonu bileti değil", () => {
    assert.equal(pick({ availableDays: ["mon", "tue"] }), "week");
  });

  test("hafta sonu ve bir hafta içi günü: tam hafta", () => {
    assert.equal(pick({ availableDays: ["fri", "sat", "sun"] }), "week");
  });

  test("stand isteyene stand içeren bilet; istemeyene içermeyen", () => {
    assert.equal(pick({ availableDays: ["sat", "sun"], wantsBooth: true }), "weekend_booth");
    assert.equal(pick({ availableDays: ["sat"], wantsBooth: false }), "weekend");
  });

  test("uyan bilet yoksa ya da günler bilinmiyorsa tahmin edilmez", () => {
    assert.equal(pick({ availableDays: ["mon"], wantsBooth: true }), null);
    assert.equal(pick({}), null);
    assert.equal(pick({ availableDays: [] }), null);
  });
});
