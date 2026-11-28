// Karar tablosunun özetini yazdırır: npm run policy:check
// Tabloyu düzenledikten sonra hızlı bir bakış için. Asıl doğrulama: npm test

import { layerOf, loadPolicy } from "../src/brain/policy.ts";

const policy = loadPolicy();
const layerNames: Record<number, string> = {
  0: "Temizlik",
  1: "İzin",
  2: "Taahhüt",
  3: "Açık istek",
  4: "Anlaşılmayan mesaj",
  5: "Satış ilerlemesi",
  9: "Varsayılan",
};

console.log(`Karar tablosu sürüm ${policy.version}: geçerli`);
console.log(
  `${policy.rules.length} kural, ${Object.keys(policy.dimensions).length} boyut, ${Object.keys(policy.actions).length} aksiyon\n`,
);

for (const [layer, name] of Object.entries(layerNames)) {
  const rules = policy.rules.filter((r) => layerOf(r.id) === Number(layer));
  console.log(`Katman ${layer} — ${name} (${rules.length})`);
  for (const r of rules) {
    console.log(`  ${r.id.padEnd(6)} ${(r.continue ? "(devam)" : r.do!).padEnd(17)} ${r.name}`);
  }
}
