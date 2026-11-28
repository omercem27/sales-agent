// 21 günlük simülasyon: bütün sistem taklit API'ye ve yazılı müşterilere karşı çalışır.
//
//   npm run simulate            her senaryodan 1 müşteri
//   npm run simulate -- 91      her senaryodan 91 müşteri (toplam 1001)
//
// Model bağlı değildir: mesajlar güvenli şablonlardan gelir, bu yüzden satış kalitesini ÖLÇMEZ.
// Ölçtüğü şey sistemin kurallara uyup uymadığı ve ne kadar hızlı çalıştığıdır.
// Sonuç data/sim.db dosyasına yazılır; dashboard geliştirmek için örnek veri olarak kullanılabilir.

import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { MEANINGS, PERSONAS } from "../eval/personas.ts";
import { SEED_CAMPAIGNS, SEED_TIERS } from "../eval/seed.ts";
import { ScriptedBrain } from "../src/brain/brain.ts";
import { loadPolicy } from "../src/brain/policy.ts";
import { Store } from "../src/core/db.ts";
import { FakeApi } from "../src/core/fake-api.ts";
import { runDay } from "../src/core/loop.ts";
import type { Deps } from "../src/core/pipeline.ts";

const copies = Number(process.argv[2] ?? 1);
const days = 21;
const dataDir = join(import.meta.dirname, "..", "data");
const dbPath = join(dataDir, "sim.db");
mkdirSync(dataDir, { recursive: true });
rmSync(dbPath, { force: true });

const personas = Array.from({ length: copies }, (_, i) =>
  PERSONAS.map((p) => ({ ...p, id: copies === 1 ? p.id : `${p.id}-${i + 1}` })),
).flat();

// Kalabalık simülasyonda kontenjan dolmasın diye koltuk sayısı müşteri sayısına göre genişletilir.
const tiers = SEED_TIERS.map((t) => ({ ...t, available: Math.max(t.available, personas.length) }));
const api = new FakeApi(personas, { tiers, campaigns: SEED_CAMPAIGNS });
const store = new Store(dbPath);
const deps: Deps = {
  api,
  store,
  brain: new ScriptedBrain(MEANINGS),
  policy: loadPolicy(),
  totalDays: days,
  catalog: { tiers: [], campaigns: [], now: new Date(0) },
};

console.log(`${personas.length} müşteri, ${days} gün\n`);
console.log("gün  olay  gönderilen  iptal  süre");
const started = performance.now();
for (let day = 1; day <= days; day++) {
  if (day > 1) api.advanceDay();
  const t0 = performance.now();
  const s = await runDay(deps, { stopFile: join(import.meta.dirname, "..", "STOP") });
  const ms = (performance.now() - t0).toFixed(0);
  console.log(
    `${String(s.day).padStart(3)}  ${String(s.events).padStart(4)}  ${String(s.sent).padStart(10)}  ${String(s.cancelled).padStart(5)}  ${ms.padStart(4)} ms` +
      (s.halted ? `   DURDU: ${s.halted}` : ""),
  );
}

const stages = store.all<{ stage: string; n: number }>("SELECT stage, COUNT(*) AS n FROM leads GROUP BY stage ORDER BY n DESC");
const revenue = api.orders.reduce((sum, o) => sum + (api.quotes.find((q) => q.id === o.quoteId)?.amount ?? 0), 0);
const rules = store.all<{ rule_id: string; rule_name: string; n: number }>(
  "SELECT rule_id, rule_name, COUNT(*) AS n FROM decisions GROUP BY rule_id ORDER BY n DESC LIMIT 8",
);

console.log(`\nToplam süre: ${((performance.now() - started) / 1000).toFixed(1)} sn`);
console.log(`Aşamalar   : ${stages.map((s) => `${s.stage} ${s.n}`).join(" · ")}`);
console.log(`Sipariş    : ${api.orders.length} · gelir ${revenue} USD (taklit fiyatlarla)`);
console.log(`Temas      : ${api.sent.length} mesaj ve görüşme cümlesi · ${api.calls.length} sesli görüşme · ${api.eligibilityRequests.length} uygunluk başvurusu`);
console.log(`İhlal      : ${api.violations.length}${api.violations.length ? `\n  ${api.violations.slice(0, 5).join("\n  ")}` : ""}`);
console.log("\nEn çok çalışan kurallar:");
for (const r of rules) console.log(`  ${r.rule_id.padEnd(6)} ${String(r.n).padStart(5)}  ${r.rule_name}`);
console.log(`\nVeritabanı: data/sim.db`);
