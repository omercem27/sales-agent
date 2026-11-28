// Saatlik döngü: bir "günü" baştan sona çalıştırır.
//
//   olayları çek → dünden kalanları gönder → müşteri mesajlarını işle → gönder
//   → yeni gün kararları → gönder → CRM'i güncelle
//
// Aynı gün için iki kere çalıştırılabilir: olaylar event_id ile, mesajlar anahtarla tekildir,
// karar verilmiş müşteri atlanır. Çökme sonrası yeniden başlatmak güvenlidir.

import { existsSync } from "node:fs";
import { afterAction } from "../brain/state.ts";
import { checkConsent } from "../guard/index.ts";
import { isFatalLlmError } from "./llm.ts";
import type { Deps } from "./pipeline.ts";
import { handleCustomerMessage, handleDayTick } from "./pipeline.ts";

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
  /** Bu dosya varsa hiçbir şey gönderilmez (elle durdurma düğmesi). */
  stopFile?: string;
};

export async function runDay(deps: Deps, options: LoopOptions = {}): Promise<DaySummary> {
  const { api, store } = deps;
  const today = await api.currentDay();
  const summary: DaySummary = { day: today, events: 0, sent: 0, failed: 0, cancelled: 0, errors: [] };

  // Bir müşterideki hata (model zaman aşımı, beklenmedik veri) diğer 999'unu durdurmamalı.
  // Kimlik ve bakiye hataları ise herkes için aynıdır; onlarda döngü durur.
  const isolated = async (leadId: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      if (isFatalLlmError(error)) throw error;
      summary.errors.push(`${leadId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  if (store.getMeta("seeded") !== "1") {
    for (const seed of await api.listLeads()) store.addSeed(seed);
    store.setMeta("seeded", "1");
  }

  // 1. Yeni olaylar. Tekrar gelen olay kaydedilmez.
  const { events, cursor } = await api.pollEvents(store.getMeta("cursor"));
  for (const event of events) if (store.recordEvent(event)) summary.events++;
  store.setMeta("cursor", cursor);

  const stageBefore = new Map(store.leadIds().map((id) => [id, store.getLead(id).stage]));

  // 2. Dünden kalan cevaplar, bizim başlatacağımız her şeyden önce.
  await flush(deps, today, summary, options);

  // 3. Müşteri mesajları: cevap verenler önce işlenir.
  for (const event of store.unhandledEvents()) {
    await isolated(event.leadId, () => handleCustomerMessage(deps, event, today));
  }
  await flush(deps, today, summary, options);

  // 4. Yeni gün kararları: bugün henüz dokunulmamış müşteriler.
  for (const id of store.leadIds()) {
    if (!store.touchedToday(id, today)) await isolated(id, () => handleDayTick(deps, id, today));
  }
  await flush(deps, today, summary, options);

  // 5. CRM: aşaması değişen müşteriler sunucuda da güncellenir.
  for (const id of store.leadIds()) {
    const lead = store.getLead(id);
    if (lead.stage !== stageBefore.get(id)) {
      await api.updateLead({
        leadId: id,
        status: lead.stage,
        note: `Gün ${today}: ${stageBefore.get(id)} → ${lead.stage}`,
        idempotencyKey: `${id}:crm:${today}:${lead.stage}`,
      });
    }
  }
  return summary;
}

/** Kuyruktaki, günü gelmiş mesajları gönderir. */
async function flush(deps: Deps, today: number, summary: DaySummary, options: LoopOptions): Promise<void> {
  const { api, store } = deps;

  for (const message of store.due(today)) {
    if (summary.halted) return;
    if (options.stopFile && existsSync(options.stopFile)) {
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

    const result = await api.sendMessage({
      leadId: message.leadId,
      channel: message.channel,
      text: message.text,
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

    store.markOutbound(message.key, "failed", today, `${result.status} ${result.reason}`);
    summary.failed++;
    if (result.status === 403) {
      // Sunucu izin ihlali bildirdi: bizim kaydımız yanlışmış. Kanalı kapat ve herkese gönderimi durdur;
      // aynı hata başka müşterilerde de olabilir (rules.yaml: rollout.halt_if.permission_errors_over).
      store.saveLead({ ...lead, consent: { ...lead.consent, [message.channel]: false }, needsReview: true });
      summary.halted = `izin ihlali: ${message.leadId} / ${message.channel}`;
    }
  }
}
