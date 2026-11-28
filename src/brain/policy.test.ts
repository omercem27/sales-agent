import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { parse } from "yaml";
import { applyLimits, type Counters, decide, loadPolicy, type State, validatePolicy } from "./policy.ts";
import { KNOWN_EFFECTS } from "./state.ts";

const policy = loadPolicy();
const suite = parse(
  readFileSync(join(import.meta.dirname, "..", "..", "policy", "tests.yaml"), "utf8"),
) as {
  defaults: State;
  tests: { name: string; state: State; expect: string; effects_from?: string[] }[];
};

describe("karar tablosu yapısı", () => {
  test("tablo geçerli", () => {
    assert.deepEqual(validatePolicy(policy), []);
  });

  test("kuralların kullandığı her etki kodda tanımlı", () => {
    const used = new Set(policy.rules.flatMap((r) => Object.keys(r.effects ?? {})));
    const unknown = [...used].filter((name) => !KNOWN_EFFECTS.includes(name));
    assert.deepEqual(unknown, []);
  });

  test("test varsayılanları bütün boyutları kapsıyor", () => {
    assert.deepEqual(Object.keys(suite.defaults).sort(), Object.keys(policy.dimensions).sort());
  });

  const dims = Object.entries(policy.dimensions);
  const neutral: State = {
    quality: "clear",
    purchase: "no_signal",
    refers_to_quote: "not_about_purchase",
    condition: "no_condition",
    contact: "no_request",
    request: "no_request",
    tone: "neutral",
  };
  // Tekrarlanabilir sözde rastgele sayı üreteci (mulberry32).
  let seed = 7;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (values: string[]) => values[Math.floor(random() * values.length)];
  /** Rastgele bir durum; `fixed` içindeki boyutlar verilen değerlerden seçilir. */
  const randomState = (fixed: Record<string, string | string[]> = {}): State => {
    const state: State = {};
    for (const [dim, values] of dims) state[dim] = pick(values);
    // Yeni gün olayında müşteri mesajı yoktur.
    if ((fixed.event ?? state.event) === "day_tick") Object.assign(state, neutral);
    for (const [dim, wanted] of Object.entries(fixed)) state[dim] = pick([wanted].flat());
    return state;
  };
  const firedBy = (state: State) => {
    const d = decide(policy, state);
    return [d.ruleId, ...d.effects.map((e) => e.ruleId)];
  };

  test("her kural ulaşılabilir: üstündeki kurallar onu tamamen gölgelemiyor", () => {
    // Kuralın kendi koşulları sabitlenir, diğer boyutlar rastgele denenir.
    // Nadir kurallar da şansa kalmadan sınanır.
    const unreachable = policy.rules
      .filter((rule) => {
        // En nadir kural kabaca 5.000 denemede bir tutuyor; 50.000 deneme şansı devreden çıkarır.
        for (let i = 0; i < 50_000; i++) {
          if (firedBy(randomState(rule.when)).includes(rule.id)) return false;
        }
        return true;
      })
      .map((rule) => rule.id);
    assert.deepEqual(unreachable, []);
  });

  test("varsayılan kurala düşen durumlar %1'in altında", () => {
    const total = 100_000;
    let defaults = 0;
    for (let i = 0; i < total; i++) {
      if (decide(policy, randomState()).ruleId === "R999") defaults++;
    }
    assert.ok(defaults / total < 0.01, `varsayılana düşen: %${((100 * defaults) / total).toFixed(2)}`);
  });
});

describe("karar tablosu senaryoları (policy/tests.yaml)", () => {
  for (const c of suite.tests) {
    test(c.name, () => {
      const d = decide(policy, { ...suite.defaults, ...c.state });
      const continued = d.effects.map((e) => e.ruleId).filter((id) => id !== d.ruleId);
      assert.equal(d.ruleId, c.expect);
      assert.deepEqual(continued, c.effects_from ?? []);
    });
  }
});

describe("katman 5 seçenekleri", () => {
  test("kesin katmanlarda tek seçenek var, model karışmaz", () => {
    const d = decide(policy, { ...suite.defaults, contact: "stop_all" });
    assert.equal(d.layer, 1);
    assert.deepEqual(d.allowed, ["close_lost"]);
  });

  test("katman 5'te tutan bütün aksiyonlar ve bekle sunulur", () => {
    const d = decide(policy, {
      ...suite.defaults,
      event: "day_tick",
      stage: "quoted",
      quote: "active",
      days_left: "late",
    });
    assert.equal(d.layer, 5);
    assert.ok(d.allowed.includes("last_call"));
    assert.ok(d.allowed.includes("wait"));
    assert.ok(!d.allowed.includes("confirm_order"), "sipariş onayı modele seçenek olarak sunulamaz");
  });

  test("geçersiz değerle çağrılırsa hata verir", () => {
    assert.throws(() => decide(policy, { ...suite.defaults, purchase: "kesinlikle" }), /listede yok/);
    assert.throws(() => decide(policy, { event: "day_tick" }), /eksik/);
  });
});

describe("mesaj hakkı harcamayan kararlar", () => {
  const act = (state: State) => decide(policy, { ...suite.defaults, ...state }).action;

  test('"bakacağım" diyene teyit mesajı gitmez; süre isteyene gider', () => {
    assert.equal(act({ purchase: "deferred" }), "wait");
    assert.equal(act({ purchase: "deferred", contact: "later" }), "acknowledge");
  });

  test("bilgi eksikken teklif kararı çıkmaz", () => {
    assert.equal(act({ purchase: "explicit_yes" }), "ask_discovery");
    assert.equal(act({ purchase: "explicit_yes", facts: "complete" }), "quote_and_offer");
  });
});

describe("sınırlar", () => {
  const base: Counters = {
    today: 5,
    event: "day_tick",
    sentToday: 0,
    repliesToday: 0,
    sentTotal: 0,
    offersMade: 0,
    confirmationAsksForQuote: 0,
    unansweredTouches: 0,
    lastCallSent: false,
    anyChannelOpen: true,
  };
  const limit = (action: string, layer: number, counters: Partial<Counters> = {}) =>
    applyLimits(policy, { action, layer }, { ...base, ...counters });

  test("sınıra takılmayan karar aynen geçer", () => {
    assert.deepEqual(limit("follow_up", 5), { action: "follow_up", sendMessage: true });
  });

  test("mesajsız aksiyonlar sınırlardan etkilenmez", () => {
    assert.deepEqual(limit("wait", 5, { sentToday: 3 }), { action: "wait", sendMessage: false });
  });

  test("günlük sınır: bizim başlattığımız mesaj engellenir", () => {
    assert.deepEqual(limit("follow_up", 5, { sentToday: 1 }), {
      action: "wait",
      sendMessage: false,
      blockedBy: "outbound_per_lead_per_day",
    });
  });

  test("günlük sınıra takılan cevap kaybolmaz, ertesi güne kalır", () => {
    assert.deepEqual(limit("answer", 3, { sentToday: 1, event: "customer_message" }), {
      action: "wait",
      sendMessage: false,
      blockedBy: "outbound_per_lead_per_day",
      retryNextDay: true,
    });
  });

  test("API izin veriyorsa cevaplar günlük sınıra takılmaz (tek ayar)", () => {
    const relaxed = { ...policy, limits: { ...policy.limits, replies_exempt_from_daily_cap: true } };
    const reply = (counters: Partial<Counters>) =>
      applyLimits(relaxed, { action: "answer", layer: 3 }, { ...base, event: "customer_message", ...counters });
    assert.equal(reply({ sentToday: 1 }).sendMessage, true);
    assert.equal(reply({ sentToday: 3, repliesToday: 2 }).sendMessage, true);
    assert.equal(reply({ sentToday: 4, repliesToday: 3 }).retryNextDay, true, "cevapların da bir üst sınırı var");
    // Bizim başlattığımız mesajlar bu ayardan etkilenmez.
    assert.equal(
      applyLimits(relaxed, { action: "follow_up", layer: 5 }, { ...base, sentToday: 1 }).blockedBy,
      "outbound_per_lead_per_day",
    );
  });

  test("katman 5'ten çıkan karar da müşterinin mesajına karşılıksa cevaptır", () => {
    const blocked = limit("inform", 5, { sentToday: 1, event: "customer_message" });
    assert.equal(blocked.retryNextDay, true, "bilgilendirme yarına kalmalı, takip mesajına dönüşmemeli");
  });

  test("müşteri başına toplam mesaj hakkı", () => {
    const total = policy.limits.messages_per_lead_total;
    assert.equal(limit("follow_up", 5, { sentTotal: total - 1 }).sendMessage, true);
    assert.equal(limit("follow_up", 5, { sentTotal: total }).blockedBy, "messages_per_lead_total");
    assert.equal(limit("answer", 3, { sentTotal: total, event: "customer_message" }).blockedBy, "messages_per_lead_total");
    const unlimited = { ...policy, limits: { ...policy.limits, messages_per_lead_total: 0 } };
    assert.equal(applyLimits(unlimited, { action: "follow_up", layer: 5 }, { ...base, sentTotal: 500 }).sendMessage, true);
  });

  test("bütün kanallar kapalıysa mesaj gitmez ama sipariş onayı yürür", () => {
    assert.deepEqual(limit("confirm_order", 1, { anyChannelOpen: false }), {
      action: "confirm_order",
      sendMessage: false,
      blockedBy: "never_send_to_closed_channel",
    });
    assert.equal(limit("answer", 3, { anyChannelOpen: false }).action, "wait");
    assert.equal(limit("answer", 3, { anyChannelOpen: false }).retryNextDay, undefined, "kapalı kanala yarın da yazılmaz");
  });

  test("müşterinin istediği günden önce yazılmaz", () => {
    assert.equal(limit("follow_up", 5, { notBefore: 8 }).blockedBy, "respect_not_before");
    assert.equal(limit("follow_up", 5, { notBefore: 5 }).sendMessage, true);
  });

  test("müşteri kendisi yazdıysa bekleme tarihi cevabı engellemez", () => {
    assert.equal(limit("answer", 3, { notBefore: 8, event: "customer_message" }).sendMessage, true);
  });

  test("en çok iki teklif; müşterinin istediği değişiklik buna takılmaz", () => {
    assert.equal(limit("quote_and_offer", 5, { offersMade: 2 }).blockedBy, "offers_per_lead");
    assert.equal(limit("requote", 3, { offersMade: 2, event: "customer_message" }).sendMessage, true);
  });

  test("kapanış sorusu: teklifteki soru ve en çok bir hatırlatma", () => {
    assert.equal(
      limit("ask_confirmation", 5, { confirmationAsksForQuote: 2 }).blockedBy,
      "confirmation_asks_per_quote",
    );
    // Teklif mesajındaki kapanış sorusundan sonra bir hatırlatmaya izin var.
    assert.equal(limit("ask_confirmation", 5, { confirmationAsksForQuote: 1 }).sendMessage, true);
  });

  test("üç cevapsız temastan sonra ara verilir", () => {
    assert.equal(
      limit("follow_up", 5, { unansweredTouches: 3 }).blockedBy,
      "unanswered_touches_before_pause",
    );
  });

  test("her gün yazılmaz: bizim başlattığımız temaslar arasında en az iki gün", () => {
    assert.equal(limit("follow_up", 5, { today: 5, lastOutboundDay: 4 }).blockedBy, "days_between_touches");
    assert.equal(limit("follow_up", 5, { today: 5, lastOutboundDay: 3 }).sendMessage, true);
    // "Daha seyrek yazın" diyen müşteride aralık iki katı.
    assert.equal(limit("follow_up", 5, { today: 6, lastOutboundDay: 3, cadence: "halved" }).blockedBy, "days_between_touches");
    assert.equal(limit("follow_up", 5, { today: 7, lastOutboundDay: 3, cadence: "halved" }).sendMessage, true);
    // Müşteri yazdıysa cevap için aralık beklenmez.
    assert.equal(limit("answer", 3, { today: 5, lastOutboundDay: 4, event: "customer_message" }).sendMessage, true);
  });

  test("son çağrı bir kere yapılır", () => {
    assert.equal(limit("last_call", 5, { unansweredTouches: 3 }).sendMessage, true);
    assert.equal(limit("last_call", 5, { lastCallSent: true }).blockedBy, "last_call_once");
  });
});
