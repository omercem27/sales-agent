// Sipariş kapısı: /orders/confirm çağrısından önce geçilmesi gereken tek kontrol.
// Müşteri açıkça ve temiz bir "evet" demeden sipariş açılmaz; müşteri başına tek sipariş.
// Anlama adımı yanılsa bile buradan geçemesin diye kontroller bilerek tekrarlıdır.

import type { GuardResult, Lead, Quote, Understanding } from "../types.ts";
import { stripQuoted } from "./quoted.ts";

export type OrderRequest = {
  lead: Pick<Lead, "id" | "orderId">;
  quote: Quote | undefined;
  /** Müşterinin onay mesajının tam metni. */
  customerMessage: string;
  /** Bu müşteriye son gönderdiğimiz mesajlar; müşteri alıntıladıysa ayıklanır. */
  ourRecentMessages: string[];
  understanding: Pick<Understanding, "purchase" | "refersToQuote" | "evidence" | "requests" | "conditions">;
  /** İkinci, dar model kontrolünün sonucu ("yes_check"). */
  yesVerified: boolean;
  /**
   * Müşterinin tipine uygun biletin kimliği. Verilirse teklif bu bilet için olmalıdır: teklif alındıktan
   * sonra müşterinin tipi değiştiyse (ya da yanlış biletle teklif çıktıysa) o teklifle sipariş açılmaz.
   */
  expectedTicket?: string;
  /** Müşterinin istediği bilet adedi. Verilirse teklif bu adet için olmalıdır. */
  expectedQuantity?: number;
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
  if (request.expectedTicket !== undefined && quote.ticketType !== request.expectedTicket) {
    return {
      ok: false,
      rule: "order_ticket_matches_customer",
      detail: `Teklif ${quote.ticketType} için, müşterinin tipine uygun bilet ${request.expectedTicket}`,
    };
  }
  if (request.expectedQuantity !== undefined && (quote.quantity ?? 1) !== request.expectedQuantity) {
    return {
      ok: false,
      rule: "order_ticket_matches_customer",
      detail: `Teklif ${quote.quantity ?? 1} bilet için, müşteri ${request.expectedQuantity} bilet istiyor`,
    };
  }
  if (understanding.purchase !== "explicit_yes") return fail("Müşteri net evet demedi");
  if (understanding.refersToQuote !== "this_quote") return fail("Evetin bu teklif için olduğu belli değil");

  // Temiz evet: aynı mesajda değişiklik isteği, fiyat sorusu ya da koşul varsa teklif artık
  // müşterinin istediği şey olmayabilir. Son hâl tekrar edilip onay yeniden istenir.
  if (understanding.requests.includes("change")) return fail("Müşteri aynı mesajda değişiklik istiyor");
  if (understanding.requests.includes("price")) return fail("Müşteri aynı mesajda fiyat soruyor");
  if (understanding.conditions.length > 0) return fail("Evet bir koşula bağlı");

  // Kanıt, müşterinin KENDİ sözlerinde aranır; alıntıladığı bizim mesajımızda değil.
  const ownWords = stripQuoted(request.customerMessage, request.ourRecentMessages);
  if (!evidenceInMessage(understanding.evidence.purchase, ownWords)) {
    return fail("Onay alıntısı müşterinin kendi sözlerinde geçmiyor");
  }
  if (!request.yesVerified) return fail("İkinci onay kontrolü geçilmedi");
  return { ok: true };
}
