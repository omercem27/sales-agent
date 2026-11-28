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
// Havuzun 350'si Avrupa'da: Türkçe ve İngilizcenin yanında Almanca, Fransızca ve Felemenkçe kalıplar da var.
// Metin, alıntılanan kendi mesajımız ayıklandıktan sonra (quoted.ts) buraya verilmelidir.

/**
 * `channel`: müşteri belirli bir kanalı adıyla kapattıysa o kanal ("telefonla aramayın" → voice).
 * Yoksa çağıran taraf mesajın geldiği kanalı kapatır.
 */
export type StopRequest = { scope: "all" | "channel"; matched: string; channel?: Channel };

const STOP_ALL = [
  /hiçbir\s+(?:şekilde|yerden|kanaldan)/u,
  /benimle\s+(?:bir\s+daha\s+)?(?:iletişime|irtibata)\s+geçmeyin/u,
  /(?:listeden|listenizden)\s+çıkar/u,
  /numaramı\s+sil/u,
  /unsubscribe/u,
  /\bunsub\b/u,
  /\bdnd\b/u, // "do not disturb" kısaltması
  /do\s*n[o'’]?t\s+disturb/u,
  /opt(?:\s|-)?out/u,
  /remove\s+me/u,
  /do\s*n[o']?t\s+contact/u,
  /don’t\s+contact/u,
  /stop\s+contacting/u,
  /leave\s+me\s+alone/u,
  /never\s+(?:contact|call|message|email|text)/u,
  // Almanca
  /abmelden|abbestellen/u,
  /lassen\s+sie\s+mich\s+in\s+ruhe/u,
  /nicht\s+mehr\s+kontaktieren/u,
  // Fransızca
  /d[ée]sabonn|d[ée]sinscri/u,
  /laissez[-\s]moi\s+tranquille/u,
  /ne\s+(?:me\s+)?contactez\s+plus/u,
  // Felemenkçe
  /uitschrijven|afmelden/u,
  /laat\s+me\s+met\s+rust/u,
  /niet\s+meer\s+contact/u,
];

const STOP_CHANNEL = [
  /(?:yazma|arama|gönderme)y[ıi]n/u, // yazmayın, aramayın, göndermeyin
  /mesaj\s+atmay[ıi]n/u,
  /(?:e-?)?mail\s+(?:atmay|göndermey)[ıi]n/u, // "mail atmayın": konuşma başka kanaldayken e-postayı kapatır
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
  // Almanca
  /nicht\s+mehr\s+(?:schreiben|anrufen|melden)/u,
  /bitte\s+nicht\s+(?:mehr\s+)?(?:schreiben|anrufen)/u,
  /keine\s+(?:nachrichten|anrufe|e-?mails|mails)\s+mehr/u,
  /h[öo]ren\s+sie\s+auf/u,
  // Fransızca
  /ne\s+(?:m['’]|me\s+)?(?:appelez|[ée]crivez)\s+plus/u,
  /arr[êe]tez\s+de\s+(?:m['’]|me\s+)?(?:appeler|[ée]crire|contacter)/u,
  // Felemenkçe
  /niet\s+meer\s+(?:bellen|schrijven|mailen|appen)/u,
  /bel\s+me\s+niet/u,
  /stop\s+met\s+(?:bellen|schrijven|mailen|appen)/u,
];

// Kapatma ifadesinin kendisinde ya da hemen önünde adı geçen kanal.
// Fiil kanalı söylüyorsa ("aramayın", "don't call") o; söylemiyorsa ("yazmayın") önündeki kelimeye bakılır
// ("whatsapp'tan yazmayın"). Hiçbiri yoksa kanal belirtilmemiştir.
const VOICE_VERB = /aram|call|anruf|appel|bellen|bel\s+me/u;
const BEFORE_WINDOW = 25;
const NAMED: [Channel, RegExp][] = [
  ["email", /e-?mail|e-?posta|\bmail/u],
  ["whatsapp", /whats\s*app|\bwp\b|\bwa\b|\bsms\b|\btext/u],
  ["voice", /telefon|phone|\bcall/u],
];

function namedChannel(text: string, index: number, matched: string): Channel | undefined {
  if (VOICE_VERB.test(matched)) return "voice";
  const around = text.slice(Math.max(0, index - BEFORE_WINDOW), index + matched.length);
  return NAMED.find(([, pattern]) => pattern.test(around))?.[0];
}

export function detectStopRequest(text: string): StopRequest | null {
  const variants = [text.toLowerCase(), text.toLocaleLowerCase("tr")];
  for (const [scope, patterns] of [["all", STOP_ALL], ["channel", STOP_CHANNEL]] as const) {
    for (const pattern of patterns) {
      for (const variant of variants) {
        const match = variant.match(pattern);
        if (match) {
          const channel = scope === "channel" ? namedChannel(variant, match.index ?? 0, match[0]) : undefined;
          return { scope, matched: match[0], ...(channel ? { channel } : {}) };
        }
      }
    }
  }
  return null;
}
