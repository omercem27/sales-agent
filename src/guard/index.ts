// Tek kapı: müşteriye gidecek her taslak buradan geçer.

import type { Draft, GuardResult, Lead } from "../types.ts";
import { checkClaims } from "./claims.ts";
import { checkConsent } from "./consent.ts";
import { type AllowedNumbers, checkNumbers } from "./numbers.ts";
import { checkTicket, type TicketContext } from "./ticket.ts";

export { checkClaims, softenGuaranteeWord } from "./claims.ts";
export { checkConsent, detectStopRequest } from "./consent.ts";
export { checkNumbers } from "./numbers.ts";
export { checkOrder, evidenceInMessage } from "./order.ts";
export { checkRepeatedQuestion, checkRoleQuestion, listsRoleOptions, questionsIn, sameQuestion } from "./question.ts";
export { stripQuoted } from "./quoted.ts";
export { checkTicket, type TicketContext } from "./ticket.ts";

/** İlk başarısız kontrolü döndürür. İzin en önce: kapalı kanal için metne bakmaya gerek yok. */
export function checkDraft(
  draft: Pick<Draft, "channel" | "text">,
  lead: Pick<Lead, "consent">,
  allowed: AllowedNumbers,
  /** Bilet bağlamı verilirse mesajdaki bilet adları da denetlenir. */
  tickets?: TicketContext,
): GuardResult {
  const checks = [
    () => checkConsent(lead, draft.channel),
    () => checkNumbers(draft.text, allowed),
    () => checkClaims(draft.text),
    () => checkTicket(draft.text, tickets),
  ];
  for (const check of checks) {
    const result = check();
    if (!result.ok) return result;
  }
  return { ok: true };
}
