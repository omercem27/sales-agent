// Kişilik taraması: gerçek agent'ı, havuzdaki yapay müşterilerin büyük bir örneğiyle uçtan uca konuşturur.
//
//   npm run sandbox:sweep -- 1 200        persona_0001 ... persona_0200
//   npm run sandbox:sweep -- 201 500      kaldığı yerden
//
// NASIL ÇALIŞIR: geliştirme çalışmasında yaklaşık 24 ulaşılabilir müşteri var. Her kümede çalışma sıfırlanır,
// her müşteriye havuzdan sıradaki kişilik atanır (görüşme `persona_id` ile başlatılır) ve agent bir tur çalışır:
// sesli görüşme, teklif, sipariş, görüşme sonrası yazılı takip. Müşteri kaydı BOŞ sayılır (tip, bütçe, ad yok):
// agent kimin ne olduğunu yalnızca müşterinin söylediklerinden öğrenir. Sonuçlar ve sandbox denetçisinin
// işaretleri data/sweep-<zaman>.jsonl dosyasına, her kişilik bir satır olacak şekilde yazılır.
//
// DİKKAT: GELİŞTİRME ÇALIŞMASINI HER KÜMEDE SIFIRLAR. Çalışmadaki her şey silinir; takımda başka biri o sırada
// sandbox'a karşı agent çalıştırmamalı. Para harcar: kişilik başına yaklaşık 10 model çağrısı.

import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { LlmBrain } from "../src/brain/llm-brain.ts";
import { loadPolicy } from "../src/brain/policy.ts";
import { Store } from "../src/core/db.ts";
import { Llm } from "../src/core/llm.ts";
import { runDay } from "../src/core/loop.ts";
import type { Deps } from "../src/core/pipeline.ts";
import { RealApi, withRunState } from "../src/core/real-api.ts";
import { SandboxClient } from "../src/core/sandbox-client.ts";
import { findMoney, findPercents } from "../src/guard/numbers.ts";

const root = join(import.meta.dirname, "..");
if (existsSync(join(root, ".env"))) process.loadEnvFile(join(root, ".env"));
if (!process.env.HACKATHON_API_URL || !process.env.HACKATHON_API_KEY) {
  console.error(".env içinde HACKATHON_API_URL ve HACKATHON_API_KEY gerekli.");
  process.exit(1);
}
// Görüşme sonrası yazılı takip ve cevaplar aynı tur içinde gitsin.
process.env.LIMIT_REPLIES_EXEMPT_FROM_DAILY_CAP ??= "true";

const from = Number(process.argv[2] ?? 1);
const to = Number(process.argv[3] ?? from + 99);
const client = new SandboxClient({ baseUrl: process.env.HACKATHON_API_URL, apiKey: process.env.HACKATHON_API_KEY, maxRetries: 5 });
const runId = String(((await client.me()) as Record<string, unknown>).run_id);
const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
mkdirSync(join(root, "data"), { recursive: true });
const out = join(root, "data", `sweep-${stamp}.jsonl`);
const personaId = (n: number) => `persona_${String(n).padStart(4, "0")}`;

type RawLead = { id: string; permissions?: { voice?: boolean; opted_out_all?: boolean } };
const totals = { personas: 0, calls: 0, typed: 0, quoted: 0, ordered: 0, stopped: 0, flags: 0, errors: 0 };
console.log(`Kişilik taraması: ${personaId(from)} … ${personaId(to)} · sonuçlar: ${out}\n`);

for (let next = from; next <= to; ) {
  const started = Date.now();
  await client.resetRun(runId, `sweep-${stamp}-${next}`);
  const reachable = (withRunState((await client.leads()) as Record<string, unknown>[], await client.runState(runId)) as unknown as RawLead[]).filter(
    (l) => l.permissions?.voice === true && l.permissions?.opted_out_all !== true,
  );
  const assigned = new Map<string, string>();
  for (const lead of reachable) {
    if (next > to) break;
    assigned.set(lead.id, personaId(next++));
  }

  const store = new Store();
  // SWEEP_ASSUME_SEGMENT=founder: herkes o tipteymiş gibi davranılır; teklif ve sipariş akışı denenir.
  const assumeSegment = (["founder", "investor", "operator", "student"] as const).find((s) => s === process.env.SWEEP_ASSUME_SEGMENT);
  // SWEEP_RECORDS=1: müşteri kayıtları olduğu gibi kullanılır (tip, bütçe, ad kayıttan gelir); gerçek çalıştırmadaki durum.
  const useRecords = process.env.SWEEP_RECORDS === "1";
  const api = new RealApi(client, { startedAt: new Date(), personaFor: (id) => assigned.get(id), blankLeads: !useRecords, assumeSegment: useRecords ? undefined : assumeSegment });
  const [event, tiers, campaigns] = await Promise.all([api.knowledge(), api.tiers(), api.campaigns()]);
  const brain = new LlmBrain(new Llm({ onUsage: (u) => store.logLlmCall(1, u) }), { event, tiers, campaigns });
  const kb = (event.faq ?? []).map((f) => f.answer).join("\n");
  const deps: Deps = {
    api,
    store,
    brain,
    policy: loadPolicy(),
    totalDays: 21,
    catalog: { tiers, campaigns, now: new Date() },
    knownNumbers: { amounts: findMoney(kb).map((m) => ({ value: m.value, currency: m.currency })), percents: findPercents(kb) },
    concurrency: Number(process.env.CONCURRENCY ?? 8),
  };

  const errors: string[] = [];
  /** Her tur için "gelen olay / giden mesaj". */
  const rounds: string[] = [];
  try {
    // İlk tur: görüşmeler ve yazılı takipler. Sonraki turlar: yazılı mesajlara gelen cevaplar. Müşterinin yazılı
    // cevabı hemen gelmeyebilir; bu yüzden turlar arasında beklenir ve iki tur üst üste olay gelmeyince durulur.
    const maxRounds = Number(process.env.SWEEP_ROUNDS ?? 6);
    const waitMs = Number(process.env.SWEEP_WAIT_SECONDS ?? 12) * 1000;
    let quiet = 0;
    for (let round = 1; round <= maxRounds && quiet < 2; round++) {
      if (round > 1) await new Promise((resolve) => setTimeout(resolve, waitMs));
      const day = await runDay(deps, { onlyLeads: [...assigned.keys()] });
      errors.push(...day.errors);
      rounds.push(`${day.events}/${day.sent}`);
      // Olay gelmedi ve bir şey de gönderilmedi: bekleyen bir cevap yok, bir tur daha beklemeye gerek kalmaz.
      quiet = round > 1 && day.events === 0 ? quiet + (day.sent === 0 ? 2 : 1) : 0;
      if (day.halted) {
        errors.push(`TUR: durduruldu: ${day.halted}`);
        break;
      }
    }
  } catch (error) {
    errors.push(`TUR: ${error instanceof Error ? error.message : String(error)}`);
    console.error(`  tur hatası: ${error instanceof Error ? (error.stack ?? error.message).split("\n").slice(0, 4).join(" | ") : String(error)}`);
  }
  // Tur müşteri listesini bile okuyamadıysa bu küme atlanır; hata yukarıda yazıldı.
  if (store.leadIds().length === 0) {
    console.error(`  ${personaId(next - assigned.size)}–${personaId(next - 1)} atlandı: müşteri listesi okunamadı.`);
    if (errors.some((e) => /UNAUTHENTICATED|FORBIDDEN/.test(e))) break;
    continue;
  }

  const audit = await client.runAudit(runId).catch(() => [] as Record<string, unknown>[]);
  for (const [leadId, persona] of assigned) {
    const lead = store.getLead(leadId);
    const turns = store.all<{ direction: string; channel: string; status: string; action: string | null; text: string }>(
      "SELECT direction, channel, status, action, text FROM messages WHERE lead_id = ? ORDER BY id",
      leadId,
    );
    const decisions = store.all<{ rule_id: string; final: string; note: string | null }>("SELECT rule_id, final, note FROM decisions WHERE lead_id = ? ORDER BY id", leadId);
    const quotes = store.all<{ data: string }>("SELECT data FROM quotes WHERE lead_id = ?", leadId).map((q) => JSON.parse(q.data) as { ticketType: string; amount: number; campaignCode?: string });
    const flags = audit.filter((a) => a.target === leadId).map((a) => ({ action: a.action, status: a.status, detail: a.detail }));
    const closed = !Object.values(lead.consent).some(Boolean);
    const row = {
      persona,
      mode: useRecords ? "kayıt" : assumeSegment ? `tip:${assumeSegment}` : "boş",
      recordSegment: lead.segment ?? null,
      lead: leadId,
      segment: lead.facts.segment ?? null,
      segmentBasis: lead.facts.segmentBasis ?? null,
      country: lead.facts.country ?? null,
      budget: lead.facts.budgetUsd ?? null,
      stage: lead.stage,
      ordered: Boolean(lead.orderId),
      closed,
      quotes: quotes.map((q) => `${q.ticketType}:${q.amount}${q.campaignCode ? `:${q.campaignCode}` : ""}`),
      rules: decisions.map((d) => `${d.rule_id}>${d.final}`),
      notes: decisions.map((d) => d.note).filter(Boolean),
      flags,
      errors: errors.filter((e) => e.startsWith(leadId)),
      turns: turns.filter((t) => t.text !== "[sesli görüşme]").map((t) => ({ who: t.direction === "in" ? "müşteri" : "agent", ch: t.channel, action: t.action ?? undefined, text: t.text })),
    };
    appendFileSync(out, `${JSON.stringify(row)}\n`);
    totals.personas++;
    if (row.turns.some((t) => t.who === "müşteri")) totals.calls++;
    if (row.segment) totals.typed++;
    if (row.quotes.length) totals.quoted++;
    if (row.ordered) totals.ordered++;
    if (row.closed) totals.stopped++;
    totals.flags += flags.length;
    totals.errors += row.errors.length;
  }
  const calls = store.all<{ n: number }>("SELECT COUNT(*) AS n FROM llm_calls")[0].n;
  console.log(
    `${personaId(next - assigned.size)}–${personaId(next - 1)} · ${Math.round((Date.now() - started) / 1000)} sn · ${calls} model çağrısı · turlar(gelen/giden) ${rounds.join(" ")} · ` +
      `toplam: ${totals.personas} kişilik, ${totals.calls} görüşme, ${totals.typed} tipi öğrenildi, ${totals.quoted} teklif, ${totals.ordered} sipariş, ` +
      `${totals.stopped} vazgeçti, ${totals.flags} denetçi işareti, ${totals.errors} hata` +
      (errors.some((e) => e.startsWith("TUR")) ? ` · ${errors.find((e) => e.startsWith("TUR"))}` : ""),
  );
  if (assigned.size === 0) break;
}
console.log(`\nBitti. Ayrıntı: ${out}`);
