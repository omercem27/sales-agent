// Modelin yaptığı üç iş için arayüz. İşleme hattı yalnızca bu arayüzü bilir:
//   - gerçek sürüm model API'sini çağırır (yazılacak; model anahtarını bekliyor),
//   - ScriptedBrain model olmadan çalışır: simülasyon ve testler için.

import type { Channel, Lead, Quote, Understanding } from "../types.ts";
import { safeTemplate } from "./templates.ts";

export type ExtractInput = {
  /** Müşterinin kendi sözleri (alıntıladığı bizim mesajımız ayıklanmış). */
  text: string;
  /** Bizim son mesajımız: "tamam"ın neye tamam olduğu buna bağlı. */
  ourLast?: string;
  quote?: Quote;
  lead: Lead;
};

export type ComposeInput = {
  action: string;
  channel: Channel;
  language: Understanding["language"];
  lead: Lead;
  quote?: Quote;
  /** Sipariş açıldıysa durumu. "pending_approval" ise müşteriye "onaylandı" denmez. */
  orderState?: "confirmed" | "pending_approval";
  /** Mesajın mutlaka iletmesi gereken durum cümleleri (bilet tükendi, uygunluk başvurusu iletildi ...). */
  situation: string[];
  /** Mesajda mutlaka yanıtlanacak müşteri soruları. */
  mustAnswer: string[];
  /** Müşterinin tipi bilinmiyor: mesaj, hangi rolde katılacağı sorusuyla biter (cevapla birlikte sorulur, ayrı bir mesaj harcanmaz). */
  askRole?: boolean;
  /** Tipi bilmiyoruz ama bu mesajda SORULMAZ: az önce sorduk ya da yeterince sorduk. Üst üste sormak ısrardır. */
  avoidRole?: boolean;
  /** Telefon görüşmesindeki ilk sözümüz. */
  callOpening?: boolean;
  /** Müşterinin vakti az: en çok iki kısa cümle. */
  brief?: boolean;
  /** Son konuşma, eskiden yeniye. */
  history: { from: "us" | "customer"; text: string }[];
  /** Önceki taslak denetimden geçemediyse nedeni; model buna göre yeniden yazar. */
  rejected?: { text: string; rule: string; detail: string };
};

export interface Brain {
  extract(input: ExtractInput): Promise<Understanding>;
  compose(input: ComposeInput): Promise<string>;
  /** Sipariş öncesi dar kontrol: müşteri bu teklifi açıkça kabul etti mi? */
  verifyYes(input: { text: string; quote: Quote }): Promise<boolean>;
}

/** Yazma girdisinin güvenli şablonu. */
export function templateFor(input: ComposeInput): string {
  const base = { language: input.language, channel: input.channel, name: input.lead.name };
  const text = safeTemplate({ ...base, action: input.action, quote: input.quote, orderState: input.orderState, situation: input.situation });
  // Tip sorusu, şablona düşülse de kaybolmaz.
  return input.askRole && input.action !== "ask_discovery" ? `${text} ${safeTemplate({ ...base, action: "ask_discovery" })}` : text;
}

/** Hiçbir sinyal taşımayan, anlaşılır bir mesajın anlamı. */
export const NEUTRAL_UNDERSTANDING: Understanding = {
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
};

/**
 * Model yerine geçen sahte beyin.
 * Anlama: mesaj metnini önceden yazılmış bir tabloda arar. Yazma: güvenli şablonları kullanır.
 */
export class ScriptedBrain implements Brain {
  private readonly meanings: Map<string, Partial<Understanding>>;

  constructor(meanings: Record<string, Partial<Understanding>>) {
    this.meanings = new Map(Object.entries(meanings));
  }

  /** Bu mesajın anlamı tabloda var mı? Yoksa "anlaşılmadı" sayılır. */
  knows(text: string): boolean {
    return this.meanings.has(text.trim());
  }

  /** Tanınan hazır cevaplar. */
  get known(): string[] {
    return [...this.meanings.keys()];
  }

  async extract(input: ExtractInput): Promise<Understanding> {
    const known = this.meanings.get(input.text.trim());
    // Tabloda olmayan mesaj: gerçek bir modelin anlayamadığı durumu taklit eder.
    return { ...NEUTRAL_UNDERSTANDING, ...(known ?? { quality: "garbled" }) };
  }

  async compose(input: ComposeInput): Promise<string> {
    return templateFor(input);
  }

  async verifyYes(): Promise<boolean> {
    return true;
  }
}
