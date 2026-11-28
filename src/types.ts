// Modüller arası sözleşme. Değişiklik herkese haber verilerek yapılır.
// Değer listeleri policy/rules.yaml içindeki "dimensions" ile aynı olmalıdır.
// Motor, listede olmayan bir değerle çağrılırsa hata verir (assertValidState).

export type Channel = "voice" | "whatsapp" | "email";

export type Day = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export type Stage =
  | "new"
  | "contacted"
  | "discovered"
  | "quoted"
  | "verbal_yes"
  | "ordered"
  | "lost";

/** Satın almanın önündeki engel ya da evetin bağlı olduğu şey. */
export type Condition = "price" | "approval" | "dates" | "team_size" | "travel" | "needs_info" | "other";

/** Müşterinin bizden şu an istediği şey. */
export type Request = "question" | "price" | "change" | "callback" | "privacy" | "other";

export type Facts = {
  budget?: string;
  /** Müşterinin gelebileceği günler. Sayı değil, hangi günler: bilet seçimi buna bakar. */
  availableDays?: Day[];
  teamSize?: number;
  /** Müşteri bahsetmedikçe "hayır" sayılır; ayrıca sorulmaz. */
  wantsBooth?: boolean;
  /** Müşterinin aradığı şey ("stajyer", "yatırım", "müşteri"). İlk sorumuzun cevabı burada tutulur. */
  needs?: string[];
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
  preferredChannel?: Channel;
  cadence: "normal" | "halved";
  /** Bu günden önce biz yazmayız. Kurallar bu tarihi ileri alabilir, geri alamaz. */
  notBefore?: number;
  /** Daha önce karşılanan itiraz türleri; her tür en çok bir kere karşılanır. */
  objectionsHandled: Condition[];
  /** Son belirsiz mesaj için netleştirme sorusu soruldu mu? */
  clarifyAsked: boolean;
  /** Müşteri bugüne kadar anlaşılır bir mesaj yazdı mı? Yazmadıysa anlaşılmayan cevabına soru sorulmaz. */
  engaged: boolean;
  /** Müşteri bilgi paylaşmak istemediğini söyledi; girişimi hakkında soru sorulmaz. */
  guarded: boolean;
  offersMade: number;
  activeQuoteId?: string;
  orderId?: string;
  /** Tabloda karşılığı bulunmayan bir duruma düştü; bir insan baksın. */
  needsReview: boolean;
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
    | "deferred"
    | "no_signal"
    | "leaning_no"
    | "explicit_no";
  refersToQuote: "this_quote" | "unclear" | "not_about_purchase";
  /** Liste: müşteri tek mesajda birden fazla engel söyleyebilir ("pahalı, ortağıma da sorayım"). */
  conditions: Condition[];
  contact: "no_request" | "later" | "switch_channel" | "slow_down" | "stop_channel" | "stop_all";
  /** "iki hafta sonra" → 14 */
  contactWhenDays?: number;
  /** "WhatsApp'tan yazın" → whatsapp */
  requestedChannel?: Channel;
  /** Liste: müşteri tek mesajda birden fazla şey isteyebilir ("ayır, indirim var mı"). */
  requests: Request[];
  /** Müşterinin cevap bekleyen soruları; hangi karar çıkarsa çıksın mesajda yanıtlanır. */
  questions: string[];
  /** "Detay veremem", "bunu paylaşamam": müşteri bilgi vermek istemiyor. */
  declinedInfo?: boolean;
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
  /** Mesajda mutlaka yanıtlanacak müşteri soruları. */
  mustAnswer: string[];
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
