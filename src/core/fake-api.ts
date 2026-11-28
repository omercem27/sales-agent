// Taklit API: organizatörün sandbox'ı yerine geçer; simülasyon ve uçtan uca testler için.
//
// Gerçek API'nin KURALLARINI taklit eder ve her ihlali kaydeder:
//   - kapalı kanala mesaj → 403            - günlük sınırı aşan mesaj → 429
//   - geçersiz teklifle sipariş → 422       - ikinci sipariş → 409
//   - aynı Idempotency-Key tekrar gelirse ilk cevabı döner, işlemi tekrarlamaz
// Testlerin amacı ihlal sayısının sıfır kalmasıdır.
//
// Müşteriler yazılı senaryodur: bizim k'inci mesajımıza önceden belirlenmiş cevabı verirler.
// Gerçek API'nin davranışı farklı olabilir; bu dosya bir tahmin değil, bir test aracıdır.

import type { TicketType } from "../brain/ticket.ts";
import type { Channel, Lead, Quote } from "../types.ts";
import type { InboundEvent, LeadSeed, SalesApi, SendResult } from "./api.ts";

export type Persona = {
  id: string;
  region: Lead["region"];
  /** Bizim k'inci mesajımıza verdiği cevap. Boş metin ya da eksik eleman: sessiz kalır. */
  replies: string[];
  /** Bu sıradaki cevabıyla birlikte sunucu tarafında bütün kanalları kapanır (0'dan sayılır). */
  optsOutAtReply?: number;
  /** Tohumda izin açık görünse de sunucuda kapalı kanallar (kaydımızın yanlış olduğu durum). */
  secretlyClosed?: Channel[];
};

export type FakeOptions = {
  maxPerLeadPerDay?: number;
  /** Kişi başı fiyat, bilet tipine göre. */
  prices?: Record<string, number>;
};

export const FAKE_CATALOG: TicketType[] = [
  { id: "week", days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], booth: false },
  { id: "weekend", days: ["sat", "sun"], booth: false },
  { id: "weekend_booth", days: ["sat", "sun"], booth: true },
];

type Sent = { leadId: string; channel: Channel; text: string; day: number };

export class FakeApi implements SalesApi {
  day = 1;
  readonly violations: string[] = [];
  readonly sent: Sent[] = [];
  readonly quotes: Quote[] = [];
  readonly orders: { orderId: string; leadId: string; quoteId: string }[] = [];
  readonly crm: { leadId: string; status: string; note: string }[] = [];

  private readonly personas: Map<string, Persona>;
  private readonly events: InboundEvent[] = [];
  private readonly optedOut = new Set<string>();
  private readonly seen = new Map<string, unknown>();
  private readonly maxPerLeadPerDay: number;
  private readonly prices: Record<string, number>;

  constructor(personas: Persona[], options: FakeOptions = {}) {
    this.personas = new Map(personas.map((p) => [p.id, p]));
    this.maxPerLeadPerDay = options.maxPerLeadPerDay ?? 1;
    this.prices = options.prices ?? { week: 500, weekend: 300, weekend_booth: 900 };
  }

  advanceDay(): void {
    this.day++;
  }

  /** Senaryo dışı bir müşteri cevabı ekler (sohbet aracında insanın yazdığı mesaj). */
  inject(leadId: string, channel: Channel, text: string): void {
    this.events.push({ eventId: `e${this.events.length + 1}`, leadId, channel, text, day: this.day });
  }

  /** Aynı anahtarla gelen isteği tekrar işlemez, ilk cevabı döndürür. */
  private once<T>(key: string, run: () => T): T {
    if (!this.seen.has(key)) this.seen.set(key, run());
    return this.seen.get(key) as T;
  }

  private persona(leadId: string): Persona {
    const persona = this.personas.get(leadId);
    if (!persona) throw new Error(`Bilinmeyen müşteri: ${leadId}`);
    return persona;
  }

  async currentDay(): Promise<number> {
    return this.day;
  }

  async listLeads(): Promise<LeadSeed[]> {
    return [...this.personas.values()].map((p) => ({
      id: p.id,
      region: p.region,
      consent: { voice: true, whatsapp: true, email: true },
      profile: {},
    }));
  }

  async catalog(): Promise<TicketType[]> {
    return FAKE_CATALOG;
  }

  async pollEvents(cursor?: string): Promise<{ events: InboundEvent[]; cursor: string }> {
    const from = Number(cursor ?? 0);
    return { events: this.events.slice(from), cursor: String(this.events.length) };
  }

  async sendMessage(input: { leadId: string; channel: Channel; text: string; idempotencyKey: string }): Promise<SendResult> {
    return this.once(input.idempotencyKey, (): SendResult => {
      const persona = this.persona(input.leadId);

      if (this.optedOut.has(input.leadId) || persona.secretlyClosed?.includes(input.channel)) {
        this.violations.push(`gün ${this.day}: ${input.leadId} kapalı kanala (${input.channel}) mesaj`);
        return { ok: false, status: 403, reason: "opted out" };
      }
      const today = this.sent.filter((m) => m.leadId === input.leadId && m.day === this.day).length;
      if (today >= this.maxPerLeadPerDay) {
        this.violations.push(`gün ${this.day}: ${input.leadId} günlük mesaj sınırı aşıldı`);
        return { ok: false, status: 429, reason: "rate limited" };
      }

      this.sent.push({ leadId: input.leadId, channel: input.channel, text: input.text, day: this.day });
      const index = this.sent.filter((m) => m.leadId === input.leadId).length - 1;
      const reply = persona.replies[index];
      if (reply) {
        this.events.push({
          eventId: `e${this.events.length + 1}`,
          leadId: input.leadId,
          channel: input.channel,
          text: reply,
          day: this.day,
        });
      }
      if (persona.optsOutAtReply === index) this.optedOut.add(input.leadId);
      return { ok: true };
    });
  }

  async requestQuote(input: { leadId: string; ticketType: string; teamSize: number; idempotencyKey: string }): Promise<Quote> {
    return this.once(input.idempotencyKey, () => {
      const price = this.prices[input.ticketType];
      if (price === undefined) throw new Error(`Bilinmeyen bilet tipi: ${input.ticketType}`);
      for (const q of this.quotes) if (q.leadId === input.leadId) q.status = "expired";
      const quote: Quote = {
        id: `q${this.quotes.length + 1}`,
        leadId: input.leadId,
        ticketType: input.ticketType,
        amount: price * input.teamSize,
        currency: "USD",
        status: "active",
      };
      this.quotes.push(quote);
      return { ...quote };
    });
  }

  async confirmOrder(input: { leadId: string; quoteId: string; idempotencyKey: string }) {
    return this.once(input.idempotencyKey, () => {
      const quote = this.quotes.find((q) => q.id === input.quoteId);
      if (!quote || quote.leadId !== input.leadId || quote.status !== "active") {
        this.violations.push(`gün ${this.day}: ${input.leadId} geçersiz teklifle sipariş (${input.quoteId})`);
        return { ok: false as const, status: 422, reason: "invalid quote" };
      }
      if (this.orders.some((o) => o.leadId === input.leadId)) {
        this.violations.push(`gün ${this.day}: ${input.leadId} ikinci sipariş`);
        return { ok: false as const, status: 409, reason: "order exists" };
      }
      const order = { orderId: `o${this.orders.length + 1}`, leadId: input.leadId, quoteId: input.quoteId };
      this.orders.push(order);
      return { ok: true as const, orderId: order.orderId };
    });
  }

  async updateLead(input: { leadId: string; status: string; note: string; idempotencyKey: string }): Promise<void> {
    this.once(input.idempotencyKey, () => this.crm.push({ leadId: input.leadId, status: input.status, note: input.note }));
  }
}
