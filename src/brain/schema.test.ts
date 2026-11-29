// Model tarafının modelsiz sınanabilen kısımları: şema, temizlik, promptlar, bağlantılar, puanlama.
// Gerçek model kalitesi burada ölçülmez; onun için: npm run eval:extract

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { parse } from "yaml";
import { type ExtractCase, scoreCase } from "../../eval/score.ts";
import { SEED_CAMPAIGNS, SEED_EVENT, SEED_TIERS } from "../../eval/seed.ts";
import type { Llm } from "../core/llm.ts";
import type { Lead, Quote } from "../types.ts";
import { NEUTRAL_UNDERSTANDING } from "./brain.ts";
import { describeKnownFacts, LlmBrain } from "./llm-brain.ts";
import { loadPolicy } from "./policy.ts";
import { detectLanguage, emojiOnly, overBudget, type RawUnderstanding, REQUESTS, sanitize, segmentBasisOf, UnderstandingSchema } from "./schema.ts";
import { z } from "zod";
import { TEMPLATED_ACTIONS } from "./templates.ts";

const policy = loadPolicy();
const root = join(import.meta.dirname, "..", "..");

const raw = (partial: Partial<RawUnderstanding> = {}): RawUnderstanding => ({
  quality: "clear",
  purchase: "no_signal",
  refersToQuote: "not_about_purchase",
  conditions: [],
  contact: "no_request",
  contactWhenDays: null,
  requestedChannel: null,
  stopChannel: null,
  requests: [],
  questions: [],
  declinedInfo: false,
  tone: "neutral",
  language: "tr",
  facts: { segment: null, budgetUsd: null, country: null, availableDays: null, teamSize: null, wantsBooth: null, needs: [], budget: null, objections: [] },
  evidence: { purchase: null, contact: null, segment: null },
  ...partial,
});

const quote: Quote = {
  id: "q1",
  leadId: "l1",
  ticketType: "pass_founder",
  tierName: "Founder Pass",
  quantity: 1,
  amount: 231.2,
  baseAmount: 289,
  campaignCode: "EARLY20",
  currency: "USD",
  status: "active",
};
const knowledge = { event: SEED_EVENT, tiers: SEED_TIERS, campaigns: SEED_CAMPAIGNS };

const lead: Lead = {
  id: "l1",
  region: "US",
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
};

describe("şema", () => {
  const schema = zodOutputFormat(UnderstandingSchema).schema as { properties: Record<string, any> };
  const enumOf = (field: string): string[] => schema.properties[field].enum ?? schema.properties[field].items.enum;

  test("modelin doldurduğu listeler karar tablosundakilerle aynı", () => {
    const pairs: [string, string][] = [
      ["quality", "quality"],
      ["purchase", "purchase"],
      ["refersToQuote", "refers_to_quote"],
      ["contact", "contact"],
      ["tone", "tone"],
      ["language", "language"],
    ];
    for (const [field, dim] of pairs) {
      assert.deepEqual([...enumOf(field)].sort(), [...policy.dimensions[dim]].sort(), field);
    }
    // Listeler: tabloda ayrıca "yok" değeri vardır, modelde boş liste.
    assert.deepEqual([...REQUESTS, "no_request"].sort(), [...policy.dimensions.request].sort());
    // Modelden istenen: soru olmayan istekler; soru türleri sorulardan türetilir.
    assert.deepEqual(enumOf("requests").sort(), ["callback", "change", "other"]);
    assert.deepEqual(schema.properties.questions.items.properties.kind.enum.sort(), ["info", "price", "privacy"]);
    assert.deepEqual([...enumOf("conditions"), "no_condition"].sort(), [...policy.dimensions.condition].sort());
  });

  test("yapılandırılmış çıktının şartlarını karşılıyor: her alan zorunlu, fazladan alan yok", () => {
    const visit = (node: any, path: string) => {
      if (node?.type !== "object") return;
      assert.equal(node.additionalProperties, false, path);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), path);
      for (const [name, child] of Object.entries(node.properties)) visit(child, `${path}.${name}`);
    };
    visit(schema, "understanding");
  });
});

describe("modelden geleni temizleme", () => {
  test("null alanlar kayda girmez", () => {
    const u = sanitize(raw(), "merhaba", undefined);
    assert.deepEqual(u, { ...NEUTRAL_UNDERSTANDING });
  });

  test("yalnızca emojiden oluşan cevap net evet sayılmaz; kelimeli cevap sayılır", () => {
    for (const text of ["👍", "👍🏽", "🙌🙌", " 👌! ", "❤️"]) assert.equal(emojiOnly(text), true, text);
    for (const text of ["olur 👍", "ok", "1", "evet", ""]) assert.equal(emojiOnly(text), false, text);

    const yes = (text: string) =>
      sanitize(raw({ purchase: "explicit_yes", refersToQuote: "this_quote", evidence: { purchase: text, contact: null, segment: null } }), text, quote);
    assert.equal(yes("👍").purchase, "leaning_yes");
    assert.equal(yes("olur 👍").purchase, "explicit_yes");
  });

  test("kapatılacak kanal yalnızca kanal kapatma isteğinde kayda girer", () => {
    const stop = sanitize(raw({ contact: "stop_channel", stopChannel: "voice" }), "aramayın", undefined);
    assert.equal(stop.stopChannel, "voice");
    const other = sanitize(raw({ contact: "later", stopChannel: "voice" }), "sonra", undefined);
    assert.equal(other.stopChannel, undefined);
  });

  test("teklif yokken net evet olmaz: en fazla olumlu sinyaldir", () => {
    const u = sanitize(
      raw({ purchase: "explicit_yes", refersToQuote: "this_quote", evidence: { purchase: "katılmayı istiyorum", contact: null } }),
      "tamam katılmayı istiyorum",
      undefined,
    );
    assert.deepEqual([u.purchase, u.refersToQuote], ["leaning_yes", "unclear"]);
  });

  test("kanıtı mesajda geçmeyen evet zayıflatılır", () => {
    const made_up = raw({ purchase: "explicit_yes", refersToQuote: "this_quote", evidence: { purchase: "onaylıyorum", contact: null } });
    assert.equal(sanitize(made_up, "bakarız", quote).purchase, "leaning_yes");
    assert.equal(sanitize({ ...made_up, evidence: { purchase: null, contact: null } }, "onaylıyorum", quote).purchase, "leaning_yes");
    assert.equal(sanitize(made_up, "Tamam, ONAYLIYORUM.", quote).purchase, "explicit_yes");
  });

  test("\"yazmayın\" isteği kanıt olmasa da korunur", () => {
    assert.equal(sanitize(raw({ contact: "stop_all" }), "pls dnd", undefined).contact, "stop_all");
  });

  test("anlamsız sayılar atılır", () => {
    const facts = (teamSize: number | null) =>
      sanitize(raw({ facts: { ...raw().facts, teamSize } }), "x", undefined).facts.teamSize;
    assert.deepEqual([facts(2), facts(0), facts(2.5), facts(11), facts(null)], [2, undefined, undefined, undefined, undefined]);

    const when = (contactWhenDays: number | null, contact: RawUnderstanding["contact"] = "later") =>
      sanitize(raw({ contact, contactWhenDays }), "x", undefined).contactWhenDays;
    assert.deepEqual([when(7), when(0), when(-3), when(null), when(7, "no_request")], [7, undefined, undefined, undefined, undefined]);
  });

  test("tekrar eden liste elemanları ve boş sorular temizlenir", () => {
    const u = sanitize(
      raw({ requests: ["change", "change"], questions: [{ text: "  Kaç para?  ", kind: "price" }, { text: " ", kind: "info" }, { text: "Kaç para?", kind: "price" }], facts: { ...raw().facts, availableDays: ["sat", "sat", "sun"], needs: ["stajyer", " "] } }),
      "x",
      quote,
    );
    assert.deepEqual(u.requests, ["price", "change"]);
    assert.deepEqual(u.questions, ["Kaç para?"]);
    assert.deepEqual(u.facts, { availableDays: ["sat", "sun"], needs: ["stajyer"] });
  });

  test("istekler sorulardan türetilir: her soru tek bir tür taşır, aynı cümle iki kere etiketlenemez", () => {
    const requests = (questions: RawUnderstanding["questions"], other: RawUnderstanding["requests"] = []) =>
      sanitize(raw({ questions, requests: other }), "x", quote).requests;
    assert.deepEqual(requests([{ text: "Ücretsiz mi?", kind: "info" }]), ["question"]);
    assert.deepEqual(requests([{ text: "İndirim var mı?", kind: "price" }], ["change"]), ["price", "change"]);
    assert.deepEqual(requests([{ text: "Mailimi nereden buldunuz?", kind: "privacy" }]), ["privacy"]);
    assert.deepEqual(requests([{ text: "Kim düzenliyor?", kind: "info" }, { text: "Kaç para?", kind: "price" }], ["callback"]), ["question", "price", "callback"]);
    assert.deepEqual(requests([]), []);
  });

  test("teklif yokken \"değişiklik\" isteği olmaz: yeni bilgi zaten kayda girer", () => {
    const change = raw({ requests: ["change"], facts: { ...raw().facts, teamSize: 2 } });
    assert.deepEqual(sanitize(change, "x", undefined).requests, []);
    assert.equal(sanitize(change, "x", undefined).facts.teamSize, 2);
    assert.deepEqual(sanitize(change, "x", quote).requests, ["change"]);
  });

  test("mesajın dili metnin kendisinden okunur: konuşma Türkçe olsa da İngilizce mesaj İngilizcedir", () => {
    assert.equal(detectLanguage("Noted. I want to meet investors, but is that guaranteed?"), "en");
    assert.equal(detectLanguage("That price works. Yes, I would like to buy it, let us proceed."), "en");
    assert.equal(detectLanguage("Evet, buyrun. Founder Pass ile yatırımcı görüşmesi garanti mi?"), "tr");
    assert.equal(detectLanguage("Bu fiyat uygun. Evet, almak istiyorum, devam edelim."), "tr");
    // Bir cümle Türkçe, sonraki İngilizce: müşteri dil değiştiriyor, son yazdığı dil geçerli.
    assert.equal(detectLanguage("Bunu not aldım. I may have a schedule conflict on those dates; are the dates final?"), "en");
    assert.equal(detectLanguage("That answer helps. Bana net fiyatı içeren bir teklif gönderebilir misiniz?"), "tr");
    assert.equal(detectLanguage("siz bir haftaya beni durtun i can forget"), "mixed");
    assert.equal(detectLanguage("👍"), undefined);
    // Modelin dediği değil, metnin dili geçerli.
    assert.equal(sanitize(raw({ language: "mixed" }), "Okay, that makes sense. The ticket price feels a bit high to me.", undefined).language, "en");
  });

  test("bilet adı tipin adı sayılmaz", () => {
    assert.equal(segmentBasisOf("founder", "Founder Pass ile yatırımcı görüşmesi garanti mi"), "inferred");
  });

  test("tipin dayanağı kodla belirlenir: adı geçiyorsa söylemiştir, geçmiyorsa çıkarımdır", () => {
    assert.equal(segmentBasisOf("founder", "kurucu olarak"), "stated");
    assert.equal(segmentBasisOf("founder", "I'm a co-founder at Acme"), "stated");
    assert.equal(segmentBasisOf("founder", "kendi lojistik startupimi buyutuyorum"), "inferred");
    assert.equal(segmentBasisOf("founder", "ortagimla bir healthtech sirketi kurduk"), "inferred");
    assert.equal(segmentBasisOf("investor", "melek yatırımcıyım"), "stated");
    assert.equal(segmentBasisOf("investor", "I run a small fund"), "inferred");
    assert.equal(segmentBasisOf("student", "ogrenciyim ben"), "stated");
    assert.equal(segmentBasisOf("student", "TUM'da yuksek lisans yapiyorum"), "inferred");
    assert.equal(segmentBasisOf("operator", "amazon'da çalışıyorum"), "stated");
    assert.equal(segmentBasisOf("operator", "Getir'de ürün yöneticisiyim"), "inferred");
  });

    test("müşterinin söylediği tip ve bütçe kayda girer; anlamsız bütçe atılır", () => {
    const facts = (segment: RawUnderstanding["facts"]["segment"], budgetUsd: number | null, quote: string | null = "yatırımcıyım") =>
      sanitize(raw({ facts: { ...raw().facts, segment, budgetUsd }, evidence: { purchase: null, contact: null, segment: quote } }), "ben yatırımcıyım", undefined).facts;
    assert.deepEqual(facts("investor", 650), { segment: "investor", segmentBasis: "stated", budgetUsd: 650 });
    // Tip, müşterinin kendi sözüne dayanmıyorsa kayda girmez: yanlış tip yanlış bilet demektir.
    assert.deepEqual(facts("student", 650, "öğrenciyim"), { budgetUsd: 650 });
    assert.deepEqual(facts("student", 650, null), { budgetUsd: 650 });
    assert.deepEqual(facts(null, 0), {});
    assert.deepEqual(facts(null, -5), {});
  });
});

describe("gerçek beyin: model cevap vermezse güvenli yol", () => {
  const calls: { kind: string; system: string; user: string }[] = [];
  const brainWith = (answer: unknown) =>
    new LlmBrain(
      {
        structured: async (call: { kind: string; system: string; user: string }) => {
          calls.push(call);
          return answer;
        },
      } as unknown as Llm,
      knowledge,
    );
  const silent = brainWith(null);

  test("anlama: reddedilirse \"anlaşılmadı\" sayılır, sinyal uydurulmaz", async () => {
    const u = await silent.extract({ text: "evet", lead, quote });
    assert.deepEqual([u.quality, u.purchase, u.contact], ["garbled", "no_signal", "no_request"]);
  });

  test("yazma: reddedilirse güvenli şablon kullanılır", async () => {
    const text = await silent.compose({ action: "ask_discovery", channel: "whatsapp", language: "tr", lead, situation: [], mustAnswer: [], history: [] });
    assert.match(text, /kurucu musunuz, yatırımcı mı, bir şirkette mi çalışıyorsunuz, yoksa öğrenci misiniz/);
  });

  test("onay: reddedilirse onaylanmadı sayılır", async () => {
    assert.equal(await silent.verifyYes({ text: "evet", quote }), false);
    assert.equal(await brainWith({ accepted: true, reason: "" }).verifyYes({ text: "evet", quote }), true);
  });

  test("modele giden istek: müşterinin mesajı, bizim son mesajımız, teklif ve bilinenler", async () => {
    calls.length = 0;
    await silent.extract({ text: "ayır", ourLast: "Onaylıyor musunuz?", lead, quote });
    assert.match(calls[0].user, /<musterinin_mesaji>\nayır/);
    assert.match(calls[0].user, /Onaylıyor musunuz\?/);
    assert.match(calls[0].user, /geçerli: 1 adet Founder Pass, \$231\.20; EARLY20 kampanyasıyla \(liste fiyatı \$289\)/);

    await silent.compose({
      action: "answer",
      channel: "email",
      language: "tr",
      lead,
      orderState: "pending_approval",
      situation: ["Investor Pass organizatör onayı gerektiriyor."],
      mustAnswer: ["Ücretli mi?"],
      history: [{ from: "customer", text: "ücretli mi" }],
      rejected: { text: "900 dolar", rule: "price_only_from_quote", detail: "tutar yok" },
    });
    const user = calls[1].user;
    for (const expected of [
      "<aksiyon>\nanswer",
      "- Ücretli mi?",
      "Müşteri: ücretli mi",
      "price_only_from_quote",
      "- Investor Pass organizatör onayı gerektiriyor.",
      "onay bekliyor",
      "15-16 Mayıs 2027",
    ]) {
      assert.ok(user.includes(expected), expected);
    }
  });

  test("yazan model her mesajda sipariş ve başvuru durumunu görür", async () => {
    const compose = async (extra: Partial<Lead>) => {
      calls.length = 0;
      await silent.compose({ action: "answer", channel: "whatsapp", language: "tr", lead: { ...lead, ...extra }, situation: [], mustAnswer: ["Beni kaydettiniz mi?"], history: [] });
      return calls[0].user;
    };
    assert.match(await compose({}), /<siparis_durumu>\nSİPARİŞ YOK: müşteri henüz bilet almadı/);
    assert.match(await compose({ orderId: "o1" }), /müşterinin daha önce açılmış bir siparişi var/);
    const pending = await compose({ eligibility: { pass_student: "requested", pass_investor: "approved" } });
    assert.match(pending, /Organizatöre başvuru \(pass_student\): başvuru organizatöre iletildi, sonuç bekleniyor/);
    assert.match(pending, /Organizatöre başvuru \(pass_investor\): ONAYLANDI/);
  });

  test("sabit kısım (prompt) çağrıdan çağrıya değişmez: önbellek bozulmaz", async () => {
    calls.length = 0;
    await silent.extract({ text: "a", lead });
    await silent.extract({ text: "b", lead: { ...lead, id: "l2" }, quote });
    assert.equal(calls[0].system, calls[1].system);
    assert.ok(calls[0].system.length > 2000);
  });
});

describe("promptlar ve bilinenler", () => {
  test("yazma promptu tablodaki mesajlı her aksiyonu anlatıyor ve her birinin şablonu var", () => {
    const prompt = readFileSync(join(root, "prompts", "compose.md"), "utf8");
    const withMessage = Object.entries(policy.actions).filter(([, a]) => a.message).map(([name]) => name);
    for (const action of withMessage) {
      assert.ok(prompt.includes(`**${action}**`), `compose.md içinde ${action} yok`);
      assert.ok(TEMPLATED_ACTIONS.includes(action), `${action} için şablon yok`);
    }
  });

  test("bilinenler: dört bilet ve liste fiyatı, kampanya kuralları, dahil olmayanlar, vaat edilemeyenler", () => {
    const facts = describeKnownFacts(SEED_EVENT, SEED_TIERS, SEED_CAMPAIGNS);
    assert.match(facts, /Founder Pass \(kurucu için\): liste fiyatı \$289/);
    assert.match(facts, /Investor Pass \(yatırımcı için\): liste fiyatı \$549; organizatör onayı gerektirir/);
    assert.match(facts, /EARLY20: Founder Pass için %20 indirim/);
    // Ülkeye özel kampanya modele anlatılmaz: kime uygulanacağına kod karar verir, uygulanırsa teklifte görünür.
    assert.doesNotMatch(facts, /USFOUNDER40|\$40/);
    assert.match(facts, /dahil OLMAYANLAR: uçak bileti, konaklama, vize/);
    assert.match(facts, /Vaat EDİLEMEYENLER: bire bir yatırımcı görüşmesi/);
    assert.doesNotMatch(facts, /231/, "kampanyalı tutar yalnızca sunucunun teklifinden gelir");
  });
});

describe("anlama test seti ve puanlama", () => {
  const { cases } = parse(readFileSync(join(root, "eval", "extract-cases.yaml"), "utf8")) as { cases: ExtractCase[] };

  test("her örnek şemadaki alanları ve değerleri kullanıyor", () => {
    const shape = UnderstandingSchema.partial().extend({
      facts: UnderstandingSchema.shape.facts.partial().extend({ segmentBasis: z.enum(["stated", "inferred"]).optional() }).optional(),
      requests: z.array(z.enum(REQUESTS)).optional(),
    });
    for (const c of cases) {
      const { questions_count, ...fields } = c.expect;
      assert.ok(questions_count === undefined || typeof questions_count === "number", c.id);
      const result = shape.strict().safeParse(fields);
      assert.ok(result.success, `${c.id}: ${result.success ? "" : JSON.stringify(result.error.issues[0])}`);
    }
  });

  test("puanlama: listeler sırasız, yazılmayan alan puanlanmaz", () => {
    const u = sanitize(
      raw({ requests: ["change"], questions: [{ text: "a?", kind: "price" }], facts: { ...raw().facts, teamSize: 2, availableDays: ["tue", "mon"] } }),
      "x",
      quote,
    );
    const results = scoreCase({ requests: ["change", "price"], questions_count: 1, facts: { teamSize: 2, availableDays: ["mon", "tue"] }, declinedInfo: false }, u);
    assert.deepEqual(results.map((r) => r.ok), [true, true, true, true, true]);
    assert.equal(scoreCase({ purchase: "explicit_yes" }, u)[0].ok, false);
  });
});

describe("kelime ağları: fiyat isteği ve vazgeçme (29 Kasım taraması)", async () => {
  const { asksPrice } = await import("./schema.ts");
  test("fiyat ya da teklif isteyen cümleler fiyat isteğidir", () => {
    for (const text of [
      "Bana net fiyatı içeren bir teklif gönderebilir misiniz?",
      "Tekrar edeyim: Fiyatı net bir rakamla söyler misiniz?",
      "Fiyat ne kadar? Bir indirim var mı?",
      "Herhangi bir indirim ya da kampanya için uygun muyum?",
      "How much is it? Is there any discount?",
      "Am I eligible for any discount or campaign?",
      "Could you send me a quote with the exact price?",
    ]) {
      assert.equal(asksPrice(text), true, text);
      assert.ok(sanitize(raw({ requests: [] }), text, undefined).requests.includes("price"), text);
    }
  });
  test("fiyat sormayan cümleler fiyat isteği sayılmaz", () => {
    for (const text of [
      "Bilet fiyatı bana biraz yüksek geliyor.",
      "Etkinlik ne kadar sürüyor?",
      "Garanti olmadığını açıkça söylemeniz güven verdi.",
      "Lütfen ayrıntıları e-posta ile gönderin.",
    ]) {
      assert.equal(asksPrice(text), false, text);
    }
  });
  test('"bu fiyat uygun, alıyorum" fiyat sorusu değildir: temiz evet bozulmaz', () => {
    const text = "Net fiyat uygun. Evet, almak istiyorum, devam edelim.";
    const quote = { id: "q", leadId: "l", ticketType: "pass_founder", amount: 231.2, currency: "USD", status: "active" } as Quote;
    const u = sanitize(raw({ purchase: "explicit_yes", refersToQuote: "this_quote", evidence: { purchase: "Evet, almak istiyorum", contact: null, segment: null } }), text, quote);
    assert.equal(u.purchase, "explicit_yes");
    assert.ok(!u.requests.includes("price"));
  });
  test('"bu fiyat bütçemin üzerinde" olumlu sinyal sayılmaz: aynı teklif yinelenmez', () => {
    const quote = { id: "q", leadId: "l", ticketType: "pass_founder", amount: 231.2, currency: "USD", status: "active" } as Quote;
    for (const text of [
      "Bu fiyat bütçemin üzerinde. Bütçem yaklaşık $180.",
      "Anladım, ama bu fiyat bütçemin üzerinde; bütçem yaklaşık $180.",
      "That price is above my budget. My budget is around $100.",
      "That’s still above my budget; I’m looking at around $100.",
    ]) {
      const u = sanitize(raw({ purchase: "leaning_yes", refersToQuote: "this_quote", conditions: ["price"] }), text, quote);
      assert.equal(u.purchase, "leaning_no", text);
    }
    for (const text of ["Bu fiyat bütçemin üzerinde değil, devam edelim.", "Bu fiyat uygun. Evet, almak istiyorum, devam edelim.", "Bütçem yaklaşık $300, fiyat ne kadar?"]) {
      assert.equal(overBudget(text), false, text);
    }
  });
  test('"sorularıma cevap alamıyorum, şimdilik vazgeçiyorum" olumlu sinyal sayılmaz', () => {
    const u = sanitize(raw({ purchase: "no_signal" }), "I am not getting answers to my questions, so I will pass for now. Take care.", undefined);
    assert.equal(u.purchase, "leaning_no");
  });
});
