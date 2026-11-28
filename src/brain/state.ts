// Müşteri kaydı ile karar tablosu arasındaki köprü:
//   - kaydı ve modelin anladığını tablonun okuduğu tek değerli duruma çevirir,
//   - kuralların "effects" alanını kayda uygular,
//   - aşamayı ilerletir.
// Hepsi saf fonksiyondur: kaydı değiştirmez, yenisini döndürür.

import type { Channel, Condition, Facts, Lead, Request, Segment, Understanding } from "../types.ts";
import type { Policy, PolicyDecision, State } from "./policy.ts";

// Listeden tabloya girecek tek değer. Sıra, yanlış karar vermenin maliyetine göredir:
// değişiklik isteği gözden kaçarsa yanlış sipariş açılır, o yüzden en önde.
const REQUEST_PRIORITY: Request[] = ["change", "privacy", "price", "callback", "question", "other"];
const CONDITION_PRIORITY: Condition[] = [
  "price",
  "approval",
  "dates",
  "team_size",
  "travel",
  "needs_info",
  "other",
];

export function primaryRequest(u: Pick<Understanding, "requests">): Request | "no_request" {
  return REQUEST_PRIORITY.find((r) => u.requests.includes(r)) ?? "no_request";
}

export function primaryCondition(u: Pick<Understanding, "conditions">): Condition | "no_condition" {
  return CONDITION_PRIORITY.find((c) => u.conditions.includes(c)) ?? "no_condition";
}

/** Müşterinin tipi: kendi söylediği, CRM'deki kaydın önüne geçer. */
export function segmentOf(lead: Pick<Lead, "segment" | "facts">): Segment | undefined {
  return lead.facts.segment ?? lead.segment;
}

/** Kaç bilet istediği; söylemediyse 1. */
export function quantityOf(lead: Pick<Lead, "facts">): number {
  return lead.facts.teamSize ?? 1;
}

/**
 * Bilet seçmeye yetecek bilgi var mı? Bilet müşterinin tipine göre seçilir; tip CRM'den ya da
 * müşterinin sözünden gelir. Adet bilinmiyorsa 1 sayılır, ayrıca sorulmaz.
 */
export function factsComplete(lead: Pick<Lead, "segment" | "facts">): boolean {
  return segmentOf(lead) !== undefined;
}

/**
 * Müşteri bize sıfırdan gelmez: CRM'de bir aşaması vardır. Bizim başlangıç aşamamız ona göre konur.
 * "Teklif gönderildi" aşamasındaki müşterinin bizde kayıtlı teklifi yoktur; teklif yeniden alınır.
 */
export function initialFromCrm(
  crmStage: string | undefined,
  /** Sunucuda bu müşterinin siparişi var mı? Verilmezse "booked" aşaması sipariş var sayılır. */
  hasOrder = crmStage === "booked",
): Pick<Lead, "stage" | "engaged" | "readiness" | "orderId"> {
  // Aşama ne olursa olsun, sunucuda sipariş varsa satış bitmiştir.
  if (hasOrder) return { stage: "ordered", engaged: true, readiness: "high", orderId: "crm" };
  switch (crmStage) {
    case "booked":
      // CRM "rezervasyon yapıldı" diyor ama sipariş yok: satın almaya en yakın müşteri, teklifle ilerlenir.
      return { stage: "discovered", engaged: true, readiness: "high", orderId: undefined };
    case "not_interested":
      return { stage: "lost", engaged: true, readiness: "low", orderId: undefined };
    case "qualified":
    case "proposal_sent":
      return { stage: "discovered", engaged: true, readiness: "high", orderId: undefined };
    case "interested":
      return { stage: "contacted", engaged: true, readiness: "mid", orderId: undefined };
    case "contacted":
      return { stage: "contacted", engaged: false, readiness: "low", orderId: undefined };
    default:
      return { stage: "new", engaged: false, readiness: "low", orderId: undefined };
  }
}

/**
 * Müşteriye hangi dilde yazılacağı: konuşmada kullandığı dil; henüz yazmadıysa CRM'deki dil bilgisi;
 * o da yoksa Türkçe. Müşteri mesajı olmayan adımlarda da (takip, uygunluk sonucu, teklif) aynı dil sürer.
 */
export function languageOf(lead: Pick<Lead, "language" | "crm">, lastMessage?: "tr" | "en" | "mixed"): "tr" | "en" | "mixed" {
  if (lead.language) return lead.language;
  // Henüz anlaşılır bir mesajı yok; elimizdeki tek ipucu son (belirsiz) mesajının dili.
  if (lastMessage) return lastMessage;
  const entries = Object.entries(lead.crm ?? {}).filter(([key]) => /lang/i.test(key));
  const value = (entries.find(([key]) => /prefer/i.test(key)) ?? entries[0])?.[1] ?? "";
  if (/t[uü]rk|\btr\b/i.test(value)) return "tr";
  return /engl|ingiliz|\ben\b/i.test(value) ? "en" : "tr";
}

export type Context = {
  /** Sunucunun bildirdiği gün numarası (1'den başlar). */
  today: number;
  totalDays: number;
  event: "customer_message" | "day_tick";
  quote: "no_quote" | "active" | "expired";
  /** Konuşmanın sürdüğü kanal. */
  channel: Channel;
};

function daysLeft(ctx: Context): "early" | "mid" | "late" {
  const share = ctx.today / ctx.totalDays;
  if (share <= 1 / 3) return "early";
  if (share <= 0.8) return "mid";
  return "late";
}

/** Müşteri mesajı olmayan olaylar (yeni gün) için mesaj boyutlarının nötr değerleri. */
const NO_MESSAGE: State = {
  quality: "clear",
  purchase: "no_signal",
  refers_to_quote: "not_about_purchase",
  condition: "no_condition",
  contact: "no_request",
  request: "no_request",
  tone: "neutral",
  language: "tr",
};

/** Karar tablosunun okuduğu durum. Müşteri mesajı yoksa `understanding` verilmez. */
export function buildState(lead: Lead, ctx: Context, understanding?: Understanding): State {
  const u = understanding;
  const condition = u ? primaryCondition(u) : "no_condition";
  const message: State = u
    ? {
        quality: u.quality,
        purchase: u.purchase,
        refers_to_quote: u.refersToQuote,
        condition,
        contact: u.contact,
        request: primaryRequest(u),
        tone: u.tone,
        language: u.language,
      }
    : NO_MESSAGE;

  return {
    ...message,
    event: ctx.event,
    stage: lead.stage,
    quote: ctx.quote,
    facts: factsComplete(lead) ? "complete" : "incomplete",
    readiness: lead.readiness,
    fatigue: lead.fatigue,
    days_left: daysLeft(ctx),
    clarify_asked: lead.clarifyAsked ? "already" : "not_yet",
    engaged: lead.engaged ? "engaged" : "not_yet",
    openness: lead.guarded || u?.declinedInfo ? "guarded" : "open",
    // İtirazlar tür tür izlenir: tarih itirazı karşılandı diye fiyat itirazı "denendi" sayılmaz.
    objection_tried:
      condition !== "no_condition" && lead.objectionsHandled.includes(condition) ? "already" : "not_yet",
  };
}

/**
 * Hazır olma puanı: teklif için doğru an mı?
 * İlk sürüm bilerek basittir ve tahmindir; değerlendirici sonuçlarına göre geliştirilecek.
 *   low  — henüz anlaşılır bir şey yazmadı, sinirli ya da hayıra yakın
 *   high — konuşuyor ve tipi biliniyor: hangi biletin uygun olduğu belli, teklif verilebilir
 *   mid  — konuşuyor ama bilgi eksik
 */
export function scoreReadiness(input: {
  engaged: boolean;
  /** Bilet seçmeye yetecek bilgi var mı (müşteri tipi biliniyor mu). */
  complete: boolean;
  tone: Understanding["tone"];
  purchase: Understanding["purchase"];
}): Lead["readiness"] {
  if (!input.engaged || input.tone === "irritated") return "low";
  if (input.purchase === "leaning_no" || input.purchase === "explicit_no") return "low";
  return input.complete ? "high" : "mid";
}

/** Modelin anladığını kayda işler ve bilgiler tamamlandıysa aşamayı ilerletir. */
export function absorb(lead: Lead, u: Understanding): Lead {
  const union = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])];
  const needs = union(lead.facts.needs, u.facts.needs);
  const facts: Facts = {
    ...lead.facts,
    ...u.facts,
    ...(needs.length > 0 ? { needs } : {}),
    objections: union(lead.facts.objections, u.facts.objections),
  };
  const complete = factsComplete({ segment: lead.segment, facts });
  const engaged = lead.engaged || u.quality === "clear";
  // "İhtiyaç anlaşıldı": müşteri konuşuyor ve hangi biletin uygun olduğu belli.
  const stage = (lead.stage === "new" || lead.stage === "contacted") && complete && engaged ? "discovered" : lead.stage;
  return {
    ...lead,
    facts,
    stage,
    readiness: scoreReadiness({ engaged, complete, tone: u.tone, purchase: u.purchase }),
    // Anlaşılır bir mesaj geldiyse netleştirme sayacı sıfırlanır.
    clarifyAsked: u.quality === "clear" ? false : lead.clarifyAsked,
    engaged,
    guarded: lead.guarded || u.declinedInfo === true,
    ...(u.brief || lead.wantsBrief ? { wantsBrief: true } : {}),
    // Tek kelimelik ya da anlaşılmayan mesajın dili güvenilmez; yalnızca anlaşılır mesaj dili değiştirir.
    ...(u.quality === "clear" ? { language: u.language } : {}),
    // Müşteri sakin bir mesajla geri döndüyse yorgunluk kalkar. Sinirli mesajda R108 yeniden işaretler.
    fatigue: u.quality === "clear" && u.tone !== "irritated" ? "normal" : lead.fatigue,
  };
}

// ---------------------------------------------------------------------------
// Etkiler: rules.yaml'daki "effects" alanının kayda uygulanması
// ---------------------------------------------------------------------------

type EffectContext = {
  policy: Policy;
  today: number;
  channel: Channel;
  understanding?: Understanding;
};

type Effect = (lead: Lead, value: unknown, ctx: EffectContext) => Lead;

/** Bekleme tarihi yalnızca ileri alınır: müşterinin istediği süreyi hiçbir kural kısaltamaz. */
const postpone = (lead: Lead, until: number): Lead => ({
  ...lead,
  notBefore: Math.max(lead.notBefore ?? 0, until),
});

const EFFECTS: Record<string, Effect> = {
  close_channels: (lead, value, ctx) => ({
    ...lead,
    consent:
      value === "all"
        ? { voice: false, whatsapp: false, email: false }
        : // Müşteri kanalı adıyla söylediyse o kanal kapanır: WhatsApp'tan "aramayın" diyende telefon, WhatsApp değil.
          { ...lead.consent, [ctx.understanding?.stopChannel ?? ctx.channel]: false },
  }),
  stage: (lead, value) => ({ ...lead, stage: value as Lead["stage"] }),
  not_before_days: (lead, value, ctx) => postpone(lead, ctx.today + (value as number)),
  not_before: (lead, _value, ctx) =>
    postpone(lead, ctx.today + (ctx.understanding?.contactWhenDays ?? ctx.policy.limits.default_later_days)),
  fatigue: (lead, value) => ({ ...lead, fatigue: value as Lead["fatigue"] }),
  preferred_channel: (lead, value, ctx) => {
    const channel = value === "requested" ? ctx.understanding?.requestedChannel : (value as Channel);
    return channel ? { ...lead, preferredChannel: channel } : lead;
  },
  cadence: (lead, value) => ({ ...lead, cadence: value as Lead["cadence"] }),
  objection_tried: (lead, _value, ctx) => {
    const condition = ctx.understanding ? primaryCondition(ctx.understanding) : "no_condition";
    if (condition === "no_condition" || lead.objectionsHandled.includes(condition)) return lead;
    return { ...lead, objectionsHandled: [...lead.objectionsHandled, condition] };
  },
  clarify_asked: (lead) => ({ ...lead, clarifyAsked: true }),
  flag_for_review: (lead) => ({ ...lead, needsReview: true }),
};

export const KNOWN_EFFECTS = Object.keys(EFFECTS);

export function applyEffects(lead: Lead, decision: Pick<PolicyDecision, "effects">, ctx: EffectContext): Lead {
  let next = lead;
  for (const { ruleId, effects } of decision.effects) {
    for (const [name, value] of Object.entries(effects)) {
      const effect = EFFECTS[name];
      if (!effect) throw new Error(`${ruleId}: bilinmeyen etki "${name}"`);
      next = effect(next, value, ctx);
    }
  }
  return next;
}

/** Bir aksiyon gerçekten gönderildikten sonra aşamayı ve sayaçları ilerletir. */
export function afterAction(lead: Lead, action: string): Lead {
  switch (action) {
    case "first_touch":
      return lead.stage === "new" ? { ...lead, stage: "contacted" } : lead;
    case "quote_and_offer":
    case "requote":
      return { ...lead, stage: "quoted", offersMade: lead.offersMade + 1 };
    case "confirm_order":
      return { ...lead, stage: "ordered" };
    default:
      return lead;
  }
}

// ---------------------------------------------------------------------------
// Yükümlülükler: müşterinin sorusu, hangi kural çalışırsa çalışsın cevaplanır
// ---------------------------------------------------------------------------

export type Obligated = { action: string; mustAnswer: string[] };

export function withObligations(
  policy: Policy,
  decision: Pick<PolicyDecision, "action">,
  understanding?: Pick<Understanding, "questions">,
): Obligated {
  const mustAnswer = understanding?.questions ?? [];
  // Karar "bekle" çıktı ama müşteri bir şey sordu: soru cevapsız bırakılmaz.
  // "ignore" ve "close_lost" yükseltilmez: birincisi mesaj değildir, ikincisinde kanallar kapalıdır.
  if (mustAnswer.length > 0 && decision.action === "wait" && policy.actions.answer) {
    return { action: "answer", mustAnswer };
  }
  return { action: decision.action, mustAnswer };
}
