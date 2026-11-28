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
// HACKATHON_STARTED_AT (yarışmanın başladığı an, ISO biçiminde; verilmezse ilk çalıştırma anı).

import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { LlmBrain } from "../src/brain/llm-brain.ts";
import { loadPolicy } from "../src/brain/policy.ts";
import { Store } from "../src/core/db.ts";
import { Llm } from "../src/core/llm.ts";
import { runDay } from "../src/core/loop.ts";
import { firstTouchStats } from "../src/brain/first-touch.ts";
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

const once = process.argv.includes("--once");
const pollSeconds = Number(process.env.POLL_SECONDS ?? 60);
const stopFile = join(root, "STOP");

mkdirSync(join(root, "data"), { recursive: true });
const store = new Store(join(root, "data", "agent.db"));

// Gün sayacı yarışmanın başlangıcından hesaplanır ve yeniden başlatmalarda değişmez.
const startedAt = process.env.HACKATHON_STARTED_AT ?? store.getMeta("started_at") ?? new Date().toISOString();
store.setMeta("started_at", startedAt);

const client = new SandboxClient({ baseUrl: process.env.HACKATHON_API_URL!, apiKey: process.env.HACKATHON_API_KEY! });
const api = new RealApi(client, { startedAt: new Date(startedAt) });

// Modelin etkinlik hakkında söyleyebileceği her şey sunucunun bilgi bankasından okunur.
const [event, tiers, campaigns] = await Promise.all([api.knowledge(), api.tiers(), api.campaigns()]);
const llm = new Llm({ onUsage: (usage) => store.logLlmCall(Number(store.getMeta("day") ?? 0), usage) });
const brain = new LlmBrain(llm, { event, tiers, campaigns });
const deps: Deps = {
  api,
  store,
  brain,
  policy: loadPolicy(),
  totalDays: 21,
  catalog: { tiers, campaigns, now: new Date() },
  // Aynı anda işlenen müşteri sayısı. Sunucu "TEAM_BUSY" ya da model kota hatası veriyorsa düşürün.
  concurrency: Number(process.env.CONCURRENCY ?? 8),
};

console.log(`Agent başladı · model sağlayıcısı ${llm.provider} · prompt sürümü ${brain.version} · ${tiers.length} bilet, ${campaigns.length} kampanya · ${once ? "tek tur" : `her ${pollSeconds} sn`}`);

for (;;) {
  const started = Date.now();
  try {
    const summary = await runDay(deps, { stopFile });
    store.setMeta("day", String(summary.day));
    const remaining = client.rateLimit["x-ratelimit-remaining"];
    console.log(
      `${new Date().toISOString().slice(11, 19)} gün ${summary.day}: ${summary.events} olay, ${summary.calls} görüşme, ${summary.sent} mesaj gönderildi, ` +
        `${summary.cancelled} iptal, ${summary.failed} başarısız` +
        (remaining ? ` · kalan kota ${remaining}` : "") +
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
