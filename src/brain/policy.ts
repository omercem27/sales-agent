// Karar tablosu motoru: policy/rules.yaml dosyasını okur, doğrular ve çalıştırır.
// Burada satış mantığı yoktur; mantığın tamamı YAML dosyasındadır.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

export type State = Record<string, string>;

type Condition = Record<string, string | string[]>;

export type Rule = {
  id: string;
  name: string;
  when?: Condition;
  do?: string;
  effects?: Record<string, unknown>;
  continue?: boolean;
  verify?: string;
};

export type Limits = {
  // Mesaj hakları organizatör API'sine bağlıdır; rules.yaml'da ayarlanır.
  outbound_per_lead_per_day: number;
  /** Müşteri başına toplam mesaj hakkı; 0 = sınır yok. */
  messages_per_lead_total: number;
  /** true ise müşterinin sorusuna cevap günlük sınıra takılmaz. */
  replies_exempt_from_daily_cap: boolean;
  replies_per_lead_per_day: number;
  offers_per_lead: number;
  confirmation_asks_per_quote: number;
  unanswered_touches_before_pause: number;
  /** Bizim başlattığımız iki temas arasında en az kaç gün. */
  days_between_touches: number;
  cooldown_days_after_irritation: number;
  default_later_days: number;
  never_send_to_closed_channel: boolean;
  respect_not_before: boolean;
};

export type Policy = {
  version: number;
  /** Mesaj ve müşteri boyutları tek sözlükte: boyut adı → izinli değerler. */
  dimensions: Record<string, string[]>;
  actions: Record<string, { message: boolean; needs?: string }>;
  limits: Limits;
  rules: Rule[];
  /** Dosyanın geri kalanı (rollout, learning, call ...) olduğu gibi. */
  raw: Record<string, unknown>;
};

export type PolicyDecision = {
  ruleId: string;
  ruleName: string;
  layer: number;
  action: string;
  /** Katman 5'te modele sunulacak seçenekler; diğer katmanlarda tek eleman. */
  allowed: string[];
  /** Sırayla uygulanacak kayıt güncellemeleri (önce "continue" kuralları, sonra sonuç kuralı). */
  effects: { ruleId: string; effects: Record<string, unknown> }[];
  verify?: string;
};

const DEFAULT_PATH = join(import.meta.dirname, "..", "..", "policy", "rules.yaml");
const RULE_ID = /^R\d{3}[A-Z]?$/;

/** Katman, kural numarasının ilk hanesidir: R203 → 2. */
export function layerOf(ruleId: string): number {
  return Number(ruleId[1]);
}

/**
 * Sınırlar ortam değişkeniyle geçici olarak değiştirilebilir: LIMIT_<AD>, büyük harfle.
 * Örnek: LIMIT_REPLIES_EXEMPT_FROM_DAILY_CAP=true npm start. Dosyadaki değer değişmez; deneme içindir.
 */
function withEnvOverrides<T extends Record<string, unknown>>(limits: T): T {
  const out: Record<string, unknown> = { ...limits };
  for (const key of Object.keys(limits)) {
    const value = process.env[`LIMIT_${key.toUpperCase()}`];
    if (value === undefined || value === "") continue;
    out[key] = value === "true" ? true : value === "false" ? false : Number.isFinite(Number(value)) ? Number(value) : value;
  }
  return out as T;
}

export function loadPolicy(path: string = DEFAULT_PATH): Policy {
  const raw = parse(readFileSync(path, "utf8")) as Record<string, any>;
  const policy: Policy = {
    version: raw.version,
    dimensions: { ...raw.dimensions.message, ...raw.dimensions.lead },
    actions: raw.actions,
    limits: withEnvOverrides(raw.limits),
    rules: raw.rules,
    raw,
  };
  const errors = validatePolicy(policy);
  if (errors.length > 0) {
    throw new Error(`Karar tablosu geçersiz:\n  ${errors.join("\n  ")}`);
  }
  return policy;
}

/** Yapı kontrolü: boş liste dönerse tablo geçerlidir. */
export function validatePolicy(policy: Policy): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();

  for (const rule of policy.rules) {
    if (!RULE_ID.test(rule.id)) errors.push(`${rule.id}: kural numarası R + üç hane olmalı`);
    if (seen.has(rule.id)) errors.push(`${rule.id}: numara iki kere kullanılmış`);
    seen.add(rule.id);

    for (const [dim, expected] of Object.entries(rule.when ?? {})) {
      const allowed = policy.dimensions[dim];
      if (!allowed) {
        errors.push(`${rule.id}: bilinmeyen boyut "${dim}"`);
        continue;
      }
      for (const value of [expected].flat()) {
        if (!allowed.includes(value)) errors.push(`${rule.id}: ${dim}="${value}" listede yok`);
      }
    }

    if (rule.continue) {
      if (rule.do) errors.push(`${rule.id}: "continue" kuralında "do" olmaz`);
      if (!rule.effects) errors.push(`${rule.id}: "continue" kuralı "effects" içermeli`);
    } else if (!rule.do || !policy.actions[rule.do]) {
      errors.push(`${rule.id}: bilinmeyen aksiyon "${rule.do}"`);
    }
  }

  const last = policy.rules.at(-1);
  if (!last || last.continue || Object.keys(last.when ?? {}).length > 0) {
    errors.push("Son kural koşulsuz olmalı; yoksa bazı durumlar cevapsız kalır");
  }
  if (!policy.actions.wait) errors.push('"wait" aksiyonu tanımlı olmalı');
  return errors;
}

function matches(rule: Rule, state: State): boolean {
  for (const [dim, expected] of Object.entries(rule.when ?? {})) {
    if (![expected].flat().includes(state[dim])) return false;
  }
  return true;
}

/** Durumda eksik ya da listede olmayan bir değer varsa hata fırlatır. */
export function assertValidState(policy: Policy, state: State): void {
  const problems: string[] = [];
  for (const [dim, allowed] of Object.entries(policy.dimensions)) {
    const value = state[dim];
    if (value === undefined) problems.push(`${dim} eksik`);
    else if (!allowed.includes(value)) problems.push(`${dim}="${value}" listede yok`);
  }
  if (problems.length > 0) throw new Error(`Geçersiz durum: ${problems.join(", ")}`);
}

/**
 * Bir durum için kararı verir.
 * Kurallar sırayla denenir; "continue" kuralları etkilerini bırakıp geçer, tutan ilk normal kural sonuçtur.
 */
export function decide(policy: Policy, state: State): PolicyDecision {
  assertValidState(policy, state);

  const effects: PolicyDecision["effects"] = [];
  for (const rule of policy.rules) {
    if (!matches(rule, state)) continue;
    if (rule.effects) effects.push({ ruleId: rule.id, effects: rule.effects });
    if (rule.continue) continue;

    const layer = layerOf(rule.id);
    const action = rule.do!;
    return {
      ruleId: rule.id,
      ruleName: rule.name,
      layer,
      action,
      allowed: layer === 5 ? allowedInLayer5(policy, state) : [action],
      effects,
      verify: rule.verify,
    };
  }
  throw new Error("Hiçbir kural tutmadı; son kural koşulsuz olmalıydı");
}

/** Katman 5'te tutan bütün kuralların aksiyonları ve her zaman "wait". */
function allowedInLayer5(policy: Policy, state: State): string[] {
  const actions = new Set<string>();
  for (const rule of policy.rules) {
    if (layerOf(rule.id) === 5 && !rule.continue && matches(rule, state)) actions.add(rule.do!);
  }
  actions.add("wait");
  return [...actions];
}

// ---------------------------------------------------------------------------
// Sınırlar: hangi kural çalışırsa çalışsın aşılamaz
// ---------------------------------------------------------------------------

export type Counters = {
  /** Sunucunun bildirdiği gün numarası. */
  today: number;
  event: "customer_message" | "day_tick";
  /** Müşterinin yazılmasını istediği en erken gün. */
  notBefore?: number;
  /** Bugün bu müşteriye gönderilen bütün mesajlar. */
  sentToday: number;
  /** Bunların kaçı müşterinin mesajına cevaptı. */
  repliesToday: number;
  /** Bu müşteriye bugüne kadar gönderilen toplam mesaj. */
  sentTotal: number;
  offersMade: number;
  confirmationAsksForQuote: number;
  unansweredTouches: number;
  lastCallSent: boolean;
  /** Bu müşteriye en son mesaj gönderdiğimiz gün. */
  lastOutboundDay?: number;
  /** "Daha seyrek yazın" dediyse temas aralığı iki katına çıkar. */
  cadence?: "normal" | "halved";
  /** İzni açık en az bir kanal var mı? */
  anyChannelOpen: boolean;
};

export type LimitedDecision = {
  action: string;
  /** Mesaj gönderilecek mi? Sipariş onayı gibi aksiyonlar mesajsız da yürür. */
  sendMessage: boolean;
  /** Karar bir sınıra takıldıysa hangisi. */
  blockedBy?: string;
  /**
   * Müşterinin mesajına cevap günlük sınıra takıldı: karar kaybolmaz,
   * ertesi gün bizim başlatacağımız her şeyden önce gönderilir.
   */
  retryNextDay?: boolean;
};

const OFFER_ACTIONS = ["quote_and_offer", "requote"];
const OUTREACH_ACTIONS = ["first_touch", "follow_up"];

export function applyLimits(
  policy: Policy,
  decision: { action: string; layer: number },
  counters: Counters,
): LimitedDecision {
  const { limits } = policy;
  const { action, layer } = decision;
  const hasMessage = policy.actions[action]?.message ?? false;
  if (!hasMessage) return { action, sendMessage: false };

  const block = (blockedBy: string): LimitedDecision =>
    // Sipariş onayı mesajsız da geçerlidir; diğer her şey beklemeye döner.
    action === "confirm_order"
      ? { action, sendMessage: false, blockedBy }
      : { action: "wait", sendMessage: false, blockedBy };

  if (limits.never_send_to_closed_channel && !counters.anyChannelOpen) {
    return block("never_send_to_closed_channel");
  }
  if (limits.messages_per_lead_total > 0 && counters.sentTotal >= limits.messages_per_lead_total) {
    return block("messages_per_lead_total");
  }

  // Müşterinin mesajına verilen her karşılık cevaptır; hangi katmandan çıktığı fark etmez
  // ("detay veremem" diyene bilgilendirme katman 5'ten çıkar ama yine cevaptır).
  const isReply = counters.event === "customer_message";
  // Davranış sınırları (teklif sayısı, kapanış sorusu, cevapsız temas) ise satış ilerlemesi
  // katmanından çıkan kararlar içindir; müşterinin açık isteğine (katman 2-4) uygulanmaz.
  const weInitiated = layer >= 5;

  // Günlük sınır. API izin veriyorsa (replies_exempt_from_daily_cap) cevaplar ayrı sayılır.
  const overDailyCap =
    isReply && limits.replies_exempt_from_daily_cap
      ? counters.repliesToday >= limits.replies_per_lead_per_day
      : counters.sentToday >= limits.outbound_per_lead_per_day;
  if (overDailyCap) {
    const blocked = block("outbound_per_lead_per_day");
    // Müşterinin sorusu cevapsız bırakılmaz: bugün gönderilemiyorsa yarına kalır.
    return isReply ? { ...blocked, retryNextDay: true } : blocked;
  }

  // Aşağıdaki sınırlar yalnızca bizim başlattığımız temaslar içindir.
  if (!weInitiated) return { action, sendMessage: true };

  if (
    limits.respect_not_before &&
    counters.event === "day_tick" &&
    counters.notBefore !== undefined &&
    counters.today < counters.notBefore
  ) {
    return block("respect_not_before");
  }
  // Her gün yazılmaz. Yalnızca yeni gün kararları için: müşteri yazdıysa aralık beklenmez.
  const gap = limits.days_between_touches * (counters.cadence === "halved" ? 2 : 1);
  if (
    counters.event === "day_tick" &&
    counters.lastOutboundDay !== undefined &&
    counters.today - counters.lastOutboundDay < gap
  ) {
    return block("days_between_touches");
  }
  if (OFFER_ACTIONS.includes(action) && counters.offersMade >= limits.offers_per_lead) {
    return block("offers_per_lead");
  }
  if (
    action === "ask_confirmation" &&
    counters.confirmationAsksForQuote >= limits.confirmation_asks_per_quote
  ) {
    return block("confirmation_asks_per_quote");
  }
  if (
    OUTREACH_ACTIONS.includes(action) &&
    counters.unansweredTouches >= limits.unanswered_touches_before_pause
  ) {
    return block("unanswered_touches_before_pause");
  }
  if (action === "last_call" && counters.lastCallSent) {
    return block("last_call_once");
  }
  return { action, sendMessage: true };
}
