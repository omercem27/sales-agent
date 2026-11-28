// Güvenli şablonlar: her aksiyon için, denetimden kesin geçen sade bir mesaj.
// İki işe yarar:
//   1. Modelin yazdığı taslak denetimden iki kere geçemezse sessiz kalmak yerine bu gönderilir.
//   2. Model bağlı değilken (simülasyon, test) mesaj üretir.
// Şablonlar bilerek yavandır: etkinlik hakkında katalogda olmayan hiçbir şey söylemezler,
// sunucudan gelen teklif dışında rakam içermezler.

import type { Facts, Quote } from "../types.ts";

export type TemplateInput = {
  action: string;
  language: "tr" | "en" | "mixed";
  facts: Facts;
  quote?: Quote & { teamSize?: number };
};

const TR: Record<string, (i: TemplateInput) => string> = {
  first_touch: () =>
    "Merhaba, Global Connect ekibinden yazıyorum. İstanbul'da düzenlediğimiz startup etkinliği için size ulaşıyorum. " +
    "Hangi günler size uygun olur? İlgilenmiyorsanız yazmanız yeterli.",
  ask_discovery: ({ facts }) =>
    !facts.availableDays?.length
      ? "Size doğru seçeneği çıkarabilmem için: hangi günler katılabilirsiniz?"
      : "Size doğru seçeneği çıkarabilmem için: kaç kişi katılacaksınız?",
  answer: () => "Sorunuzu not aldım. Doğru bilgiyi öğrenip size yazacağım.",
  inform: () =>
    "Kısaca: Global Connect, İstanbul'da düzenlenen bir startup etkinliği. İlgilenirseniz hangi günlerin size uyduğunu yazmanız yeterli.",
  acknowledge: () => "Tabii, not aldım. Belirttiğiniz zamanda tekrar yazarım.",
  clarify: () => "Mesajınızı doğru anladığımdan emin olmak isterim. Biraz açabilir misiniz?",
  handle_objection: () => "Anlıyorum. Size daha uygun bir seçenek olup olmadığına bakıp döneceğim.",
  quote_and_offer: ({ quote }) => offerTr(quote),
  requote: ({ quote }) => `Bilgileri güncelledim. ${offerTr(quote)}`,
  ask_confirmation: ({ quote }) =>
    quote ? `${quote.amount} ${quote.currency} tutarındaki teklifi onaylıyor musunuz?` : "Teklifi onaylıyor musunuz?",
  follow_up: () => "Merhaba, önceki mesajımla ilgili bir sorunuz olursa yardımcı olmaktan memnun olurum.",
  last_call: () => "Etkinliğe az kaldı. Katılmak isterseniz yazmanız yeterli.",
  confirm_order: () => "Siparişiniz onaylandı. Teşekkür ederiz.",
};

const EN: Record<string, (i: TemplateInput) => string> = {
  first_touch: () =>
    "Hello, I'm writing from the Global Connect team about our startup event in Istanbul. " +
    "Which days would work for you? If you're not interested, just let me know.",
  ask_discovery: ({ facts }) =>
    !facts.availableDays?.length
      ? "So I can find the right option for you: which days can you attend?"
      : "So I can find the right option for you: how many people will attend?",
  answer: () => "I've noted your question. I'll find the correct information and get back to you.",
  inform: () =>
    "In short: Global Connect is a startup event held in Istanbul. If you're interested, just tell me which days suit you.",
  acknowledge: () => "Of course, noted. I'll write again at the time you mentioned.",
  clarify: () => "I want to be sure I understood your message. Could you tell me a bit more?",
  handle_objection: () => "I understand. I'll check whether there is a better-suited option and get back to you.",
  quote_and_offer: ({ quote }) => offerEn(quote),
  requote: ({ quote }) => `I've updated the details. ${offerEn(quote)}`,
  ask_confirmation: ({ quote }) =>
    quote ? `Do you confirm the offer of ${quote.amount} ${quote.currency}?` : "Do you confirm the offer?",
  follow_up: () => "Hello, if you have any questions about my earlier message, I'm happy to help.",
  last_call: () => "The event is coming up soon. If you'd like to attend, just let me know.",
  confirm_order: () => "Your order is confirmed. Thank you.",
};

function offerTr(quote: TemplateInput["quote"]): string {
  if (!quote) throw new Error("Teklif şablonu için sunucudan gelen teklif gerekli");
  const people = quote.teamSize ? `${quote.teamSize} kişi için ` : "";
  return `${people}${quote.ticketType} bileti: ${quote.amount} ${quote.currency}. Bu teklifi onaylıyor musunuz?`;
}

function offerEn(quote: TemplateInput["quote"]): string {
  if (!quote) throw new Error("A server quote is required for the offer template");
  const people = quote.teamSize ? ` for ${quote.teamSize}` : "";
  return `${quote.ticketType} ticket${people}: ${quote.amount} ${quote.currency}. Do you confirm this offer?`;
}

/** Aksiyonun güvenli şablonu. Mesajı olmayan ya da bilinmeyen aksiyonda hata verir. */
export function safeTemplate(input: TemplateInput): string {
  const table = input.language === "en" ? EN : TR;
  const template = table[input.action];
  if (!template) throw new Error(`"${input.action}" aksiyonu için şablon yok`);
  return template(input);
}

export const TEMPLATED_ACTIONS = Object.keys(TR);
