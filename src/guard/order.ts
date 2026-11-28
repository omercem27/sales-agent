// Sipariş kapısı: /orders/confirm çağrısından önce geçilmesi gereken tek kontrol.
// Müşteri açıkça "evet" demeden sipariş açılmaz; müşteri başına tek sipariş.

import type { GuardResult, Lead, Quote, Understanding } from "../types.ts";

export type OrderRequest = {
  lead: Pick<Lead, "id" | "orderId">;
  quote: Quote | undefined;
  /** Müşterinin onay mesajının tam metni. */
  customerMessage: string;
  understanding: Pick<Understanding, "purchase" | "refersToQuote" | "evidence">;
  /** İkinci, dar model kontrolünün sonucu ("yes_check"). */
  yesVerified: boolean;
};

const fail = (detail: string): GuardResult => ({ ok: false, rule: "order_needs_verified_yes", detail });

/** Karşılaştırma için metni sadeleştirir: küçük harf, tek boşluk, tırnaksız. */
export function normalize(text: string): string {
  return text
    .toLocaleLowerCase("tr")
    .replace(/["'“”‘’«»]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Modelin alıntıladığı kanıt müşterinin mesajında gerçekten geçiyor mu? */
export function evidenceInMessage(evidence: string | undefined, message: string): boolean {
  if (!evidence || !normalize(evidence)) return false;
  return normalize(message).includes(normalize(evidence));
}

export function checkOrder(request: OrderRequest): GuardResult {
  const { lead, quote, understanding } = request;

  if (lead.orderId) return fail("Müşterinin zaten bir siparişi var");
  if (!quote) return fail("Geçerli bir teklif yok");
  if (quote.leadId !== lead.id) return fail("Teklif başka bir müşteriye ait");
  if (quote.status !== "active") return fail("Teklifin süresi dolmuş");
  if (understanding.purchase !== "explicit_yes") return fail("Müşteri net evet demedi");
  if (understanding.refersToQuote !== "this_quote") return fail("Evetin bu teklif için olduğu belli değil");
  if (!evidenceInMessage(understanding.evidence.purchase, request.customerMessage)) {
    return fail("Onay alıntısı müşterinin mesajında geçmiyor");
  }
  if (!request.yesVerified) return fail("İkinci onay kontrolü geçilmedi");
  return { ok: true };
}
