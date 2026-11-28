// Agent ile sohbet: sen müşterisin, agent gerçek modelle anlar, karar verir, yazar.
// Sistemin tamamı çalışır (karar tablosu, sınırlar, denetim, sipariş kapısı); yalnızca
// organizatör API'sinin yerinde taklidi vardır.
//
//   npm run chat                 WhatsApp
//   npm run chat -- email        başka kanal
//   npm run chat -- whatsapp --scripted     modelsiz (şablonlarla); yalnızca akışı denemek için
//
// Kendi terminalinde çalıştır. Her tur bir "gün"dür. Boş satır: müşteri cevap vermedi.
// /q: çık. HER TUR PARA HARCAR (birkaç model çağrısı); .env içinde ANTHROPIC_API_KEY gerekir.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { type Brain, ScriptedBrain } from "../src/brain/brain.ts";
import { LlmBrain } from "../src/brain/llm-brain.ts";
import { loadPolicy } from "../src/brain/policy.ts";
import { Store } from "../src/core/db.ts";
import { FAKE_CATALOG, FakeApi } from "../src/core/fake-api.ts";
import { Llm } from "../src/core/llm.ts";
import { runDay } from "../src/core/loop.ts";
import type { Channel } from "../src/types.ts";

const root = join(import.meta.dirname, "..");
if (existsSync(join(root, ".env"))) process.loadEnvFile(join(root, ".env"));

const args = process.argv.slice(2);
const scripted = args.includes("--scripted");
const channel = (args.find((a) => !a.startsWith("--")) ?? "whatsapp") as Channel;

if (!scripted && !process.env.ANTHROPIC_API_KEY) {
  console.error("ANTHROPIC_API_KEY bulunamadı. .env dosyasına ekleyin ya da --scripted ile modelsiz deneyin.");
  process.exit(1);
}

const api = new FakeApi([{ id: "sen", region: "EU_UK", replies: [] }]);
const store = new Store();
const brain: Brain = scripted
  ? new ScriptedBrain({})
  : new LlmBrain(new Llm({ onUsage: (u) => store.logLlmCall(api.day, u) }), FAKE_CATALOG);
const deps = { api, store, brain, policy: loadPolicy(), catalog: FAKE_CATALOG, totalDays: 21 };

// Sohbette agent hep seçilen kanaldan yazsın.
store.addSeed((await api.listLeads())[0]);
store.setMeta("seeded", "1");
store.saveLead({ ...store.getLead("sen"), preferredChannel: channel });

const rl = createInterface({ input: process.stdin, output: process.stdout });
// Girdi kapanırsa (Ctrl+D) soru sonsuza kadar beklemesin.
const ask = (question: string) =>
  new Promise<string>((resolve) => {
    rl.once("close", () => resolve("/q"));
    rl.question(question).then(resolve, () => resolve("/q"));
  });
let shownDecisions = 0;
let shownMessages = 0;

console.log(`Sohbet başladı · kanal ${channel}${scripted ? " · MODELSİZ (şablonlar)" : ""}\n`);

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
  console.log(`  aşama ${lead.stage} · açık kanallar: ${open.join(", ") || "yok"} · mesaj ${shownMessages ? store.counters("sen", summary.day).sentTotal : 0}`);
  if (summary.day >= 21) break;

  const reply = (await ask("SEN (boş = cevap yok, /q = çık): ")).trim();
  if (reply === "/q") break;
  if (reply) api.inject("sen", channel, reply);
  api.advanceDay();
}

rl.close();
const calls = store.all<{ n: number; i: number; o: number }>(
  "SELECT COUNT(*) AS n, COALESCE(SUM(input_tokens + cache_read + cache_write), 0) AS i, COALESCE(SUM(output_tokens), 0) AS o FROM llm_calls",
)[0];
if (calls.n) console.log(`\nModel kullanımı: ${calls.n} çağrı, ${calls.i} girdi ve ${calls.o} çıktı token.`);
if (api.violations.length) console.log(`İHLALLER:\n  ${api.violations.join("\n  ")}`);
