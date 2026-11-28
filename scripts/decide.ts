// Karar tablosunu elle denemek için: bir durum ver, hangi kuralın çalıştığını gör.
//
//   npm run decide -- '{"purchase":"explicit_yes","refers_to_quote":"this_quote","quote":"active"}'
//   npm run decide -- '{"event":"day_tick","stage":"new"}' "Gönderilecek mesaj taslağı"
//
// Yazılmayan boyutlar policy/tests.yaml içindeki varsayılanları alır.
// İkinci argüman verilirse taslak denetimden de geçirilir (deneme teklifi: 500 USD, indirim yok).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { decide, loadPolicy, type State } from "../src/brain/policy.ts";
import { checkDraft, detectStopRequest } from "../src/guard/index.ts";

// Üçüncü argüman: sunucudan gelmiş sayılacak tutarlar, virgülle (varsayılan "500").
const [stateJson = "{}", draftText, amountsArg = "500"] = process.argv.slice(2);
const amounts = amountsArg.split(",").map((v) => ({ value: Number(v), currency: "USD" }));

const policy = loadPolicy();
const { defaults } = parse(
  readFileSync(join(import.meta.dirname, "..", "policy", "tests.yaml"), "utf8"),
) as { defaults: State };

const overrides = JSON.parse(stateJson) as State;
const decision = decide(policy, { ...defaults, ...overrides });

console.log(`Durum      : ${JSON.stringify(overrides)}`);
for (const e of decision.effects.filter((e) => e.ruleId !== decision.ruleId)) {
  console.log(`Önce       : ${e.ruleId} kaydı güncelledi ${JSON.stringify(e.effects)}`);
}
console.log(`Kural      : ${decision.ruleId} — ${decision.ruleName}`);
console.log(`Katman     : ${decision.layer} (${decision.layer === 5 ? "model seçer" : "kesin kural"})`);
console.log(`Karar      : ${decision.action}`);
if (decision.allowed.length > 1) console.log(`Seçenekler : ${decision.allowed.join(", ")}`);
const own = decision.effects.find((e) => e.ruleId === decision.ruleId);
if (own) console.log(`Etki       : ${JSON.stringify(own.effects)}`);
if (decision.verify) console.log(`Ek kontrol : ${decision.verify}`);

if (draftText) {
  const result = checkDraft(
    { channel: "whatsapp", text: draftText },
    { consent: { voice: true, whatsapp: true, email: true } },
    { amounts, percents: [] },
  );
  console.log(`Denetim    : ${result.ok ? "geçti" : `ENGELLENDİ (${result.rule}) ${result.detail}`}`);
  const stop = detectStopRequest(draftText);
  if (stop) console.log(`Not        : metinde "yazmayın" kalıbı var (${stop.matched})`);
}
