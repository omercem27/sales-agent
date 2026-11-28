// Deneme konuşması: bir insan müşteri rolünde yazar, karar ve denetim gerçek koddan geçer.
// Model bağlanana kadar "anlama" çıktısı elle verilir. Kayıt data/trial.json dosyasında birikir
// (repoya girmez), böylece aşama, bekleme tarihi ve karşılanan itirazlar adımlar arasında taşınır.
//
//   npm run trial -- reset [whatsapp|email|voice]
//   npm run trial -- tick                              yeni gün
//   npm run trial -- msg '<anlama JSON>' 'müşterinin tam metni'
//   npm run trial -- send '<mesaj taslağı>' [tutarlar: "500,1000"]
//   npm run trial -- quote active|expired|no_quote
//   npm run trial -- show

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyLimits, decide, loadPolicy } from "../src/brain/policy.ts";
import { absorb, afterAction, applyEffects, buildState, withObligations } from "../src/brain/state.ts";
import { checkDraft, detectStopRequest, stripQuoted } from "../src/guard/index.ts";
import type { Channel, Lead, Understanding } from "../src/types.ts";

type Trial = {
  lead: Lead;
  today: number;
  channel: Channel;
  quote: "no_quote" | "active" | "expired";
  ourMessages: string[];
  sentToday: number;
  repliesToday: number;
  sentTotal: number;
  confirmationAsks: number;
  unansweredTouches: number;
  lastCallSent: boolean;
  pendingAction?: string;
  pendingIsReply?: boolean;
  /** Günlük sınıra takılan cevap: karar yeniden verilmez, ertesi gün olduğu gibi gönderilir. */
  carriedOver?: { action: string; mustAnswer: string[] };
};

const dir = join(import.meta.dirname, "..", "data");
const file = join(dir, "trial.json");
const policy = loadPolicy();
const [command, arg1, arg2] = process.argv.slice(2);

const fresh = (channel: Channel): Trial => ({
  lead: {
    id: "trial",
    region: "EU_UK",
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
  },
  today: 0,
  channel,
  quote: "no_quote",
  ourMessages: [],
  sentToday: 0,
  repliesToday: 0,
  sentTotal: 0,
  confirmationAsks: 0,
  unansweredTouches: 0,
  lastCallSent: false,
});

const load = (): Trial => {
  if (!existsSync(file)) throw new Error("Önce: npm run trial -- reset");
  return JSON.parse(readFileSync(file, "utf8"));
};
const save = (t: Trial) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(t, null, 2));
};

function summary(t: Trial): string {
  const l = t.lead;
  const open = Object.entries(l.consent).filter(([, ok]) => ok).map(([c]) => c);
  return [
    `Gün ${t.today} · aşama ${l.stage} · teklif ${t.quote} · açık kanallar: ${open.join(", ") || "yok"}` +
      ` · mesaj ${t.sentTotal}/${policy.limits.messages_per_lead_total || "∞"}` +
      (l.fatigue === "high" ? " · YORGUN" : ""),
    `Bilgiler: günler ${l.facts.availableDays?.join(",") ?? "?"} · kişi ${l.facts.teamSize ?? "?"}` +
      ` · bekleme ${l.notBefore ? `${l.notBefore}. güne kadar` : "yok"}` +
      ` · aradığı: ${l.facts.needs?.join(", ") ?? "?"}` +
      ` · karşılanan itirazlar: ${l.objectionsHandled.join(", ") || "yok"}` +
      (l.guarded ? " · bilgi paylaşmıyor" : "") +
      (l.needsReview ? " · İNCELENMELİ" : ""),
  ].join("\n");
}

function handle(t: Trial, event: "customer_message" | "day_tick", u?: Understanding) {
  const ctx = { today: t.today, totalDays: 21, event, quote: t.quote, channel: t.channel };
  const lead = u ? absorb(t.lead, u) : t.lead;
  const decision = decide(policy, buildState(lead, ctx, u));
  const obligated = withObligations(policy, decision, u);
  t.lead = applyEffects(lead, decision, { policy, today: t.today, channel: t.channel, understanding: u });

  const limited = applyLimits(
    policy,
    { action: obligated.action, layer: decision.layer },
    {
      today: t.today,
      event,
      notBefore: event === "day_tick" ? lead.notBefore : undefined,
      sentToday: t.sentToday,
      repliesToday: t.repliesToday,
      sentTotal: t.sentTotal,
      offersMade: t.lead.offersMade,
      confirmationAsksForQuote: t.confirmationAsks,
      unansweredTouches: t.unansweredTouches,
      lastCallSent: t.lastCallSent,
      anyChannelOpen: Object.values(t.lead.consent).some(Boolean),
    },
  );
  t.pendingAction = limited.sendMessage ? limited.action : undefined;
  t.pendingIsReply = event === "customer_message";
  t.carriedOver = limited.retryNextDay ? obligated : undefined;

  for (const e of decision.effects.filter((e) => e.ruleId !== decision.ruleId)) {
    console.log(`Önce       : ${e.ruleId} ${JSON.stringify(e.effects)}`);
  }
  console.log(`Kural      : ${decision.ruleId} — ${decision.ruleName}`);
  console.log(`Katman     : ${decision.layer} (${decision.layer === 5 ? "model seçer" : "kesin kural"})`);
  if (decision.allowed.length > 1) console.log(`Seçenekler : ${decision.allowed.join(", ")}`);
  console.log(`Karar      : ${obligated.action}${obligated.action !== decision.action ? ` (tablo: ${decision.action}; soru olduğu için yükseltildi)` : ""}`);
  if (obligated.mustAnswer.length) console.log(`Yanıtlanacak: ${obligated.mustAnswer.join(" | ")}`);
  if (decision.verify) console.log(`Ek kontrol : ${decision.verify}`);
  if (limited.blockedBy) {
    console.log(
      `Sınır      : ${limited.blockedBy} → bugün mesaj gitmez` +
        (limited.retryNextDay ? `; "${obligated.action}" yarına kaldı, kaybolmaz` : ""),
    );
  }
  if (!limited.sendMessage && !limited.blockedBy) console.log("Mesaj      : gönderilmez");
}

switch (command) {
  case "reset": {
    const t = fresh((arg1 as Channel) ?? "whatsapp");
    save(t);
    console.log(`Yeni deneme · kanal ${t.channel}`);
    break;
  }
  case "tick": {
    const t = load();
    t.today += 1;
    t.sentToday = 0;
    t.repliesToday = 0;
    if (t.carriedOver) {
      // Dünden kalan cevap, bizim başlatacağımız her şeyden önce gelir.
      const { action, mustAnswer } = t.carriedOver;
      console.log(`Dünden kalan: "${action}" şimdi gönderilecek; yeni gün kararı verilmedi`);
      if (mustAnswer.length) console.log(`Yanıtlanacak: ${mustAnswer.join(" | ")}`);
      t.pendingAction = action;
      t.pendingIsReply = true;
      t.carriedOver = undefined;
    } else {
      handle(t, "day_tick");
    }
    console.log(summary(t));
    save(t);
    break;
  }
  case "msg": {
    const t = load();
    const raw = arg2 ?? "";
    const own = stripQuoted(raw, t.ourMessages);
    if (own !== raw.trim()) console.log(`Alıntı     : bizim mesajımız ayıklandı → "${own}"`);

    const u: Understanding = {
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
      ...JSON.parse(arg1 ?? "{}"),
    };
    // Kelime ağı ve model birlikte çalışır: biri yakalarsa kanal kapanır.
    const stop = detectStopRequest(own);
    if (stop) {
      console.log(`Kelime ağı : "${stop.matched}" (${stop.scope})`);
      const fromNet = stop.scope === "all" ? "stop_all" : "stop_channel";
      if (u.contact !== "stop_all" && u.contact !== fromNet) {
        console.log(`             model "${u.contact}" dedi; ağ yakaladığı için ${fromNet} uygulanıyor`);
        u.contact = fromNet;
      }
    }
    t.unansweredTouches = 0;
    handle(t, "customer_message", u);
    console.log(summary(t));
    save(t);
    break;
  }
  case "send": {
    const t = load();
    const amounts = (arg2 ?? "").split(",").filter(Boolean).map((v) => ({ value: Number(v), currency: "USD" }));
    const result = checkDraft({ channel: t.channel, text: arg1 ?? "" }, t.lead, { amounts, percents: [] });
    if (!t.pendingAction) console.log("Uyarı      : son karar mesaj göndermeye izin vermiyordu");
    if (!result.ok) {
      console.log(`Denetim    : ENGELLENDİ (${result.rule}) ${result.detail}`);
      break;
    }
    console.log(`Denetim    : geçti · ${t.pendingAction ?? "?"} gönderildi (${t.channel})`);
    const action = t.pendingAction ?? "";
    t.lead = afterAction(t.lead, action);
    if (action === "quote_and_offer" || action === "requote") {
      t.quote = "active";
      t.confirmationAsks = 1;
    } else if (action === "ask_confirmation") t.confirmationAsks += 1;
    else if (action === "last_call") t.lastCallSent = true;
    t.ourMessages = [...t.ourMessages, arg1 ?? ""].slice(-5);
    t.sentToday += 1;
    t.sentTotal += 1;
    if (t.pendingIsReply) t.repliesToday += 1;
    t.unansweredTouches += 1;
    t.pendingAction = undefined;
    save(t);
    break;
  }
  case "quote": {
    const t = load();
    t.quote = arg1 as Trial["quote"];
    save(t);
    console.log(summary(t));
    break;
  }
  case "show":
    console.log(summary(load()));
    break;
  default:
    console.log("Komutlar: reset [kanal] | tick | msg '<anlama JSON>' 'metin' | send 'taslak' [tutarlar] | quote <durum> | show");
}
