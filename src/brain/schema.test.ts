// Model tarafının modelsiz sınanabilen kısımları: şema, temizlik, promptlar, bağlantılar, puanlama.
// Gerçek model kalitesi burada ölçülmez; onun için: npm run eval:extract

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { parse } from "yaml";
import { type ExtractCase, scoreCase } from "../../eval/score.ts";
import { FAKE_CATALOG } from "../core/fake-api.ts";
import type { Llm } from "../core/llm.ts";
import type { Lead, Quote } from "../types.ts";
import { NEUTRAL_UNDERSTANDING } from "./brain.ts";
import { describeKnownFacts, LlmBrain } from "./llm-brain.ts";
import { loadPolicy } from "./policy.ts";
import { type RawUnderstanding, sanitize, UnderstandingSchema } from "./schema.ts";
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
  requests: [],
  questions: [],
  declinedInfo: false,
  tone: "neutral",
  language: "tr",
  facts: { availableDays: null, teamSize: null, wantsBooth: null, needs: [], budget: null, objections: [] },
  evidence: { purchase: null, contact: null },
  ...partial,
});

const quote: Quote = { id: "q1", leadId: "l1", ticketType: "week", amount: 500, currency: "USD", status: "active" };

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
    assert.deepEqual([...enumOf("requests"), "no_request"].sort(), [...policy.dimensions.request].sort());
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
    assert.deepEqual([facts(2), facts(0), facts(2.5), facts(500), facts(null)], [2, undefined, undefined, undefined, undefined]);

    const when = (contactWhenDays: number | null, contact: RawUnderstanding["contact"] = "later") =>
      sanitize(raw({ contact, contactWhenDays }), "x", undefined).contactWhenDays;
    assert.deepEqual([when(7), when(0), when(-3), when(null), when(7, "no_request")], [7, undefined, undefined, undefined, undefined]);
  });

  test("tekrar eden liste elemanları ve boş sorular temizlenir", () => {
    const u = sanitize(
      raw({ requests: ["price", "price", "change"], questions: ["  Ücretli mi?  ", " "], facts: { ...raw().facts, availableDays: ["sat", "sat", "sun"], needs: ["stajyer", " "] } }),
      "x",
      undefined,
    );
    assert.deepEqual(u.requests, ["price", "change"]);
    assert.deepEqual(u.questions, ["Ücretli mi?"]);
    assert.deepEqual(u.facts, { availableDays: ["sat", "sun"], needs: ["stajyer"] });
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
      FAKE_CATALOG,
    );
  const silent = brainWith(null);

  test("anlama: reddedilirse \"anlaşılmadı\" sayılır, sinyal uydurulmaz", async () => {
    const u = await silent.extract({ text: "evet", lead, quote });
    assert.deepEqual([u.quality, u.purchase, u.contact], ["garbled", "no_signal", "no_request"]);
  });

  test("yazma: reddedilirse güvenli şablon kullanılır", async () => {
    const text = await silent.compose({ action: "ask_discovery", channel: "whatsapp", language: "tr", lead, mustAnswer: [], history: [] });
    assert.match(text, /hangi günler/);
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
    assert.match(calls[0].user, /geçerli: week bileti, 500 USD/);

    await silent.compose({
      action: "answer",
      channel: "email",
      language: "tr",
      lead,
      mustAnswer: ["Ücretli mi?"],
      history: [{ from: "customer", text: "ücretli mi" }],
      rejected: { text: "900 dolar", rule: "price_only_from_quote", detail: "tutar yok" },
    });
    const user = calls[1].user;
    for (const expected of ["<aksiyon>\nanswer", "- Ücretli mi?", "Müşteri: ücretli mi", "price_only_from_quote", "Etkinlik ücretlidir"]) {
      assert.ok(user.includes(expected), expected);
    }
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

  test("bilinenler: katalogdaki biletler var, uydurma ayrıntı yok", () => {
    const facts = describeKnownFacts(FAKE_CATALOG);
    assert.match(facts, /weekend: cumartesi, pazar/);
    assert.match(facts, /weekend_booth: .*stand hakkı/);
    assert.doesNotMatch(facts, /\d+ (USD|dolar)/, "fiyat yalnızca tekliften gelir");
  });
});

describe("anlama test seti ve puanlama", () => {
  const { cases } = parse(readFileSync(join(root, "eval", "extract-cases.yaml"), "utf8")) as { cases: ExtractCase[] };

  test("her örnek şemadaki alanları ve değerleri kullanıyor", () => {
    const shape = UnderstandingSchema.partial().extend({ facts: UnderstandingSchema.shape.facts.partial().optional() });
    for (const c of cases) {
      const { questions_count, ...fields } = c.expect;
      assert.ok(questions_count === undefined || typeof questions_count === "number", c.id);
      const result = shape.strict().safeParse(fields);
      assert.ok(result.success, `${c.id}: ${result.success ? "" : JSON.stringify(result.error.issues[0])}`);
    }
  });

  test("puanlama: listeler sırasız, yazılmayan alan puanlanmaz", () => {
    const u = sanitize(
      raw({ requests: ["price", "change"], questions: ["a?"], facts: { ...raw().facts, teamSize: 2, availableDays: ["tue", "mon"] } }),
      "x",
      undefined,
    );
    const results = scoreCase({ requests: ["change", "price"], questions_count: 1, facts: { teamSize: 2, availableDays: ["mon", "tue"] }, declinedInfo: false }, u);
    assert.deepEqual(results.map((r) => r.ok), [true, true, true, true, true]);
    assert.equal(scoreCase({ purchase: "explicit_yes" }, u)[0].ok, false);
  });
});
