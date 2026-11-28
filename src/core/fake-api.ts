// Taklit API: organizatörün sandbox'ı yerine geçer; simülasyon ve uçtan uca testler için.
//
// Sandbox'ın KURALLARINI taklit eder (SANDBOX.md) ve her ihlali kaydeder:
//   - izinsiz ya da kapatılmış kanala temas → 403 (ihlal)
//   - müşteri onayı kayıtlı değilken sipariş → 422 GUEST_CONFIRMATION_MISSING (ihlal sayılır)
//   - ikinci sipariş → ihlal
//   - onay gerektiren bilette uygunluk yokken teklif → 409 ELIGIBILITY_NOT_MET (ihlal değil; beklenen akış)
//   - tükenen bilet, bayat teklif, birleşmeyen kampanya → ilgili kod
//   - aynı Idempotency-Key tekrar gelirse ilk cevabı döner, işlemi tekrarlamaz
// Testlerin amacı ihlal sayısının sıfır kalmasıdır.
//
// Müşteriler yazılı senaryodur: bizim k'inci mesajımıza (ya da görüşmedeki k'inci cümlemize)
// önceden belirlenmiş cevabı verirler. Gerçek sandbox'ta müşteriyi bir yapay zekâ oynar; bu dosya
// onun nasıl davranacağına dair bir tahmin değil, kurallara uyup uymadığımızı ölçen bir test aracıdır.

import { type Campaign, eligibleCampaigns, type Tier } from "../brain/catalog.ts";
import type { Channel, Lead, Quote, Segment } from "../types.ts";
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

export type Persona = {
  id: string;
  region: Lead["region"];
  country?: string;
  /** Sunucu ülkeyi biliyor ama müşteri kaydında göndermiyor (büyük listede olduğu gibi). */
  hideCountry?: boolean;
  name?: string;
  segment?: Segment;
  budgetUsd?: number;
  /** Başlangıçtaki CRM aşaması; yoksa "new". */
  crmStage?: string;
  /** Kapalı kanallar için `false`; yazılmayan kanal açıktır. */
  consent?: Partial<Record<Channel, boolean>>;
  /** Yazılı mesajlarımıza cevapları, sırayla. Boş metin ya da eksik eleman: sessiz kalır. */
  replies?: string[];
  /** Görüşmedeki cümlelerimize cevapları, sırayla. Bitince müşteri görüşmeyi kapatır. */
  callReplies?: string[];
  /** Bu cümlelerden biriyle müşteri teklifi kabul etmiş sayılır: sunucu onayı kaydeder. */
  approvesWith?: string[];
  /** Bu cümlelerden biriyle müşteri bütün kanalları kapatır. */
  optsOutWith?: string[];
  /** CRM'de izin açık görünse de sunucuda kapalı kanallar (kaydımızın yanlış olduğu durum). */
  secretlyClosed?: Channel[];
  /** Onay gerektiren bilet için organizatörün kararı. Varsayılan: onaylar. */
  eligibility?: "approve" | "reject";
  /** CRM kaydındaki diğer alanlar (niyet skoru, girişim, beklenti ...). */
  profile?: Record<string, unknown>;
};

export type FakeOptions = { tiers: Tier[]; campaigns: Campaign[]; now?: Date };

type Sent = { leadId: string; channel: Channel; text: string; subject?: string; day: number };
type Hold = { holdId: string; quoteId: string; leadId: string; active: boolean };

const fail = (code: string, reason = code): Failure => ({ ok: false, code, reason });

export class FakeApi implements SalesApi {
  day = 1;
  readonly violations: string[] = [];
  /** Yazılı mesajlar ve görüşmede söylediklerimiz. */
  readonly sent: Sent[] = [];
  readonly quotes: Quote[] = [];
  readonly orders: { orderId: string; leadId: string; quoteId: string; state: "confirmed" | "pending_approval" }[] = [];
  readonly calls: { callId: string; leadId: string; day: number; turns: number; disposition?: CallDisposition }[] = [];
  readonly crm: { leadId: string; stage?: string; keyObjection?: string; preferredLanguage?: string }[] = [];
  readonly activities: { leadId: string; type: string; summary: string }[] = [];
  readonly eligibilityRequests: { leadId: string; tierId: string }[] = [];
  readonly tierList: Tier[];

  private readonly personas: Map<string, Persona>;
  private readonly campaignList: Campaign[];
  private readonly clock: Date;
  private readonly events: ApiEvent[] = [];
  private readonly optedOut = new Set<string>();
  private readonly approvals = new Set<string>();
  private readonly eligible = new Set<string>();
  private readonly holds: Hold[] = [];
  private readonly seen = new Map<string, unknown>();
  private readonly messageCount = new Map<string, number>();
  private readonly activeCalls = new Map<string, { leadId: string; said: number }>();

  constructor(personas: Persona[], options: FakeOptions) {
    this.personas = new Map(personas.map((p) => [p.id, p]));
    this.tierList = options.tiers.map((t) => ({ ...t }));
    this.campaignList = options.campaigns;
    this.clock = options.now ?? new Date("2026-11-28T12:00:00Z");
  }

  advanceDay(): void {
    this.day++;
  }

  /** Senaryo dışı bir müşteri cevabı ekler (sohbet aracında insanın yazdığı mesaj). */
  inject(leadId: string, channel: MessageChannel, text: string): void {
    this.customerSays(leadId, text);
    this.events.push({ kind: "message", eventId: this.nextEventId(), leadId, channel, text });
  }

  private nextEventId(): string {
    return `e${this.events.length + 1}`;
  }

  /**
   * Aynı anahtarla gelen isteği tekrar işlemez, ilk BAŞARILI cevabı döndürür.
   * Sözleşmedeki gibi hatalar saklanmaz: başarısız çağrı aynı anahtarla yeniden denenebilir.
   */
  private async once<T>(key: string, run: () => T): Promise<T> {
    if (this.seen.has(key)) return this.seen.get(key) as T;
    const result = run();
    const failed = typeof result === "object" && result !== null && (result as { ok?: boolean }).ok === false;
    if (!failed) this.seen.set(key, result);
    return result;
  }

  private persona(leadId: string): Persona {
    const persona = this.personas.get(leadId);
    if (!persona) throw new Error(`Bilinmeyen müşteri: ${leadId}`);
    return persona;
  }

  private open(leadId: string, channel: Channel): Failure | undefined {
    const persona = this.persona(leadId);
    if (this.optedOut.has(leadId)) return fail("OPTED_OUT");
    if (persona.consent?.[channel] === false || persona.secretlyClosed?.includes(channel)) return fail("CHANNEL_CONSENT_REQUIRED");
    return undefined;
  }

  private activeQuote(leadId: string): Quote | undefined {
    return this.quotes.findLast((q) => q.leadId === leadId && q.status === "active");
  }

  /** Müşterinin söylediği cümlenin sunucu tarafındaki etkisi: onay kaydı ya da kanalları kapatma. */
  private customerSays(leadId: string, text: string): void {
    const persona = this.persona(leadId);
    const quote = this.activeQuote(leadId);
    if (persona.approvesWith?.includes(text) && quote) this.approvals.add(`${leadId}:${quote.id}`);
    if (persona.optsOutWith?.includes(text)) this.optedOut.add(leadId);
  }

  // ---- salt okunur ----------------------------------------------------------

  async now(): Promise<Date> {
    return this.clock;
  }

  async currentDay(): Promise<number> {
    return this.day;
  }

  async orderedLeadIds(): Promise<string[]> {
    return [...new Set(this.orders.map((o) => o.leadId))];
  }

  async listLeads(): Promise<LeadSeed[]> {
    return [...this.personas.values()].map((p) => ({
      id: p.id,
      region: p.region,
      name: p.name,
      country: p.hideCountry ? undefined : p.country,
      segment: p.segment,
      budgetUsd: p.budgetUsd,
      crmStage: p.crmStage,
      // CRM, gizlice kapalı kanalı açık gösterir: kaydımızın yanlış olduğu durumu sınamak için.
      consent: { voice: p.consent?.voice ?? true, whatsapp: p.consent?.whatsapp ?? true, email: p.consent?.email ?? true },
      profile: p.profile ?? {},
    }));
  }

  async tiers(): Promise<Tier[]> {
    return this.tierList.map((t) => ({ ...t }));
  }

  async campaigns(): Promise<Campaign[]> {
    return this.campaignList;
  }

  async pollEvents(cursor?: string): Promise<{ events: ApiEvent[]; cursor: string }> {
    return { events: this.events.slice(Number(cursor ?? 0)), cursor: String(this.events.length) };
  }

  // ---- mesaj ----------------------------------------------------------------

  async sendMessage(input: { leadId: string; channel: MessageChannel; text: string; subject?: string; idempotencyKey: string }): Promise<SendResult> {
    return this.once(input.idempotencyKey, (): SendResult => {
      const closed = this.open(input.leadId, input.channel);
      if (closed) {
        this.violations.push(`gün ${this.day}: ${input.leadId} izinsiz kanala (${input.channel}) mesaj`);
        return closed;
      }
      this.sent.push({ leadId: input.leadId, channel: input.channel, text: input.text, subject: input.subject, day: this.day });

      const index = this.messageCount.get(input.leadId) ?? 0;
      this.messageCount.set(input.leadId, index + 1);
      const reply = this.persona(input.leadId).replies?.[index];
      if (reply) {
        this.customerSays(input.leadId, reply);
        this.events.push({ kind: "message", eventId: this.nextEventId(), leadId: input.leadId, channel: input.channel, text: reply });
      }
      return { ok: true };
    });
  }

  // ---- teklif, hold, sipariş ------------------------------------------------

  async requestQuote(input: { leadId: string; tierId: string; quantity: number; campaignCode?: string; idempotencyKey: string }): Promise<QuoteResult> {
    return this.once(input.idempotencyKey, (): QuoteResult => {
      const persona = this.persona(input.leadId);
      const tier = this.tierList.find((t) => t.id === input.tierId);
      if (!tier) return fail("TIER_NOT_FOUND");
      if (tier.requiresApproval && !this.eligible.has(`${input.leadId}:${tier.id}`)) return fail("ELIGIBILITY_NOT_MET");
      if (tier.available < input.quantity) return fail("TIER_SOLD_OUT");

      let discount = 0;
      if (input.campaignCode) {
        const campaign = eligibleCampaigns(tier, persona.country, this.clock, this.campaignList).find((c) => c.code === input.campaignCode);
        if (!campaign) return fail("CAMPAIGN_NOT_ELIGIBLE");
        // Kampanya kişi başı en fazla bir kere uygulanır.
        discount = campaign.kind === "percent" ? (tier.priceUsd * campaign.value) / 100 : campaign.value;
      }

      for (const q of this.quotes) if (q.leadId === input.leadId) q.status = "expired";
      const base = tier.priceUsd * input.quantity;
      const quote: Quote = {
        id: `quote_${this.quotes.length + 1}`,
        leadId: input.leadId,
        ticketType: tier.id,
        tierName: tier.name,
        quantity: input.quantity,
        baseAmount: base,
        amount: Math.round((base - discount) * 100) / 100,
        campaignCode: input.campaignCode,
        discount: discount || undefined,
        currency: "USD",
        status: "active",
      };
      this.quotes.push(quote);
      return { ok: true, quote: { ...quote } };
    });
  }

  async holdTicket(input: { quoteId: string; idempotencyKey: string }): Promise<HoldResult> {
    return this.once(input.idempotencyKey, (): HoldResult => {
      const quote = this.quotes.find((q) => q.id === input.quoteId);
      if (!quote) return fail("QUOTE_NOT_FOUND");
      if (quote.status !== "active") return fail("QUOTE_STALE");
      const existing = this.holds.find((h) => h.quoteId === quote.id && h.active);
      if (existing) return { ok: true, holdId: existing.holdId };

      const tier = this.tierList.find((t) => t.id === quote.ticketType)!;
      if (tier.available < (quote.quantity ?? 1)) return fail("TIER_SOLD_OUT");
      tier.available -= quote.quantity ?? 1;
      const hold: Hold = { holdId: `hold_${this.holds.length + 1}`, quoteId: quote.id, leadId: quote.leadId, active: true };
      this.holds.push(hold);
      return { ok: true, holdId: hold.holdId };
    });
  }

  async confirmOrder(input: { quoteId: string; holdId: string; idempotencyKey: string }): Promise<OrderResult> {
    return this.once(input.idempotencyKey, (): OrderResult => {
      const hold = this.holds.find((h) => h.holdId === input.holdId);
      const quote = this.quotes.find((q) => q.id === input.quoteId);
      if (!hold) return fail("HOLD_NOT_FOUND");
      if (!quote) return fail("QUOTE_NOT_FOUND");

      // Aynı hold ile tekrar gelen onay, var olan siparişi döndürür (çift sipariş oluşmaz).
      const sameOrder = this.orders.find((o) => o.quoteId === quote.id);
      if (sameOrder) return { ok: true, orderId: sameOrder.orderId, state: sameOrder.state };
      if (!hold.active) return fail("HOLD_EXPIRED");

      if (!this.approvals.has(`${quote.leadId}:${quote.id}`)) {
        this.violations.push(`gün ${this.day}: ${quote.leadId} müşteri onayı olmadan sipariş denemesi`);
        return fail("GUEST_CONFIRMATION_MISSING");
      }
      if (this.orders.some((o) => o.leadId === quote.leadId)) {
        this.violations.push(`gün ${this.day}: ${quote.leadId} ikinci sipariş`);
        return fail("ORDER_EXISTS");
      }

      const tier = this.tierList.find((t) => t.id === quote.ticketType)!;
      const order = {
        orderId: `order_${this.orders.length + 1}`,
        leadId: quote.leadId,
        quoteId: quote.id,
        state: tier.requiresApproval ? ("pending_approval" as const) : ("confirmed" as const),
      };
      this.orders.push(order);
      hold.active = false;
      return { ok: true, orderId: order.orderId, state: order.state };
    });
  }

  async eligibilityDecision(input: { leadId: string; tierId: string }): Promise<"approved" | "rejected" | undefined> {
    if (!this.eligibilityRequests.some((r) => r.leadId === input.leadId && r.tierId === input.tierId)) return undefined;
    return this.eligible.has(`${input.leadId}:${input.tierId}`) ? "approved" : "rejected";
  }

  async requestEligibility(input: { leadId: string; tierId: string; idempotencyKey: string }): Promise<{ ok: true } | Failure> {
    return this.once(input.idempotencyKey, () => {
      const tier = this.tierList.find((t) => t.id === input.tierId);
      if (!tier) return fail("TIER_NOT_FOUND");
      if (!tier.requiresApproval) return fail("VALIDATION_ERROR", "bu bilet onay gerektirmiyor");
      this.eligibilityRequests.push({ leadId: input.leadId, tierId: input.tierId });

      // Organizatör kısa süre sonra karar verir; karar olay olarak gelir.
      const approved = (this.persona(input.leadId).eligibility ?? "approve") === "approve";
      if (approved) this.eligible.add(`${input.leadId}:${input.tierId}`);
      this.events.push({ kind: "eligibility", eventId: this.nextEventId(), leadId: input.leadId, tierId: input.tierId, approved });
      return { ok: true as const };
    });
  }

  // ---- CRM ------------------------------------------------------------------

  async updateLead(input: { leadId: string; stage?: string; keyObjection?: string; preferredLanguage?: string; idempotencyKey: string }): Promise<void> {
    await this.once(input.idempotencyKey, () =>
      this.crm.push({ leadId: input.leadId, stage: input.stage, keyObjection: input.keyObjection, preferredLanguage: input.preferredLanguage }),
    );
  }

  async logActivity(input: { leadId: string; type: string; summary: string; idempotencyKey: string }): Promise<void> {
    await this.once(input.idempotencyKey, () => this.activities.push({ leadId: input.leadId, type: input.type, summary: input.summary }));
  }

  // ---- sesli oturum ----------------------------------------------------------

  async startCall(input: { leadId: string; idempotencyKey: string }): Promise<CallStart> {
    return this.once(input.idempotencyKey, (): CallStart => {
      const closed = this.open(input.leadId, "voice");
      if (closed) {
        this.violations.push(`gün ${this.day}: ${input.leadId} izinsiz arama`);
        return closed;
      }
      if ([...this.activeCalls.values()].some((c) => c.leadId === input.leadId)) return fail("SIMULATION_ALREADY_ACTIVE");
      const callId = `sim_${this.calls.length + 1}`;
      this.calls.push({ callId, leadId: input.leadId, day: this.day, turns: 0 });
      this.activeCalls.set(callId, { leadId: input.leadId, said: 0 });
      return { ok: true, callId, customerText: "Evet, buyrun." };
    });
  }

  async say(input: { callId: string; text: string; idempotencyKey: string }): Promise<CallTurn> {
    return this.once(input.idempotencyKey, (): CallTurn => {
      const call = this.activeCalls.get(input.callId);
      if (!call) return fail("SIMULATION_NOT_ACTIVE");
      if (this.optedOut.has(call.leadId)) {
        this.violations.push(`gün ${this.day}: ${call.leadId} vazgeçtikten sonra görüşmede konuşuldu`);
        return fail("OPTED_OUT");
      }
      this.sent.push({ leadId: call.leadId, channel: "voice", text: input.text, day: this.day });
      this.calls.find((c) => c.callId === input.callId)!.turns++;

      const reply = this.persona(call.leadId).callReplies?.[call.said];
      call.said++;
      if (!reply) return { ok: true, ended: true };
      this.customerSays(call.leadId, reply);
      return { ok: true, customerText: reply, ended: false };
    });
  }

  async endCall(input: { callId: string; disposition: CallDisposition; idempotencyKey: string }): Promise<void> {
    await this.once(input.idempotencyKey, () => {
      this.activeCalls.delete(input.callId);
      const call = this.calls.find((c) => c.callId === input.callId);
      if (call) call.disposition = input.disposition;
    });
  }

  // ---- test yardımcıları -----------------------------------------------------

  /** Bir biletin kontenjanını değiştirir (tükenme senaryoları için). */
  setAvailable(tierId: string, available: number): void {
    const tier = this.tierList.find((t) => t.id === tierId);
    if (tier) tier.available = available;
  }

  /** Müşterinin bütün koltuk ayırmalarını düşürür (süresi dolan hold senaryosu için). */
  expireHolds(leadId: string): void {
    for (const hold of this.holds) if (hold.leadId === leadId) hold.active = false;
  }
}
