// Modüller arası sözleşme. Değişiklik herkese haber verilerek yapılır.
// Değer listeleri policy/rules.yaml içindeki "dimensions" ile aynı olmalıdır.
// Motor, listede olmayan bir değerle çağrılırsa hata verir (assertValidState).

export type Channel = "voice" | "whatsapp" | "email";

export type Day = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

/** Müşteri tipi: hangi biletin uygun olduğunu bu belirler (bkz. brain/catalog.ts). */
export type Segment = "founder" | "investor" | "operator" | "student";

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
  /** Müşterinin söylediği bütçe (USD). */
  budgetUsd?: number;
  /**
   * Müşterinin tipi, kendi sözlerinden. Müşteri kaydında tip gelmeyebilir (1000 kişilik listede kimin ne
   * olduğunu bilmiyoruz); o zaman tek kaynak budur. Her zaman müşterinin bir cümlesine dayanır.
   */
  segment?: Segment;
  /**
   * stated: tipini adıyla söyledi ("kurucuyum"). inferred: adını söylemedi ama kendisi hakkında anlattığı
   * tek bir tipe işaret ediyor ("fintech girişimim var"). Çıkarım düzeltilebilir; söz düzeltilemez (bkz. reconcileSegment).
   */
  segmentBasis?: "stated" | "inferred";
  /** Müşterinin yaşadığını söylediği ülke (iki harfli kod: US, DE, GB ...). Kampanya uygunluğunu belirler. */
  country?: string;
  /** Etkinlik iki gün (cumartesi-pazar); bilet seçiminde kullanılmaz, yalnızca bilgi olarak tutulur. */
  availableDays?: Day[];
  /** Kaç bilet istediği; bilinmiyorsa 1. */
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
  name?: string;
  city?: string;
  /** Yaşadığı ülke, iki harfli kod ("US", "DE"). Kampanya uygunluğu buna bakar. */
  country?: string;
  /** CRM'deki müşteri tipi. */
  segment?: Segment;
  /** CRM'deki bütçe (USD). */
  budgetUsd?: number;
  /** Onay gerektiren biletler için uygunluk başvurusunun durumu, bilet koduna göre. */
  eligibility?: Record<string, "requested" | "approved" | "rejected">;
  /** Sunucudaki CRM aşaması; yalnızca ileri gider. */
  crmStage?: string;
  /** CRM'de kayıtlı çekincesi ("Seyahat gerekçesi", "Yatırımcı eşleşme beklentisi"). */
  keyObjection?: string;
  /**
   * CRM kaydındaki, mesajı kişiselleştirmeye yarayan diğer bilgiler: girişimi ve rolü, beklentisi,
   * dilleri, kaydın kaynağı. İletişim bilgisi ve izinler burada yer almaz (bkz. brain/profile.ts).
   */
  crm?: Record<string, string>;
  /** Bu müşteriyle kaç sesli görüşme yapıldı. İlk temas, izin varsa görüşmeyle yapılır. */
  callsMade?: number;
  stage: Stage;
  facts: Facts;
  readiness: "low" | "mid" | "high";
  fatigue: "normal" | "high";
  consent: Record<Channel, boolean>;
  preferredChannel?: Channel;
  /**
   * Müşterinin söylediği ama CRM kaydıyla çelişen ve (henüz) geçerli sayılmayan tip. Bilet bu tipe göre
   * SEÇİLMEZ; organizatör onaylarsa `facts.segment` olur. Bkz. catalog.ts `reconcileSegment`.
   */
  claimedSegment?: Segment;
  /** Müşteriye, istediği daha ucuz bilet için "hangisi doğru" diye kaç kere sorduk (bkz. reconcileSegment). */
  downgradeAsks?: number;
  /** Yaşadığı ülkeyi sorduk mu? Bir kere sorulur; cevap gelmezse ülkeye özel kampanya uygulanmaz. */
  residenceAsked?: boolean;
  /** Bu teklif için pazarlıkta kullandığımız argümanlar; her biri bir kere söylenir. Yeni teklifte sıfırlanır. */
  leversUsed?: string[];
  /** "En iyi fiyat bu, karar sizin" dendi: fiyat konusunda bir daha yazılmaz. */
  negotiationClosed?: boolean;
  /** Müşteri vaktinin az olduğunu söyledi: mesajlar kısa tutulur. */
  wantsBrief?: boolean;
  /** Müşteriye tipini kaç kere sorduk. Sınır: rules.yaml limits.role_asks_per_lead. */
  roleAsks?: number;
  /** Tipini sorduk, cevap gelmedi; teklif herkese açık bilet üzerinden verildi (bkz. pipeline.ts `openTier`). */
  assumedTier?: boolean;
  /** Tipi en son kaçıncı mesajımızda sorduk. Arka arkaya iki mesajda sorulmaz. */
  roleAskedAt?: number;
  /** Müşterinin son anlaşılır mesajında yazdığı dil. Bizim başlattığımız mesajlar (takip, teklif, onay sonucu) bu dilde yazılır. */
  language?: "tr" | "en" | "mixed";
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
  /**
   * stop_channel'da kapatılacak kanal, müşteri adını verdiyse: "telefonla aramayın" → voice.
   * Boşsa mesajın geldiği kanal kapanır. WhatsApp'tan "aramayın" diyen müşteride WhatsApp değil telefon kapanmalı.
   */
  stopChannel?: Channel;
  /** Müşteri bu mesajda vaktinin az olduğunu söyledi ("kısa tutabilir miyiz"). */
  brief?: boolean;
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
  evidence: { purchase?: string; contact?: string; segment?: string };
};

/** Sunucudan gelen teklif. Bütün tutarları sunucu hesaplar. */
export type Quote = {
  id: string;
  leadId: string;
  /** Bilet kodu (tier_id), ör. "pass_founder". */
  ticketType: string;
  /** Müşteriye söylenecek ad, ör. "Founder Pass". */
  tierName?: string;
  quantity?: number;
  /** Ödenecek tutar (final_price_usd). */
  amount: number;
  /** Kampanyasız liste tutarı (base_price_usd). */
  baseAmount?: number;
  campaignCode?: string;
  discount?: number;
  currency: string;
  status: "active" | "expired";
  expiresAt?: string;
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
