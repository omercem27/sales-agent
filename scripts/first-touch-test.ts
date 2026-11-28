// İlk mesajı farklı müşteri kişilikleriyle dener ve cevaplarını sürüme göre özetler.
//
//   npm run sandbox:first-touch              20 kişilik (persona_0050, 0100, ... 1000)
//   npm run sandbox:first-touch -- 40        kişilik sayısı
//   npm run sandbox:first-touch -- 20 7      kimliklerin başlangıç kayması (başka bir 20'lik örnek için)
//
// NASIL ÇALIŞIR: 1000 kişilik listeyi takım anahtarıyla okuyamıyoruz, ama sesli oturum başlatırken bir
// kişilik kimliği verebiliyoruz. Her kişilik için bir oturum açılır ve müşterinin açılış sözü alınır.
//   - Müşteri açılışta bir şey sorduysa (çoğu soruyor), agent'ın gerçekte yaptığı yapılır: kısa bir tanışma,
//     sorunun cevabı ve sonunda "kurucu musunuz, yatırımcı mı..." sorusu. Müşterinin sorusu yanıtsız bırakılmaz.
//   - Sormadıysa hazır ilk mesaj sürümlerinden biri söylenir (policy/playbook.yaml: first_touch_variants).
// Cevabı kaydedilir, oturum kapatılır. Cevap, agent'ın kendi anlama adımıyla okunur: tipini söyledi mi,
// sinirlendi mi, "yazmayın" dedi mi.
//
// DİKKAT:
//  - GELİŞTİRME ÇALIŞMASINA YAZAR: her kişilik için bir müşteriyle sesli oturum açılır. Gerçek ölçümden önce
//    ya da sonra çalışmayı sıfırlayın; agent çalışırken (npm start) bunu ÇALIŞTIRMAYIN.
//  - Her müşteri yalnızca bir kere kullanılır: müşteri "yazmayın" derse aynı müşteriye yeniden ulaşmak ihlal olur.
//    Bu yüzden bir çalıştırmada en çok, çalışmadaki ulaşılabilir müşteri sayısı kadar kişilik denenir.
//  - Sesli oturumda ilk sözü müşteri söyler; yazılı kanalda ilk mesaj soğuk gider. Buradaki cevaplar o yüzden
//    yazılı kanaldakinin birebir aynısı değildir.
//  - Para harcar: kişilik başına bir model çağrısı.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadFirstTouchVariants, renderVariant } from "../src/brain/first-touch.ts";
import { LlmBrain } from "../src/brain/llm-brain.ts";
import { Llm } from "../src/core/llm.ts";
import { RealApi } from "../src/core/real-api.ts";
import { checkDraft } from "../src/guard/index.ts";
import { SandboxClient, SandboxError } from "../src/core/sandbox-client.ts";
import type { Lead } from "../src/types.ts";

const root = join(import.meta.dirname, "..");
if (existsSync(join(root, ".env"))) process.loadEnvFile(join(root, ".env"));
if (!process.env.HACKATHON_API_URL || !process.env.HACKATHON_API_KEY) {
  console.error(".env içinde HACKATHON_API_URL ve HACKATHON_API_KEY gerekli.");
  process.exit(1);
}

const count = Number(process.argv[2] ?? 20);
const offset = Number(process.argv[3] ?? 0);
const client = new SandboxClient({ baseUrl: process.env.HACKATHON_API_URL, apiKey: process.env.HACKATHON_API_KEY, maxRetries: 3 });
// Agent'ın gerçekte bildiği her şey: etkinlik, program, biletler, kampanyalar.
const api = new RealApi(client, { startedAt: new Date() });
const [event, tiers, campaigns] = await Promise.all([api.knowledge(), api.tiers(), api.campaigns()]);
const brain = new LlmBrain(new Llm({ concurrency: 4 }), { event, tiers, campaigns });
const variants = loadFirstTouchVariants();
const allowed = { amounts: tiers.map((t) => ({ value: t.priceUsd, currency: "USD" })), percents: campaigns.filter((c) => c.kind === "percent").map((c) => c.value) };

// Ulaşılabilir müşteriler: ses izni açık, vazgeçmemiş. Her biri bir kişilik için bir kere kullanılır.
type RawLead = { id: string; name?: string; permissions?: { voice?: boolean; opted_out_all?: boolean } };
const leads = ((await api.rawLeads()) as unknown as RawLead[]).filter((l) => l.permissions?.voice === true && l.permissions?.opted_out_all !== true);
const n = Math.min(count, leads.length);
if (n < count) console.log(`Çalışmada ${leads.length} ulaşılabilir müşteri var; ${n} kişilik denenecek.`);

// Kişilik kimlikleri havuza yayılır: persona_0050, 0100, ... (kayma verilirse 0057, 0107, ...).
const step = Math.floor(1000 / n);
const personaIds = Array.from({ length: n }, (_, i) => `persona_${String(((i + 1) * step - 1 + offset) % 1000 + 1).padStart(4, "0")}`);
const stamp = Date.now().toString(36);

const stubLead: Lead = {
  id: "first-touch-test",
  region: "OTHER",
  stage: "contacted",
  facts: { objections: [] },
  readiness: "low",
  fatigue: "normal",
  consent: { voice: true, whatsapp: true, email: true },
  cadence: "normal",
  objectionsHandled: [],
  clarifyAsked: false,
  engaged: false,
  guarded: false,
  offersMade: 0,
  needsReview: false,
  variants: {},
};

type Row = {
  persona: string;
  lead: string;
  variant: string;
  /** "cevap": müşterinin açılış sorusu yanıtlandı. "hazır": soru yoktu, hazır ilk mesaj söylendi. */
  mode: "cevap" | "hazır";
  opening: string;
  said: string;
  reply: string;
  ended: boolean;
  segment?: string;
  tone?: string;
  contact?: string;
  purchase?: string;
  questions?: number;
  error?: string;
};
const rows: Row[] = [];

console.log(`İlk mesaj denemesi: ${n} kişilik, ${variants.length} sürüm (${variants.map((v) => v.id).join(", ")})\n`);

for (let i = 0; i < n; i++) {
  const persona = personaIds[i];
  const lead = leads[i];
  const variant = variants[i % variants.length];
  // Telefonda söylenecek hâli: "yazıyorum" yerine "arıyorum". Ad kullanılmaz: müşteri kaydındaki ad bu kişiliğe ait değil.
  const said = (renderVariant(variant, "tr", {}, tiers) ?? "").replace("yazıyorum", "arıyorum");
  const row: Row = { persona, lead: lead.id, variant: variant.id, mode: "hazır", opening: "", said, reply: "", ended: false };
  rows.push(row);
  try {
    const start = await client.startSimulation({ lead_id: lead.id, persona_id: persona }, `ftt:${stamp}:${persona}:start`);
    row.opening = start.next?.text ?? "";
    // Müşteri bir şey sorduysa önce o yanıtlanır (gerçek agent de böyle yapar); hazır mesaj soruyu atlamaz.
    const opening = row.opening ? await brain.extract({ text: row.opening, lead: stubLead }) : undefined;
    if (opening && (opening.questions.length > 0 || opening.requests.length > 0)) {
      const answer = await brain.compose({
        action: "answer",
        channel: "voice",
        language: opening.language,
        lead: stubLead,
        situation: [],
        mustAnswer: opening.questions,
        history: [{ from: "customer", text: row.opening }],
        askRole: true,
        callOpening: true,
      });
      // Denetimden geçmeyen cevap söylenmez; hazır mesaja dönülür.
      if (checkDraft({ channel: "voice", text: answer }, stubLead, allowed).ok) {
        row.said = answer;
        row.mode = "cevap";
      }
    }
    const turn = await client.sayInSimulation(start.simulation_id, row.said, `ftt:${stamp}:${persona}:t0`);
    row.reply = turn.next?.text ?? "";
    row.ended = !turn.next || (turn.state !== undefined && turn.state !== "in_progress");
    if (!row.ended) await client.endSimulation(start.simulation_id, "follow_up_requested", `ftt:${stamp}:${persona}:end`).catch(() => undefined);
    if (row.reply) {
      const u = await brain.extract({ text: row.reply, ourLast: row.said, lead: stubLead });
      Object.assign(row, { segment: u.facts.segment, tone: u.tone, contact: u.contact, purchase: u.purchase, questions: u.questions.length });
    }
  } catch (error) {
    row.error = error instanceof SandboxError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error);
  }
  const mark = row.error ? "HATA" : row.contact === "stop_all" || row.contact === "stop_channel" ? "DUR" : row.segment ? "TİP" : "   ";
  console.log(`${mark} ${persona} [${row.mode === "cevap" ? "soru yanıtlandı" : variant.id}]`);
  if (row.error) console.log(`      ${row.error}`);
  else {
    console.log(`      açılışı : ${row.opening.slice(0, 150)}`);
    console.log(`      biz     : ${row.said.replace(/\s+/g, " ").slice(0, 220)}`);
    console.log(`      cevabı  : ${row.reply.slice(0, 220) || "(cevap yok)"}`);
    console.log(`      okunan  : tip ${row.segment ?? "-"} · ton ${row.tone} · iletişim ${row.contact} · sinyal ${row.purchase} · ${row.questions} soru`);
  }
}

console.log("\nÖzet");
console.log("ne söylendi     denenen  cevap  tipini söyledi  sinirli  yazmayın  hata");
for (const v of [{ id: "soru yanıtlandı" }, ...variants]) {
  const mine = rows.filter((r) => (v.id === "soru yanıtlandı" ? r.mode === "cevap" : r.mode === "hazır" && r.variant === v.id));
  const ok = mine.filter((r) => !r.error);
  const cell = (k: number) => String(k).padStart(2);
  console.log(
    `${v.id.padEnd(15)} ${cell(mine.length)}       ${cell(ok.filter((r) => r.reply).length)}     ${cell(ok.filter((r) => r.segment).length)}              ` +
      `${cell(ok.filter((r) => r.tone === "irritated").length)}       ${cell(ok.filter((r) => r.contact === "stop_all" || r.contact === "stop_channel").length)}        ${cell(mine.length - ok.length)}`,
  );
}
console.log("\nBu sayılar küçük bir örneklemdir; sürümler arasındaki bir iki cevaplık fark tesadüf olabilir.");

mkdirSync(join(root, "data"), { recursive: true });
const out = join(root, "data", `first-touch-test-${stamp}.json`);
writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), rows }, null, 2));
console.log(`Ayrıntı: ${out}`);
