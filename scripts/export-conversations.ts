// Agent'ın hafızasındaki konuşmaları okunur dosyalara döker.
//
//   npm run export:conversations
//
// Çıktı (sonuclar/ klasörü, depoya girer):
//   canli-konusmalar.jsonl   her satır bir müşteri: tip, sonuç, teklif, sipariş ve bütün konuşma
//   CANLI-KONUSMALAR.md      özet tablo ve her sonuç türünden örnek konuşmalar
//
// Hafıza dosyası yalnızca okunur; agent çalışırken de çalıştırılabilir. Sandbox'taki bütün müşteriler yapaydır
// (ad, e-posta ve telefon uydurmadır); dökümde anahtar ya da gerçek kişi verisi yoktur.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..");
const dbPath = process.env.AGENT_DB ?? join(root, "data", "agent.db");
const outDir = join(root, "sonuclar");
const perOutcome = Number(process.env.SAMPLES ?? 8);

const db = new DatabaseSync(dbPath, { readOnly: true });
type Row = Record<string, string | number | null>;
const all = (sql: string) => db.prepare(sql).all() as Row[];

const quotes = new Map<string, { tier: string; amount: number; campaign?: string }[]>();
for (const row of all("SELECT lead_id, data FROM quotes ORDER BY rowid")) {
  const q = JSON.parse(String(row.data)) as { tierName?: string; ticketType?: string; amount?: number; campaignCode?: string };
  const list = quotes.get(String(row.lead_id)) ?? [];
  list.push({ tier: q.tierName ?? q.ticketType ?? "?", amount: Number(q.amount ?? 0), ...(q.campaignCode ? { campaign: q.campaignCode } : {}) });
  quotes.set(String(row.lead_id), list);
}
const orders = new Map(all("SELECT lead_id, id, state, evidence FROM orders").map((o) => [String(o.lead_id), { id: String(o.id), state: String(o.state), evidence: String(o.evidence) }]));

type Turn = { who: "müşteri" | "agent"; channel: string; text: string; action?: string; rule?: string };
const turns = new Map<string, Turn[]>();
// Gönderilmemiş (kuyrukta bekleyen, iptal edilen, sunucunun reddettiği) mesajlar müşteriye ulaşmadı: döküme girmez.
for (const m of all("SELECT lead_id, direction, channel, text, action, rule_id, status FROM messages WHERE status IN ('call', 'sent', 'handled', 'received') ORDER BY id")) {
  const text = String(m.text);
  if (text === "[sesli görüşme]") continue;
  const list = turns.get(String(m.lead_id)) ?? [];
  list.push({ who: m.direction === "in" ? "müşteri" : "agent", channel: String(m.channel), text, ...(m.action ? { action: String(m.action) } : {}), ...(m.rule_id ? { rule: String(m.rule_id) } : {}) });
  turns.set(String(m.lead_id), list);
}

const OUTCOME: Record<string, string> = { ordered: "sipariş", lost: "vazgeçti", quoted: "teklif verildi, karar yok", discovered: "konuşuldu, teklif yok", new: "henüz aranmadı" };
type Record_ = { id: string; name?: string; segment?: string; country?: string; outcome: string; quotes: { tier: string; amount: number; campaign?: string }[]; order?: { id: string; state: string; evidence: string }; turns: Turn[] };
const records: Record_[] = [];
for (const row of all("SELECT id, stage, data FROM leads ORDER BY id")) {
  const lead = JSON.parse(String(row.data)) as { name?: string; segment?: string; country?: string; facts?: { segment?: string } };
  const conversation = turns.get(String(row.id)) ?? [];
  if (conversation.length === 0) continue;
  records.push({
    id: String(row.id),
    name: lead.name,
    segment: lead.segment ?? lead.facts?.segment,
    country: lead.country,
    outcome: OUTCOME[String(row.stage)] ?? String(row.stage),
    quotes: quotes.get(String(row.id)) ?? [],
    order: orders.get(String(row.id)),
    turns: conversation,
  });
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "canli-konusmalar.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n");

// ---- okunur özet -----------------------------------------------------------
const CHANNEL: Record<string, string> = { voice: "sesli", whatsapp: "WhatsApp", email: "e-posta" };
const SEGMENT: Record<string, string> = { founder: "kurucu", investor: "yatırımcı", operator: "profesyonel", student: "öğrenci" };
const count = (key: (r: Record_) => string) => {
  const c = new Map<string, number>();
  for (const r of records) c.set(key(r), (c.get(key(r)) ?? 0) + 1);
  return c;
};
const byOutcome = count((r) => r.outcome);
const segments = ["founder", "investor", "operator", "student"];
const outcomes = ["sipariş", "teklif verildi, karar yok", "konuşuldu, teklif yok", "vazgeçti"];
const cell = count((r) => `${r.segment}|${r.outcome}`);

const lines: string[] = [
  "# Canlı çalışma: müşteri konuşmaları",
  "",
  `Bu dosya \`npm run export:conversations\` ile agent'ın hafızasından üretildi (${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC).`,
  "Konuşmalar gerçek sandbox'ta, agent ile yapay müşteriler arasında geçti; hiçbir satır düzeltilmedi.",
  `Bütün konuşmalar (${records.length} müşteri) \`canli-konusmalar.jsonl\` dosyasında; burada her sonuç türünden ${perOutcome} örnek var.`,
  "",
  "## Özet",
  "",
  `| Tip | ${outcomes.join(" | ")} | Toplam |`,
  `|---|${outcomes.map(() => "---").join("|")}|---|`,
  ...segments.map((s) => {
    const row = outcomes.map((o) => cell.get(`${s}|${o}`) ?? 0);
    return `| ${SEGMENT[s]} | ${row.join(" | ")} | ${row.reduce((a, b) => a + b, 0)} |`;
  }),
  `| **Toplam** | ${outcomes.map((o) => byOutcome.get(o) ?? 0).join(" | ")} | ${records.length} |`,
  "",
];

// Örnekler: her sonuç türünde tipler sırayla dönsün ki tek bir tip örnekleri doldurmasın.
for (const outcome of outcomes) {
  const pool = records.filter((r) => r.outcome === outcome);
  if (pool.length === 0) continue;
  const picked: Record_[] = [];
  for (let i = 0; picked.length < Math.min(perOutcome, pool.length); i++) {
    const candidates = pool.filter((r) => r.segment === segments[i % segments.length] && !picked.includes(r));
    const next = candidates[Math.floor(i / segments.length) * 7 % Math.max(1, candidates.length)] ?? pool.find((r) => !picked.includes(r));
    if (next && !picked.includes(next)) picked.push(next);
    if (i > perOutcome * 8) break;
  }
  lines.push(`## Sonuç: ${outcome} (${pool.length} müşteri)`, "");
  for (const r of picked) {
    const quote = r.quotes.at(-1);
    lines.push(
      `### ${r.id} · ${SEGMENT[r.segment ?? ""] ?? "tip bilinmiyor"} · ${r.country ?? "ülke bilinmiyor"}`,
      "",
      quote ? `Son teklif: ${quote.tier}, $${quote.amount}${quote.campaign ? ` (${quote.campaign})` : ""}${r.order ? ` · sipariş: ${r.order.state}` : ""}` : "Teklif verilmedi.",
      "",
    );
    for (const t of r.turns) lines.push(`**${t.who === "agent" ? "Agent" : "Müşteri"}** (${CHANNEL[t.channel] ?? t.channel}): ${t.text.replace(/\s*\n+\s*/g, " ")}`, "");
  }
}
writeFileSync(join(outDir, "CANLI-KONUSMALAR.md"), lines.join("\n"));
console.log(`${records.length} müşterinin konuşması yazıldı: sonuclar/canli-konusmalar.jsonl, sonuclar/CANLI-KONUSMALAR.md`);
for (const o of outcomes) console.log(`  ${o}: ${byOutcome.get(o) ?? 0}`);
