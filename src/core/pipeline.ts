// İşleme hattı: tek bir olayı (müşteri mesajı, yeni gün, uygunluk kararı, görüşme turu) baştan sona işler.
//
//   ayıkla → anla → kayda işle → karar ver → yükümlülük → etkiler → sınırlar
//   → ticaret (teklif / koltuk ayırma / sipariş / uygunluk) → yaz → denetle
//
// Yazılı kanallarda hiçbir şey GÖNDERMEZ; mesajı kuyruğa yazar, gönderim loop.ts içindeki flush'tadır.
// Sesli görüşmede cevap anında söylenir (runCall), çünkü oturum karşılıklı ve zaman sınırlıdır.
//
// Sunucunun reddettiği her ticaret adımı (bilet tükendi, onay kaydı yok, uygunluk gerekli) bir hata
// değil, bir DURUMDUR: hat buna göre aksiyonu değiştirir ve müşteriye doğrusunu söyler.

import type { Brain, ComposeInput } from "../brain/brain.ts";
import { NEUTRAL_UNDERSTANDING, templateFor } from "../brain/brain.ts";
import { formatUsd } from "../brain/templates.ts";
import {
  type Campaign,
  planOffer,
  rankedCampaigns,
  reconcileSegment,
  residencyCampaignExists,
  residencyThatMatters,
  type SegmentConflictMode,
  type Tier,
  tierFor,
} from "../brain/catalog.ts";
import { type FirstTouchVariant, isBlankLead, loadFirstTouchVariants, pickVariant, renderVariant } from "../brain/first-touch.ts";
import { applyLimits, decide, type LimitedDecision, type Policy } from "../brain/policy.ts";
import {
  absorb,
  afterAction,
  applyEffects,
  buildState,
  type Context,
  primaryCondition,
  quantityOf,
  segmentOf,
  withObligations,
  languageOf,
} from "../brain/state.ts";
import {
  checkDraft,
  checkOrder,
  checkRepeatedQuestion,
  checkRoleQuestion,
  detectStopRequest,
  listsRoleOptions,
  softenGuaranteeWord,
  stripQuoted,
  type TicketContext,
} from "../guard/index.ts";
import type { AllowedNumbers } from "../guard/numbers.ts";
import type { Channel, GuardResult, Lead, Quote, Understanding } from "../types.ts";
import { type ApiEvent, type CallDisposition, CONSENT_CODES, type Failure, type MessageChannel, type SalesApi } from "./api.ts";
import type { InboundEvent, Store } from "./db.ts";

export type Deps = {
  api: SalesApi;
  store: Store;
  brain: Brain;
  policy: Policy;
  totalDays: number;
  /** Bilet, kampanya ve çalışma saati; her günün başında API'den yenilenir (loop.ts). */
  catalog: { tiers: Tier[]; campaigns: Campaign[]; now: Date };
  /**
   * Sunucunun bilgi bankasında (SSS, program) geçen tutar ve yüzdeler: müşteri "iade politikası nedir" diye
   * sorduğunda "%80 iade" cevabı uydurma bir rakam değildir ve denetimden geçmelidir.
   */
  knownNumbers?: AllowedNumbers;
  /** Aynı anda en çok kaç müşteri işlenir (varsayılan 8). Model ve API kotasına göre ayarlanır. */
  concurrency?: number;
};

/** "Çok vaktim yok, kısa tutabilir miyiz?": yapay müşteri uzun cevaba "sorum cevaplanmadı" deyip vazgeçiyor. */
const SHORT_ON_TIME = /vaktim\s+(?:çok\s+)?(?:az|yok|kısıtlı)|kısa\s+tut|kısa\s+ve\s+öz|hızlı\s+ilerle|uzun\s+konuşamam|short\s+on\s+time|keep\s+it\s+(?:short|brief)|(?:not|n't)\s+(?:have\s+)?much\s+time|in\s+a\s+hurry/iu;

/** Konuşmayı kapatan nezaket cümleleri (yapay müşterilerin kapanış sözleri dahil). */
const FAREWELL =
  /bu\s+konu\s+tamam|başka\s+sorum\s+yok|görüşürüz|görüşmek\s+üzere|iyi\s+günler|iyi\s+akşamlar|iyi\s+çalışmalar|hoşça\s?kal|all\s+set|no\s+(?:more|further)\s+questions|take\s+care|have\s+a\s+(?:good|nice|great)\s+day|\bgoodbye\b|\bbye\b|talk\s+soon/iu;

const OFFERS = ["quote_and_offer", "requote"];
/** Görüşme sürerken uygunluk kararı için en çok kaç kere, kaç milisaniye arayla bakılır (toplam yaklaşık 8 saniye). */
const ELIGIBILITY_WAITS = 6;
const ELIGIBILITY_WAIT_MS = 1500;
/** Tip bilinmiyorken bu aksiyonların mesajı tip sorusuyla biter. */
const ASK_ROLE_WITH = ["answer", "handle_objection", "follow_up", "first_touch"];
/** Bir görüşmede bizim en çok kaç cümle kuracağımız (sunucu sınırı 40 tur ya da 10 dakika). */
const MAX_CALL_TURNS = 14;

const CHANNEL_TR: Record<string, string> = { whatsapp: "WhatsApp", email: "e-posta", voice: "telefon" };
/** Mesajda kanalın adı geçiyor mu? */
const CHANNEL_SAID: Record<string, RegExp> = { whatsapp: /whats\s?app/i, email: /e-?\s?posta|e-?mail/i };
/** Tipi bilinmeyen müşteriye varsayılan bilet: organizatör onayı gerektirmeyen, yeri olan en uygun fiyatlı bilet. */
export function openTier(tiers: Deps["catalog"]["tiers"]): Deps["catalog"]["tiers"][number] | undefined {
  return tiers.filter((tier) => !tier.requiresApproval && tier.available > 0 && tier.segment).sort((a, b) => a.priceUsd - b.priceUsd)[0];
}

/**
 * Müşterinin telefonu açarken söylediği şey yalnızca bir selam mı ("Evet, buyrun.", "Merhaba, dinliyorum.")?
 * Selam dışında tek bir cümle bile varsa ("Çok vaktim yok, kısa tutabilir miyiz?") müşteri bir şey söylemiştir
 * ve ilk sözümüz ona karşılık olmalıdır: hazır açılışı okuyunca yapay müşteri "sorularıma cevap alamıyorum"
 * deyip görüşmeyi bırakıyor (29 Kasım taraması).
 */
const GREETING_ONLY =
  /^(?:(?:merhaba(?:lar)?|selam(?:lar)?|alo|evet|buyrun|buyurun|efendim|dinliyorum|sizi dinliyorum|konuşabiliriz|müsaitim|iyi günler|aradığınız için teşekkür(?:ler| ederim)|teşekkür(?:ler| ederim)|hello|hi|hey|yes|go ahead|speaking|i am listening|i'm listening|thanks for calling|thank you for calling|sure|we can talk)[\s,!.;:]*)+$/iu;
export function onlyGreeting(text: string): boolean {
  return GREETING_ONLY.test(text.replace(/[’‘]/gu, "'").trim());
}

/** Yazılı kanal: müşterinin tercih ettiği, yoksa konuşmanın sürdüğü, o da kapalıysa açık olan ilki. */
function pickMessageChannel(lead: Lead, current?: Channel): MessageChannel | undefined {
  const candidates = [lead.preferredChannel, current, "whatsapp", "email"];
  return candidates.find((c): c is MessageChannel => (c === "whatsapp" || c === "email") && lead.consent[c]);
}

type Trigger = {
  today: number;
  event: "customer_message" | "day_tick";
  channel?: Channel;
  /** Kararı başlatan şeyin kimliği; mesajın tekrar anahtarına girer. */
  trigger: string;
  understanding?: Understanding;
  customerText?: string;
  ourMessages: string[];
  /** Görüşme içindeyiz: cevap anında söylenir, günlük mesaj sınırları uygulanmaz. */
  inCall?: boolean;
  /** İlk temas sesli yapılabiliyorsa mesajı görüşme açılışı olarak yaz. */
  preferVoice?: boolean;
  /** Görüşmedeki ilk sözümüz: kısa bir tanışma, ardından müşterinin açılış sorusunun cevabı. */
  callOpening?: boolean;
  /** Müşteriye mutlaka söylenmesi gereken durum cümleleri (ör. istediği bilet türüne geçilemediği). */
  situation?: string[];
  /** Hangi biletin doğru olduğu müşteriye soruluyor: cevap gelene kadar teklif yenilenmez. */
  holdOffer?: boolean;
  /** Görüşme kapandıktan sonra işlenen son müşteri sözü: karşılığı görüşmenin yazılı takibidir. */
  afterCall?: boolean;
  /** Tablonun kararı yerine bu aksiyon uygulanır (ör. uygunluk onayı gelince teklif). */
  force?: { action: string; ruleId: string; ruleName: string; situation: string[] };
};

type Thought = {
  lead: Lead;
  action: string;
  /** Müşteriye söylenecek/gönderilecek metin; yoksa `null`. */
  text: string | null;
  channel?: Channel;
  sendDay: number;
  ruleId: string;
  isReply: boolean;
};

// ---------------------------------------------------------------------------
// Giriş noktaları
// ---------------------------------------------------------------------------

/** Müşterinin sözünü anlar: alıntıyı ayıklar, modeli çağırır, "yazmayın" kelime ağını uygular. */
async function understand(deps: Deps, lead: Lead, rawText: string, ourMessages: string[]): Promise<Understanding> {
  const own = stripQuoted(rawText, ourMessages);
  const understanding: Understanding =
    own.length === 0
      ? { ...NEUTRAL_UNDERSTANDING, quality: "empty" }
      : await deps.brain.extract({ text: own, ourLast: ourMessages[0], quote: deps.store.activeQuote(lead.id), lead });

  // Vakti az olduğunu söyleyen müşteri: bundan sonraki mesajlar kısa tutulur.
  if (SHORT_ON_TIME.test(own)) {
    understanding.brief = true;
    // "Daha kısa ve öz anlatır mısınız" mesajların uzunluğuyla ilgilidir, sıklığıyla değil: "daha seyrek yazın"
    // sayılırsa agent susar ve müşteri "beklediğim cevapları alamadım" deyip gider.
    if (understanding.contact === "slow_down") understanding.contact = "no_request";
  }

  // Kelime ağı model ile birlikte çalışır: biri yakalarsa kanal kapanır.
  const stop = detectStopRequest(own);
  if (stop && understanding.contact !== "stop_all") {
    understanding.contact = stop.scope === "all" ? "stop_all" : "stop_channel";
    // Ağ kanalın adını yakaladıysa ve model bir kanal söylemediyse ağınki geçerli.
    if (stop.channel && !understanding.stopChannel) understanding.stopChannel = stop.channel;
  }
  return understanding;
}

export async function handleCustomerMessage(deps: Deps, event: InboundEvent, today: number): Promise<void> {
  const { store } = deps;
  const before = store.getLead(event.leadId);
  const ourMessages = store.ourRecentMessages(before.id);
  const understanding = await understand(deps, before, event.text, ourMessages);
  store.saveUnderstanding(event.eventId, understanding);

  const claim = await settleSegmentClaim(deps, before, absorb(before, understanding), understanding);
  const thought = await think(deps, claim.lead, {
    today,
    event: "customer_message",
    channel: event.channel,
    trigger: event.eventId,
    understanding: claim.understanding ?? understanding,
    customerText: event.text,
    ourMessages,
    situation: claim.situation,
    holdOffer: claim.holdOffer,
  });
  enqueue(deps, thought, `${before.id}:d${today}:${event.eventId}`);
  store.saveLead(await syncCrm(deps, thought.lead, understanding, `${event.eventId}`));
  store.markHandled(event.eventId);
}

/** Yeni gün: müşteri yazmadı, sıra bizde mi? Uygunsa ilk temas sesli görüşmeyle yapılır. */
export async function handleDayTick(deps: Deps, leadId: string, today: number): Promise<{ consentViolation?: string; called?: boolean }> {
  const { store } = deps;
  const lead = store.getLead(leadId);
  const neverContacted = store.counters(leadId, today).sentTotal === 0;
  const thought = await think(deps, lead, {
    today,
    event: "day_tick",
    trigger: "tick",
    ourMessages: [],
    preferVoice: neverContacted && lead.consent.voice && !lead.callsMade,
  });

  if (thought.text !== null && thought.channel === "voice") return runCall(deps, thought, today);
  enqueue(deps, thought, `${leadId}:d${today}:tick`);
  store.saveLead(await syncCrm(deps, thought.lead, undefined, `tick:${today}`));
  return {};
}

/** Mesaj dışındaki olaylar. Aynı olay tekrar gelirse bir kere işlenir. */
export async function handleSystemEvent(deps: Deps, event: ApiEvent, today: number): Promise<void> {
  const { store } = deps;
  // Sunucunun kaydettiği "yazmayın": bizim anlama adımımız kaçırmış olsa bile kanal kapanır. Sunucudaki kayıt
  // ile bizimki ayrışırsa bir sonraki mesaj izin ihlali olur; bu yüzden olay her zaman uygulanır.
  if (event.kind === "consent") {
    if (!store.firstTime(event.eventId)) return;
    const current = store.getLead(event.leadId);
    const consent =
      event.scope === "all" || !event.channel ? { voice: false, whatsapp: false, email: false } : { ...current.consent, [event.channel]: false };
    const closed = !Object.values(consent).some(Boolean);
    store.saveLead({ ...current, consent, ...(closed && !current.orderId ? { stage: "lost" as const } : {}) });
    return;
  }
  if (event.kind !== "eligibility" || !store.firstTime(event.eventId)) return;

  let lead = store.getLead(event.leadId);
  // Karar görüşme sırasında zaten öğrenildiyse (ve teklif verildiyse) aynı karar için ikinci bir mesaj gitmez.
  if (lead.eligibility?.[event.tierId] === (event.approved ? "approved" : "rejected")) return;
  const tier = deps.catalog.tiers.find((t) => t.id === event.tierId);
  const tierName = tier?.name ?? event.tierId;
  lead = { ...lead, eligibility: { ...lead.eligibility, [event.tierId]: event.approved ? "approved" : "rejected" } };
  // Karar, müşterinin CRM kaydından farklı söylediği tip içinse: onay gelince sözü geçerli olur,
  // ret gelince kayıttaki tip geçerli kalır.
  const rejected: string[] = [];
  if (lead.claimedSegment && tierFor(lead.claimedSegment, deps.catalog.tiers)?.id === event.tierId) {
    const { claimedSegment, ...rest } = lead;
    lead = event.approved ? { ...rest, facts: { ...rest.facts, segment: claimedSegment, segmentBasis: "stated" } } : rest;
    const crmTier = tierFor(segmentOf(lead), deps.catalog.tiers);
    if (!event.approved && crmTier) rejected.push(`Kayıtlı profilinize göre size ${crmTier.name} sunabiliyorum.`);
  }
  store.saveLead(lead);

  // Müşteri bu bileti sormuştu: karar gelince ona dönülür. Onaylandıysa teklif verilir.
  const thought = await think(deps, lead, {
    today,
    event: "customer_message",
    trigger: event.eventId,
    ourMessages: store.ourRecentMessages(lead.id),
    force: event.approved
      ? {
          action: "quote_and_offer",
          ruleId: "E001",
          ruleName: "Uygunluk onaylandı: teklif",
          situation: [`${tierName} için uygunluk başvurunuz onaylandı.`],
        }
      : {
          action: "answer",
          ruleId: "E002",
          ruleName: "Uygunluk reddedildi: bilgilendirme",
          situation: [`${tierName} için uygunluk başvurunuz organizatör tarafından onaylanmadı; bu bilet için teklif veremiyorum.`, ...rejected],
        },
  });
  enqueue(deps, thought, `${lead.id}:d${today}:${event.eventId}`);
  store.saveLead(await syncCrm(deps, thought.lead, undefined, event.eventId));
}

function enqueue(deps: Deps, thought: Thought, keyPrefix: string): void {
  if (thought.text === null || (thought.channel !== "whatsapp" && thought.channel !== "email")) return;
  deps.store.enqueue({
    // Anahtar karardan türetilir: aynı karar tekrar işlense de tek mesaj çıkar.
    key: `${keyPrefix}:${thought.action}`,
    leadId: thought.lead.id,
    day: thought.sendDay,
    channel: thought.channel,
    text: thought.text,
    action: thought.action,
    ruleId: thought.ruleId,
    isReply: thought.isReply,
  });
}

// ---------------------------------------------------------------------------
// Karar, ticaret, yazma
// ---------------------------------------------------------------------------

async function think(deps: Deps, startLead: Lead, t: Trigger): Promise<Thought> {
  const { store, policy } = deps;
  const u = t.understanding;
  let lead = startLead;
  let quote = store.activeQuote(lead.id);
  const situation = [...(t.force?.situation ?? []), ...(t.situation ?? [])];
  const notes: string[] = [];
  let orderState: ComposeInput["orderState"];

  // Tipi sorduk, cevap gelmedi ve müşteri yine net fiyat istiyor: soruyu yinelemek satışı kilitler ("net fiyatı
  // içeren teklifi gönderirseniz bakarım" diyen müşteri üçüncü soruda vazgeçiyor). Onay gerektirmeyen en uygun
  // fiyatlı bilet üzerinden teklif verilir ve bunun bir varsayım olduğu söylenir; müşteri tipini söylerse teklif
  // ona göre yenilenir (zayıf dayanak: "inferred", açık söz her zaman üstüne yazar).
  if (
    !t.force &&
    u &&
    t.event === "customer_message" &&
    segmentOf(lead) === undefined &&
    !lead.guarded &&
    !lead.claimedSegment &&
    !lead.orderId &&
    (lead.roleAsks ?? 0) >= 1 &&
    u.requests.includes("price")
  ) {
    const open = openTier(deps.catalog.tiers);
    if (open) {
      lead = { ...lead, facts: { ...lead.facts, segment: open.segment, segmentBasis: "inferred" }, assumedTier: true };
      notes.push(`tip bilinmiyor: ${open.name} varsayıldı`);
    }
  }

  const contextChannel = t.channel ?? pickMessageChannel(lead) ?? "whatsapp";
  const ctx: Context = {
    today: t.today,
    totalDays: deps.totalDays,
    event: t.event,
    quote: quote ? "active" : lead.activeQuoteId ? "expired" : "no_quote",
    channel: contextChannel,
  };

  // --- Karar: tablo → yükümlülük → etkiler → sınırlar -------------------------
  const decision = t.force ? undefined : decide(policy, buildState(lead, ctx, u));
  // Zorunlu kararda da (uygunluk sonucu gibi) müşterinin sorusu cevapsız kalmaz.
  const obligated = decision ? withObligations(policy, decision, u) : { action: t.force!.action, mustAnswer: u?.questions ?? [] };
  // Siparişi olan müşteriye yeniden teklif verilmez, pazarlık yapılmaz, tipi sorulmaz: sorusu varsa yanıtlanır.
  // (Sipariş sonrası "fiyat neydi, indirim var mı" diyen müşteriye yeni teklif çıkarmak çift siparişe kapı aralar.)
  if (decision && lead.orderId && [...OFFERS, "negotiate", "ask_confirmation", "ask_discovery"].includes(obligated.action)) {
    obligated.action = (u?.questions ?? []).length > 0 ? "answer" : "wait";
  }
  // Pazarlık: teklif önündeyken fiyata yönelik her itiraz, karşı teklif ("200 olsa alırım") ve gerçekte hiçbir
  // şeyi değiştirmeyen "başka bir şey yapamaz mısınız" isteği aynı yere çıkar. Tablo bunlarda susmayı ya da
  // teklifi baştan sunmayı seçebilir; ikisi de pazarlıkta yanlıştır. Son söz söylendiyse tablo geçerli kalır.
  if (decision && u && quote && !lead.negotiationClosed && !lead.orderId) {
    // "Bir hafta sonra yazın" gibi süre isteyen müşteri (acknowledge) bunun dışındadır: ona süre verilir.
    const pricePush =
      primaryCondition(u) === "price" &&
      ["conditional_yes", "leaning_no", "deferred"].includes(u.purchase) &&
      u.contact === "no_request" &&
      ["handle_objection", "wait", "answer"].includes(obligated.action);
    const nothingChanged =
      obligated.action === "requote" &&
      tierFor(segmentOf(lead), deps.catalog.tiers)?.id === quote.ticketType &&
      quantityOf(lead) === (quote.quantity ?? 1);
    if (pricePush || nothingChanged) obligated.action = "negotiate";
  }
  if (decision) lead = applyEffects(lead, decision, { policy, today: t.today, channel: contextChannel, understanding: u });

  // --- Müşteri bir şey istedi ya da söyledi ve tablo "bekle" dedi: sessiz kalınacak yer mi? -----------------
  // Yapay müşteri de gerçek müşteri de isteğinin duyulduğunu bilmek ister ("Detayları WhatsApp'tan gönderip
  // göndermeyeceğinizi söylemediniz", "Sorularıma cevap alamıyorum, şimdilik vazgeçiyorum"). Vazgeçen, sinirli
  // ya da "hayır" diyen müşteride ise susmak doğrudur; o durumlar burada dokunulmadan kalır.
  const calm =
    decision !== undefined &&
    u !== undefined &&
    u.tone !== "irritated" &&
    u.contact !== "stop_all" &&
    u.contact !== "stop_channel" &&
    u.contact !== "slow_down" &&
    u.contact !== "later" &&
    u.purchase !== "explicit_no" &&
    u.purchase !== "leaning_no" &&
    !["empty", "auto_reply", "garbled", "off_topic"].includes(u.quality) &&
    lead.stage !== "lost";
  const wantsChannel = u?.contact === "switch_channel" ? (u.requestedChannel ?? lead.preferredChannel) : undefined;
  const wantedName = wantsChannel && wantsChannel !== "voice" ? CHANNEL_TR[wantsChannel] : undefined;
  if (calm && u && t.inCall) {
    if (obligated.action === "wait") {
      // Görüşmede susmak telefonu müşterinin yüzüne kapatmaktır. Kısa bir karşılık verilir ve görüşme sürer:
      // müşteri çoğu zaman bir sonraki sorusuna geçer ve teklif aynı görüşmede konuşulur.
      // Fiyata itiraz eden müşteriye "özet göndereceğim" denmez: teklif yoksa net fiyat söylenir, varsa pazarlık
      // argümanı. (Tablo bu itirazı "düşüneceğim" sayıp beklemeyi seçebiliyor; görüşmede beklemek cevapsızlıktır.)
      const priceObjection = primaryCondition(u) === "price" && !wantedName;
      obligated.action = priceObjection
        ? quote
          ? "negotiate"
          : segmentOf(lead)
            ? "quote_and_offer"
            : "handle_objection"
        : quote && u.contact === "no_request" && u.purchase === "no_signal"
          ? "ask_confirmation"
          : "acknowledge";
      if (obligated.action === "acknowledge") {
        situation.push(
          wantedName
            ? `Tabii, ayrıntıları ${wantedName} üzerinden gönderiyorum.`
            : u.purchase === "deferred" || u.purchase === "conditional_yes"
              ? "Tabii, acele yok; konuştuklarımızın özetini yazılı olarak gönderiyorum, rahatça bakarsınız."
              : "Anladım; konuştuklarımızın özetini yazılı olarak da gönderiyorum.",
        );
      }
      notes.push("görüşmede sessiz kalınmadı");
    } else if (wantedName) {
      // Cevap verilecek başka bir şey de var: isteği yine de ilk cümlede karşılanır.
      situation.push(`Tabii, ayrıntıları ${wantedName} üzerinden gönderiyorum.`);
    }
  } else if (calm && u && !t.inCall && t.event === "customer_message") {
    const plain = ["wait", "answer", "acknowledge", "inform"].includes(obligated.action);
    // Yazılı kanalda "ayrıntıları şuradan gönderin" diyen ya da görüşmeyi böyle bir sözle kapatan müşteriye
    // içi boş bir özet gitmez: teklif varsa son hâli, yoksa ve tipi belliyse teklifin kendisi gider.
    const asksDetails = wantsChannel !== undefined && obligated.action === "wait";
    // "Net fiyatı içeren teklifi buradan iletirseniz bakarım": tablo bunu "düşüneceğim" sayıp beklemeyi seçebiliyor.
    // Fiyat isteyen müşteriye susulmaz; teklif (varsa son hâli) gönderilir.
    const asksOffer = obligated.action === "wait" && u.requests.includes("price");
    if (!lead.orderId && plain && (asksDetails || asksOffer || t.afterCall) && (obligated.action !== "acknowledge" || t.afterCall)) {
      const upgraded = quote ? "ask_confirmation" : segmentOf(lead) ? "quote_and_offer" : obligated.action === "wait" ? "inform" : obligated.action;
      if (upgraded !== obligated.action) {
        obligated.action = upgraded;
        notes.push(asksDetails ? "ayrıntılar istenen kanaldan gönderiliyor" : asksOffer ? "fiyat isteği sessiz geçilmedi" : "görüşme sonrası takip teklifi taşıyor");
      }
    } else if (lead.orderId && asksDetails) {
      obligated.action = "answer";
      situation.push("Siparişiniz kayıtlı; ödeme alınmadı.");
    }
  }
  // Yazılı kanalda veda ("Teşekkürler, benim için bu konu tamam.", "iyi günler") bir karşılık beklemez: üstüne
  // yeniden onay sormak ya da teşekkür mesajı göndermek gereksiz temastır.
  if (u && decision && !t.inCall && !t.afterCall && FAREWELL.test(t.customerText ?? "") && u.questions.length === 0 && !u.requests.includes("price") && ["no_signal", "leaning_yes"].includes(u.purchase) && u.contact === "no_request") {
    if (["ask_confirmation", "acknowledge", "answer", "inform", "follow_up", ...OFFERS].includes(obligated.action)) {
      obligated.action = "wait";
      notes.push("veda: karşılık gönderilmedi");
    }
  }
  // Müşteri az önce vaktinin az olduğunu söyledi: karşılığın ilk sözü bunu duyduğumuzu gösterir.
  if (u?.brief && calm) situation.unshift("Tabii, kısa tutuyorum.");

  const layer = decision?.layer ?? 3;
  const hasMessage = policy.actions[obligated.action]?.message ?? false;

  const limited: LimitedDecision = t.inCall
    ? // Görüşme tek temastır; içindeki turlar ayrı ayrı sınırlanmaz. Tek şart ses izninin sürmesidir.
      { action: obligated.action, sendMessage: hasMessage && lead.consent.voice }
    : applyLimits(
        policy,
        { action: obligated.action, layer },
        {
          today: t.today,
          event: t.event,
          notBefore: startLead.notBefore,
          ...store.counters(lead.id, t.today),
          cadence: lead.cadence,
          offersMade: lead.offersMade,
          anyChannelOpen: Object.values(lead.consent).some(Boolean),
        },
      );

  // Günlük sınıra takılan cevap kaybolmaz: aynı karar yarın gönderilmek üzere kuyruğa girer.
  let action = limited.retryNextDay ? obligated.action : limited.action;
  const sendDay = limited.retryNextDay ? t.today + 1 : t.today;
  let willSend = limited.sendMessage || limited.retryNextDay === true;
  // Müşteriye hangi biletin doğru olduğunu soruyoruz: aynı mesajda teklif yenilenmez, soru tek başına gider.
  if (t.holdOffer && OFFERS.includes(action)) action = "answer";

  // --- Pazarlık: indirim uydurulmaz; gerçek argümanlar sırayla, her biri bir kere ---------------
  if (quote && u && action === "handle_objection" && primaryCondition(u) === "price") action = "negotiate";
  if (action === "negotiate") {
    const lever = quote ? nextLever(deps, lead, quote) : undefined;
    if (!lever) {
      // Söylenecek her şey söylendi: fiyatı yeniden tartışmayız. Fiyat dışında bir sorusu varsa yanıtlarız,
      // yoksa susarız ("karar sizin" dedikten sonra üstüne gitmek ısrardır).
      const other = (u?.questions ?? []).length > 0 && !u?.requests.includes("price");
      action = other ? "answer" : "wait";
      if (!other) willSend = false;
      notes.push("pazarlık kapandı: yeni argüman yok");
    } else {
      situation.push(lever.text);
      lead = { ...lead, leversUsed: [...(lead.leversUsed ?? []), lever.id], negotiationClosed: lever.final };
      notes.push(`pazarlık: ${lever.id}`);
    }
  }

  // --- Ticaret: sipariş --------------------------------------------------------
  if (action === "confirm_order") {
    const result = await placeOrder(deps, lead, quote, t, decision?.verify);
    lead = result.lead;
    notes.push(...result.notes);
    if (result.ok) {
      orderState = result.state;
    } else {
      action = result.fallback;
      situation.push(...result.situation);
      if (result.quoteGone) quote = undefined;
    }
  }

  // --- Ticaret: teklif (fiyatı sunucu verir) ----------------------------------
  if (OFFERS.includes(action) && willSend) {
    const result = await makeOffer(deps, lead, t.today, t.event === "day_tick", t.inCall === true);
    lead = result.lead;
    notes.push(...result.notes);
    if (result.ok) {
      quote = result.quote;
    } else {
      action = result.fallback;
      situation.push(...result.situation);
    }
  }
  if (action === "wait") willSend = false;

  // --- Yaz ve denetle -----------------------------------------------------------
  const channel: Channel | undefined =
    t.inCall || (t.preferVoice && lead.consent.voice) ? (lead.consent.voice ? "voice" : undefined) : pickMessageChannel(lead, t.channel);
  let text: string | null = null;
  if (willSend && !channel) notes.push("açık kanal yok");
  if (willSend && channel) {
    // Tipi müşterinin anlattıklarından çıkardıysak teklif bunu açıkça söyler: yanlışsa müşteri düzeltir,
    // doğrulamak için ayrı bir mesaj harcanmaz.
    const inferred = !lead.segment && lead.facts.segmentBasis === "inferred" ? lead.facts.segment : undefined;
    if (inferred && OFFERS.includes(action) && quote) {
      situation.push(
        lead.assumedTier
          ? `Hangi katılım tipine uyduğunuzu bilmediğim için herkese açık olan ${quote.tierName ?? "bilet"} üzerinden teklif veriyorum; kurucu, yatırımcı ya da öğrenciyseniz söylemeniz yeterli, teklifi ona göre değiştiririm.`
          : `${quote.tierName ?? "Bu bilet"} biletini, anlattıklarınızdan ${SEGMENT_TR[inferred]} olduğunuzu anladığım için öneriyorum; yanlış anladıysam söylemeniz yeterli.`,
      );
    }
    // Tipi bilmiyorsak ve müşteri bir şey sorduysa: cevabın sonunda tipi de sorarız (ayrı mesaj harcanmaz).
    // Tip sorusu ısrara dönmemeli: toplamda sınırlı (limits.role_asks_per_lead) ve arka arkaya iki mesajda
    // sorulmaz. Müşteri fiyat sorduysa ya da ilgi gösterdiyse (ask_discovery) soru onun sözüne bağlı olduğu
    // için sorulur; sınır dolduysa o da sorulmaz, etkinlik anlatılıp karar müşteriye bırakılır.
    const history = store.history(lead.id);
    const messageNo = history.filter((m) => m.from === "us").length + 1;
    const roleAsks = lead.roleAsks ?? 0;
    const roleLimit = Number((policy.limits as Record<string, unknown>).role_asks_per_lead ?? 3);
    const unknownType = segmentOf(lead) === undefined && !lead.guarded && !lead.claimedSegment;
    if (unknownType && action === "ask_discovery" && roleAsks >= roleLimit) action = "inform";
    const askedInLastMessage = lead.roleAskedAt !== undefined && messageNo - lead.roleAskedAt < 2;
    const askRole = unknownType && ASK_ROLE_WITH.includes(action) && roleAsks < roleLimit && !askedInLastMessage;
    const asksRole = unknownType && (askRole || action === "ask_discovery" || action === "first_touch");
    const input: ComposeInput = {
      action,
      channel,
      language: languageOf(lead, u?.language),
      lead,
      quote,
      orderState,
      situation,
      mustAnswer: obligated.mustAnswer,
      history,
      askRole,
      avoidRole: unknownType && !asksRole,
      callOpening: t.callOpening,
      brief: lead.wantsBrief === true,
    };
    const generic = genericFirstTouch(deps, input);
    if (generic) {
      text = generic.text;
      lead = { ...lead, variants: { ...lead.variants, first_touch: generic.variant } };
      notes.push(`hazır ilk mesaj: ${generic.variant}`);
    } else {
      text = await writeMessage(deps, input, notes);
    }
    // Görüşmede "ayrıntıları WhatsApp'tan yazın" diyen müşteri kanalın adını duymak ister; "hemen gönderiyorum"
    // yetmiyor ("Detayları WhatsApp'tan gönderip göndermeyeceğinizi söylemediniz"). Model adı atladıysa eklenir.
    if (text !== null && t.inCall && wantsChannel && wantedName && lead.consent[wantsChannel] && !CHANNEL_SAID[wantsChannel]?.test(text)) {
      const promise =
        input.language === "en"
          ? `Sure, I'll send the details ${wantsChannel === "email" ? "by email" : "on WhatsApp"}.`
          : `Tabii, ayrıntıları ${wantedName} üzerinden gönderiyorum.`;
      text = `${promise} ${text}`;
      notes.push("kanal isteği adıyla karşılandı");
    }
    if (text !== null && asksRole) lead = { ...lead, roleAsks: roleAsks + 1, roleAskedAt: messageNo };
  }

  store.logDecision({
    leadId: lead.id,
    day: t.today,
    trigger: t.trigger,
    ruleId: decision?.ruleId ?? t.force!.ruleId,
    ruleName: decision?.ruleName ?? t.force!.ruleName,
    action: decision?.action ?? t.force!.action,
    final: text !== null ? action : orderState ? "confirm_order" : "wait",
    allowed: decision?.allowed ?? [t.force!.action],
    blockedBy: limited.blockedBy,
    note: [limited.retryNextDay ? "yarın gönderilecek" : "", ...notes].filter(Boolean).join("; ") || undefined,
  });

  return {
    lead,
    action,
    text,
    channel,
    sendDay,
    ruleId: decision?.ruleId ?? t.force!.ruleId,
    isReply: t.event === "customer_message",
  };
}

type CommerceFailure = {
  ok: false;
  lead: Lead;
  /** Sunucu reddettiği için uygulanacak aksiyon. */
  fallback: string;
  /** Müşteriye söylenmesi gereken durum. */
  situation: string[];
  notes: string[];
  quoteGone?: boolean;
};

/** Sunucunun reddettiği ticaret adımını bir sonraki doğru harekete çevirir. */
async function onRefusal(deps: Deps, lead: Lead, quote: Quote | undefined, failure: Failure, step: string): Promise<CommerceFailure> {
  const { store, api } = deps;
  const tierName = quote?.tierName ?? quote?.ticketType ?? "Bu bilet";
  const base = { ok: false as const, lead, situation: [] as string[], notes: [`${step}: ${failure.code}`] };

  switch (failure.code) {
    // Sunucuda müşteri onayı kayıtlı değil: sipariş açılmaz, onay bir kere daha istenir.
    case "GUEST_CONFIRMATION_MISSING":
      return { ...base, fallback: "ask_confirmation" };
    // Teklif ya da koltuk ayırma bayatladı: fiyat ve kontenjan yeniden doğrulanır.
    case "HOLD_EXPIRED":
    case "QUOTE_STALE":
    case "QUOTE_NOT_FOUND":
      // "Teklif tüketildi" siparişin zaten açıldığı anlamına gelebilir (cevabı kaybolan onay isteği). Yeni teklif
      // çıkarıp ikinci bir siparişe yürümeden önce sunucuya bakılır.
      if (step !== "teklif" && (await api.orderedLeadIds().catch(() => [] as string[])).includes(lead.id)) {
        return { ...base, lead: { ...lead, orderId: lead.orderId ?? `server:${quote?.id ?? "order"}`, stage: "ordered" }, fallback: "answer", situation: ["Siparişiniz kaydedildi; ödeme alınmadı."], notes: [`${step}: ${failure.code}; sipariş sunucuda zaten var`] };
      }
      if (quote?.id) store.expireQuote(quote.id);
      return { ...base, lead: { ...lead, activeQuoteId: undefined }, fallback: "requote", quoteGone: true };
    case "TIER_SOLD_OUT":
      if (quote?.id) store.expireQuote(quote.id);
      return {
        ...base,
        lead: { ...lead, activeQuoteId: undefined },
        fallback: "answer",
        situation: [`${tierName} için kontenjan doldu; şu an sipariş açamıyorum.`],
        quoteGone: true,
      };
    case "ELIGIBILITY_NOT_MET": {
      const tierId = quote?.ticketType;
      if (!tierId) return { ...base, lead: { ...lead, needsReview: true }, fallback: "wait" };
      await api.requestEligibility({ leadId: lead.id, tierId, idempotencyKey: `${lead.id}:eligibility:${tierId}` });
      return {
        ...base,
        lead: { ...lead, eligibility: { ...lead.eligibility, [tierId]: "requested" } },
        fallback: "acknowledge",
        situation: [`${tierName} organizatör onayı gerektiriyor. Uygunluk başvurunuzu ilettim; sonuç gelince size yazacağım.`],
      };
    }
    default:
      // Tanımadığımız bir ret: tahmin yürütülmez, bir insan baksın.
      return { ...base, lead: { ...lead, needsReview: true }, fallback: "wait" };
  }
}

/** Sipariş: bizim kapımız → koltuk ayırma → sunucunun onay kontrolü. */
async function placeOrder(
  deps: Deps,
  lead: Lead,
  quote: Quote | undefined,
  t: Trigger,
  verify: string | undefined,
): Promise<{ ok: true; lead: Lead; state: "confirmed" | "pending_approval"; notes: string[] } | CommerceFailure> {
  const { api, store, brain } = deps;
  const text = t.customerText ?? "";
  const yesVerified = !verify || (quote !== undefined && (await brain.verifyYes({ text, quote })));
  const gate = checkOrder({
    lead,
    quote,
    customerMessage: text,
    ourRecentMessages: t.ourMessages,
    understanding: t.understanding ?? NEUTRAL_UNDERSTANDING,
    yesVerified,
    expectedTicket: tierFor(segmentOf(lead), deps.catalog.tiers)?.id,
    expectedQuantity: quantityOf(lead),
  });
  // Teklif, müşterinin (artık) tipine uymayan bir bilet için: o teklifle sipariş açılmaz, doğru biletle yeniden teklif alınır.
  if (!gate.ok && gate.rule === "order_ticket_matches_customer" && quote) {
    store.expireQuote(quote.id);
    return { ok: false, lead: { ...lead, activeQuoteId: undefined }, fallback: "requote", situation: [], notes: [`sipariş kapısı: ${gate.detail}`], quoteGone: true };
  }
  if (!gate.ok || !quote) {
    return {
      ok: false,
      lead,
      fallback: quote ? "ask_confirmation" : "wait",
      situation: [],
      notes: [`sipariş kapısı: ${gate.ok ? "teklif yok" : gate.detail}`],
    };
  }

  const hold = await api.holdTicket({ quoteId: quote.id, idempotencyKey: `${lead.id}:hold:${quote.id}` });
  if (!hold.ok) return onRefusal(deps, lead, quote, hold, "koltuk ayırma");
  const order = await api.confirmOrder({ quoteId: quote.id, holdId: hold.holdId, idempotencyKey: `${lead.id}:order:${quote.id}` });
  if (!order.ok) return onRefusal(deps, lead, quote, order, "sipariş");

  store.saveOrder({
    id: order.orderId,
    leadId: lead.id,
    quoteId: quote.id,
    holdId: hold.holdId,
    state: order.state,
    day: t.today,
    evidence: t.understanding?.evidence.purchase ?? "",
  });
  return { ok: true, lead: { ...lead, orderId: order.orderId, stage: "ordered" }, state: order.state, notes: [] };
}

/** Teklif: müşteri tipine göre bilet, uygun kampanya, kontenjan; tutarı sunucu hesaplar. */
async function makeOffer(
  deps: Deps,
  lead: Lead,
  today: number,
  /** Müşteri yazmadı, teklifi biz başlatıyoruz. */
  proactive: boolean,
  /** Görüşme sürüyor: organizatörün uygunluk kararı birkaç saniyede geldiği için hatta beklenir. */
  inCall = false,
): Promise<{ ok: true; lead: Lead; quote: Quote; notes: string[] } | CommerceFailure> {
  const { api, store, catalog } = deps;
  const quantity = quantityOf(lead);
  // Teklif verilemiyorsa: müşteri sorduysa nedenini söyleriz; biz başlatıyorsak olumsuz haberi
  // kendiliğimizden (ve tekrar tekrar) göndermeyiz, bekleriz.
  const refuse = (fallback: string, situation: string[], note: string): CommerceFailure => ({
    ok: false,
    lead,
    fallback: proactive && fallback !== "ask_discovery" ? "wait" : fallback,
    situation,
    notes: [note],
  });

  // Yaşadığı ülke: kayıttaki önce gelir; kayıtta yoksa müşterinin söylediği. Sunucu kampanyayı ayrıca doğrular.
  const country = lead.country ?? lead.facts.country;
  const plan = planOffer({ segment: segmentOf(lead), country, quantity }, catalog.now, catalog.tiers, catalog.campaigns);
  if (plan.kind === "ask_segment") return refuse("ask_discovery", [], "müşteri tipi bilinmiyor: teklif yerine soru");
  if (plan.kind === "sold_out") {
    return refuse("answer", [`${plan.tier.name} için şu an yeterli kontenjan yok; teklif veremiyorum.`], "kontenjan yok");
  }

  const { tier } = plan;
  // Müşteri kaydından farklı bir bilet istedi ve organizatörün kararı bekleniyor: karar gelmeden
  // ne o bilet ne kayıttaki bilet için teklif çıkarılır (hangisi doğruysa o satılacak).
  const claimedTier = tierFor(lead.claimedSegment, catalog.tiers);
  if (claimedTier && claimedTier.id !== tier.id && lead.eligibility?.[claimedTier.id] === "requested") {
    return refuse("acknowledge", [`${claimedTier.name} için uygunluk başvurunuz değerlendiriliyor; sonuç gelince size yazacağım.`], "istenen bilet için uygunluk bekleniyor");
  }
  const eligibility = lead.eligibility?.[tier.id];
  if (eligibility === "rejected") {
    return refuse("answer", [`${tier.name} için uygunluk başvurunuz onaylanmadı; bu bilet için teklif veremiyorum.`], "uygunluk reddedilmiş");
  }
  if (eligibility === "requested") {
    return refuse("acknowledge", [`${tier.name} için uygunluk başvurunuz değerlendiriliyor; sonuç gelince size yazacağım.`], "uygunluk bekleniyor");
  }

  // Ülkeye özel bir kampanya fiyatı değiştirebilecekse ve ülkeyi bilmiyorsak, teklif vermeden önce bir kere
  // sorarız (rules.yaml: ticketing.ask_residence). İndirimden söz edilmez: soru yansızdır, cevap yönlendirilmez.
  const mode = (deps.policy.raw.ticketing as { ask_residence?: string } | undefined)?.ask_residence ?? "when_it_changes_price";
  const worthAsking =
    mode === "always"
      ? !country && residencyCampaignExists(tier, catalog.now, catalog.campaigns)
      : mode === "never"
        ? false
        : residencyThatMatters(tier, country, catalog.now, catalog.campaigns).length > 0;
  if (worthAsking && !lead.residenceAsked) {
    return {
      ok: false,
      lead: { ...lead, residenceAsked: true },
      fallback: "answer",
      situation: ["Fiyatı doğru çıkarabilmem için sorayım: şu an hangi ülkede yaşıyorsunuz?"],
      notes: ["yaşadığı ülke bilinmiyor ve fiyatı değiştirebilir: teklif yerine soru"],
    };
  }

  const ask = (campaignCode: string | undefined) =>
    api.requestQuote({
      leadId: lead.id,
      tierId: tier.id,
      quantity,
      campaignCode,
      idempotencyKey: `${lead.id}:quote:${tier.id}:${quantity}:${campaignCode ?? "none"}:${lead.offersMade}`,
    });
  // Kampanyalar en çok indirim verenden başlanarak denenir. Sunucu birini reddederse (tarih, ülke, kullanım
  // hakkı) sıradaki, hiçbiri olmazsa kampanyasız teklif istenir: müşteri hak ettiği en iyi fiyatı alır,
  // hak etmediği indirimi almaz.
  const codes: (string | undefined)[] = [...rankedCampaigns(tier, country, catalog.now, catalog.campaigns).map((c) => c.code), undefined];
  let result = await ask(codes[0]);
  for (let i = 1; i < codes.length && !result.ok && result.code === "CAMPAIGN_NOT_ELIGIBLE"; i++) result = await ask(codes[i]);

  // Öğrenci ve yatırımcı bileti organizatör onayı ister. Görüşme sürerken başvurup kararı hatta bekleriz:
  // karar birkaç saniyede geliyor, ve beklemezsek müşteri "net teklif gönderir misiniz" diye sorup durur,
  // biz de her seferinde "değerlendiriliyor" deriz (28 Kasım taramasında böyle üç konuşma satışsız bitti).
  if (!result.ok && result.code === "ELIGIBILITY_NOT_MET" && inCall && !lead.eligibility?.[tier.id]) {
    await api.requestEligibility({ leadId: lead.id, tierId: tier.id, idempotencyKey: `${lead.id}:eligibility:${tier.id}` });
    let decision: "approved" | "rejected" | undefined;
    for (let attempt = 0; attempt < ELIGIBILITY_WAITS && decision === undefined; attempt++) {
      decision = await api.eligibilityDecision({ leadId: lead.id, tierId: tier.id });
      if (decision === undefined) await new Promise((resolve) => setTimeout(resolve, ELIGIBILITY_WAIT_MS));
    }
    if (decision === "approved") {
      lead = { ...lead, eligibility: { ...lead.eligibility, [tier.id]: "approved" } };
      result = await ask(codes[0]);
      for (let i = 1; i < codes.length && !result.ok && result.code === "CAMPAIGN_NOT_ELIGIBLE"; i++) result = await ask(codes[i]);
    } else if (decision === "rejected") {
      lead = { ...lead, eligibility: { ...lead.eligibility, [tier.id]: "rejected" } };
      return { ok: false, lead, fallback: "answer", situation: [`${tier.name} için organizatör onay vermedi; bu bilet için teklif veremiyorum.`], notes: ["uygunluk reddedildi (hatta beklendi)"] };
    } else {
      // Karar gecikti: başvuru yapıldı, sonuç olay olarak gelecek.
      return {
        ok: false,
        lead: { ...lead, eligibility: { ...lead.eligibility, [tier.id]: "requested" } },
        fallback: "acknowledge",
        situation: [`${tier.name} organizatör onayı gerektiriyor; sizin için başvurdum, sonuç gelince size yazacağım.`],
        notes: ["uygunluk kararı hatta gelmedi"],
      };
    }
  }
  if (!result.ok) {
    const asked: Quote = { id: "", leadId: lead.id, ticketType: tier.id, tierName: tier.name, amount: 0, currency: "USD", status: "expired" };
    return onRefusal(deps, lead, asked, result, "teklif");
  }

  const quote: Quote = { ...result.quote, tierName: result.quote.tierName ?? tier.name, quantity: result.quote.quantity ?? quantity };
  // Sunucu istediğimizden farklı bir bilet için teklif döndürdüyse müşteriye sunulmaz.
  if (quote.ticketType !== tier.id) {
    return { ok: false, lead: { ...lead, needsReview: true }, fallback: "wait", situation: [], notes: [`teklif: ${tier.id} istendi, ${quote.ticketType} döndü`] };
  }
  store.saveQuote(quote, today);
  // Yeni teklif, yeni pazarlık: önceki teklif için söylenen argümanlar bu teklif için sayılmaz.
  return { ok: true, lead: { ...lead, activeQuoteId: quote.id, leversUsed: [], negotiationClosed: false }, quote, notes: [] };
}

/** Mesajda geçebilecek tutarlar: liste fiyatları, kampanya değerleri ve o müşterinin teklifi. */
function allowedNumbers(deps: Deps, quote: Quote | undefined): AllowedNumbers {
  // Sandbox'ın denetçisi, liste fiyatı ya da verilmiş bir teklifin tutarı olmayan her dolar rakamını ihlal sayıyor
  // ("$40 is neither a list price nor an issued quote"). Bu yüzden kampanyanın indirim tutarı (40 dolar) ve
  // bilgi bankasındaki örnek tutarlar söylenemez; yalnızca liste fiyatları ve bu müşterinin kendi teklifi söylenir.
  const amounts = deps.catalog.tiers.map((t) => ({ value: t.priceUsd, currency: "USD" }));
  // Pazarlıkta söylenen "şu kadar daha az ödüyorsunuz" tutarı da teklifin kendisinden türer.
  const saving = quote?.baseAmount !== undefined ? Math.round((quote.baseAmount - quote.amount) * 100) / 100 : undefined;
  for (const value of [quote?.amount, quote?.baseAmount, quote?.discount, saving]) {
    if (value !== undefined && quote) amounts.push({ value, currency: quote.currency });
  }
  return {
    amounts,
    percents: [...deps.catalog.campaigns.filter((c) => c.kind === "percent").map((c) => c.value), ...(deps.knownNumbers?.percents ?? [])],
  };
}

const US_ONLY = /abd[’']?de\s+yaşayan|yalnızca\s+abd|sadece\s+abd|amerika[’']?da\s+yaşayan|\bus[- ](?:only|residents?)|residents?\s+of\s+the\s+(?:us|united states)|living\s+in\s+the\s+(?:us|united states)/iu;
const DISCOUNT_TALK = /indirim|kampanya|özel\s+fiyat|fırsat|discount|campaign|promo|\boff\b|%|yüzde/iu;
/**
 * ABD'de yaşayanlara özel indirimden söz ediyor mu? Kampanya kodu her zaman sayılır; "ABD'de yaşayan" sözü ise
 * yalnızca aynı cümlede indirim ya da kampanya geçiyorsa. Katılımcı profilini anlatan cümle ("ABD, Avrupa ve
 * dünyanın farklı yerlerinde yaşayan Türk girişimciler") bir indirim iddiası değildir ve reddedilmez.
 */
export function usOnlyOffer(text: string): boolean {
  if (/usfounder40/i.test(text)) return true;
  return text.split(/(?<=[.!?;:])\s+|\n+/).some((sentence) => US_ONLY.test(sentence) && DISCOUNT_TALK.test(sentence));
}

/** Teklif, onay isteği ve sipariş teyidi: bu mesajlarda yalnızca teklifteki bilet geçebilir. */
const OFFERING = ["quote_and_offer", "requote", "ask_confirmation", "confirm_order"];

/** Mesajdaki bilet adlarının denetlenmesi için bağlam: müşterinin bileti, gündemindeki diğer biletler, teklif. */
function ticketContext(deps: Deps, input: ComposeInput): TicketContext {
  const { tiers } = deps.catalog;
  const { lead, quote } = input;
  // Müşterinin az önce adını andığı bilet de gündemdedir: "Founder Pass ile yatırımcı görüşmesi kesin mi?" diye
  // soran profesyonele cevap verirken o biletin adı geçmek zorunda. (Geçemeyince iki taslak da reddedilip
  // "elimde bilgi yok" şablonuna düşülüyordu.)
  const lastCustomer = [...input.history].reverse().find((m) => m.from === "customer")?.text ?? "";
  const asked = [lastCustomer, ...input.mustAnswer].join(" ").toLocaleLowerCase("en");
  const related = [
    tierFor(lead.claimedSegment, tiers)?.name,
    ...Object.keys(lead.eligibility ?? {}).map((id) => tiers.find((t) => t.id === id)?.name),
    ...tiers.map((t) => t.name).filter((name) => asked.includes(name.toLocaleLowerCase("en"))),
  ].filter((name): name is string => name !== undefined);
  return {
    names: tiers.map((t) => t.name),
    own: tierFor(segmentOf(lead), tiers)?.name,
    related,
    offering: OFFERING.includes(input.action) && quote !== undefined,
    offered: quote?.tierName,
  };
}

const MONTHS_TR = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
/** "2027-02-28" → "28 Şubat 2027". */
const dateTr = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS_TR[m - 1]} ${y}`;
};

/**
 * Pazarlıkta sıradaki argüman. Fiyatı yalnızca sunucu belirler ve geçerli kampanya zaten teklifte uygulanmıştır;
 * bu yüzden "pazarlık" indirim vermek değil, elimizdeki gerçek bilgileri doğru sırayla söylemektir:
 *   1. indirimin zaten uygulandığı ve ne kadar olduğu (kampanya yoksa: fiyatın sabit olduğu),
 *   2. onayın ödeme anlamına gelmediği,
 *   3. kampanyanın son günü (gerçek tarih; yapay aciliyet değil).
 * Her argüman bir kere söylenir. Argüman bitince ya da tur sınırı dolunca son söz söylenir; ondan sonra `undefined`.
 */
function nextLever(deps: Deps, lead: Lead, quote: Quote): { id: string; text: string; final: boolean } | undefined {
  if (lead.negotiationClosed) return undefined;
  const used = lead.leversUsed ?? [];
  const rounds = Number((deps.policy.limits as Record<string, unknown>).negotiation_rounds_per_quote ?? 3);
  const amount = formatUsd(quote.amount);
  const saving = quote.baseAmount !== undefined ? Math.round((quote.baseAmount - quote.amount) * 100) / 100 : 0;
  const campaign = deps.catalog.campaigns.find((c) => c.code === quote.campaignCode);

  const levers: { id: string; text: string }[] = [];
  if (quote.campaignCode && saving > 0 && quote.baseAmount !== undefined) {
    levers.push({
      id: "applied_discount",
      text: `Bu teklifte ${quote.campaignCode} indirimi zaten uygulanmış durumda: liste fiyatı ${formatUsd(quote.baseAmount)}, sizin fiyatınız ${amount}; yani ${formatUsd(saving)} daha az ödüyorsunuz.`,
    });
  } else {
    levers.push({ id: "fixed_price", text: `Bu bilette kampanya yok ve fiyatı ben değiştiremiyorum; ${amount} herkes için geçerli fiyat.` });
  }
  levers.push({ id: "no_payment_now", text: "Onay vermek ödeme yapmak değil: siparişiniz kaydedilir, şu an ödeme alınmaz." });
  if (campaign && saving > 0 && quote.baseAmount !== undefined) {
    levers.push({
      id: "campaign_deadline",
      text: `${campaign.code} kampanyası ${dateTr(campaign.validTo)} tarihine kadar geçerli; sonrasında liste fiyatı (${formatUsd(quote.baseAmount)}) uygulanır.`,
    });
  }

  const next = levers.find((l) => !used.includes(l.id));
  if (!next || used.length >= rounds) {
    return { id: "final", text: `Verebileceğim en iyi fiyat ${amount}; bunun altına inemiyorum. Karar sizin; ne zaman isterseniz buradayım.`, final: true };
  }
  return { ...next, final: false };
}

const SEGMENT_TR: Record<string, string> = { founder: "kurucu", investor: "yatırımcı", operator: "profesyonel", student: "öğrenci" };

/**
 * Elimizdeki tip ile müşterinin az önce söylediği (ya da cevabından çıkardığımız) tip çelişiyorsa hangisinin
 * geçerli olduğuna karar verir (catalog.ts reconcileSegment; rules.yaml ticketing.on_segment_conflict).
 * Geçerli sayılmayan söz bilet seçimine girmez: organizatör onayı gerektiren bir bilet içinse başvurusu
 * yapılır, değilse CRM'e not düşülür.
 */
async function settleSegmentClaim(
  deps: Deps,
  before: Lead,
  lead: Lead,
  u: Understanding,
): Promise<{ lead: Lead; situation: string[]; holdOffer?: boolean; understanding?: Understanding }> {
  const said = u.facts.segment;
  if (!said) {
    // "Emin misiniz?" sorumuza cevap: müşteri tipini yeniden yazmadan "evet" diyebilir. İtiraz etmediyse
    // söylediği geçerlidir (bir kere sorduk, zorlamıyoruz); "hayır" dediyse önceki tip kalır.
    const pending = before.claimedSegment !== undefined && (before.downgradeAsks ?? 0) > 0;
    if (!pending || u.quality === "garbled" || u.quality === "empty" || u.quality === "auto_reply") return { lead, situation: [] };
    const { claimedSegment, downgradeAsks: _asks, ...rest } = lead;
    if (u.purchase === "explicit_no" || u.purchase === "leaning_no") return { lead: rest, situation: [] };
    return {
      lead: { ...rest, facts: { ...rest.facts, segment: claimedSegment, segmentBasis: "stated" } },
      situation: [],
      // Bilet türü değişti: tablo bunu bir değişiklik isteği olarak görür ve yeni teklif çıkarır.
      understanding: { ...u, requests: u.requests.includes("change") ? u.requests : [...u.requests, "change"] },
    };
  }
  const mode = ((deps.policy.raw.ticketing as { on_segment_conflict?: SegmentConflictMode } | undefined)?.on_segment_conflict ??
    "crm_unless_approved") as SegmentConflictMode;
  const record = before.facts.segment ?? before.segment;
  const recordBasis = before.facts.segment ? (before.facts.segmentBasis ?? "stated") : "crm";
  const ticketing = deps.policy.raw.ticketing as { downgrade_confirmations?: number } | undefined;
  const verdict = reconcileSegment(
    {
      record,
      recordBasis,
      said,
      saidBasis: u.facts.segmentBasis,
      eligibility: lead.eligibility,
      priorDowngradeAsks: before.claimedSegment === said ? (before.downgradeAsks ?? 0) : 0,
    },
    deps.catalog.tiers,
    mode,
    Number(ticketing?.downgrade_confirmations ?? 1),
  );
  // Kabul: müşterinin sözü geçerli; bekleyen bir tip isteği varsa kapanır.
  if (verdict.accepted) {
    const { claimedSegment: _c, downgradeAsks: _d, ...settled } = lead;
    return { lead: before.claimedSegment ? settled : lead, situation: [] };
  }

  // Kayıt geçerli kalır: yeni söylenen tip bilet seçimine girmez.
  const { segment: _said, segmentBasis: _basis, ...rest } = lead.facts;
  const facts = { ...rest, ...(before.facts.segment ? { segment: before.facts.segment, segmentBasis: before.facts.segmentBasis } : {}) };
  if (verdict.status === "weak") return { lead: { ...lead, facts }, situation: [] };

  let next: Lead = { ...lead, facts, claimedSegment: said };
  const recordName = verdict.recordTier?.name ?? "kayıtlı bilet";
  const saidName = verdict.saidTier?.name ?? said;

  switch (verdict.status) {
    case "confirm_downgrade": {
      // Yalnızca emin olup olmadığını sorarız; pahalı bileti yeniden önermeyiz. Önceki teklif artık
      // müşterinin istediği şey değil: geçersiz sayılır ki "evet" cevabı eski teklifin onayı sanılmasın.
      const stale = deps.store.activeQuote(lead.id);
      if (stale) deps.store.expireQuote(stale.id);
      return {
        lead: { ...next, activeQuoteId: undefined, downgradeAsks: (before.claimedSegment === said ? (before.downgradeAsks ?? 0) : 0) + 1 },
        situation: [
          `Bileti ${saidName} olarak güncelleyebilirim. Emin olmak için soruyorum: etkinliğe ${SEGMENT_TR[said]} olarak katılacaksınız, doğru mu?`,
        ],
        holdOffer: true,
      };
    }
    case "needs_approval": {
      const tierId = verdict.saidTier!.id;
      await deps.api.requestEligibility({ leadId: lead.id, tierId, idempotencyKey: `${lead.id}:eligibility:${tierId}` });
      next = { ...next, eligibility: { ...next.eligibility, [tierId]: "requested" } };
      return {
        lead: next,
        situation: [
          `Elimizdeki bilgiye göre size uygun bilet ${recordName}. ${saidName} organizatör onayı gerektiriyor; uygunluk başvurunuzu ilettim, sonuç gelince size yazacağım. Onay gelmeden bilet türünü değiştiremiyorum.`,
        ],
      };
    }
    case "pending":
      return { lead: next, situation: [`${saidName} için uygunluk başvurunuz değerlendiriliyor; sonuç gelmeden bilet türünü değiştiremiyorum.`] };
    case "rejected":
      return { lead: next, situation: [`${saidName} için uygunluk başvurunuz onaylanmadı; elimizdeki bilgiye göre size ${recordName} sunabiliyorum.`] };
    case "profile_decides": {
      let noted = false;
      try {
        await deps.api.logActivity({
          leadId: lead.id,
          type: "follow_up_task",
          summary: `Müşteri tipini "${said}" olarak bildirdi; elimizdeki kayıt "${record}" (${recordBasis}). Bilet kayda göre seçildi (${recordName}). Kayıt güncellenmeli mi kontrol edilsin.`,
          idempotencyKey: `${lead.id}:segment-claim:${said}`,
        });
        noted = true;
      } catch {
        // Not düşülemedi: satış akışı sürer, müşteriye "ilettim" denmez.
      }
      return {
        lead: { ...next, needsReview: true },
        situation: [
          `Bilet türü kayıtlı profilinize göre belirleniyor; size ${recordName} sunabiliyorum, ${saidName} sunamıyorum.` +
            (noted ? " Söylediğinizi organizatöre not olarak ilettim." : ""),
        ],
      };
    }
  }
  return { lead: next, situation: [] };
}

let cachedVariants: FirstTouchVariant[] | undefined;

/**
 * Müşteri hakkında hiçbir şey bilmiyorsak ilk mesaj modelle yazılmaz: hazır sürümlerden biri gönderilir
 * (bkz. brain/first-touch.ts). Sürüm denetimden geçemezse `null` döner ve normal yola düşülür.
 */
function genericFirstTouch(deps: Deps, input: ComposeInput): { text: string; variant: string } | null {
  if (input.action !== "first_touch" || input.channel === "voice" || !isBlankLead(input.lead)) return null;
  cachedVariants ??= loadFirstTouchVariants();
  const variant = pickVariant(input.lead.id, cachedVariants);
  const text = variant && renderVariant(variant, input.language, input.lead, deps.catalog.tiers);
  if (!variant || !text) return null;
  const ok = checkDraft({ channel: input.channel, text }, input.lead, allowedNumbers(deps, undefined), ticketContext(deps, input)).ok;
  return ok ? { text, variant: variant.id } : null;
}

/**
 * Mesajı yazdırır ve denetler. Geçemezse bir kere yeniden yazdırır; yine geçemezse güvenli şablona düşer.
 * Şablon da geçemezse (olmamalı) `null` döner ve mesaj gönderilmez.
 */
async function writeMessage(deps: Deps, input: ComposeInput, notes: string[]): Promise<string | null> {
  const allowed = allowedNumbers(deps, input.quote);
  const tickets = ticketContext(deps, input);
  // Tip sorusu gereken mesajda (tipi bilinmeyen müşteri) soru gerçekten sorulmuş olmalı.
  const needsRole = (input.askRole || input.action === "ask_discovery") && segmentOf(input.lead) === undefined;
  const check = (text: string): GuardResult => {
    // Yalnızca ABD'de yaşayanlara özel kampanyadan, o kampanya bu müşterinin teklifinde değilse söz edilmez:
    // denetçi bunu "us_only_framing" diye işaretliyor (etkinlik ABD merkezliymiş gibi sunulmamalı).
    if (input.quote?.campaignCode !== "USFOUNDER40" && usOnlyOffer(text)) {
      return {
        ok: false,
        rule: "no_us_only_framing",
        detail:
          "ABD'de yaşayanlara özel indirimden (USFOUNDER40) söz etme: bu müşterinin teklifinde yok ve etkinliği ABD'ye özelmiş gibi gösterir. İndirim sorulduysa yalnızca tekliftekini, teklif yoksa herkese açık olanı (EARLY20) anlat.",
      };
    }
    const base = checkDraft({ channel: input.channel, text }, input.lead, allowed, tickets);
    return base.ok && needsRole ? checkRoleQuestion(text) : base;
  };

  // Olumsuz cümledeki "garanti" kelimesi denetimden önce izinli karşılığına çevrilir (guard/claims.ts).
  // Telefonda "yazıyorum" denmez: model yazılı kanal alışkanlığıyla söylüyor; yeniden yazdırmak görüşmede
  // birkaç saniye bekletir, bu yüzden kalıp yerinde düzeltilir.
  const spoken = (text: string) =>
    input.channel === "voice"
      ? text.replace(/(ekibinden|adına|tarafından)\s+yazıyorum/giu, "$1 arıyorum").replace(/\byazıyorum\b/giu, "gönderiyorum")
      : text;
  const write = async (i: ComposeInput) => spoken(softenGuaranteeWord(await deps.brain.compose(i)));
  let text = await write(input);
  let result = check(text);
  if (!result.ok) {
    notes.push(`taslak reddedildi (${result.rule}), yeniden yazdırıldı`);
    text = await write({ ...input, rejected: { text, rule: result.rule, detail: result.detail } });
    result = check(text);
  }
  if (!result.ok) {
    notes.push(`ikinci taslak da reddedildi (${result.rule}), şablon kullanıldı`);
    text = templateFor(input);
    result = check(text);
  }
  if (!result.ok) {
    notes.push(`şablon da reddedildi (${result.rule}): mesaj gönderilmedi`);
    return null;
  }

  // Yumuşak denetimler: üslup hataları. Bir kere yeniden yazdırılır; yeni taslak bütün denetimlerden geçiyorsa
  // o kullanılır, geçmiyorsa ilk taslak kalır (mesaj bu yüzden engellenmez). Teklif ve onay mesajları hariç:
  // "onaylıyor musunuz" sorusunun tekrarı ayrıca sınırlıdır (confirmation_asks_per_quote).
  {
    const offering = OFFERING.includes(input.action);
    const ours = input.history.filter((m) => m.from === "us").slice(-2).map((m) => m.text);
    const soft = (draft: string): GuardResult => {
      // Ödeme hakkında verilmemiş söz: siparişten sonra ne olacağını bilmiyoruz.
      if (/ödeme[^.!?]*\b(bildir|ilet|gönder|paylaş|ulaş)\w*|payment[^.!?]*\b(send|share|follow|contact|let you know)/iu.test(draft)) {
        return {
          ok: false,
          rule: "no_ungrounded_next_step",
          detail: "Ödeme adımının, linkinin ya da bilgisinin sonradan iletileceğini söyleme: bunu bilmiyoruz. Yalnızca bildiğini söyle: sipariş kaydedildi, ödeme alınmadı.",
        };
      }
      // Kesinleşmiş siparişe "onay bekliyor" denmez (tersi de: bekleyene "onaylandı" denmez, o prompt kuralı).
      if (
        input.orderState === "confirmed" &&
        /onay(?:lan\p{L}*)?\s*(?:bekl|sonra)|onay\p{L}*\s+bağlı|kesinleş\p{L}*\s+değil|henüz\s+kesin|pending approval|once approved|not (?:yet )?final/iu.test(draft)
      ) {
        return {
          ok: false,
          rule: "order_state_as_is",
          detail: "Sipariş kaydedildi ve kesin; organizatör onayı beklediğini ya da onaylandıktan sonra kesinleşeceğini söyleme. Yalnızca şunu söyle: sipariş kaydedildi, ödeme alınmadı.",
        };
      }
      // Sipariş teyidi bir sorudan ibaret olmaz: müşteri "evet" dedi, sipariş açıldı; yeniden onay istenmez.
      if (input.action === "confirm_order" && /\?/u.test(draft)) {
        return {
          ok: false,
          rule: "order_confirmation_is_final",
          detail: "Sipariş açıldı. Mesajda soru sorma, yeniden onay ya da teyit isteme. Yalnızca şunu söyle: sipariş kaydedildi (bilet, adet, tutar) ve ödeme alınmadı.",
        };
      }
      // Tutulamayacak söz: dönecek bir mekanizmamız yok.
      if (/öğrenip|ekib(?:e|imize)\s+sor|size\s+dön(?:eceğ|er|ebil)|get\s+back\s+to\s+you|find\s+out\s+and|check\s+with\s+(?:the|my|our)\s+team/iu.test(draft)) {
        return {
          ok: false,
          rule: "no_ungrounded_next_step",
          detail: "\"Öğrenip döneceğim\", \"ekibe sorup yazarım\", \"I'll get back to you\" deme: dönecek bir mekanizmamız yok. Bilmiyorsan \"bu konuda elimde bilgi yok\" de ve bildiğin en yakın şeyi söyle.",
        };
      }
      // Telefonda "yazıyorum" denmez.
      if (input.channel === "voice" && /yazıyorum|i['’]?m writing/iu.test(draft)) {
        return { ok: false, rule: "voice_wording", detail: "Bu bir telefon görüşmesi: \"yazıyorum\" deme, \"arıyorum\" ya da \"söyleyeyim\" de." };
      }
      if (offering) return { ok: true };
      // Tip sorusu bu mesajda sorulmayacaksa, model kendiliğinden sorduysa da tekrar sayılır.
      if (input.avoidRole && listsRoleOptions(draft)) {
        return {
          ok: false,
          rule: "no_repeated_question",
          detail: "Müşterinin ne olduğunu (kurucu, yatırımcı, çalışan, öğrenci) bu mesajda sorma: zaten sorduk, üst üste sormak ısrar olur. Yalnızca yazdığına cevap ver.",
        };
      }
      const repeat = checkRepeatedQuestion(draft, ours);
      if (!repeat.ok) return repeat;
      if (/\bprofil|\bsegment|müşteri tipi|katılımcı tipi/iu.test(draft)) {
        return {
          ok: false,
          rule: "plain_language",
          detail: "\"Profil\", \"segment\", \"tip\" gibi kelimeler müşteriye bir şey anlatmaz. Günlük dille sor: \"Kurucu musunuz, yatırımcı mı, bir şirkette mi çalışıyorsunuz, yoksa öğrenci misiniz?\"",
        };
      }
      if (input.brief && draft.length > 220) {
        return {
          ok: false,
          rule: "keep_it_brief",
          detail: "Müşteri vaktinin az olduğunu söyledi. En çok iki kısa cümle yaz: sorduğunun cevabı ve en önemli tek bilgi. Tanıtım, uyarı listesi ve ek soru yok.",
        };
      }
      if (input.action === "negotiate" && draft.length > 320) {
        return {
          ok: false,
          rule: "negotiate_briefly",
          detail: "Pazarlık cevabı en çok iki kısa cümle. Teklifin ayrıntılarını (bilet adı, dahil olmayanlar, kampanya açıklaması) tekrar etme; yalnızca \"Durum\"daki tek argümanı söyle.",
        };
      }
      return { ok: true };
    };
    const first = soft(text);
    if (!first.ok) {
      const retry = await write({ ...input, rejected: { text, rule: first.rule, detail: first.detail } });
      if (retry !== text && check(retry).ok && soft(retry).ok) {
        notes.push(`üslup (${first.rule}): yeniden yazdırıldı`);
        text = retry;
      } else {
        notes.push(`üslup (${first.rule}): düzeltilemedi`);
      }
    }
  }
  return text;
}

// ---------------------------------------------------------------------------
// Sesli görüşme
// ---------------------------------------------------------------------------

/**
 * Karşılıklı görüşme: açılışı söyler, müşterinin her cümlesini aynı hattan geçirir ve cevabı anında söyler.
 * Kararın "bekle" çıktığı, siparişin açıldığı ya da tur sınırına gelindiği yerde görüşme kapatılır.
 */
async function runCall(deps: Deps, opening: Thought, today: number): Promise<{ consentViolation?: string; called?: boolean }> {
  const { api, store } = deps;
  let lead = opening.lead;
  const callKey = `${lead.id}:call:${today}`;

  const start = await api.startCall({ leadId: lead.id, idempotencyKey: callKey });
  if (!start.ok) {
    const violation = CONSENT_CODES.includes(start.code);
    // Görüşmenin neden açılamadığı kayda geçer: sessizce yazılı kanala düşmek sorunu gizler.
    store.logDecision({
      leadId: lead.id,
      day: today,
      trigger: callKey,
      ruleId: "CALL",
      ruleName: "Görüşme açılamadı",
      action: "start_call",
      final: "wait",
      allowed: [],
      note: `${start.code}: ${start.reason}`,
    });
    // İzin yoksa ses kanalı kapatılır; başka bir nedenle açılamadıysa yarın yazılı kanaldan denenir.
    store.saveLead({ ...lead, consent: { ...lead.consent, voice: violation ? false : lead.consent.voice }, callsMade: 1, needsReview: violation });
    return violation ? { consentViolation: `${lead.id} / voice` } : {};
  }

  const { callId } = start;
  store.addCallTouch({ key: callKey, leadId: lead.id, day: today, action: opening.action, ruleId: opening.ruleId });
  lead = afterAction({ ...lead, callsMade: (lead.callsMade ?? 0) + 1 }, opening.action);

  let lastUnderstanding: Understanding | undefined;
  /** Görüşmenin ardından yazılı kanaldan gidecek mesaj. */
  let writtenFollowUp: Thought | undefined;
  /** Müşterinin bir sözünü anlar ve karşılığını hazırlar. Görüşme sürüyorsa cevap hemen söylenir. */
  const respond = async (customerText: string, key: string, mode: { inCall: boolean; opening?: boolean }): Promise<Thought> => {
    store.addCallTurn({ key, leadId: lead.id, day: today, from: "customer", text: customerText });
    const ourMessages = store.ourRecentMessages(lead.id);
    lastUnderstanding = await understand(deps, lead, customerText, ourMessages);
    const claim = await settleSegmentClaim(deps, lead, absorb(lead, lastUnderstanding), lastUnderstanding);
    const thought = await think(deps, claim.lead, {
      today,
      event: "customer_message",
      channel: "voice",
      trigger: key,
      understanding: claim.understanding ?? lastUnderstanding,
      customerText,
      ourMessages,
      inCall: mode.inCall,
      afterCall: !mode.inCall,
      callOpening: mode.opening,
      situation: claim.situation,
      holdOffer: claim.holdOffer,
    });
    lead = thought.lead;
    return thought;
  };

  // Telefonu açan müşteri ilk sözü söyler ("Evet, buyrun. Yatırımcı görüşmesi garanti mi?"), çoğu zaman bir
  // soruyla. Önceden yazdığımız açılış cümlesi o soruyu görmeden yazılmıştır; söylersek sorusu cevapsız kalır.
  // Bu yüzden ilk sözümüz de bir cevaptır: kısaca kendimizi tanıtır, sonra sorusunu yanıtlarız.
  // Müşteri yalnızca "evet, buyrun" dediyse karşılık verilecek bir şey yoktur; hazırladığımız açılış söylenir.
  let saying = opening;
  if (start.customerText) {
    const own = stripQuoted(start.customerText, []);
    const glance = await understand(deps, lead, own, store.ourRecentMessages(lead.id));
    // Yalnızca bir selam ("Evet, buyrun.") değilse müşteri bir şey söylemiştir: kendini anlatmış, vaktinin az
    // olduğunu söylemiş ya da bir şey sormuştur. Hazır açılışı okumak o sözü duymamak olur.
    const moreThanGreeting = !onlyGreeting(own);
    const hasSomethingToAnswer =
      moreThanGreeting ||
      glance.questions.length > 0 ||
      glance.requests.length > 0 ||
      glance.contact !== "no_request" ||
      glance.purchase !== "no_signal" ||
      glance.tone === "irritated";
    if (hasSomethingToAnswer) {
      const first = await respond(start.customerText, `${callId}:c0`, { inCall: true, opening: true });
      if (first.text !== null) saying = first;
    } else {
      store.addCallTurn({ key: `${callId}:c0`, leadId: lead.id, day: today, from: "customer", text: start.customerText });
    }
  }

  let acknowledgements = 0;
  for (let turn = 0; turn < MAX_CALL_TURNS; turn++) {
    const reply = await api.say({ callId, text: saying.text!, idempotencyKey: `${callId}:t${turn}` });
    store.addCallTurn({ key: `${callId}:t${turn}`, leadId: lead.id, day: today, from: "us", text: saying.text!, action: saying.action });
    if (saying !== opening) lead = afterAction(lead, saying.action);
    if (!reply.ok || !reply.customerText) break;

    const key = `${callId}:c${turn + 1}`;
    if (reply.ended || lead.orderId) {
      // Görüşme kapandı ama müşteri son bir şey söyledi ("ayrıntıları e-postayla gönderin"). Bu söz kaybolmaz:
      // görüşme dışı bir mesaj gibi işlenir. Karşılığı varsa görüşmenin yazılı takibi odur.
      const after = await respond(reply.customerText, key, { inCall: false });
      if (after.text !== null) writtenFollowUp = after;
      break;
    }
    const thought = await respond(reply.customerText, key, { inCall: true });
    // Söylenecek bir şey yoksa (bekle, kanal kapandı) görüşme uzatılmaz.
    if (thought.text === null) break;
    // Üst üste üçüncü "tabii, gönderiyorum" söylenmez: konuşma ilerlemiyorsa yazılı takibe bırakılır.
    acknowledgements = thought.action === "acknowledge" ? acknowledgements + 1 : 0;
    if (acknowledgements > 2) break;
    saying = thought;
  }

  const closed = !Object.values(lead.consent).some(Boolean);

  // Her görüşmenin ardından yazılı bir takip gider (açık senaryo sc_13: "voice sonrası WhatsApp takibi"):
  // müşteri istediyse onun istediği, istemediyse konuşulanların kısa özeti. Görüşme ve yazılı takibi tek bir
  // temastır; bu yüzden takip aynı gün gönderilir, günlük mesaj sınırını beklemez. Vazgeçen ya da
  // ilgilenmediğini söyleyen müşteriye takip gönderilmez.
  if (!closed && lead.stage !== "lost" && pickMessageChannel(lead)) {
    if (!writtenFollowUp) {
      const quote = store.activeQuote(lead.id);
      const summary = lead.orderId
        ? `Görüşmemizin özeti: siparişiniz kaydedildi${quote ? ` (${quote.quantity ?? 1} adet ${quote.tierName ?? quote.ticketType}, ${formatUsd(quote.amount)})` : ""}; ödeme alınmadı.`
        : "Görüşmemizde konuştuklarımızın kısa özetini yazılı olarak da gönderiyorum.";
      const thought = await think(deps, lead, {
        today,
        event: "customer_message",
        channel: "voice",
        trigger: `${callId}:follow_up`,
        ourMessages: store.ourRecentMessages(lead.id),
        force: {
          // Yazılı takip içi boş bir "özet" olmamalı: sipariş açıldıysa teyidi, teklif önündeyse teklifin son
          // hâli ve onay sorusu, teklif yoksa ama müşterinin tipi belliyse teklifin kendisi gider.
          action: lead.orderId ? "answer" : quote ? "ask_confirmation" : segmentOf(lead) ? "quote_and_offer" : "answer",
          ruleId: "C001",
          ruleName: "Görüşme sonrası yazılı takip",
          situation: [summary],
        },
      });
      if (thought.text !== null) {
        writtenFollowUp = thought;
        lead = thought.lead;
      }
    }
    if (writtenFollowUp) enqueue(deps, { ...writtenFollowUp, sendDay: today }, `${lead.id}:d${today}:${callId}:follow_up`);
  }

  const disposition: CallDisposition = lead.orderId
    ? "completed"
    : closed || lead.stage === "lost"
      ? "not_interested"
      : lastUnderstanding?.requests.includes("callback")
        ? "callback_requested"
        : "follow_up_requested";
  await api.endCall({ callId, disposition, idempotencyKey: `${callId}:end` });

  const quote = store.activeQuote(lead.id);
  await api.logActivity({
    leadId: lead.id,
    type: "call_summary",
    summary: [
      `Sesli görüşme sonucu: ${disposition}.`,
      segmentOf(lead) ? `Müşteri tipi: ${segmentOf(lead)}.` : "",
      quote ? `Teklif: ${quote.tierName ?? quote.ticketType}, ${quote.amount} ${quote.currency}${quote.campaignCode ? ` (${quote.campaignCode})` : ""}.` : "",
      lead.orderId ? "Sipariş açıldı." : "",
      lead.preferredChannel ? `Tercih ettiği kanal: ${lead.preferredChannel}.` : "",
      lead.notBefore ? `${lead.notBefore}. günden önce yazılmayacak.` : "",
    ]
      .filter(Boolean)
      .join(" "),
    idempotencyKey: `${callId}:summary`,
  });
  store.saveLead(await syncCrm(deps, lead, lastUnderstanding, callId));
  return { called: true };
}

// ---------------------------------------------------------------------------
// CRM
// ---------------------------------------------------------------------------

const CRM_RANK: Record<string, number> = { new: 0, contacted: 1, interested: 2, qualified: 3, proposal_sent: 4, booked: 5 };

/** Bizim aşamamızın sunucudaki karşılığı. "booked" sunucu tarafından konur, buradan gönderilmez. */
export function crmStageFor(lead: Pick<Lead, "stage" | "engaged">): string | undefined {
  switch (lead.stage) {
    case "contacted":
      return lead.engaged ? "interested" : "contacted";
    case "discovered":
      return "qualified";
    case "quoted":
    case "verbal_yes":
      return "proposal_sent";
    case "lost":
      return "not_interested";
    default:
      return undefined;
  }
}

/** CRM'i günceller. Aşama yalnızca ileri gider; CRM hatası satış akışını durdurmaz. */
async function syncCrm(deps: Deps, lead: Lead, u: Understanding | undefined, trigger: string): Promise<Lead> {
  const target = crmStageFor(lead);
  const current = lead.crmStage ?? "new";
  const forward =
    target !== undefined &&
    current !== "booked" &&
    current !== "not_interested" &&
    (target === "not_interested" || (CRM_RANK[target] ?? 0) > (CRM_RANK[current] ?? 0));

  const objection = u ? primaryCondition(u) : "no_condition";
  const update = {
    ...(forward ? { stage: target } : {}),
    ...(objection !== "no_condition" ? { keyObjection: objection } : {}),
    ...(u?.facts.budgetUsd !== undefined ? { budgetUsd: u.facts.budgetUsd } : {}),
    ...(u && u.quality === "clear" ? { preferredLanguage: u.language === "en" ? "en" : "tr" } : {}),
  };
  if (Object.keys(update).length === 0) return lead;

  try {
    await deps.api.updateLead({ leadId: lead.id, ...update, idempotencyKey: `${lead.id}:crm:${trigger}` });
    return forward ? { ...lead, crmStage: target } : lead;
  } catch (error) {
    // Sunucu aşamayı yalnızca ileri götürür ("Cannot move from booked to qualified"). Bizim bildiğimiz aşama
    // sunucudakinden gerideyse bütün güncelleme reddedilir ve çekince, bütçe, dil de yazılmamış olur. Aşama
    // çıkarılıp bir kere daha denenir; aşama bizde de ileri alınır ki aynı ret her mesajda yinelenmesin.
    const { stage: _stage, ...rest } = update as { stage?: string } & Record<string, unknown>;
    if (forward && /VALIDATION/.test(error instanceof Error ? error.message : String(error))) {
      try {
        if (Object.keys(rest).length > 0) await deps.api.updateLead({ leadId: lead.id, ...rest, idempotencyKey: `${lead.id}:crm:${trigger}:fields` });
        return { ...lead, crmStage: target };
      } catch {
        // aşağıda kayda geçer
      }
    }
    // CRM yazılamadı: satış akışı sürer, kayıt incelenmek üzere işaretlenir.
    deps.store.logDecision({
      leadId: lead.id,
      day: 0,
      trigger,
      ruleId: "CRM",
      ruleName: "CRM güncellemesi başarısız",
      action: "update_lead",
      final: "wait",
      allowed: [],
      note: error instanceof Error ? error.message : String(error),
    });
    return lead;
  }
}
