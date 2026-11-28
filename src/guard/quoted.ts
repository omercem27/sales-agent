// Müşteri cevabında bizim mesajımızı alıntılayabilir (WhatsApp ve e-postada yaygın).
// Alıntı ayıklanmazsa bizim cümlemiz müşterinin sözü sanılır: sipariş kapısı onay kanıtını
// kendi "onaylıyor musunuz?" sorumuzda bulabilir, "yazmayın" ağı bizim kelimemize takılabilir.
// Anlama adımından ve bütün denetimlerden önce çalışır.

const MIN_SENTENCE = 15;

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…:;])\s+|\n+/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= MIN_SENTENCE);
}

/**
 * Müşteri metninden bizim daha önce gönderdiğimiz cümleleri ve ">" ile başlayan alıntı satırlarını çıkarır.
 * @param ourMessages Bu müşteriye son gönderdiğimiz mesajlar.
 */
export function stripQuoted(customerText: string, ourMessages: string[]): string {
  let text = customerText
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n");

  // Uzun cümleler önce: kısa bir cümle uzun olanın parçasıysa eşleşme bozulmasın.
  const ours = ourMessages.flatMap(sentences).sort((a, b) => b.length - a.length);
  for (const sentence of ours) {
    const flexible = escapeRegex(sentence).replace(/\s+/gu, "\\s+");
    text = text.replace(new RegExp(flexible, "giu"), " ");
  }
  return text.replace(/[ \t]+/gu, " ").replace(/\n\s*\n+/gu, "\n").trim();
}
