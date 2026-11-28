// Organizatör API'sinin BİZİM ihtiyacımıza göre tanımlanmış arayüzü.
// Sistemin geri kalanı yalnızca bu arayüzü bilir. Gerçek API dokümanı gelince bu arayüzü
// uygulayan tek bir dosya yazılır (http-api.ts); şimdilik taklidi var (fake-api.ts).
//
// Endpoint eşlemesi brief'e göre tahmindir:
//   pollEvents → /events        sendMessage → /messages (ve sesli için /simulations)
//   requestQuote → /quotes      confirmOrder → /orders/confirm      updateLead → /leads

import type { TicketType } from "../brain/ticket.ts";
import type { Channel, Lead, Quote } from "../types.ts";

/** API'nin bize verdiği müşteri tohumu. */
export type LeadSeed = {
  id: string;
  region: Lead["region"];
  consent: Record<Channel, boolean>;
  /** Persona verisi; alanları doküman gelince netleşecek. */
  profile: Record<string, unknown>;
};

export type InboundEvent = {
  /** Tekrar kontrolü için: aynı olay iki kere gelirse bir kere işlenir. */
  eventId: string;
  leadId: string;
  channel: Channel;
  text: string;
  day: number;
};

export type SendResult = { ok: true } | { ok: false; status: number; reason: string };

export interface SalesApi {
  /** Sunucunun gün sayacı (1'den başlar). Kendi saatimize güvenmeyiz. */
  currentDay(): Promise<number>;
  listLeads(): Promise<LeadSeed[]>;
  catalog(): Promise<TicketType[]>;
  pollEvents(cursor?: string): Promise<{ events: InboundEvent[]; cursor: string }>;
  sendMessage(input: {
    leadId: string;
    channel: Channel;
    text: string;
    idempotencyKey: string;
  }): Promise<SendResult>;
  /** Fiyatı sunucu verir; biz hesaplamayız. */
  requestQuote(input: {
    leadId: string;
    ticketType: string;
    teamSize: number;
    idempotencyKey: string;
  }): Promise<Quote>;
  confirmOrder(input: {
    leadId: string;
    quoteId: string;
    idempotencyKey: string;
  }): Promise<{ ok: true; orderId: string } | { ok: false; status: number; reason: string }>;
  updateLead(input: { leadId: string; status: string; note: string; idempotencyKey: string }): Promise<void>;
}
