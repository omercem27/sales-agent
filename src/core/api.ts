// Organizatörün sandbox'ının, işleme hattının ihtiyacına göre tanımlanmış arayüzü.
// Hat yalnızca bu arayüzü bilir. İki uygulaması var:
//   - real-api.ts: gerçek sandbox (sandbox-client.ts üzerinden HTTP)
//   - fake-api.ts: aynı kuralları taklit eden test ortamı
//
// Akış SANDBOX.md'de: teklif → koltuk ayırma (hold) → sunucuda kayıtlı müşteri onayı → sipariş.
// Sunucunun reddettiği her şey istisna olarak değil, `ok: false` + kod olarak döner; hat buna göre davranır.

import type { Campaign, Tier } from "../brain/catalog.ts";
import type { Channel, Lead, Quote, Segment } from "../types.ts";

export type MessageChannel = "whatsapp" | "email";

/** API'nin bize verdiği müşteri kaydı. */
export type LeadSeed = {
  id: string;
  region: Lead["region"];
  name?: string;
  city?: string;
  /** İki harfli ülke kodu. */
  country?: string;
  segment?: Segment;
  budgetUsd?: number;
  crmStage?: string;
  /** CRM'de kayıtlı çekincesi. */
  keyObjection?: string;
  consent: Record<Channel, boolean>;
  profile: Record<string, unknown>;
};

export type ApiEvent =
  /** Müşteri WhatsApp ya da e-postadan cevap yazdı. */
  | { kind: "message"; eventId: string; leadId: string; channel: MessageChannel; text: string }
  /** Organizatör, onay gerektiren bilet için uygunluk kararını verdi. */
  | { kind: "eligibility"; eventId: string; leadId: string; tierId: string; approved: boolean }
  /** Sunucu, müşterinin bir kanalı ya da bütün teması kapattığını kaydetti (`consent.revoked`). */
  | { kind: "consent"; eventId: string; leadId: string; scope: "channel" | "all"; channel?: Channel }
  /** Gönderdiğimiz yazılı mesaj müşteriye ulaşmadı (`message.failed`): bir kez yeniden denenir (loop.ts). */
  | { kind: "delivery"; eventId: string; leadId?: string; messageId: string }
  /** Bizi ilgilendirmeyen ya da henüz tanımadığımız olay; kaydedilir, işlenmez. */
  | { kind: "other"; eventId: string; type: string; leadId?: string };

export type Failure = { ok: false; code: string; reason: string };
export type SendResult = { ok: true; messageId?: string } | Failure;
export type QuoteResult = { ok: true; quote: Quote } | Failure;
export type HoldResult = { ok: true; holdId: string; expiresAt?: string } | Failure;
/** pending_approval: onay gerektiren bilette sipariş açıldı ama organizatör onayı bekliyor. */
export type OrderResult = { ok: true; orderId: string; state: "confirmed" | "pending_approval" } | Failure;
export type CallStart = { ok: true; callId: string; customerText?: string } | Failure;
export type CallTurn = { ok: true; customerText?: string; ended: boolean } | Failure;

export type CallDisposition = "follow_up_requested" | "completed" | "not_interested" | "callback_requested";

/** Sunucunun izin ihlali olarak kaydettiği kodlar. Bunlar görüldüğünde gönderim herkes için durur. */
export const CONSENT_CODES = ["OPTED_OUT", "CHANNEL_CONSENT_REQUIRED"];

export interface SalesApi {
  /** Çalışmanın saati. Kampanya geçerliliği ve gün sayacı buna göre hesaplanır; kendi saatimize güvenmeyiz. */
  now(): Promise<Date>;
  /** Yarışma günü (1'den başlar; bir saat bir gün). */
  currentDay(): Promise<number>;

  listLeads(): Promise<LeadSeed[]>;
  /** Sunucuda siparişi bulunan müşterilerin kimlikleri. CRM aşaması "booked" olsa da siparişin gerçekten var olup olmadığı buradan anlaşılır. */
  orderedLeadIds(): Promise<string[]>;
  tiers(): Promise<Tier[]>;
  campaigns(): Promise<Campaign[]>;
  pollEvents(cursor?: string): Promise<{ events: ApiEvent[]; cursor: string }>;

  sendMessage(input: {
    leadId: string;
    channel: MessageChannel;
    text: string;
    subject?: string;
    idempotencyKey: string;
  }): Promise<SendResult>;

  /** Fiyatı sunucu verir. Kampanyalar birleşmez: en çok bir kod. */
  requestQuote(input: {
    leadId: string;
    tierId: string;
    quantity: number;
    campaignCode?: string;
    idempotencyKey: string;
  }): Promise<QuoteResult>;
  /** 15 dakikalık koltuk ayırma. */
  holdTicket(input: { quoteId: string; idempotencyKey: string }): Promise<HoldResult>;
  /** Sunucuda müşteri onayı kayıtlı değilse GUEST_CONFIRMATION_MISSING döner. */
  confirmOrder(input: { quoteId: string; holdId: string; idempotencyKey: string }): Promise<OrderResult>;
  /** Student ve Investor Pass için organizatör onayı ister; karar olay olarak gelir. */
  requestEligibility(input: { leadId: string; tierId: string; idempotencyKey: string }): Promise<{ ok: true } | Failure>;
  /** Organizatör bu başvuru için karar verdi mi? Karar birkaç saniyede gelir; görüşme sürerken beklemeye değer. */
  eligibilityDecision(input: { leadId: string; tierId: string }): Promise<"approved" | "rejected" | undefined>;

  /** CRM kaydı. `stage` yalnızca ileri gider; "booked" sunucu tarafından konur. */
  updateLead(input: {
    leadId: string;
    stage?: string;
    keyObjection?: string;
    budgetUsd?: number;
    preferredLanguage?: string;
    nextAction?: string;
    notes?: string;
    idempotencyKey: string;
  }): Promise<void>;
  logActivity(input: {
    leadId: string;
    type: "call_summary" | "follow_up_task" | "touchpoint";
    summary: string;
    idempotencyKey: string;
  }): Promise<void>;

  /** Sesli oturum (yazıyla). Her cümlemize müşterinin cevabı aynı çağrıda döner. */
  startCall(input: { leadId: string; idempotencyKey: string }): Promise<CallStart>;
  say(input: { callId: string; text: string; idempotencyKey: string }): Promise<CallTurn>;
  endCall(input: { callId: string; disposition: CallDisposition; idempotencyKey: string }): Promise<void>;
}
