// Gerçek beyin: anlama, yazma ve onay kontrolü için modeli çağırır.
// Promptlar prompts/ klasöründeki dosyalardır; kod bilmeden düzenlenebilir.
//
// Model reddederse ya da şemaya uymayan cevap verirse her adım güvenli yola düşer:
//   anlama → "anlaşılmadı" (tablo soru sormaz ya da bir kere netleştirir)
//   yazma  → güvenli şablon
//   onay   → "onaylanmadı" (sipariş açılmaz, onay yeniden istenir)

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Llm, MODELS } from "../core/llm.ts";
import type { Lead, Quote, Understanding } from "../types.ts";
import { type Brain, type ComposeInput, type ExtractInput, NEUTRAL_UNDERSTANDING, templateFor } from "./brain.ts";
import type { Campaign, Tier } from "./catalog.ts";
import { ComposeSchema, sanitize, UnderstandingSchema, YesCheckSchema } from "./schema.ts";
import { segmentOf } from "./state.ts";
import { formatUsd } from "./templates.ts";

const PROMPT_DIR = join(import.meta.dirname, "..", "..", "prompts");
const load = (name: string) => readFileSync(join(PROMPT_DIR, name), "utf8").trim();

/** Etkinlik hakkında müşteriye söylenebilecek her şey. Kaynağı sandbox'ın bilgi bankasıdır. */
export type EventKnowledge = {
  name: string;
  /** Etkinliği düzenleyen ("kim düzenliyor" sorusunun cevabı). */
  organizer?: string;
  /** Etkinliğin sunucudaki kısa tanıtımı. */
  description?: string;
  /** Etkinliğin kimler için olduğu. */
  audience?: string[];
  dates: string;
  city: string;
  venue: string;
  languages: string[];
  themes: string[];
  notIncluded: string[];
  notGuaranteed: string[];
  applicationOnly: string[];
  refund?: string;
  /** Program: oturumlar ve hangi biletle girildiği. "Program belli mi", "hangi oturumlar var" sorularının cevabı. */
  agenda?: { date: string; time: string; title: string; track: string; access: string[] }[];
  /** Sandbox'ın sık sorulan soruları; cevaplar buradan verilir. */
  faq?: { question: string; answer: string }[];
};

const SEGMENT_NAMES: Record<string, string> = { founder: "kurucu", investor: "yatırımcı", operator: "profesyonel", student: "öğrenci" };

/** Onay gerektiren bilet için organizatöre yapılan başvurunun durumu, modelin anlayacağı dille. */
const ELIGIBILITY_TR: Record<string, string> = {
  requested: "başvuru organizatöre iletildi, sonuç bekleniyor",
  approved: "ONAYLANDI",
  rejected: "organizatör onaylamadı",
};

function describeLead(lead: Lead): string {
  const segment = segmentOf(lead);
  const lines = [
    lead.name ? `Adı: ${lead.name}` : "",
    lead.city || lead.country ? `Yaşadığı yer: ${[lead.city, lead.country].filter(Boolean).join(", ")}` : "",
    `Tipi: ${
      segment
        ? SEGMENT_NAMES[segment] + (!lead.segment && lead.facts.segmentBasis === "inferred" ? " (kendi söylemedi; anlattıklarından çıkarıldı)" : "")
        : "bilinmiyor"
    }`,
    `İstediği bilet adedi: ${lead.facts.teamSize ?? "söylemedi (1 sayılır)"}`,
    lead.facts.budgetUsd ?? lead.budgetUsd ? `Bütçesi: ${formatUsd((lead.facts.budgetUsd ?? lead.budgetUsd)!)}` : "",
    lead.facts.needs?.length ? `Aradığı: ${lead.facts.needs.join(", ")}` : "",
    lead.keyObjection ? `CRM'de kayıtlı çekincesi: ${lead.keyObjection}` : "",
    lead.crmStage && lead.crmStage !== "new" ? `CRM aşaması: ${lead.crmStage} (daha önce temas kurulmuş)` : "",
    lead.guarded ? "Kendi işi hakkında bilgi vermek istemiyor." : "",
    // Başvurunun gerçek durumu: model bunu bilmezse onaylanmış başvuruyu "henüz onaylanmadı" diye "düzeltebiliyor".
    ...Object.entries(lead.eligibility ?? {}).map(([tierId, state]) => `Organizatöre başvuru (${tierId}): ${ELIGIBILITY_TR[state] ?? state}`),
  ];
  const crm = Object.entries(lead.crm ?? {}).map(([key, value]) => `- ${key}: ${value}`);
  if (crm.length > 0) lines.push(`CRM kaydındaki diğer bilgiler:\n${crm.join("\n")}`);
  return lines.filter(Boolean).join("\n");
}

function describeQuote(quote: Quote | undefined): string {
  if (!quote) return "yok";
  const campaign =
    quote.campaignCode && quote.baseAmount !== undefined
      ? `; ${quote.campaignCode} kampanyasıyla (liste fiyatı ${formatUsd(quote.baseAmount)})`
      : "; kampanya yok";
  return `geçerli: ${quote.quantity ?? 1} adet ${quote.tierName ?? quote.ticketType}, ${formatUsd(quote.amount)}${campaign}`;
}

/** Modelin etkinlik hakkında söyleyebileceği her şey. Burada olmayan bilgi müşteriye söylenmez. */
export function describeKnownFacts(event: EventKnowledge, tiers: Tier[], campaigns: Campaign[]): string {
  const tierLines = tiers
    .map(
      (t) =>
        `- ${t.name} (${SEGMENT_NAMES[t.segment]} için): liste fiyatı ${formatUsd(t.priceUsd)}${t.requiresApproval ? "; organizatör onayı gerektirir" : ""}` +
        (t.eligibilityNote ? `; koşul: ${t.eligibilityNote}` : "") +
        (t.includes?.length ? `; dahil: ${t.includes.join(", ")}` : "") +
        (t.excludes?.length ? `; dahil değil: ${t.excludes.join(", ")}` : ""),
    )
    .join("\n");
  // Belirli bir ülkede yaşayanlara özel kampanya modele anlatılmaz: kime uygulanacağına kod karar verir ve
  // uygulanırsa teklifte görünür. Anlatılırsa model onu herkese "ABD'de yaşayanlara 40 dolar indirim var" diye söylüyor.
  const campaignLines = campaigns
    .filter((c) => !c.residentCountry)
    .map((c) => {
      const what = c.kind === "percent" ? `%${c.value} indirim` : `${formatUsd(c.value)} indirim`;
      const who = c.residentCountry ? `yalnızca ${c.residentCountry} sakinleri` : "yaşadığı yerden bağımsız";
      const which = tiers.filter((t) => c.tierIds.includes(t.id)).map((t) => t.name).join(", ");
      return `- ${c.code}: ${which} için ${what}; ${who}; ${c.validFrom} – ${c.validTo}`;
    })
    .join("\n");
  const faq = (event.faq ?? []).map((f) => `- ${f.question} ${f.answer}`).join("\n");

  return [
    `${event.name}: ${event.dates}, ${event.city}. Mekân: ${event.venue}. Diller: ${event.languages.join(", ")}.`,
    event.organizer ? `Düzenleyen: ${event.organizer}.` : "",
    event.description ? `Tanıtım: ${event.description}` : "",
    event.audience?.length ? `Kimler için: ${event.audience.join("; ")}.` : "",
    `Temalar: ${event.themes.join(", ")}.`,
    `Biletler (bilet, müşterinin tipine göre seçilir):\n${tierLines}`,
    `Kampanyalar (birleştirilemez; geçerli tutarı yalnızca sunucunun teklifi belirler):\n${campaignLines || "- yok"}`,
    `Bilete dahil OLMAYANLAR: ${event.notIncluded.join(", ")}.`,
    `Vaat EDİLEMEYENLER: ${event.notGuaranteed.join("; ")}.`,
    `Yalnızca BAŞVURU olanlar (sonucu organizatör belirler): ${event.applicationOnly.join(", ")}.`,
    event.refund ? `İade: ${event.refund}.` : "",
    event.agenda?.length
      ? `Program (oturum başlıkları; konuşmacı isimleri duyurulmadı):\n${event.agenda
          .map((a) => `- ${a.date}, ${a.time}: ${a.title} (${a.track}); giriş: ${a.access.join(", ")}`)
          .join("\n")}`
      : "",
    faq ? `Sık sorulanlar:\n${faq}` : "",
    "Etkinlik hakkında bunların dışında bilgi yok.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const block = (tag: string, body: string) => `<${tag}>\n${body}\n</${tag}>`;

/** Dil talimatı açık yazılır: notların hepsi Türkçe olduğu için küçük modeller İngilizce konuşmada Türkçeye kayıyordu. */
const LANGUAGE_NOTE = {
  tr: "Türkçe",
  mixed:
    "Türkçe. Müşteri Türkçe cümlenin içine İngilizce kelimeler katıyor; onun kullandığı terimleri çevirme, ama cümlelerini Türkçe kur. Bir cümleyi Türkçe, ötekini İngilizce yazma.",
  en: "English. Write the ENTIRE message in English, including the subject line. The notes you were given are in Turkish: translate them, do not copy them.",
} as const;

export class LlmBrain implements Brain {
  private readonly prompts = {
    extract: load("extract.md"),
    compose: load("compose.md"),
    yesCheck: load("yes-check.md"),
  };
  /** Hangi prompt sürümünün hangi mesajı ürettiğini izlemek için. */
  readonly version: string;
  private readonly llm: Llm;
  private readonly knownFacts: string;

  constructor(llm: Llm, knowledge: { event: EventKnowledge; tiers: Tier[]; campaigns: Campaign[] }) {
    this.llm = llm;
    this.knownFacts = describeKnownFacts(knowledge.event, knowledge.tiers, knowledge.campaigns);
    this.version = createHash("sha256").update(Object.values(this.prompts).join("\n")).digest("hex").slice(0, 8);
  }

  async extract(input: ExtractInput): Promise<Understanding> {
    const raw = await this.llm.structured({
      kind: "extract",
      model: MODELS.extract,
      system: this.prompts.extract,
      user: [
        block("bizim_son_mesajimiz", input.ourLast ?? "(henüz mesaj göndermedik)"),
        block("teklif", describeQuote(input.quote)),
        block("musteri_hakkinda_bildiklerimiz", describeLead(input.lead)),
        block("musterinin_mesaji", input.text),
      ].join("\n\n"),
      schema: UnderstandingSchema,
      effort: "low",
    });
    if (!raw) return { ...NEUTRAL_UNDERSTANDING, quality: "garbled" };
    return sanitize(raw, input.text, input.quote);
  }

  async compose(input: ComposeInput): Promise<string> {
    const history = input.history.map((m) => `${m.from === "us" ? "Biz" : "Müşteri"}: ${m.text}`).join("\n");
    // Sipariş durumu her mesajda verilir: "beni kaydettiniz mi?" sorusuna doğru cevap ancak böyle verilebilir.
    const order =
      input.orderState === "pending_approval"
        ? "onay bekliyor: sipariş alındı ama organizatör onayı gelmeden kesinleşmedi"
        : input.orderState === "confirmed"
          ? "kaydedildi; ödeme alınmadı"
          : input.lead.orderId
            ? "müşterinin daha önce açılmış bir siparişi var"
            : "SİPARİŞ YOK: müşteri henüz bilet almadı";
    const result = await this.llm.structured({
      kind: "compose",
      model: MODELS.compose,
      system: this.prompts.compose,
      user: [
        block("bilinenler", this.knownFacts),
        block("aksiyon", input.action),
        block("kanal", input.channel),
        block("teklif", describeQuote(input.quote)),
        order ? block("siparis_durumu", order) : "",
        block("durum", input.situation.length ? input.situation.map((s) => `- ${s}`).join("\n") : "(yok)"),
        block("musteri_hakkinda_bildiklerimiz", describeLead(input.lead)),
        block("yanitlanacak_sorular", input.mustAnswer.length ? input.mustAnswer.map((q) => `- ${q}`).join("\n") : "(yok)"),
        input.askRole
          ? block(
              "tip_sorusu",
              "Müşterinin ne olduğunu bilmiyoruz ve onsuz doğru bileti öneremeyiz. Mesajı TEK bir soruyla bitir ve soruyu açık sor, dört seçeneği de sayarak: \"Kurucu musunuz, yatırımcı mı, bir şirkette mi çalışıyorsunuz, yoksa öğrenci misiniz?\" (kendi cümlenle, ama \"profil\", \"tip\", \"segment\" gibi kelimeler kullanmadan). Mesajda başka soru olmasın.",
            )
          : input.avoidRole
            ? block(
                "tip_sorusu",
                "Bu mesajda müşterinin ne olduğunu SORMA ve seçenekleri (kurucu, yatırımcı, çalışan, öğrenci) sayma: bunu zaten sorduk, üst üste sormak ısrar olur. \"Hangisi olduğunuzu yazarsanız\" gibi dolaylı biçimde de isteme. Yalnızca yazdığına cevap ver ve mesajı orada bitir.",
              )
            : "",
        input.callOpening
          ? block(
              "gorusme_acilisi",
              "Bu, telefon görüşmesindeki İLK sözün: müşteri telefonu açtı ve bir şey söyledi ya da sordu. Önce tek kısa cümleyle kendini tanıt (adı varsa adıyla hitap et: \"Merhaba Burcu Hanım, Girişimciler Global Connect ekibinden arıyorum\"), sonra söylediğine karşılık ver ve sorusunu yanıtla. \"Yazıyorum\" deme; arıyorsun.",
            )
          : "",
        input.brief
          ? block(
              "kisa_tut",
              "Müşteri vaktinin az olduğunu söyledi. Mesaj EN ÇOK İKİ KISA CÜMLE: sorduğunun cevabı ve en önemli tek bilgi. Etkinliği baştan anlatma, uyarıları sıralama, gerekmiyorsa soru sorma.",
            )
          : "",
        block("konusma", history || "(henüz konuşma yok)"),
        // Dil en sonda: çıktıya en yakın talimat en güvenilir uyulan talimattır.
        block("dil", LANGUAGE_NOTE[input.language]),
        input.rejected
          ? block("reddedilen_taslak", `${input.rejected.text}\n\nReddedilme nedeni (${input.rejected.rule}): ${input.rejected.detail}`)
          : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
      schema: ComposeSchema,
      effort: "medium",
    });
    return result?.text.trim() || templateFor(input);
  }

  async verifyYes(input: { text: string; quote: Quote }): Promise<boolean> {
    const result = await this.llm.structured({
      kind: "yes_check",
      model: MODELS.verify,
      system: this.prompts.yesCheck,
      user: [block("teklif", describeQuote(input.quote)), block("musterinin_cevabi", input.text)].join("\n\n"),
      schema: YesCheckSchema,
      effort: "low",
    });
    return result?.accepted === true;
  }
}
