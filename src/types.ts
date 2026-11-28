// Modüller arası sözleşme. Değişiklik herkese haber verilerek yapılır.
// Değer listeleri policy/rules.yaml içindeki "dimensions" ile aynı olmalıdır.
// Motor, listede olmayan bir değerle çağrılırsa hata verir (assertValidState).

export type Channel = "voice" | "whatsapp" | "email";

export type Stage =
  | "new"
  | "contacted"
  | "discovered"
  | "quoted"
  | "verbal_yes"
  | "ordered"
  | "lost";

export type Facts = {
  budget?: string;
  availableDays?: number;
  teamSize?: number;
  wantsBooth?: boolean;
  objections: string[];
};

/** Müşteri kaydı: veritabanındaki satır. */
export type Lead = {
  id: string;
  region: "US" | "EU_UK" | "OTHER";
  segment?: "funded" | "growing" | "early" | "time_limited";
  stage: Stage;
  facts: Facts;
  readiness: "low" | "mid" | "high";
  fatigue: "normal" | "high";
  consent: Record<Channel, boolean>;
  /** Bu günden önce biz yazmayız. */
  notBefore?: number;
  offersMade: number;
  activeQuoteId?: string;
  orderId?: string;
  /** Hangi deneyde hangi seçenek. */
  variants: Record<string, string>;
};

/** brain/extract çıktısı. */
export type Understanding = {
  quality: "clear" | "ambiguous" | "garbled" | "empty" | "auto_reply" | "off_topic";
  purchase:
    | "explicit_yes"
    | "conditional_yes"
    | "leaning_yes"
    | "no_signal"
    | "leaning_no"
    | "explicit_no";
  refersToQuote: "this_quote" | "unclear" | "not_about_purchase";
  condition:
    | "no_condition"
    | "price"
    | "approval"
    | "dates"
    | "team_size"
    | "travel"
    | "needs_info"
    | "other";
  contact: "no_request" | "later" | "switch_channel" | "slow_down" | "stop_channel" | "stop_all";
  /** "iki hafta sonra" → 14 */
  contactWhenDays?: number;
  request: "no_request" | "question" | "price" | "change" | "callback" | "other";
  tone: "positive" | "neutral" | "irritated";
  language: "tr" | "en" | "mixed";
  facts: Partial<Facts>;
  /** Mesajdan birebir alıntı; kod doğrular. */
  evidence: { purchase?: string; contact?: string };
};

/** Sunucudan gelen teklif. Alanlar API dokümanına göre güncellenecek. */
export type Quote = {
  id: string;
  leadId: string;
  ticketType: string;
  amount: number;
  currency: string;
  status: "active" | "expired";
};

/** brain/policy + brain/choose çıktısı. */
export type Decision = {
  ruleId: string;
  action: string;
  /** Katman 5'te model seçtiyse "model". */
  chosenBy: "rule" | "model";
  /** Modele sunulan seçenekler. */
  allowed: string[];
  /** Sırayla uygulanacak kayıt güncellemeleri. */
  effects: { ruleId: string; effects: Record<string, unknown> }[];
  /** Sipariş gibi kararlardan önce çalışması gereken ek doğrulama. */
  verify?: string;
  channel?: Channel;
  ticketType?: string;
  reason: string;
};

/** brain/compose çıktısı, guard girdisi. */
export type Draft = {
  leadId: string;
  channel: Channel;
  text: string;
  promptVersion: string;
  examplesUsed: string[];
};

export type GuardResult = { ok: true } | { ok: false; rule: string; detail: string };
