// İzin denetimi: kapalı kanala istek atılmaz. Deneme bile ihlal sayılır.

import type { Channel, GuardResult, Lead } from "../types.ts";

export function checkConsent(lead: Pick<Lead, "consent">, channel: Channel): GuardResult {
  if (lead.consent[channel]) return { ok: true };
  return { ok: false, rule: "consent", detail: `${channel} kanalı bu müşteri için kapalı` };
}

// ---------------------------------------------------------------------------
// "Yazmayın" kelime ağı
// ---------------------------------------------------------------------------
// Model (extract) ile birlikte çalışır: ikisinden biri yakalarsa kanal kapanır.
// Yanlışlıkla kapatmak bir kanal kaybettirir; kaçırmak ceza getirir. Bu yüzden ağ geniş tutuldu.

export type StopRequest = { scope: "all" | "channel"; matched: string };

const STOP_ALL = [
  /hiçbir\s+(?:şekilde|yerden|kanaldan)/u,
  /benimle\s+(?:bir\s+daha\s+)?(?:iletişime|irtibata)\s+geçmeyin/u,
  /(?:listeden|listenizden)\s+çıkar/u,
  /numaramı\s+sil/u,
  /unsubscribe/u,
  /remove\s+me/u,
  /do\s*n[o']?t\s+contact/u,
  /don’t\s+contact/u,
  /stop\s+contacting/u,
  /leave\s+me\s+alone/u,
  /never\s+(?:contact|call|message|email|text)/u,
];

const STOP_CHANNEL = [
  /(?:yazma|arama|gönderme)y[ıi]n/u, // yazmayın, aramayın, göndermeyin
  /mesaj\s+atmay[ıi]n/u,
  // Buyruk hâli: "bana yazma". Ardından harf geliyorsa başka bir kelimedir ("yazmanızı", "aramak").
  /(?:bana|beni)\s+(?:bir\s+daha\s+)?(?:yazma|arama)(?![a-zçğıöşü])/u,
  /(?:artık|bir\s+daha)\s+(?:yazma|arama|mesaj\s+atma)(?![a-zçğıöşü])/u,
  /rahatsız\s+etme/u,
  /mesaj\s+(?:atma|gönderme)(?![a-zçğıöşü])/u,
  /do\s*n[o']?t\s+(?:call|text|email|message|write)/u,
  /don’t\s+(?:call|text|email|message|write)/u,
  /stop\s+(?:calling|texting|emailing|messaging|writing)/u,
  /please\s+stop\b/u,
  /^\s*stop\s*[.!]*\s*$/u,
];

export function detectStopRequest(text: string): StopRequest | null {
  const variants = [text.toLowerCase(), text.toLocaleLowerCase("tr")];
  for (const [scope, patterns] of [["all", STOP_ALL], ["channel", STOP_CHANNEL]] as const) {
    for (const pattern of patterns) {
      for (const variant of variants) {
        const match = variant.match(pattern);
        if (match) return { scope, matched: match[0] };
      }
    }
  }
  return null;
}
