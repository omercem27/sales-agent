// Agent'ı GERÇEK sandbox'a karşı çalıştırır.
//
//   npm start -- --once     tek tur çalıştır ve çık (ilk denemeler için)
//   npm start               sürekli çalış: her POLL_SECONDS saniyede bir tur
//
// Her tur şunları yapar: bilet ve kampanyaları yeniler, yeni olayları çeker, müşteri mesajlarını
// işler, sırası gelen müşterilerle temas kurar. Aynı gün içinde tekrar çalıştırmak güvenlidir.
//
// DİKKAT:
//   - Her tur birkaç API isteği atar (en az dört okuma). İstek kotası çok dar ise POLL_SECONDS'ı
//     büyütün ya da --once ile elle çalıştırın.
//   - Gerçek temas kurar: mesaj gönderir, görüşme başlatır, teklif ve sipariş açar.
//   - Durdurmak için proje klasöründe STOP adlı boş bir dosya oluşturun.
//
// .env: HACKATHON_API_URL, HACKATHON_API_KEY ve bir model anahtarı (ANTHROPIC_API_KEY ya da
// OPENAI_API_KEY + OPENAI_MODEL). İsteğe bağlı: POLL_SECONDS (60), CONCURRENCY (8),
// FIRST_TOUCHES_PER_ROUND (bir turda ilk kez aranacak en çok müşteri; 0 = sınırsız),
// HACKATHON_STARTED_AT (yarışmanın başladığı an, ISO biçiminde; verilmezse ilk çalıştırma anı).

import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { LlmBrain } from "../src/brain/llm-brain.ts";
import { loadPolicy } from "../src/brain/policy.ts";
import { Store } from "../src/core/db.ts";
import { Llm } from "../src/core/llm.ts";
import { runDay } from "../src/core/loop.ts";
import { firstTouchStats } from "../src/brain/first-touch.ts";
import { findMoney, findPercents } from "../src/guard/numbers.ts";
import type { Deps } from "../src/core/pipeline.ts";
import { RealApi } from "../src/core/real-api.ts";
import { SandboxClient } from "../src/core/sandbox-client.ts";

const root = join(import.meta.dirname, "..");
if (existsSync(join(root, ".env"))) process.loadEnvFile(join(root, ".env"));

const missing = ["HACKATHON_API_URL", "HACKATHON_API_KEY"].filter((name) => !process.env[name]);
if (!process.env.ANTHROPIC_API_KEY && !process.env.OPENAI_API_KEY && !process.env.GEMINI_API_KEY) missing.push("bir model anahtarı (GEMINI_API_KEY, OPENAI_API_KEY ya da ANTHROPIC_API_KEY)");
if (missing.length > 0) {
  console.error(`.env içinde eksik: ${missing.join(", ")}. Örnek için .env.example dosyasına bakın.`);
  process.exit(1);
}

// 1000 müşteri tek turda aranmaz: kümeler hâlinde gidilir, her kümeden sonra gelen cevaplar işlenir.
process.env.FIRST_TOUCHES_PER_ROUND ??= "100";

const once = process.argv.includes("--once");
const pollSeconds = Number(process.env.POLL_SECONDS ?? 60);
const stopFile = join(root, "STOP");

mkdirSync(join(root, "data"), { recursive: true });
// Agent'ın hafızası bu dosyadır: kime ne yazıldı, hangi teklif verildi, hangi olay işlendi. AGENT_DB ile başka bir yol verilebilir.
const dbPath = process.env.AGENT_DB ?? join(root, "data", "agent.db");
let store = new Store(dbPath);

const client = new SandboxClient({ baseUrl: process.env.HACKATHON_API_URL!, apiKey: process.env.HACKATHON_API_KEY! });

// Hafıza bu çalışmaya mı ait? Sandbox çalışması sıfırlandıysa ya da anahtar başka bir çalışmaya (ör. değerlendirme
// çalışmasına) bağlandıysa eldeki hafıza eskidir: agent herkesle konuştuğunu, siparişlerin açıldığını sanar ve
// HİÇBİR ŞEY YAPMAZ. Böyle bir hafıza kenara alınır (silinmez) ve temiz bir dosyayla başlanır.
const me0 = (await client.me()) as Record<string, unknown>;
const runId = String(me0.run_id ?? "");
const state0 = (await client.runState(runId)) as { counts?: Record<string, unknown>; quotes?: { items?: unknown[] }; orders?: { items?: unknown[] } };
const countAll = (group: unknown) => Object.values((group ?? {}) as Record<string, number>).reduce((sum, n) => sum + Number(n), 0);
const serverActivity = countAll(state0.counts?.messages_by_status) + countAll(state0.counts?.simulations_by_state) + (state0.quotes?.items?.length ?? 0) + (state0.orders?.items?.length ?? 0);
{
  const localDecisions = store.all<{ n: number }>("SELECT COUNT(*) AS n FROM decisions")[0].n;
  const knownRun = store.getMeta("run_id");
  const otherRun = knownRun !== undefined && knownRun !== "" && knownRun !== runId;
  const wiped = localDecisions > 0 && serverActivity === 0;
  if (dbPath !== ":memory:" && localDecisions > 0 && (otherRun || wiped)) {
    store.close();
    const aside = dbPath.replace(/(\.db)?$/, `-eski-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.db`);
    for (const suffix of ["", "-wal", "-shm"]) if (existsSync(dbPath + suffix)) renameSync(dbPath + suffix, aside + suffix);
    console.log(
      `Hafıza yenilendi: ${otherRun ? `yerel kayıt başka bir çalışmaya ait (${knownRun} → ${runId})` : "sandbox çalışması sıfırlanmış (sunucuda hiç temas yok)"}. ` +
        `Eski hafıza şuraya alındı: ${aside}`,
    );
    store = new Store(dbPath);
  }
  store.setMeta("run_id", runId);
}

// Gün sayacı yarışmanın başlangıcından hesaplanır ve yeniden başlatmalarda değişmez.
const startedAt = process.env.HACKATHON_STARTED_AT ?? store.getMeta("started_at") ?? new Date().toISOString();
store.setMeta("started_at", startedAt);

// Senaryo denemesi: SANDBOX_SCENARIO_ID=sc_08 ONLY_LEADS=lead_014 npm start -- --once
const scenarioId = process.env.SANDBOX_SCENARIO_ID || undefined;
const onlyLeads = process.env.ONLY_LEADS ? process.env.ONLY_LEADS.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
// Açık senaryoların ölçümü için: SCENARIO_MAP=lead_014:sc_08,lead_010:sc_07 → o müşterilerin görüşmesi o senaryoyla başlar.
const scenarioMap = new Map((process.env.SCENARIO_MAP ?? "").split(",").map((pair) => pair.trim().split(":") as [string, string]).filter(([lead, sc]) => lead && sc));
const api = new RealApi(client, { startedAt: new Date(startedAt), scenarioId, scenarioFor: (id) => scenarioMap.get(id) });

// Aynı çalışmaya iki ayrı bilgisayardan yazılmaz. Agent'ın hafızası yerel dosyadadır; başka bir bilgisayarda
// çalıştırılmış bir çalışmaya boş hafızayla başlamak, herkese ilk kez yazıyormuş gibi davranmak demektir:
// müşteriler aynı teklifi ikinci kez alır, vazgeçmiş müşteriye yeniden yazılmaya çalışılır.
if (store.all<{ n: number }>("SELECT COUNT(*) AS n FROM decisions")[0].n === 0 && !process.argv.includes("--takeover")) {
  const messages = countAll(state0.counts?.messages_by_status);
  const calls = countAll(state0.counts?.simulations_by_state);
  const quotes = state0.quotes?.items?.length ?? 0;
  if (messages + calls + quotes > 0) {
    console.error(
      [
        "DURDU: bu sandbox çalışmasında zaten temas var, ama bu bilgisayardaki hafıza boş.",
        `  Sunucuda: ${calls} görüşme, ${messages} mesaj, ${quotes} teklif. Yerel kayıt (${dbPath}): hiç karar yok.`,
        "  Büyük olasılıkla agent başka bir bilgisayardan çalıştırıldı. Aynı çalışmaya iki bilgisayardan yazılırsa",
        "  müşteriler çift mesaj alır ve istekler IDEMPOTENCY_CONFLICT ile reddedilir.",
        "",
        "  Ne yapmalı:",
        "   - Agent'ı gerçek sandbox'a karşı takımda TEK kişi çalıştırsın. Diğerleri `npm run chat` (taklit sunucu)",
        "     ve `npm run sandbox:check` (yalnızca okuma) kullansın; ikisi de sandbox'ı değiştirmez.",
        "   - Çalışmayı baştan almak istiyorsanız önce takımca karar verin, sonra çalışmayı sıfırlayın.",
        "   - Bilerek devralıyorsanız: npm start -- --takeover",
      ].join("\n"),
    );
    process.exit(1);
  }
}

// Modelin etkinlik hakkında söyleyebileceği her şey sunucunun bilgi bankasından okunur.
const [event, tiers, campaigns] = await Promise.all([api.knowledge(), api.tiers(), api.campaigns()]);
const llm = new Llm({ onUsage: (usage) => store.logLlmCall(Number(store.getMeta("day") ?? 0), usage) });
const brain = new LlmBrain(llm, { event, tiers, campaigns });
// Bilgi bankasındaki rakamlar (iade yüzdesi gibi) müşteriye söylenebilir.
const kbText = (event.faq ?? []).map((f) => f.answer).join("\n");
const knownNumbers = { amounts: findMoney(kbText).map((m) => ({ value: m.value, currency: m.currency })), percents: findPercents(kbText) };
const deps: Deps = {
  api,
  store,
  brain,
  policy: loadPolicy(),
  totalDays: 21,
  catalog: { tiers, campaigns, now: new Date() },
  knownNumbers,
  // Aynı anda işlenen müşteri sayısı. Sunucu "TEAM_BUSY" ya da model kota hatası veriyorsa düşürün.
  concurrency: Number(process.env.CONCURRENCY ?? 8),
};

console.log(`Agent başladı · model sağlayıcısı ${llm.provider} · prompt sürümü ${brain.version} · ${tiers.length} bilet, ${campaigns.length} kampanya · ${once ? "tek tur" : `her ${pollSeconds} sn`}`);

for (;;) {
  const started = Date.now();
  try {
    const summary = await runDay(deps, { stopFile, onlyLeads });
    store.setMeta("day", String(summary.day));
    const remaining = client.rateLimit["x-ratelimit-remaining"];
    console.log(
      `${new Date().toISOString().slice(11, 19)} gün ${summary.day}: ${summary.events} olay, ${summary.calls} görüşme, ${summary.sent} mesaj gönderildi, ` +
        `${summary.cancelled} iptal, ${summary.failed} başarısız` +
        (remaining ? ` · kalan kota ${remaining}` : "") +
        (summary.added ? ` · ${summary.added} YENİ MÜŞTERİ listeye eklendi` : "") +
        (summary.held ? ` · ${summary.held} müşteri sona bırakıldı (bileti tükendi)` : "") +
        (summary.repaired ? ` · ${summary.repaired} müşterinin sipariş kaydı onarıldı` : "") +
        (summary.halted ? ` · DURDU: ${summary.halted}` : ""),
    );
    for (const error of summary.errors) console.log(`  hata: ${error}`);
    // Hazır ilk mesaj sürümlerinin sonuçları: "vazgeçti" oranı yüksek olan sürüm playbook.yaml'dan silinir.
    for (const s of firstTouchStats(store.leadIds().map((id) => store.getLead(id)))) {
      console.log(`  ilk mesaj "${s.variant}": ${s.sent} gönderildi, ${s.replied} cevap, ${s.typeLearned} tipi öğrenildi, ${s.ordered} sipariş, ${s.stopped} vazgeçti`);
    }
  } catch (error) {
    // Kimlik, bakiye ya da ağ hatası: bu tur atlanır, sonraki turda yeniden denenir. Kuyruk yerinde durur.
    console.error(`Tur tamamlanamadı: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (once) break;
  await new Promise((resolve) => setTimeout(resolve, Math.max(1000, pollSeconds * 1000 - (Date.now() - started))));
}
