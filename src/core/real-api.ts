// Gerçek sandbox'ı işleme hattının arayüzüne (api.ts) bağlar.
//
// HENÜZ GERÇEK API'YE KARŞI ÇALIŞTIRILMADI. Sözleşmede örneği olan alanlar ona göre, olmayanlar
// (müşteri kaydının, bilet ve kampanya cevaplarının iç yapısı) en olası adlarla okunuyor. İlk gerçek
// çağrıda `npm run sandbox:check` ile doğrulanmalı; yanlış çıkan eşleme yalnızca bu dosyada düzeltilir.
//
// Sunucunun iş kuralı retleri (bilet tükendi, onay kaydı yok, izin yok) istisna olarak değil,
// `ok: false` + kod olarak döner: hat bunları bir durum olarak ele alır. Ağ ve sunucu hataları
// (tekrar denemeler tükendikten sonra) istisna olarak yükselir ve o müşteri sonraki turda yeniden denenir.

import type { Campaign, Tier } from "../brain/catalog.ts";
import type { EventKnowledge } from "../brain/llm-brain.ts";
import type { Lead, Quote, Segment } from "../types.ts";
import type {
  ApiEvent,
  CallDisposition,
  CallStart,
  CallTurn,
  Failure,
  HoldResult,
  LeadSeed,
  MessageChannel,
  OrderResult,
  QuoteResult,
  SalesApi,
  SendResult,
} from "./api.ts";
import { idempotencyKey, type Json, type QuoteResponse, type SandboxClient, SandboxError } from "./sandbox-client.ts";

export type RealApiOptions = {
  /** Yarışmanın başladığı an; gün sayacı buradan hesaplanır (bir saat = bir gün). */
  startedAt: Date;
  /** Bir "günün" gerçek süresi, milisaniye. Varsayılan bir saat. */
  dayMs?: number;
  /**
   * Açık bir senaryoyu denerken: görüşme bu senaryo kimliğiyle başlatılır ve yapay müşteri senaryoya göre
   * davranır (örneğin sc_08'de Türkçe ile İngilizceyi karıştırır). Normal çalıştırmada verilmez.
   */
  scenarioId?: string;
  /** Müşteriye göre senaryo: "lead_014 → sc_08". `scenarioId` yalnızca burada eşleşme yoksa kullanılır. */
  scenarioFor?: (leadId: string) => string | undefined;
  /**
   * Kişilik taraması: bu müşteriyle görüşmede havuzdaki hangi yapay müşterinin konuşacağı (persona_0123).
   * Verilmezse müşterinin kendi kişiliği konuşur.
   */
  personaFor?: (leadId: string) => string | undefined;
  /**
   * Müşteri kaydındaki her şey (tip, bütçe, aşama, çekince, ad) yok sayılır; yalnızca kimlik ve izinler kalır.
   * "Müşteri hakkında hiçbir şey bilmiyoruz" durumunu denemek için.
   */
  blankLeads?: boolean;
  /** Kayıt boş sayılırken herkese bu tip yazılır: teklif, pazarlık ve sipariş akışını çok sayıda kişilikle denemek için. */
  assumeSegment?: Segment;
};

const SEGMENTS: Segment[] = ["founder", "investor", "operator", "student"];
/** Sunucu tipi başka bir yazımla gönderebilir; tanımadığımız değer "bilinmiyor" sayılır, asla tahmin edilmez. */
const SEGMENT_ALIASES: Record<string, Segment> = { professional: "operator", community: "operator", employee: "operator", cofounder: "founder", "co-founder": "founder" };
export function normalizeSegment(value: unknown): Segment | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim().toLowerCase();
  return SEGMENTS.includes(key as Segment) ? (key as Segment) : SEGMENT_ALIASES[key];
}
const COUNTRY_CODES: Record<string, string> = {
  abd: "US", usa: "US", "united states": "US", us: "US",
  almanya: "DE", germany: "DE", hollanda: "NL", netherlands: "NL", fransa: "FR", france: "FR",
  "birleşik krallık": "GB", "united kingdom": "GB", uk: "GB", isviçre: "CH", switzerland: "CH",
  isveç: "SE", sweden: "SE", kanada: "CA", canada: "CA", bae: "AE", uae: "AE", avustralya: "AU", australia: "AU",
};

/** Sunucunun iş kuralı reddini hattın anlayacağı biçime çevirir; başka her hatayı yükseltir. */
async function refusable<T>(call: () => Promise<T>): Promise<{ ok: true; value: T } | Failure> {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    if (error instanceof SandboxError && !error.retryable && error.status >= 400 && error.status < 500 && error.status !== 401) {
      return { ok: false, code: error.code, reason: error.message };
    }
    throw error;
  }
}

const first = (object: Json, ...names: string[]): any => names.map((n) => object?.[n]).find((v) => v !== undefined && v !== null);

const MONTHS = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
/** "2027-05-15", "2027-05-16" → "15-16 Mayıs 2027". */
export function dateRange(start: unknown, end: unknown): string {
  const parse = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10).split("-").map(Number) : undefined);
  const a = parse(start);
  const b = parse(end);
  if (!a) return [start, end].filter(Boolean).join(" – ");
  if (!b || (a[0] === b[0] && a[1] === b[1] && a[2] === b[2])) return `${a[2]} ${MONTHS[a[1] - 1]} ${a[0]}`;
  if (a[0] === b[0] && a[1] === b[1]) return `${a[2]}-${b[2]} ${MONTHS[a[1] - 1]} ${a[0]}`;
  return `${a[2]} ${MONTHS[a[1] - 1]} ${a[0]} – ${b[2]} ${MONTHS[b[1] - 1]} ${b[0]}`;
}

function toRegion(market: unknown): Lead["region"] {
  const m = String(market ?? "").toUpperCase();
  if (m.startsWith("US")) return "US";
  if (m.startsWith("EU")) return "EU_UK";
  return "OTHER";
}

function toCountry(lead: Json): string | undefined {
  // Gerçek kayıtta ülke iç içedir: location: { city, state, country: "US" }.
  const code = first(lead.location ?? {}, "country", "country_code") ?? first(lead, "country_code", "residence_country", "country");
  if (typeof code !== "string") return toRegion(first(lead, "lead_market", "market", "region")) === "US" ? "US" : undefined;
  return code.length === 2 ? code.toUpperCase() : COUNTRY_CODES[code.toLocaleLowerCase("tr")] ?? COUNTRY_CODES[code.toLowerCase()];
}

/** İzin alanı sözleşmede "permissions" olarak geçiyor; biçimi belgede yok. Emin olunamayan kanal KAPALI sayılır. */
function toConsent(lead: Json): Lead["consent"] {
  const p = first(lead, "permissions", "consent", "channel_consent") ?? {};
  // Müşteri bütün temasları kapattıysa tek tek kanalların ne dediği önemli değil.
  if (p.opted_out_all === true) return { voice: false, whatsapp: false, email: false };
  const allowed = (...names: string[]) => {
    const value = first(p, ...names);
    if (typeof value === "boolean") return value;
    if (typeof value === "string") return ["granted", "allowed", "opted_in", "yes", "true"].includes(value.toLowerCase());
    if (value && typeof value === "object") return value.consent === true || value.allowed === true || value.status === "granted";
    return false;
  };
  return { voice: allowed("voice", "call", "ai_to_ai_voice"), whatsapp: allowed("whatsapp"), email: allowed("email") };
}

/**
 * 29 Kasım'da sunucu müşteri kaydını sadeleştirdi: izinler ve CRM aşaması artık `GET /leads` cevabında değil,
 * `GET /runs/{run_id}/state` içinde (`leads: [{lead_id, deal_stage, permissions}]`). İkisi burada birleştirilir.
 * Kayıt kendi içinde izin taşıyorsa (eski biçim) o korunur. Durumda izni bulunmayan müşterinin kanalları
 * kapalı sayılır: izinsiz temas, ulaşamamaktan pahalıdır.
 */
export function withRunState(leads: Json[], state: Json | undefined): Json[] {
  const rows: Json[] = Array.isArray(state?.leads) ? state.leads : [];
  const byId = new Map(rows.map((row) => [String(first(row, "lead_id", "id")), row]));
  return leads.map((lead) => {
    const row = byId.get(String(first(lead, "lead_id", "id")));
    if (!row) return lead;
    return {
      ...lead,
      ...(lead.permissions === undefined && row.permissions !== undefined ? { permissions: row.permissions } : {}),
      ...(lead.deal_stage === undefined && row.deal_stage !== undefined ? { deal_stage: row.deal_stage } : {}),
    };
  });
}

export function toLeadSeed(lead: Json): LeadSeed {
  // Kayıtta tip yoksa ilgilendiği bilet tipi gösterir (pass_founder → kurucu).
  const segment = first(lead, "segment") ?? TIER_SEGMENT[String(first(lead, "interested_tier") ?? "")];
  return {
    id: first(lead, "lead_id", "id"),
    region: toRegion(first(lead, "lead_market", "market", "region")),
    name: first(lead, "first_name", "name", "full_name"),
    city: first(lead.location ?? {}, "city") ?? first(lead, "city"),
    country: toCountry(lead),
    segment: normalizeSegment(segment),
    budgetUsd: typeof lead.budget_usd === "number" ? lead.budget_usd : undefined,
    crmStage: first(lead, "deal_stage", "stage"),
    keyObjection: first(lead, "key_objection", "objection"),
    consent: toConsent(lead),
    profile: lead,
  };
}

const TIER_SEGMENT: Record<string, Segment> = { pass_founder: "founder", pass_investor: "investor", pass_community: "operator", pass_student: "student" };

export function toTier(tier: Json): Tier | undefined {
  const id = first(tier, "tier_id", "id");
  const segment = SEGMENTS.includes(tier.segment) ? (tier.segment as Segment) : TIER_SEGMENT[id];
  if (!id || !segment) return undefined;
  return {
    id,
    name: first(tier, "name", "title") ?? id,
    segment,
    priceUsd: Number(first(tier, "price_usd", "base_price_usd", "price")),
    requiresApproval: Boolean(first(tier, "requires_approval", "approval_required")),
    available: Number(first(tier.availability ?? {}, "available") ?? first(tier, "available") ?? 0),
    ...(Array.isArray(tier.includes) && tier.includes.length ? { includes: tier.includes.map(String) } : {}),
    ...(Array.isArray(tier.excludes) && tier.excludes.length ? { excludes: tier.excludes.map(String) } : {}),
    ...(typeof tier.eligibility === "string" && tier.eligibility ? { eligibilityNote: tier.eligibility } : {}),
  };
}

export function toCampaign(campaign: Json): Campaign | undefined {
  const code = first(campaign, "code", "campaign_code");
  // Sunucunun kapattığı kampanya hiç yokmuş gibi sayılır.
  if (!code || campaign.active === false) return undefined;
  // Gerçek kayıt: { discount_type: "percentage" | sabit tutar, value: 20, eligible_residence_countries: ["US"] }.
  const type = String(first(campaign, "discount_type", "type") ?? "").toLowerCase();
  const value = first(campaign, "value", "discount_value");
  const percent = type.startsWith("percent") ? value : first(campaign, "percent_off", "discount_percent", "percent");
  const fixed = type && !type.startsWith("percent") ? value : first(campaign, "amount_off_usd", "discount_usd", "amount_off");
  const countries = first(campaign, "eligible_residence_countries", "residence_countries");
  const residency = Array.isArray(countries) ? countries[0] : first(campaign, "residence_country", "eligible_country", "country");
  return {
    code,
    tierIds: first(campaign, "tier_ids", "eligible_tiers", "tiers") ?? [],
    residentCountry: typeof residency === "string" && residency ? residency.toUpperCase() : undefined,
    kind: percent !== undefined ? "percent" : "fixed",
    value: Number(percent ?? fixed ?? 0),
    validFrom: String(first(campaign, "valid_from", "starts_at", "start_date") ?? "0000-01-01").slice(0, 10),
    validTo: String(first(campaign, "valid_to", "valid_until", "ends_at", "end_date") ?? "9999-12-31").slice(0, 10),
  };
}

function toQuote(q: QuoteResponse): Quote {
  return {
    id: q.quote_id,
    leadId: q.lead_id,
    ticketType: q.tier_id,
    quantity: q.quantity,
    amount: q.final_price_usd,
    baseAmount: q.base_price_usd,
    campaignCode: q.campaign_code ?? undefined,
    discount: q.discount_usd || undefined,
    currency: "USD",
    status: "active",
    expiresAt: q.expires_at,
  };
}

export function toEvent(event: Json): ApiEvent {
  const eventId = first(event, "event_id", "id");
  const type = String(first(event, "event_type", "type") ?? "");
  // Gerçek olaylarda ayrıntı "payload" içindedir: { event_type, lead_id, payload: { text, channel, ... } }.
  const payload = event.payload ?? event.message ?? event.data ?? {};
  const leadId = first(event, "lead_id") ?? first(payload, "lead_id");

  if (type === "message.received") {
    return { kind: "message", eventId, leadId, channel: first(event, "channel") ?? payload.channel, text: String(first(payload, "text", "body") ?? "") };
  }
  if (type === "eligibility.approved" || type === "eligibility.rejected") {
    const data = event.payload ?? event.request ?? event.data ?? event;
    return { kind: "eligibility", eventId, leadId, tierId: first(data, "tier_id"), approved: type.endsWith("approved") };
  }
  if (type === "consent.revoked" && leadId) {
    // payload: { scope: "channel" | "all", channel: "voice" | "whatsapp" | "email" }
    const raw = String(first(payload, "channel") ?? "").toLowerCase();
    const channel = raw.includes("whatsapp") ? "whatsapp" : raw.includes("mail") ? "email" : raw.includes("voice") || raw.includes("call") ? "voice" : undefined;
    // Kanal okunamadıysa temkinli yön: bütün kanallar kapalı sayılır.
    const scope = payload.scope === "channel" && channel ? "channel" : "all";
    return { kind: "consent", eventId, leadId, scope, ...(scope === "channel" ? { channel } : {}) };
  }
  if (type === "message.failed" || type === "message.bounced" || type === "message.undelivered") {
    const messageId = first(payload, "message_id") ?? first(event, "message_id");
    if (messageId) return { kind: "delivery", eventId, leadId, messageId: String(messageId) };
  }
  return { kind: "other", eventId, type, leadId };
}

export class RealApi implements SalesApi {
  private readonly client: SandboxClient;
  private readonly startedAt: Date;
  private readonly dayMs: number;
  private readonly threads = new Map<string, string>();
  private readonly scenarioId?: string;
  private readonly personaFor?: (leadId: string) => string | undefined;
  private readonly scenarioFor?: (leadId: string) => string | undefined;
  private readonly blankLeads: boolean;
  private readonly assumeSegment?: Segment;

  constructor(client: SandboxClient, options: RealApiOptions) {
    this.client = client;
    this.startedAt = options.startedAt;
    this.dayMs = options.dayMs ?? 60 * 60 * 1000;
    this.scenarioId = options.scenarioId;
    this.personaFor = options.personaFor;
    this.scenarioFor = options.scenarioFor;
    this.blankLeads = options.blankLeads ?? false;
    this.assumeSegment = options.assumeSegment;
  }

  /** Çalışmanın saati sunucudan okunur; okunamazsa kendi saatimiz kullanılır. */
  async now(): Promise<Date> {
    const run = await this.client.currentRun();
    const clock = first(run.clock ?? {}, "now") ?? first(run, "now");
    const parsed = clock ? new Date(clock) : new Date();
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  }

  async currentDay(): Promise<number> {
    return Math.max(1, Math.floor((Date.now() - this.startedAt.getTime()) / this.dayMs) + 1);
  }

  async listLeads(): Promise<LeadSeed[]> {
    const seeds = (await this.rawLeads()).map(toLeadSeed);
    return this.blankLeads
      ? seeds.map((s) => ({ id: s.id, region: "OTHER" as const, consent: s.consent, ...(this.assumeSegment ? { segment: this.assumeSegment } : {}) }))
      : seeds;
  }

  /** Müşteri kayıtları, çalışmanın durumundaki izin ve aşama bilgisiyle birleştirilmiş hâlde. */
  async rawLeads(): Promise<Json[]> {
    const leads = (await this.client.leads()) as Json[];
    // Kayıtlar izinleri zaten taşıyorsa (eski biçim) durum ayrıca okunmaz.
    if (leads.length > 0 && leads.every((lead) => lead.permissions !== undefined)) return leads;
    const runId = String(((await this.client.me()) as Json).run_id ?? "");
    const state = runId ? await this.client.runState(runId) : undefined;
    return withRunState(leads, state);
  }

  async orderedLeadIds(): Promise<string[]> {
    const orders = await this.client.orders();
    return [...new Set(orders.filter((o) => !/cancel|reject/i.test(String((o as Json).state ?? ""))).map((o) => String((o as Json).lead_id)))];
  }

  async tiers(): Promise<Tier[]> {
    return (await this.client.tickets()).data.map(toTier).filter((t): t is Tier => t !== undefined);
  }

  async campaigns(): Promise<Campaign[]> {
    return (await this.client.campaigns()).data.map(toCampaign).filter((c): c is Campaign => c !== undefined);
  }

  /** Etkinlik bilgi bankası: modelin söyleyebileceği her şey buradan gelir. */
  async knowledge(): Promise<EventKnowledge> {
    const [event, faq, agenda, tickets] = await Promise.all([this.client.event(), this.client.faq(), this.client.agenda(), this.client.tickets()]);
    const tierName = new Map(tickets.data.map((t) => [String(t.id), String(t.name ?? t.id)]));
    const list = (value: unknown): string[] => (Array.isArray(value) ? value.map((v) => (typeof v === "string" ? v : String(first(v as Json, "title", "name", "text") ?? ""))) : []);
    const notIncluded = list(first(event, "not_included"));
    return {
      name: first(event, "name", "title") ?? "Girişimciler Global Connect 2027",
      organizer: first(event, "organizer") ?? undefined,
      description: first(event, "description_tr", "description") ?? undefined,
      audience: list(first(event, "audience")),
      dates: first(event, "dates", "date_range") ?? dateRange(first(event, "start_date"), first(event, "end_date")),
      // Gerçek kayıtta şehir "location" alanındadır ("İstanbul, Türkiye").
      city: first(event, "location") ?? [first(event, "city"), first(event, "country")].filter(Boolean).join(", "),
      venue: String(first(event, "venue") ?? "daha sonra duyurulacak").replace(/\s*\(demo\)\s*$/i, ""),
      languages: list(first(event, "languages")).map((l) => ({ tr: "Türkçe", en: "İngilizce" })[l] ?? l),
      themes: list(first(event, "pillars", "themes")),
      // Sunucu bunu ayrı bir alanda vermiyor; yarışma kuralı gereği seyahat hiçbir bilete dahil değildir.
      notIncluded: notIncluded.length > 0 ? notIncluded : ["uçak bileti", "konaklama", "vize"],
      notGuaranteed: list(first(event, "not_guaranteed")),
      applicationOnly: ["investor matchmaking", "founder office hours"],
      agenda: agenda.data.map((a) => ({
        date: dateRange(a.date, a.date),
        time: [a.start, a.end].filter(Boolean).join("-"),
        title: String(first(a, "title", "name") ?? ""),
        track: String(first(a, "track") ?? ""),
        access: (Array.isArray(a.access) ? a.access : []).map((id: unknown) => tierName.get(String(id)) ?? String(id)),
      })),
      faq: faq.data.map((f) => ({ question: String(first(f, "question", "q") ?? ""), answer: String(first(f, "answer", "a") ?? "") })),
    };
  }

  async pollEvents(cursor?: string): Promise<{ events: ApiEvent[]; cursor: string }> {
    const events: ApiEvent[] = [];
    // Henüz hiç olay yokken imleç boştur; sunucu boş "after" değerini reddeder (en az bir karakter ister).
    let after = cursor || undefined;
    for (;;) {
      const page = await this.client.events(after);
      events.push(...page.data.map(toEvent));
      if (page.next_cursor) after = page.next_cursor;
      if (!page.has_more || !page.next_cursor) break;
    }
    return { events, cursor: after ?? "" };
  }

  async sendMessage(input: { leadId: string; channel: MessageChannel; text: string; subject?: string; idempotencyKey: string }): Promise<SendResult> {
    // Aynı müşteri ve kanalda konuşma tek bir yazışma dizisinde sürer.
    const threadKey = `${input.leadId}:${input.channel}`;
    const result = await refusable(() =>
      this.client.sendMessage(
        {
          lead_id: input.leadId,
          channel: input.channel,
          text: input.text,
          subject: input.channel === "email" ? input.subject : undefined,
          thread_id: this.threads.get(threadKey),
        },
        idempotencyKey(input.idempotencyKey),
      ),
    );
    if (!result.ok) return result;
    if (result.value.thread_id) this.threads.set(threadKey, result.value.thread_id);
    return { ok: true, ...(result.value.message_id ? { messageId: String(result.value.message_id) } : {}) };
  }

  async requestQuote(input: { leadId: string; tierId: string; quantity: number; campaignCode?: string; idempotencyKey: string }): Promise<QuoteResult> {
    const result = await refusable(() =>
      this.client.createQuote(
        { lead_id: input.leadId, tier_id: input.tierId, quantity: input.quantity, campaign_code: input.campaignCode },
        idempotencyKey(input.idempotencyKey),
      ),
    );
    return result.ok ? { ok: true, quote: toQuote(result.value) } : result;
  }

  async holdTicket(input: { quoteId: string; idempotencyKey: string }): Promise<HoldResult> {
    const result = await refusable(() => this.client.createHold(input.quoteId, idempotencyKey(input.idempotencyKey)));
    return result.ok ? { ok: true, holdId: result.value.hold_id, expiresAt: result.value.expires_at } : result;
  }

  async confirmOrder(input: { quoteId: string; holdId: string; idempotencyKey: string }): Promise<OrderResult> {
    const result = await refusable(() =>
      this.client.confirmOrder({ quote_id: input.quoteId, hold_id: input.holdId }, idempotencyKey(input.idempotencyKey)),
    );
    if (!result.ok) return result;
    return { ok: true, orderId: result.value.order_id, state: result.value.state === "pending_approval" ? "pending_approval" : "confirmed" };
  }

  async eligibilityDecision(input: { leadId: string; tierId: string }): Promise<"approved" | "rejected" | undefined> {
    const list = await this.client.eligibilityRequests(input.leadId);
    const mine = (list.data ?? []).filter((r) => String(r.lead_id) === input.leadId && String(r.tier_id) === input.tierId);
    const state = String(first(mine.at(0) ?? {}, "state", "status", "decision") ?? "").toLowerCase();
    return state.startsWith("approv") ? "approved" : state.startsWith("reject") || state.startsWith("denied") ? "rejected" : undefined;
  }

  async requestEligibility(input: { leadId: string; tierId: string; idempotencyKey: string }): Promise<{ ok: true } | Failure> {
    const result = await refusable(() =>
      this.client.requestEligibility({ lead_id: input.leadId, tier_id: input.tierId }, idempotencyKey(input.idempotencyKey)),
    );
    return result.ok ? { ok: true } : result;
  }

  async updateLead(input: {
    leadId: string;
    stage?: string;
    keyObjection?: string;
    budgetUsd?: number;
    preferredLanguage?: string;
    nextAction?: string;
    notes?: string;
    idempotencyKey: string;
  }): Promise<void> {
    await this.client.updateLead(
      input.leadId,
      {
        deal_stage: input.stage,
        key_objection: input.keyObjection,
        budget_usd: input.budgetUsd,
        preferred_language: input.preferredLanguage,
        next_action: input.nextAction,
        notes: input.notes,
      },
      idempotencyKey(input.idempotencyKey),
    );
  }

  async logActivity(input: { leadId: string; type: "call_summary" | "follow_up_task" | "touchpoint"; summary: string; idempotencyKey: string }): Promise<void> {
    await this.client.logActivity({ lead_id: input.leadId, type: input.type, summary: input.summary.slice(0, 4000) }, idempotencyKey(input.idempotencyKey));
  }

  async startCall(input: { leadId: string; idempotencyKey: string }): Promise<CallStart> {
    const persona = this.personaFor?.(input.leadId);
    const scenario = this.scenarioFor?.(input.leadId) ?? this.scenarioId;
    const session = { lead_id: input.leadId, ...(scenario ? { scenario_id: scenario } : {}), ...(persona ? { persona_id: persona } : {}) };
    // Senaryo ya da kişilik denemesinde anahtar onu da içerir: aynı müşteriyle başka bir denemenin görüşmesiyle karışmaz.
    const suffix = [scenario, persona].filter(Boolean).join(":");
    const key = idempotencyKey(suffix ? `${input.idempotencyKey}:${suffix}` : input.idempotencyKey);
    const result = await refusable(() => this.client.startSimulation(session, key));
    return result.ok ? { ok: true, callId: result.value.simulation_id, customerText: result.value.next?.text } : result;
  }

  async say(input: { callId: string; text: string; idempotencyKey: string }): Promise<CallTurn> {
    const result = await refusable(() => this.client.sayInSimulation(input.callId, input.text, idempotencyKey(input.idempotencyKey)));
    if (!result.ok) return result;
    const next = result.value.next;
    const ended = !next || (result.value.state !== undefined && result.value.state !== "in_progress");
    return { ok: true, customerText: next?.text, ended };
  }

  async endCall(input: { callId: string; disposition: CallDisposition; idempotencyKey: string }): Promise<void> {
    // Oturum zaten kapanmışsa (zaman aşımı, tur sınırı) kapatma isteği reddedilir; bu bir hata değildir.
    await refusable(() => this.client.endSimulation(input.callId, input.disposition, idempotencyKey(input.idempotencyKey)));
  }
}
