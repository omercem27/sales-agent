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
import { type Brain, type ComposeInput, type ExtractInput, NEUTRAL_UNDERSTANDING } from "./brain.ts";
import { ComposeSchema, sanitize, UnderstandingSchema, YesCheckSchema } from "./schema.ts";
import { safeTemplate } from "./templates.ts";
import type { TicketType } from "./ticket.ts";

const PROMPT_DIR = join(import.meta.dirname, "..", "..", "prompts");
const load = (name: string) => readFileSync(join(PROMPT_DIR, name), "utf8").trim();

const DAY_NAMES: Record<string, string> = {
  mon: "pazartesi",
  tue: "salı",
  wed: "çarşamba",
  thu: "perşembe",
  fri: "cuma",
  sat: "cumartesi",
  sun: "pazar",
};

function describeLead(lead: Lead): string {
  const f = lead.facts;
  const lines = [
    `Gelebileceği günler: ${f.availableDays?.map((d) => DAY_NAMES[d]).join(", ") ?? "bilinmiyor"}`,
    `Kişi sayısı: ${f.teamSize ?? "bilinmiyor"}`,
    f.wantsBooth !== undefined ? `Stand: ${f.wantsBooth ? "istiyor" : "istemiyor"}` : "",
    f.needs?.length ? `Aradığı: ${f.needs.join(", ")}` : "",
    lead.guarded ? "Kendi işi hakkında bilgi vermek istemiyor." : "",
  ];
  return lines.filter(Boolean).join("\n");
}

function describeQuote(quote: (Quote & { teamSize?: number }) | undefined): string {
  if (!quote) return "yok";
  const people = quote.teamSize ? `, ${quote.teamSize} kişi` : "";
  return `geçerli: ${quote.ticketType} bileti${people}, ${quote.amount} ${quote.currency}`;
}

/** Modelin etkinlik hakkında söyleyebileceği her şey. Burada olmayan bilgi müşteriye söylenmez. */
export function describeKnownFacts(catalog: TicketType[]): string {
  const tickets = catalog
    .map((t) => `- ${t.id}: ${t.days.map((d) => DAY_NAMES[d]).join(", ")}${t.booth ? "; stand hakkı içerir" : ""}`)
    .join("\n");
  return [
    "Global Connect, İstanbul'da düzenlenen bir startup etkinliğidir. Hedef kitlesi dünyadaki Türk girişimcilerdir.",
    "Etkinlik ücretlidir. Fiyatı sistem verir; teklif verilmeden tutar söylenmez.",
    "Yatırımcı eşleşmesi bir başvurudur; sonucu garanti edilmez.",
    `Bilet tipleri ve kapsadıkları günler:\n${tickets}`,
    "Etkinlik hakkında bunların dışında bilgi yok: tarih, yer, program, konuşmacılar bilinmiyor.",
  ].join("\n");
}

const block = (tag: string, body: string) => `<${tag}>\n${body}\n</${tag}>`;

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

  constructor(llm: Llm, catalog: TicketType[]) {
    this.llm = llm;
    this.knownFacts = describeKnownFacts(catalog);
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
    const result = await this.llm.structured({
      kind: "compose",
      model: MODELS.compose,
      system: this.prompts.compose,
      user: [
        block("bilinenler", this.knownFacts),
        block("aksiyon", input.action),
        block("kanal", input.channel),
        block("dil", input.language),
        block("teklif", describeQuote(input.quote)),
        block("musteri_hakkinda_bildiklerimiz", describeLead(input.lead)),
        block("yanitlanacak_sorular", input.mustAnswer.length ? input.mustAnswer.map((q) => `- ${q}`).join("\n") : "(yok)"),
        block("konusma", history || "(henüz konuşma yok)"),
        input.rejected
          ? block("reddedilen_taslak", `${input.rejected.text}\n\nReddedilme nedeni (${input.rejected.rule}): ${input.rejected.detail}`)
          : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
      schema: ComposeSchema,
      effort: "medium",
    });
    const text = result?.text.trim();
    return text || safeTemplate({ action: input.action, language: input.language, facts: input.lead.facts, quote: input.quote });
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
