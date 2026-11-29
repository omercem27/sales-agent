// Saatlik döngü: bir "günü" baştan sona çalıştırır.
//
//   kataloğu ve olayları çek → dünden kalanları gönder → müşteri mesajlarını işle → gönder
//   → yeni gün kararları (uygunsa sesli görüşme) → gönder
//
// Aynı gün için iki kere çalıştırılabilir: olaylar event_id ile, mesajlar anahtarla tekildir,
// karar verilmiş müşteri atlanır. Çökme sonrası yeniden başlatmak güvenlidir.

import { existsSync } from "node:fs";
import { tierFor } from "../brain/catalog.ts";
import { afterAction, segmentOf } from "../brain/state.ts";
import { checkConsent } from "../guard/index.ts";
import { CONSENT_CODES, type MessageChannel } from "./api.ts";
import { isFatalLlmError } from "./llm.ts";
import type { Deps } from "./pipeline.ts";
import { handleCustomerMessage, handleDayTick, handleSystemEvent } from "./pipeline.ts";

export type DaySummary = {
  day: number;
  events: number;
  /** Yapılan sesli görüşme sayısı (bir görüşme, kaç tur sürerse sürsün tek temastır). */
  calls: number;
  sent: number;
  failed: number;
  cancelled: number;
  /** Tek bir müşteride çıkan ve diğerlerini etkilemeyen hatalar; o müşteri bir sonraki çalıştırmada yeniden denenir. */
  errors: string[];
  /** Gönderim durdurulduysa nedeni. */
  halted?: string;
  /** Çalışma sürerken listeye eklenen ve bu turda hafızaya alınan müşteri sayısı. */
  added?: number;
  /** Bileti tükendiği için ilk araması sona bırakılan müşteri sayısı. */
  held?: number;
  /** Siparişi yazılmış ama kaydı güncellenmemiş olduğu için onarılan müşteri sayısı (yarıda kesilen tur). */
  repaired?: number;
};

export type LoopOptions = {
  /** Yalnızca bu müşteriler işlenir (senaryo denemesi için); verilmezse hepsi. */
  onlyLeads?: string[];
  /** Bu dosya varsa hiçbir temas kurulmaz (elle durdurma düğmesi). */
  stopFile?: string;
};

/**
 * İşleri sınırlı sayıda paralel yürütür. 1000 müşteriyi sırayla işlemek, her biri birkaç saniyelik
 * model çağrısı beklediği için saatler sürer; paralel işlemek bunu dakikalara indirir.
 * `stop` doğru dönerse yeni işe başlanmaz, başlamış olanlar tamamlanır.
 */
async function pool<T>(items: T[], limit: number, stop: () => boolean, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !stop()) await work(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
}

/** Hattın ihtiyaç duyduğu, günden güne değişebilen veri: bilet, kampanya, çalışma saati. */
export async function refreshCatalog(deps: Pick<Deps, "api" | "catalog">): Promise<void> {
  const [tiers, campaigns, now] = await Promise.all([deps.api.tiers(), deps.api.campaigns(), deps.api.now()]);
  deps.catalog = { tiers, campaigns, now };
}

export async function runDay(deps: Deps, options: LoopOptions = {}): Promise<DaySummary> {
  const { api, store } = deps;
  const today = await api.currentDay();
  const summary: DaySummary = { day: today, events: 0, calls: 0, sent: 0, failed: 0, cancelled: 0, errors: [] };
  const stopped = () => Boolean(options.stopFile && existsSync(options.stopFile));

  // Bir müşterideki hata (model zaman aşımı, beklenmedik veri) diğerlerini durdurmamalı.
  // Kimlik ve bakiye hataları ise herkes için aynıdır; onlarda döngü durur.
  const isolated = async (leadId: string, work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      if (isFatalLlmError(error)) throw error;
      summary.errors.push(`${leadId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  // Fiyat, kampanya ve kontenjan her gün sunucudan yenilenir: doğruluk kaynağı odur.
  await refreshCatalog(deps);

  // Müşteri listesi her turda okunur: çalışma sürerken listeye eklenen müşteriler de alınır (sunucu 25 müşteriyle
  // başlayıp sonradan 1000'e çıkabildi). Hafızada olan müşteriye dokunulmaz, yalnızca yeni gelenler eklenir.
  const seededBefore = store.getMeta("seeded") === "1";
  let seeds: Awaited<ReturnType<typeof api.listLeads>> = [];
  try {
    seeds = await api.listLeads();
  } catch (error) {
    // Liste bu tur okunamadıysa eldeki müşterilerle devam edilir; ilk açılışta ise liste şarttır.
    if (!seededBefore) throw error;
    summary.errors.push(`müşteri listesi okunamadı: ${error instanceof Error ? error.message : String(error)}`);
  }
  const known = new Set(store.leadIds());
  const fresh = seeds.filter((seed) => !known.has(seed.id));
  if (fresh.length > 0) {
    // CRM'de "booked" görünen müşterinin sunucuda siparişi olmayabilir (açık senaryo sc_07'nin müşterisi böyle):
    // siparişi yoksa satış bitmemiştir, müşteri sıcak bir aday olarak ele alınır.
    const ordered = new Set(await api.orderedLeadIds());
    for (const seed of fresh) store.addSeed(seed, ordered.has(seed.id));
    if (seededBefore) summary.added = fresh.length;
  }
  store.setMeta("seeded", "1");

  // Yarıda kesilmiş bir turdan kalan tutarsızlık: siparişi yazılmış ama kaydı güncellenmemiş müşteri.
  // Karar vermeden önce onarılır; yoksa bilet almış müşteri yeniden aranır.
  const repaired = store.reconcileOrders();
  if (repaired.length > 0) summary.repaired = repaired.length;

  // 1. Yeni olaylar. Tekrar gelen olay kaydedilmez.
  const { events, cursor } = await api.pollEvents(store.getMeta("cursor"));
  for (const event of events) {
    if (event.kind === "message") {
      if (store.recordEvent({ eventId: event.eventId, leadId: event.leadId, channel: event.channel, text: event.text, day: today })) {
        summary.events++;
      }
    }
  }

  // Ulaşmayan mesajlar yeniden kuyruğa girer; aşağıdaki gönderimle aynı turda çıkar.
  for (const event of events) if (event.kind === "delivery") retryDelivery(deps, event.messageId, today);

  // 2. Dünden kalan cevaplar, bizim başlatacağımız her şeyden önce.
  await flush(deps, today, summary, stopped);

  // 3. Organizatör kararları (uygunluk) ve müşteri mesajları: cevap verenler önce işlenir.
  for (const event of events) {
    if (event.kind === "eligibility" || event.kind === "consent") await isolated(event.leadId, () => handleSystemEvent(deps, event, today));
  }
  // İmleç, olaylar kaydedildikten ve sistem olayları işlendikten sonra ilerletilir: arada çökersek
  // aynı olaylar yeniden gelir ve tekrar kontrolü onları ayıklar.
  store.setMeta("cursor", cursor);
  const limit = deps.concurrency ?? 8;
  const halted = () => summary.halted !== undefined;

  // Müşteriler paralel işlenir; aynı müşterinin mesajları ise sırayla.
  const byLead = Map.groupBy(store.unhandledEvents(), (event) => event.leadId);
  await pool([...byLead.values()], limit, halted, async (messages) => {
    for (const event of messages) await isolated(event.leadId, () => handleCustomerMessage(deps, event, today));
  });
  await flush(deps, today, summary, stopped);

  // 4. Yeni gün kararları: bugün henüz dokunulmamış müşteriler. Görüşmeler burada, anında yapılır.
  if (stopped()) summary.halted ??= "elle durduruldu";
  const inScope = (id: string) => !options.onlyLeads || options.onlyLeads.includes(id);
  const untouched = firstTouchBudget(deps, today, store.leadIds().filter((id) => inScope(id) && !store.touchedToday(id, today)), summary);
  await pool(untouched, limit, halted, (id) =>
    isolated(id, async () => {
      const result = await handleDayTick(deps, id, today);
      if (result.consentViolation) summary.halted = `izin ihlali: ${result.consentViolation}`;
      if (result.called) summary.calls++;
    }),
  );
  await flush(deps, today, summary, stopped);
  return summary;
}

/**
 * Günlük ilk temas sınırını uygular (rules.yaml: rollout.first_touches_per_day).
 * Daha önce temas kurulmuş müşteriler etkilenmez. Hiç ulaşılmamış olanlardan, CRM'deki niyet skoru
 * yüksek olanlar önce alınır; sınırı aşanlar bugün atlanır ve ertesi gün yeniden sıraya girer.
 */
function firstTouchBudget(deps: Deps, today: number, ids: string[], summary?: DaySummary): string[] {
  // Ortam değişkeni ayarın önüne geçer: denemede dosyayı değiştirmeden "FIRST_TOUCHES_PER_DAY=3 npm start -- --once".
  const rollout = deps.policy.raw.rollout as { first_touches_per_day?: number; first_touches_per_round?: number; sold_out_last?: boolean } | undefined;
  const cap = Number(process.env.FIRST_TOUCHES_PER_DAY ?? rollout?.first_touches_per_day ?? 0);
  // Tur başına sınır: 1000 müşteriyi tek turda aramak saatler sürer ve o sırada gelen yazılı cevaplar bekler.
  // Kümeler hâlinde gidilirse her kümeden sonra cevaplar işlenir ve yazılı takipler gönderilir.
  const perRound = Number(process.env.FIRST_TOUCHES_PER_ROUND ?? rollout?.first_touches_per_round ?? 0);
  const { store } = deps;

  // Bileti tükenmiş müşteri ilk aramada SONA kalır: görüşme hakkı ve zaman önce bileti kalanlara gider.
  // Yine de aranır (sorusu cevaplanır, biletin tükendiği açıkça söylenir, başka bir tipe uyuyorsa o konuşulur);
  // kontenjan açılırsa sırası öne gelir. Daha önce konuşulmuş müşteri bundan etkilenmez.
  const soldOut = (id: string): boolean => {
    if (rollout?.sold_out_last === false) return false;
    const lead = store.getLead(id);
    if (lead.stage !== "new") return false;
    const tier = tierFor(segmentOf(lead), deps.catalog.tiers);
    return tier !== undefined && tier.available <= 0;
  };
  const late = new Set(ids.filter(soldOut));
  if (summary && late.size > 0) summary.held = late.size;
  if (cap <= 0 && perRound <= 0) return [...ids.filter((id) => !late.has(id)), ...late];

  const fresh: { id: string; intent: number }[] = [];
  const known: string[] = [];
  for (const id of ids) {
    const lead = store.getLead(id);
    const reachable = Object.values(lead.consent).some(Boolean) && lead.stage !== "lost" && lead.stage !== "ordered";
    if (reachable && store.counters(id, today).sentTotal === 0) {
      fresh.push({ id, intent: (Number(lead.crm?.intent_score ?? lead.crm?.intent ?? 0) || 0) - (late.has(id) ? 1e9 : 0) });
    } else {
      known.push(id);
    }
  }
  const room = Math.min(cap > 0 ? Math.max(0, cap - store.firstTouchesOn(today)) : Infinity, perRound > 0 ? perRound : Infinity);
  fresh.sort((a, b) => b.intent - a.intent);
  return [...known, ...fresh.slice(0, room).map((f) => f.id)];
}

/** E-postanın ilk satırı "Konu: ..." ise konu olarak ayrılır. */
export function splitSubject(text: string): { subject: string; body: string } {
  const match = text.match(/^(?:Konu|Subject)\s*:\s*(.+)\n+([\s\S]+)$/u);
  if (!match) return { subject: "Girişimciler Global Connect 2027", body: text };
  let subject = match[1].trim();
  let body = match[2].trim();
  // Model konuyu ve gövdenin başını aynı satıra yazabiliyor; sunucu uzun konuyu reddeder (VALIDATION_ERROR).
  // Konu ilk cümlede kesilir, kalanı gövdenin başına geçer.
  if (subject.length > 120) {
    const end = subject.search(/[.!?](?:\s|$)/u);
    const head = end > 0 && end <= 120 ? subject.slice(0, end) : subject.slice(0, 100);
    body = `${subject.slice(head.length).replace(/^[.!?\s]+/u, "")}\n\n${body}`.trim();
    subject = head.trim();
  }
  return { subject, body };
}

/** Yeniden gönderilen mesajın anahtar eki: ilk deneme aynı kanaldan, ikincisi diğer yazılı kanaldan. */
const RETRY = ":yeniden";

/**
 * Sunucu, gönderdiğimiz mesajın müşteriye ulaşmadığını bildirdi (`message.failed`). Müşteri o mesajı görmedi:
 * aynı metin bir kez aynı kanaldan, o da ulaşmazsa bir kez diğer yazılı kanaldan (izin varsa) yeniden gönderilir.
 * Üçüncü deneme yapılmaz. Tekrarlanan olay ikinci bir kopya çıkarmaz (kuyruk anahtarı aynıdır).
 */
export function retryDelivery(deps: Deps, messageId: string, today: number): boolean {
  const { store } = deps;
  const key = store.getMeta(`msg:${messageId}`);
  const original = key ? store.outbound(key) : undefined;
  if (!key || !original || original.status !== "sent") return false;
  const attempts = key.split(RETRY).length - 1;
  if (attempts >= 2) return false;
  let channel = original.channel as MessageChannel;
  let text = original.text;
  if (attempts === 1) {
    const other: MessageChannel = channel === "email" ? "whatsapp" : "email";
    if (!checkConsent(store.getLead(original.leadId), other).ok) return false;
    // E-postadan WhatsApp'a geçerken konu satırı düşer; tersinde konu gönderim anında eklenir.
    if (channel === "email") text = splitSubject(text).body;
    channel = other;
  }
  store.markOutbound(key, "failed", today, "sunucu: mesaj müşteriye ulaşmadı");
  return store.enqueue({ ...original, key: `${key}${RETRY}`, day: today, channel, text });
}

/** Kuyruktaki, günü gelmiş mesajları gönderir. */
async function flush(deps: Deps, today: number, summary: DaySummary, stopped: () => boolean): Promise<void> {
  const { api, store } = deps;

  for (const message of store.due(today)) {
    if (summary.halted) return;
    if (stopped()) {
      summary.halted = "elle durduruldu";
      return;
    }

    // İzin, gönderim ANINDA yeniden denetlenir: mesaj kuyruğa girdikten sonra müşteri kanalı kapatmış olabilir.
    let lead = store.getLead(message.leadId);
    const consent = checkConsent(lead, message.channel);
    if (!consent.ok) {
      store.markOutbound(message.key, "cancelled", today, consent.detail);
      summary.cancelled++;
      continue;
    }

    const channel = message.channel as MessageChannel;
    const email = channel === "email" ? splitSubject(message.text) : undefined;
    const result = await api.sendMessage({
      leadId: message.leadId,
      channel,
      text: email?.body ?? message.text,
      subject: email?.subject,
      idempotencyKey: message.key,
    });

    if (result.ok) {
      store.markOutbound(message.key, "sent", today);
      if (result.messageId) store.setMeta(`msg:${result.messageId}`, message.key);
      // Aşama ve sayaçlar, mesaj gerçekten gidince ilerler. Yeniden gönderimde ilerlemez: ilk gönderimde ilerlemişti.
      if (!message.key.includes(RETRY)) {
        lead = afterAction(lead, message.action);
        store.saveLead(lead);
      }
      summary.sent++;
      continue;
    }

    store.markOutbound(message.key, "failed", today, `${result.code} ${result.reason}`);
    summary.failed++;
    if (CONSENT_CODES.includes(result.code)) {
      // Sunucu izin ihlali bildirdi: bizim kaydımız yanlışmış. Kanalı kapat ve herkese gönderimi durdur;
      // aynı hata başka müşterilerde de olabilir, ve her deneme sunucuda kaydedilip puanı düşürür.
      store.saveLead({ ...lead, consent: { ...lead.consent, [message.channel]: false }, needsReview: true });
      summary.halted = `izin ihlali: ${message.leadId} / ${message.channel}`;
    }
  }
}
