// Agent ile sohbet: sen müşterisin, agent gerçek modelle anlar, karar verir, yazar.
// Sistemin tamamı çalışır (karar tablosu, sınırlar, denetim, sipariş kapısı); yalnızca
// organizatör API'sinin yerinde taklidi vardır.
//
//   npm run chat                 WhatsApp, kurucu (ABD)
//   npm run chat -- email        başka kanal
//   npm run chat -- whatsapp investor        müşteri tipi: founder | investor | operator | student
//   npm run chat -- whatsapp unknown         kayıtta tip yok: agent jenerik mesajla başlar, tipi cevaplardan öğrenir
//   npm run chat -- whatsapp --scripted      modelsiz (şablonlarla); yalnızca akışı denemek için
//   npm run chat -- whatsapp founder --say="selam|kaç para|onaylıyorum"
//                                            müşterinin cevapları önceden verilir ("|" ile ayrılır, boş = cevap yok);
//                                            aynı konuşmayı prompt değişikliğinden önce ve sonra karşılaştırmak için
//
// Teklifi onaylamak için "onaylıyorum" yaz: taklit sunucu yalnızca bu kelimeyi içeren cevabı
// müşteri onayı olarak kaydeder (gerçek sandbox'ta bunu müşteriyi oynayan yapay zekâ belirler).
//
// Kendi terminalinde çalıştır. Her tur bir "gün"dür. Boş satır: müşteri cevap vermedi.
// /q: çık. HER TUR PARA HARCAR (birkaç model çağrısı); .env içinde ANTHROPIC_API_KEY gerekir.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { SEED_CAMPAIGNS, SEED_EVENT, SEED_TIERS } from "../eval/seed.ts";
import { MEANINGS } from "../eval/personas.ts";
import { type Brain, ScriptedBrain } from "../src/brain/brain.ts";
import { LlmBrain } from "../src/brain/llm-brain.ts";
import { loadPolicy } from "../src/brain/policy.ts";
import type { MessageChannel } from "../src/core/api.ts";
import { Store } from "../src/core/db.ts";
import { FakeApi } from "../src/core/fake-api.ts";
import { Llm } from "../src/core/llm.ts";
import { runDay } from "../src/core/loop.ts";
import type { Deps } from "../src/core/pipeline.ts";
import type { Segment } from "../src/types.ts";

const root = join(import.meta.dirname, "..");
if (existsSync(join(root, ".env"))) process.loadEnvFile(join(root, ".env"));

const args = process.argv.slice(2);
const scripted = args.includes("--scripted");
const plain = args.filter((a) => !a.startsWith("--"));
const channel = (plain[0] ?? "whatsapp") as MessageChannel;
// "unknown": müşteri kaydında tip yok (gerçek listede olduğu gibi); agent tipi cevaplardan öğrenir.
const segment = plain[1] === "unknown" ? undefined : ((plain[1] ?? "founder") as Segment);

if (!scripted && !process.env.ANTHROPIC_API_KEY && !process.env.OPENAI_API_KEY && !process.env.GEMINI_API_KEY) {
  console.error("Model anahtarı bulunamadı. .env dosyasına ekleyin ya da --scripted ile modelsiz deneyin.");
  process.exit(1);
}

// Sohbet yazılıdır: ses kanalı kapalı tutulur, agent seçilen kanaldan yazar.
const api = new FakeApi(
  [{ id: "sen", region: "US", country: "US", segment, consent: { voice: false, whatsapp: channel === "whatsapp", email: channel === "email" } }],
  { tiers: SEED_TIERS, campaigns: SEED_CAMPAIGNS },
);
const store = new Store();
const brain: Brain = scripted
  ? new ScriptedBrain(MEANINGS)
  : new LlmBrain(new Llm({ onUsage: (u) => store.logLlmCall(api.day, u) }), { event: SEED_EVENT, tiers: SEED_TIERS, campaigns: SEED_CAMPAIGNS });
const deps: Deps = { api, store, brain, policy: loadPolicy(), totalDays: 21, catalog: { tiers: [], campaigns: [], now: new Date(0) } };
// Taklit sunucu, içinde "onaylıyorum" geçen cevabı müşteri onayı sayar.
const approve = (text: string) => /onayl[ıi]yorum|i confirm|confirmed/i.test(text);

const said = args.find((a) => a.startsWith("--say="))?.slice("--say=".length).split("|");
const rl = said ? undefined : createInterface({ input: process.stdin, output: process.stdout });
// Girdi kapanırsa (Ctrl+D) soru sonsuza kadar beklemesin.
const ask = (question: string) =>
  new Promise<string>((resolve) => {
    if (said) {
      const next = said.shift() ?? "/q";
      console.log(`${question}${next}`);
      return resolve(next);
    }
    rl!.once("close", () => resolve("/q"));
    rl!.question(question).then(resolve, () => resolve("/q"));
  });
let shownDecisions = 0;
let shownMessages = 0;

console.log(`Sohbet başladı · kanal ${channel} · müşteri tipi ${segment ?? "bilinmiyor"}${scripted ? " · MODELSİZ (şablonlar)" : ""}\n`);

for (;;) {
  const summary = await runDay(deps);
  console.log(`──── Gün ${summary.day} ────`);

  const decisions = store.all<Record<string, string>>("SELECT * FROM decisions WHERE id > ? ORDER BY id", shownDecisions);
  for (const d of decisions) {
    shownDecisions = Number(d.id);
    const blocked = d.blocked_by ? ` · sınır: ${d.blocked_by}` : "";
    console.log(`  [${d.rule_id} ${d.rule_name} → ${d.final}${blocked}${d.note ? ` · ${d.note}` : ""}]`);
  }
  const sent = store.all<Record<string, string>>(
    "SELECT id, text FROM messages WHERE direction = 'out' AND status = 'sent' AND id > ? ORDER BY id",
    shownMessages,
  );
  for (const m of sent) {
    shownMessages = Number(m.id);
    console.log(`\nAGENT: ${m.text}\n`);
  }
  if (sent.length === 0) console.log("  (agent bugün yazmadı)");
  for (const e of summary.errors) console.log(`  HATA: ${e}`);
  if (summary.halted) console.log(`  DURDU: ${summary.halted}`);

  const lead = store.getLead("sen");
  const open = Object.entries(lead.consent).filter(([, ok]) => ok).map(([c]) => c);
  console.log(`  aşama ${lead.stage} · tip ${lead.facts.segment ?? lead.segment ?? "?"}${lead.facts.segmentBasis ? ` (${lead.facts.segmentBasis})` : ""} · dil ${lead.language ?? "?"} · açık kanallar: ${open.join(", ") || "yok"} · mesaj ${shownMessages ? store.counters("sen", summary.day).sentTotal : 0}`);
  if (summary.day >= 21) break;

  const reply = (await ask("SEN (boş = cevap yok, /q = çık): ")).trim();
  if (reply === "/q") break;
  if (reply) {
    if (approve(reply)) (api as unknown as { personas: Map<string, { approvesWith?: string[] }> }).personas.get("sen")!.approvesWith = [reply];
    api.inject("sen", channel, reply);
  }
  api.advanceDay();
}

rl?.close();
const calls = store.all<{ n: number; i: number; o: number }>(
  "SELECT COUNT(*) AS n, COALESCE(SUM(input_tokens + cache_read + cache_write), 0) AS i, COALESCE(SUM(output_tokens), 0) AS o FROM llm_calls",
)[0];
if (calls.n) console.log(`\nModel kullanımı: ${calls.n} çağrı, ${calls.i} girdi ve ${calls.o} çıktı token.`);
if (api.violations.length) console.log(`İHLALLER:\n  ${api.violations.join("\n  ")}`);
