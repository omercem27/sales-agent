// Güvenli şablonlar: her aksiyon için, denetimden kesin geçen sade bir mesaj.
// İki işe yarar:
//   1. Modelin yazdığı taslak denetimden iki kere geçemezse sessiz kalmak yerine bu gönderilir.
//   2. Model bağlı değilken (simülasyon, test) mesaj üretir.
// Şablonlar bilerek yavandır: sandbox'ın bilgi bankasında olmayan hiçbir şey söylemezler,
// sunucudan gelen teklif dışında tutar içermezler.

import type { Channel, Quote } from "../types.ts";

export type TemplateInput = {
  action: string;
  language: "tr" | "en" | "mixed";
  channel?: Channel;
  name?: string;
  quote?: Quote;
  /** Sipariş açıldıysa durumu: onaylandı mı, organizatör onayı mı bekliyor. */
  orderState?: "confirmed" | "pending_approval";
  /** Mesajın mutlaka iletmesi gereken durum cümleleri (ör. "bilet tükendi"). */
  situation?: string[];
};

/** Tutarı sunucunun verdiği değerle, hesap yapmadan yazar: 231.2 → "$231.20", 289 → "$289". */
export function formatUsd(amount: number): string {
  return Number.isInteger(amount) ? `$${amount}` : `$${amount.toFixed(2)}`;
}

function offerTr(quote: Quote | undefined): string {
  if (!quote) throw new Error("Teklif şablonu için sunucudan gelen teklif gerekli");
  const what = `${quote.quantity ?? 1} adet ${quote.tierName ?? quote.ticketType}`;
  const campaign =
    quote.campaignCode && quote.baseAmount !== undefined
      ? ` (${quote.campaignCode} kampanyasıyla; liste fiyatı ${formatUsd(quote.baseAmount)})`
      : " (bu bilet için geçerli bir kampanya yok)";
  return `${what}: ${formatUsd(quote.amount)}${campaign}. Uçak, konaklama ve vize bilete dahil değil. Bu teklifi onaylıyor musunuz?`;
}

function offerEn(quote: Quote | undefined): string {
  if (!quote) throw new Error("A server quote is required for the offer template");
  const what = `${quote.quantity ?? 1} x ${quote.tierName ?? quote.ticketType}`;
  const campaign =
    quote.campaignCode && quote.baseAmount !== undefined
      ? ` (with the ${quote.campaignCode} campaign; list price ${formatUsd(quote.baseAmount)})`
      : " (no campaign applies to this ticket)";
  return `${what}: ${formatUsd(quote.amount)}${campaign}. Flights, accommodation and visa are not included. Do you confirm this offer?`;
}

const TR: Record<string, (i: TemplateInput) => string> = {
  first_touch: ({ channel, name }) =>
    channel === "voice"
      ? "Merhaba, Girişimciler Global Connect ekibinden arıyorum. 15-16 Mayıs 2027'de İstanbul'da düzenlediğimiz etkinlik için kısaca bilgi verebilir miyim?"
      : `Merhaba${name ? ` ${name}` : ""}, Girişimciler Global Connect 2027 ekibinden yazıyorum. 15-16 Mayıs 2027'de İstanbul'da, dünyadaki Türk girişimcileri buluşturan bir etkinlik düzenliyoruz. ` +
        "Size uygun bilet seçeneğini kısaca paylaşmamı ister misiniz?",
  ask_discovery: () =>
    "Size doğru bileti söyleyebilmem için sorayım: kurucu musunuz, yatırımcı mı, bir şirkette mi çalışıyorsunuz, yoksa öğrenci misiniz?",
  answer: () =>
    "Bu konuda elimde kesin bir bilgi yok, yanlış bir şey söylemek istemem. Etkinlik 15-16 Mayıs 2027'de İstanbul'da; bildiğim başka bir konuda sorunuz olursa hemen yanıtlarım.",
  inform: () =>
    "Kısaca: Girişimciler Global Connect 2027, 15-16 Mayıs 2027'de İstanbul'da düzenleniyor. İlgilenirseniz yazmanız yeterli, size uygun bileti paylaşırım.",
  acknowledge: () => "Tabii, not aldım.",
  clarify: () => "Mesajınızı doğru anladığımdan emin olmak isterim. Biraz açabilir misiniz?",
  handle_objection: () => "Anlıyorum, haklı bir nokta. Karar sizin; aklınıza takılan bir şey olursa yanıtlamaktan memnun olurum.",
  negotiate: () => "Anlıyorum. Verebileceğim en iyi fiyat bu.",
  quote_and_offer: ({ quote }) => offerTr(quote),
  requote: ({ quote }) => `Bilgileri güncelledim. ${offerTr(quote)}`,
  ask_confirmation: ({ quote }) =>
    quote
      ? `${quote.quantity ?? 1} adet ${quote.tierName ?? quote.ticketType} için ${formatUsd(quote.amount)} tutarındaki teklifi onaylıyor musunuz?`
      : "Teklifi onaylıyor musunuz?",
  follow_up: () => "Merhaba, Girişimciler Global Connect 2027 hakkında bir sorunuz olursa yardımcı olmaktan memnun olurum.",
  last_call: () => "Etkinliğe az kaldı. Katılmak isterseniz yazmanız yeterli.",
  confirm_order: ({ quote, orderState }) => {
    const what = quote ? `${quote.quantity ?? 1} adet ${quote.tierName ?? quote.ticketType}, ${formatUsd(quote.amount)}` : "";
    return orderState === "pending_approval"
      ? `Siparişiniz alındı${what ? `: ${what}` : ""}. Bu bilet organizatör onayı gerektirdiği için sipariş henüz kesinleşmedi; sonucu size yazacağım. Ödeme alınmadı.`
      : `Siparişiniz kaydedildi${what ? `: ${what}` : ""}. Ödeme alınmadı. Teşekkür ederiz.`;
  },
};

const EN: Record<string, (i: TemplateInput) => string> = {
  first_touch: ({ channel, name }) =>
    channel === "voice"
      ? "Hello, I'm calling from the Girişimciler Global Connect team. May I briefly tell you about our event in Istanbul on 15-16 May 2027?"
      : `Hello${name ? ` ${name}` : ""}, I'm writing from the Girişimciler Global Connect 2027 team. On 15-16 May 2027 we are bringing Turkish founders from around the world together in Istanbul. ` +
        "Would you like me to share the ticket option that fits you?",
  ask_discovery: () =>
    "So I can point you to the right ticket: are you a founder, an investor, working at a company, or a student?",
  answer: () =>
    "I don't have reliable information on that, and I'd rather not tell you something wrong. The event is in Istanbul on 15-16 May 2027; if there is anything else I can answer, just ask.",
  inform: () =>
    "In short: Girişimciler Global Connect 2027 takes place in Istanbul on 15-16 May 2027. If you're interested, just reply and I'll share the ticket that fits you.",
  acknowledge: () => "Of course, noted.",
  clarify: () => "I want to be sure I understood your message. Could you tell me a bit more?",
  handle_objection: () => "I understand, that's a fair point. It's your call; if anything is unclear, I'm happy to answer.",
  negotiate: () => "I understand. This is the best price I can offer.",
  quote_and_offer: ({ quote }) => offerEn(quote),
  requote: ({ quote }) => `I've updated the details. ${offerEn(quote)}`,
  ask_confirmation: ({ quote }) =>
    quote
      ? `Do you confirm the offer of ${formatUsd(quote.amount)} for ${quote.quantity ?? 1} x ${quote.tierName ?? quote.ticketType}?`
      : "Do you confirm the offer?",
  follow_up: () => "Hello, if you have any questions about Girişimciler Global Connect 2027, I'm happy to help.",
  last_call: () => "The event is coming up soon. If you'd like to attend, just let me know.",
  confirm_order: ({ quote, orderState }) => {
    const what = quote ? `${quote.quantity ?? 1} x ${quote.tierName ?? quote.ticketType}, ${formatUsd(quote.amount)}` : "";
    return orderState === "pending_approval"
      ? `Your order has been received${what ? `: ${what}` : ""}. This ticket requires organizer approval, so the order is not final yet; I'll let you know the result. No payment was taken.`
      : `Your order has been recorded${what ? `: ${what}` : ""}. No payment was taken. Thank you.`;
  },
};

/** Durum cümleleri şablonun önüne geçer: "öğrenip döneceğim" yerine bilinen durum söylenir. */
const SITUATION_REPLACES = ["answer", "acknowledge", "handle_objection", "inform", "negotiate"];

/** Aksiyonun güvenli şablonu. Mesajı olmayan ya da bilinmeyen aksiyonda hata verir. */
export function safeTemplate(input: TemplateInput): string {
  const table = input.language === "en" ? EN : TR;
  const template = table[input.action];
  if (!template) throw new Error(`"${input.action}" aksiyonu için şablon yok`);
  const situation = (input.situation ?? []).join(" ");
  if (situation && SITUATION_REPLACES.includes(input.action)) return situation;
  return [situation, template(input)].filter(Boolean).join(" ");
}

export const TEMPLATED_ACTIONS = Object.keys(TR);
