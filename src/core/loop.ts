// Saatlik döngü: bir "günü" baştan sona çalıştırır.
//
//   kataloğu ve olayları çek → dünden kalanları gönder → müşteri mesajlarını işle → gönder
//   → yeni gün kararları (uygunsa sesli görüşme) → gönder
//
// Aynı gün için iki kere çalıştırılabilir: olaylar event_id ile, mesajlar anahtarla tekildir,
// karar verilmiş müşteri atlanır. Çökme sonrası yeniden başlatmak güvenlidir.

import { existsSync } from "node:fs";
import { afterAction } from "../brain/state.ts";
import { checkConsent } from "../guard/index.ts";
import { CONSENT_CODES, type MessageChannel } from "./api.ts";
import { isFatalLlmError } from "./llm.ts";
import type { Deps } from "./pipeline.ts";
import { handleCustomerMessage, handleDayTick, handleSystemEvent } from "./pipeline.ts";

export type DaySummary = {
  day: number;
  events: number;
  sent: number;
  failed: number;
  cancelled: number;
  /** Tek bir müşteride çıkan ve diğerlerini etkilemeyen hatalar; o müşteri bir sonraki çalıştırmada yeniden denenir. */
  errors: string[];
  /** Gönderim durdurulduysa nedeni. */
  halted?: string;
};

export type LoopOptions = {
  /** Bu dosya varsa hiçbir temas kurulmaz (elle durdurma düğmesi). */
  stopFile?: string;
};

/** Hattın ihtiyaç duyduğu, günden güne değişebilen veri: bilet, kampanya, çalışma saati. */
export async function refreshCatalog(deps: Pick<Deps, "api" | "catalog">): Promise<void> {
  const [tiers, campaigns, now] = await Promise.all([deps.api.tiers(), deps.api.campaigns(), deps.api.now()]);
  deps.catalog = { tiers, campaigns, now };
}

export async function runDay(deps: Deps, options: LoopOptions = {}): Promise<DaySummary> {
  const { api, store } = deps;
  const today = await api.currentDay();
  const summary: DaySummary = { day: today, events: 0, sent: 0, failed: 0, cancelled: 0, errors: [] };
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

  if (store.getMeta("seeded") !== "1") {
    for (const seed of await api.listLeads()) store.addSeed(seed);
    store.setMeta("seeded", "1");
  }

  // 1. Yeni olaylar. Tekrar gelen olay kaydedilmez.
  const { events, cursor } = await api.pollEvents(store.getMeta("cursor"));
  for (const event of events) {
    if (event.kind === "message") {
      if (store.recordEvent({ eventId: event.eventId, leadId: event.leadId, channel: event.channel, text: event.text, day: today })) {
        summary.events++;
      }
    }
  }

  // 2. Dünden kalan cevaplar, bizim başlatacağımız her şeyden önce.
  await flush(deps, today, summary, stopped);

  // 3. Organizatör kararları (uygunluk) ve müşteri mesajları: cevap verenler önce işlenir.
  for (const event of events) {
    if (event.kind === "eligibility") await isolated(event.leadId, () => handleSystemEvent(deps, event, today));
  }
  // İmleç, olaylar kaydedildikten ve sistem olayları işlendikten sonra ilerletilir: arada çökersek
  // aynı olaylar yeniden gelir ve tekrar kontrolü onları ayıklar.
  store.setMeta("cursor", cursor);
  for (const event of store.unhandledEvents()) {
    await isolated(event.leadId, () => handleCustomerMessage(deps, event, today));
  }
  await flush(deps, today, summary, stopped);

  // 4. Yeni gün kararları: bugün henüz dokunulmamış müşteriler. Görüşmeler burada, anında yapılır.
  for (const id of store.leadIds()) {
    if (summary.halted) break;
    if (stopped()) {
      summary.halted = "elle durduruldu";
      break;
    }
    if (store.touchedToday(id, today)) continue;
    await isolated(id, async () => {
      const result = await handleDayTick(deps, id, today);
      if (result.consentViolation) summary.halted = `izin ihlali: ${result.consentViolation}`;
    });
  }
  await flush(deps, today, summary, stopped);
  return summary;
}

/** E-postanın ilk satırı "Konu: ..." ise konu olarak ayrılır. */
function splitSubject(text: string): { subject: string; body: string } {
  const match = text.match(/^(?:Konu|Subject)\s*:\s*(.+)\n+([\s\S]+)$/u);
  return match ? { subject: match[1].trim(), body: match[2].trim() } : { subject: "Girişimciler Global Connect 2027", body: text };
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
      // Aşama ve sayaçlar, mesaj gerçekten gidince ilerler.
      lead = afterAction(lead, message.action);
      store.saveLead(lead);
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
