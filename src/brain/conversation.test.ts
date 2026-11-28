// Çok adımlı konuşma testi: 28 Kasım'daki deneme konuşmasının tekrarı.
// Tek durumlu testler aşamalar arası geçişi ve kaydın birikmesini sınamaz; bu test sınar.
// Müşteri mesajları gerçektir; "anlama" çıktıları elle yazılmıştır (model henüz bağlı değil).

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkOrder, detectStopRequest, stripQuoted } from "../guard/index.ts";
import type { Lead, Quote, Understanding } from "../types.ts";
import { applyLimits, type Counters, decide, loadPolicy } from "./policy.ts";
import { absorb, afterAction, applyEffects, buildState, type Context, withObligations } from "./state.ts";
import { chooseTicket, type TicketType } from "./ticket.ts";

const policy = loadPolicy();

// Deneme kataloğu. Gerçek katalog API'den gelecek.
const catalog: TicketType[] = [
  { id: "week", days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], booth: false },
  { id: "weekend", days: ["sat", "sun"], booth: false },
  { id: "weekend_booth", days: ["sat", "sun"], booth: true },
];

const newLead = (): Lead => ({
  id: "l1",
  region: "US",
  stage: "new",
  facts: { objections: [] },
  readiness: "mid",
  fatigue: "normal",
  consent: { voice: true, whatsapp: true, email: true },
  cadence: "normal",
  objectionsHandled: [],
  clarifyAsked: false,
  engaged: false,
  guarded: false,
  offersMade: 0,
  needsReview: false,
  variants: {},
});

const understood = (partial: Partial<Understanding>): Understanding => ({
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

/** Bir olayı uçtan uca işler: anla → karar → yükümlülük → etkiler → aşama. */
function step(lead: Lead, ctx: Context, u?: Understanding) {
  const absorbed = u ? absorb(lead, u) : lead;
  const decision = decide(policy, buildState(absorbed, ctx, u));
  const { action, mustAnswer } = withObligations(policy, decision, u);
  const withEffects = applyEffects(absorbed, decision, {
    policy,
    today: ctx.today,
    channel: ctx.channel,
    understanding: u,
  });
  return { decision, action, mustAnswer, lead: afterAction(withEffects, action) };
}

describe("deneme konuşması: San Francisco'dan, pazartesi-salı gelebilen müşteri", () => {
  const base = { totalDays: 21, channel: "whatsapp" as const };
  let lead = newLead();

  test("1. gün: ilk temas", () => {
    const r = step(lead, { ...base, today: 1, event: "day_tick", quote: "no_quote" });
    assert.equal(r.decision.ruleId, "R502");
    assert.equal(r.action, "first_touch");
    assert.equal(r.lead.stage, "contacted");
    lead = r.lead;
  });

  test('"kim duzenliyor bu etkiligi o gun gelmem yas" — itiraz karşılanır, soru da cevaplanır', () => {
    const u = understood({
      purchase: "leaning_no",
      conditions: ["dates"],
      requests: ["question"],
      questions: ["Etkinliği kim düzenliyor?"],
    });
    const r = step(lead, { ...base, today: 1, event: "customer_message", quote: "no_quote" }, u);
    assert.equal(r.decision.ruleId, "R222");
    assert.equal(r.action, "handle_objection");
    assert.deepEqual(r.mustAnswer, ["Etkinliği kim düzenliyor?"], "soru karara rağmen cevaplanmalı");
    assert.deepEqual(r.lead.objectionsHandled, ["dates"]);
    lead = r.lead;
  });

  test('"yalnızca mon tue katilabilriim" — günler kaydedilir, eksik bilgi sorulur', () => {
    const u = understood({ language: "mixed", facts: { availableDays: ["mon", "tue"] } });
    const r = step(lead, { ...base, today: 1, event: "customer_message", quote: "no_quote" }, u);
    assert.equal(r.decision.ruleId, "R505");
    assert.equal(r.action, "ask_discovery");
    assert.equal(r.lead.stage, "contacted", "kişi sayısı bilinmeden ihtiyaç anlaşılmış sayılmaz");
    lead = r.lead;
  });

  test('"etkinlik free mi, free degilse tek gelirim" — stand sorulmadan teklif verilir', () => {
    const u = understood({
      purchase: "leaning_yes",
      requests: ["price", "question"],
      questions: ["Danışmanım için de bilet ayarlıyor musunuz?", "Etkinlik ücretsiz mi?"],
      language: "mixed",
      facts: { teamSize: 1 },
    });
    const r = step(lead, { ...base, today: 1, event: "customer_message", quote: "no_quote" }, u);
    assert.equal(r.decision.ruleId, "R303");
    assert.equal(r.action, "quote_and_offer");
    assert.equal(r.mustAnswer.length, 2);
    assert.equal(r.lead.stage, "quoted");
    assert.equal(r.lead.offersMade, 1);
    lead = r.lead;
  });

  test("bilet: pazartesi-salı için hafta sonu bileti değil, o günleri kapsayan bilet seçilir", () => {
    assert.equal(chooseTicket(lead.facts, catalog)?.id, "week");
  });

  const singleQuote: Quote = {
    id: "q1",
    leadId: "l1",
    ticketType: "week",
    amount: 500,
    currency: "USD",
    status: "active",
  };

  test('"ayir, danismanim da gelmek istiyor. fiyat indirimi yapiyor musunuz" — sipariş açılmaz, yeni teklif', () => {
    const message = "ayir, danismanim da gelmek istiyor. fiyat indirimi yapiyor musunuz zwei tage icin";
    const u = understood({
      purchase: "explicit_yes",
      refersToQuote: "this_quote",
      requests: ["price", "change"], // sıra önemli olmamalı
      questions: ["İki gün için indirim yapıyor musunuz?"],
      language: "mixed",
      facts: { teamSize: 2 },
      evidence: { purchase: "ayir" },
    });
    const r = step(lead, { ...base, today: 1, event: "customer_message", quote: "active" }, u);
    assert.equal(r.decision.ruleId, "R202", "değişiklik isteği fiyat sorusunun önüne geçmeli");
    assert.equal(r.action, "requote");
    assert.equal(r.lead.facts.teamSize, 2);
    assert.equal(r.lead.offersMade, 2);

    // Anlama adımı değişikliği kaçırsa bile kapı tek kişilik siparişi açmaz.
    const gate = checkOrder({
      lead: r.lead,
      quote: singleQuote,
      customerMessage: message,
      ourRecentMessages: [],
      understanding: u,
      yesVerified: true,
    });
    assert.equal(gate.ok, false);
    lead = r.lead;
  });

  const ourOffer =
    "Danışmanınızı ekledim. İki günlük katılım için ayrı bir indirim yok; fiyatı sistem veriyor, ben değiştiremiyorum. " +
    "İki kişi, pazartesi ve salı için güncel teklif 1000 USD. Bu teklifi iki kişi için onaylıyor musunuz?";
  const lastMessage =
    `${ourOffer}\n\nhani 500 demistin iki kisi diye mi 1000 oldu\n` +
    "çok pahali, ben finanscimla konusup size doneyim\nsiz bir haftaya beni durtun i can forget";

  test('"finanscimla konusup doneyim, bir haftaya beni durtun" — bir hafta beklenir, üç gün değil', () => {
    const u = understood({
      purchase: "deferred",
      conditions: ["price", "approval"],
      contact: "later",
      contactWhenDays: 7,
      requests: ["question"],
      questions: ["İki kişi olduğu için mi 1000 oldu?"],
      language: "mixed",
    });
    const r = step(lead, { ...base, today: 1, event: "customer_message", quote: "active" }, u);
    assert.equal(r.decision.ruleId, "R216");
    assert.equal(r.action, "acknowledge");
    assert.deepEqual(
      r.decision.effects.map((e) => e.ruleId),
      ["R107", "R216"],
    );
    assert.equal(r.lead.notBefore, 8, "R216 üç gün yazsa da müşterinin istediği bir hafta geçerli");
    assert.equal(r.lead.stage, "quoted", '"çok pahalı" diyen müşteri sözlü evet vermiş sayılmaz');
    assert.equal(r.mustAnswer.length, 1);
    lead = r.lead;
  });

  test("müşterinin alıntıladığı bizim mesajımız onun sözü sayılmaz", () => {
    const own = stripQuoted(lastMessage, [ourOffer]);
    assert.ok(!own.includes("onaylıyor"), own);
    assert.ok(own.includes("finanscimla"));
    assert.equal(detectStopRequest(own), null);

    const gate = checkOrder({
      lead,
      quote: { ...singleQuote, id: "q2", amount: 1000 },
      customerMessage: lastMessage,
      ourRecentMessages: [ourOffer],
      // Anlama adımının yanıldığını ve kanıtı bizim cümlemizden aldığını varsayalım.
      understanding: {
        purchase: "explicit_yes",
        refersToQuote: "this_quote",
        requests: [],
        conditions: [],
        evidence: { purchase: "iki kişi için onaylıyor" },
      },
      yesVerified: true,
    });
    assert.equal(gate.ok === false && gate.detail, "Onay alıntısı müşterinin kendi sözlerinde geçmiyor");
  });

  const counters = (today: number): Counters => ({
    today,
    event: "day_tick",
    notBefore: lead.notBefore,
    sentToday: 0,
    repliesToday: 0,
    sentTotal: 6,
    offersMade: lead.offersMade,
    confirmationAsksForQuote: 1,
    unansweredTouches: 0,
    lastCallSent: false,
    anyChannelOpen: true,
  });

  test("4. gün: tablo takip önerir ama bekleme süresi dolmadığı için gönderilmez", () => {
    const r = step(lead, { ...base, today: 4, event: "day_tick", quote: "active" });
    assert.equal(r.decision.ruleId, "R508");
    const limited = applyLimits(policy, r.decision, counters(4));
    assert.deepEqual(limited, { action: "wait", sendMessage: false, blockedBy: "respect_not_before" });
  });

  test("8. gün: bir hafta doldu, takip gönderilir", () => {
    const r = step(lead, { ...base, today: 8, event: "day_tick", quote: "active" });
    assert.equal(r.decision.ruleId, "R508");
    assert.deepEqual(applyLimits(policy, r.decision, counters(8)), { action: "follow_up", sendMessage: true });
  });
});
