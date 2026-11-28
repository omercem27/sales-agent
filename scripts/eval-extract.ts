// Anlama adımını gerçek modelle ölçer: eval/extract-cases.yaml içindeki her mesajı okutur,
// sonucu beklenenle karşılaştırır.
//
//   npm run eval:extract              bütün örnekler
//   npm run eval:extract -- T004      tek örnek
//   npm run eval:extract -- --show    kalan örneklerde modelin doldurduğu formu da göster
//   npm run eval:extract -- --set=holdout   prompt ayarlanırken bakılmayan kontrol seti
//   npm run eval:extract -- --runs=3  seti üç kere çalıştır; hangi hatanın kalıcı olduğunu gösterir
//
// HER ÇALIŞTIRMA PARA HARCAR: örnek başına bir model çağrısı. .env içinde bir model anahtarı gerekir.
// prompts/extract.md her değiştiğinde çalıştırın; puan düşerse değişiklik bir şeyi bozmuştur.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { type ExtractCase, scoreCase } from "../eval/score.ts";
import { LlmBrain } from "../src/brain/llm-brain.ts";
import { SEED_CAMPAIGNS, SEED_EVENT, SEED_TIERS } from "../eval/seed.ts";
import { Llm, type LlmUsage, MODELS } from "../src/core/llm.ts";
import { stripQuoted } from "../src/guard/index.ts";
import type { Lead, Quote } from "../src/types.ts";

const root = join(import.meta.dirname, "..");
if (existsSync(join(root, ".env"))) process.loadEnvFile(join(root, ".env"));
if (!process.env.ANTHROPIC_API_KEY && !process.env.OPENAI_API_KEY && !process.env.GEMINI_API_KEY) {
  console.error("Model anahtarı bulunamadı. .env içine ANTHROPIC_API_KEY ya da OPENAI_API_KEY (ve OPENAI_MODEL) yazın.");
  process.exit(1);
}

// Seçenekler: --show kalan örneklerde modelin doldurduğu formu basar; --runs=3 seti birkaç kere çalıştırır
// (model aynı mesaja her seferinde aynı cevabı vermez; tek çalıştırma yanıltabilir).
const args = process.argv.slice(2);
const only = args.find((a) => !a.startsWith("--"));
const show = args.includes("--show");
const runs = Number(args.find((a) => a.startsWith("--runs="))?.split("=")[1] ?? 1);
// --set=holdout: prompt ayarlanırken bakılmayan kontrol seti (eval/extract-holdout.yaml).
const set = args.find((a) => a.startsWith("--set="))?.split("=")[1] ?? "cases";
const { cases } = parse(readFileSync(join(root, "eval", `extract-${set}.yaml`), "utf8")) as { cases: ExtractCase[] };
const selected = only ? cases.filter((c) => c.id === only) : cases;

const usage: LlmUsage[] = [];
const brain = new LlmBrain(new Llm({ concurrency: 4, onUsage: (u) => usage.push(u) }), {
  event: SEED_EVENT,
  tiers: SEED_TIERS,
  campaigns: SEED_CAMPAIGNS,
});

const lead: Lead = {
  id: "eval",
  region: "US",
  stage: "contacted",
  facts: { objections: [] },
  readiness: "mid",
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
// Örneklerde teklifin ayrıntısı yok; "geçerli bir teklif var" bilgisini taşıyan bir yer tutucu.
const quote: Quote = {
  id: "q",
  leadId: "eval",
  ticketType: "pass_founder",
  tierName: "Founder Pass",
  quantity: 1,
  amount: 231.2,
  baseAmount: 289,
  campaignCode: "EARLY20",
  currency: "USD",
  status: "active",
};

console.log(`Model: ${MODELS.extract} · prompt sürümü ${brain.version} · ${selected.length} örnek\n`);

const totals: { cases: number; fields: number }[] = [];
const failCounts = new Map<string, number>();
let fieldsTotal = 0;

for (let run = 1; run <= runs; run++) {
  const results = await Promise.all(
    selected.map(async (c) => {
      const ourLast = c.context.our_last;
      const text = stripQuoted(c.message, ourLast ? [ourLast] : []);
      const understanding = await brain.extract({ text, ourLast, quote: c.context.quote === "active" ? quote : undefined, lead });
      return { c, understanding, fields: scoreCase(c.expect, understanding) };
    }),
  ).catch((error) => {
    // Kimlik ya da bakiye hatasında yığın dökümü yerine okunur bir mesaj.
    console.error(`Model çağrısı başarısız: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });

  if (runs > 1) console.log(`--- Tur ${run} / ${runs}`);
  let fieldsOk = 0;
  let casesOk = 0;
  fieldsTotal = 0;
  for (const { c, fields, understanding } of results) {
    const failed = fields.filter((f) => !f.ok);
    fieldsOk += fields.length - failed.length;
    fieldsTotal += fields.length;
    if (failed.length === 0) casesOk++;
    console.log(`${failed.length === 0 ? "GEÇTİ" : "KALDI"}  ${c.id}  ${c.message.trim().split("\n").at(-1)!.slice(0, 60)}`);
    for (const f of failed) {
      console.log(`         ${f.field}: beklenen ${JSON.stringify(f.expected)}, çıkan ${JSON.stringify(f.actual)}`);
      const key = `${c.id} ${f.field}`;
      failCounts.set(key, (failCounts.get(key) ?? 0) + 1);
    }
    if (show && failed.length > 0) console.log(`         form: ${JSON.stringify(understanding)}`);
  }
  totals.push({ cases: casesOk, fields: fieldsOk });
  console.log(`\nÖrnek: ${casesOk}/${results.length} tam doğru · alan: ${fieldsOk}/${fieldsTotal}\n`);
}

if (runs > 1) {
  console.log(`Turlar: ${totals.map((t) => `${t.fields}/${fieldsTotal}`).join(", ")}`);
  console.log("Kalan alanlar (kaç turda kaldı):");
  for (const [key, count] of [...failCounts].sort((a, b) => b[1] - a[1])) console.log(`  ${count}/${runs}  ${key}`);
}

const tokensIn = usage.reduce((s, u) => s + u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens, 0);
const tokensOut = usage.reduce((s, u) => s + u.outputTokens, 0);
const cached = usage.reduce((s, u) => s + u.cacheReadTokens, 0);
const avgMs = Math.round(usage.reduce((s, u) => s + u.ms, 0) / Math.max(usage.length, 1));
console.log(`Kullanım: ${tokensIn} girdi (${cached} önbellekten), ${tokensOut} çıktı token · çağrı başına ${avgMs} ms`);
if (totals.some((t) => t.cases < selected.length)) process.exitCode = 1;
