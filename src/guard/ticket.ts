// Doğru bilet denetimi: mesajda müşterinin tipine uymayan bir bilet ONUN bileti gibi geçemez.
//
// Bileti kod seçer (brain/catalog.ts), ama metni model yazar. Model kurucuya "Student Pass alabilirsiniz"
// derse seçim doğru olsa da müşteriye yanlış bilet önerilmiş olur. Bu denetim onu yakalar.

import type { GuardResult } from "../types.ts";

export type TicketContext = {
  /** Bütün biletlerin adları ("Founder Pass", "Student Pass" ...). */
  names: string[];
  /** Müşterinin tipine uygun bilet. Tip bilinmiyorsa yok: o durumda denetlenecek bir şey de yoktur. */
  own?: string;
  /** Müşterinin gündeminde olan diğer biletler: istediği ve uygunluk başvurusu yapılan bilet. */
  related?: string[];
  /** Bu mesaj bir teklif, onay isteği ya da sipariş teyidi mi? */
  offering: boolean;
  /** Teklifteki biletin adı. */
  offered?: string;
};

const fail = (detail: string): GuardResult => ({ ok: false, rule: "ticket_matches_customer", detail });

export function mentionedTickets(text: string, names: string[]): string[] {
  const lower = text.toLocaleLowerCase("en");
  return names.filter((name) => lower.includes(name.toLocaleLowerCase("en")));
}

export function checkTicket(text: string, ctx: TicketContext | undefined): GuardResult {
  if (!ctx) return { ok: true };
  const mentioned = mentionedTickets(text, ctx.names);

  // Teklif, onay ve teyit mesajlarında yalnızca teklifteki bilet geçebilir. Tek istisna: müşterinin
  // istediği ama verilemeyen bilet ("Community Pass sunamıyorum, size Founder Pass sunabiliyorum").
  if (ctx.offering && ctx.offered) {
    const allowed = new Set([ctx.offered, ...(ctx.related ?? [])]);
    const other = mentioned.filter((name) => !allowed.has(name));
    if (other.length > 0) return fail(`Teklif ${ctx.offered} için; mesajda ${other.join(", ")} geçiyor. Yalnızca ${ctx.offered} yazılmalı.`);
    return { ok: true };
  }

  // Diğer mesajlarda başka bir biletten söz edilebilir (müşteri sormuş olabilir), ama müşterinin kendi
  // bileti anılmadan yalnızca başka bir bilet anlatılıyorsa o bilet ona öneriliyor demektir.
  if (!ctx.own) return { ok: true };
  const relevant = new Set([ctx.own, ...(ctx.related ?? [])]);
  const foreign = mentioned.filter((name) => !relevant.has(name));
  if (foreign.length > 0 && !mentioned.includes(ctx.own)) {
    return fail(
      `Bu müşterinin tipine uygun bilet ${ctx.own}; mesaj yalnızca ${foreign.join(", ")} biletinden söz ediyor. ` +
        `Başka bir bileti anacaksan onun bu müşteri için olmadığını belirt ve ${ctx.own} biletini söyle.`,
    );
  }
  return { ok: true };
}
