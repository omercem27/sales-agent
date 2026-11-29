// Veritabanı: tek doğruluk kaynağı. Agent hafızasında bir şey tutmaz; her adımda buradan okur,
// buraya yazar. Bu sayede istediğimiz an durdurup yeniden başlatabiliriz.
//
// Node'un yerleşik SQLite'ını kullanır; ek kurulum gerekmez.

import { DatabaseSync } from "node:sqlite";
import { publicProfile } from "../brain/profile.ts";
import { initialFromCrm } from "../brain/state.ts";
import type { Channel, Lead, Quote } from "../types.ts";
import type { LeadSeed } from "./api.ts";

/** Kaydedilmiş bir müşteri mesajı. */
export type InboundEvent = { eventId: string; leadId: string; channel: Channel; text: string; day: number };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS leads (
  id      TEXT PRIMARY KEY,
  stage   TEXT NOT NULL,
  data    TEXT NOT NULL,          -- Lead kaydı (JSON)
  profile TEXT NOT NULL           -- API'den gelen persona verisi (JSON)
);

-- İki yönlü bütün konuşma tek tabloda, sırayla. Giden satırlar aynı zamanda gönderim kuyruğudur:
-- önce "pending" olarak yazılır, sonra gönderilir. Çökme olursa aynı anahtarla tekrar denenir.
CREATE TABLE IF NOT EXISTS messages (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  key       TEXT NOT NULL UNIQUE, -- gelen: event_id · giden: Idempotency-Key
  lead_id   TEXT NOT NULL,
  day       INTEGER NOT NULL,     -- gelen: alındığı gün · giden: gönderileceği gün
  direction TEXT NOT NULL,        -- in | out
  channel   TEXT NOT NULL,
  text      TEXT NOT NULL,
  action    TEXT,                 -- giden: hangi aksiyon
  rule_id   TEXT,
  is_reply  INTEGER NOT NULL DEFAULT 0,
  status    TEXT NOT NULL,        -- gelen: received | handled · giden: pending | sent | failed | cancelled
                                  -- call: sesli görüşmenin dökümü (iki yön); sayaçlara girmez
  detail    TEXT,
  understanding TEXT              -- gelen: modelin mesajdan anladığı (JSON)
);
CREATE INDEX IF NOT EXISTS messages_lead ON messages (lead_id, id);
CREATE INDEX IF NOT EXISTS messages_queue ON messages (direction, status, day);

CREATE TABLE IF NOT EXISTS quotes (
  id          TEXT PRIMARY KEY,
  lead_id     TEXT NOT NULL,
  status      TEXT NOT NULL,      -- active | expired
  day         INTEGER NOT NULL,
  data        TEXT NOT NULL       -- sunucudan gelen teklif (JSON): bilet, adet, tutar, kampanya
);

CREATE TABLE IF NOT EXISTS orders (
  id       TEXT PRIMARY KEY,
  lead_id  TEXT NOT NULL UNIQUE,  -- müşteri başına tek sipariş
  quote_id TEXT NOT NULL,
  hold_id  TEXT NOT NULL,
  state    TEXT NOT NULL,         -- confirmed | pending_approval
  day      INTEGER NOT NULL,
  evidence TEXT NOT NULL          -- müşterinin onay cümlesi
);

-- Mesaj dışındaki olaylar (uygunluk kararı vb.) için tekrar kontrolü.
CREATE TABLE IF NOT EXISTS events_seen (key TEXT PRIMARY KEY);

-- Her karar nedeniyle: dashboard, değerlendirici ve jüri sunumu buradan beslenir.
CREATE TABLE IF NOT EXISTS decisions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id     TEXT NOT NULL,
  day         INTEGER NOT NULL,
  trigger     TEXT NOT NULL,      -- event_id ya da "tick"
  rule_id     TEXT NOT NULL,
  rule_name   TEXT NOT NULL,
  action      TEXT NOT NULL,      -- tablonun kararı
  final       TEXT NOT NULL,      -- yükümlülük, sınır ve kapılardan sonra yapılan
  allowed     TEXT NOT NULL,
  blocked_by  TEXT,
  note        TEXT
);
CREATE INDEX IF NOT EXISTS decisions_lead_day ON decisions (lead_id, day);

-- Her model çağrısı: maliyet ve hız takibi için.
CREATE TABLE IF NOT EXISTS llm_calls (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  day           INTEGER NOT NULL,
  kind          TEXT NOT NULL,    -- extract | compose | yes_check
  model         TEXT NOT NULL,
  input_tokens  INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read    INTEGER NOT NULL,
  cache_write   INTEGER NOT NULL,
  ms            INTEGER NOT NULL,
  refused       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export type QueuedMessage = {
  key: string;
  leadId: string;
  day: number;
  channel: Channel;
  text: string;
  action: string;
  ruleId: string;
  isReply: boolean;
};

export type LeadCounters = {
  sentToday: number;
  repliesToday: number;
  sentTotal: number;
  unansweredTouches: number;
  confirmationAsksForQuote: number;
  lastCallSent: boolean;
  lastOutboundDay?: number;
};

const OFFERS = ["quote_and_offer", "requote"];

export class Store {
  readonly db: DatabaseSync;

  /** Dosyayı kapatır (hafıza dosyası değiştirilecekse). */
  close(): void {
    this.db.close();
  }

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }

  // ---- müşteriler ----------------------------------------------------------

  /** API'den gelen müşteriyi ilk kez görüyorsak kaydeder; varsa dokunmaz. */
  addSeed(seed: LeadSeed, hasOrder = seed.crmStage === "booked"): void {
    const lead: Lead = {
      id: seed.id,
      region: seed.region,
      name: seed.name,
      city: seed.city,
      country: seed.country,
      // Dört tipten biri değilse "bilinmiyor": geçersiz bir değer bileti seçtiremez ama "tipi biliniyor" de saydırmaz.
      segment: (["founder", "investor", "operator", "student"] as const).find((s) => s === seed.segment),
      budgetUsd: seed.budgetUsd,
      crmStage: seed.crmStage,
      keyObjection: seed.keyObjection,
      crm: publicProfile(seed.profile),
      ...initialFromCrm(seed.crmStage, hasOrder),
      facts: { objections: [] },
      fatigue: "normal",
      consent: seed.consent,
      cadence: "normal",
      objectionsHandled: [],
      clarifyAsked: false,
      guarded: false,
      offersMade: 0,
      needsReview: false,
      variants: {},
    };
    this.db
      .prepare("INSERT OR IGNORE INTO leads (id, stage, data, profile) VALUES (?, ?, ?, ?)")
      .run(seed.id, lead.stage, JSON.stringify(lead), JSON.stringify(seed.profile ?? {}));
  }

  getLead(id: string): Lead {
    const row = this.db.prepare("SELECT data FROM leads WHERE id = ?").get(id) as { data: string } | undefined;
    if (!row) throw new Error(`Müşteri bulunamadı: ${id}`);
    return JSON.parse(row.data);
  }

  saveLead(lead: Lead): void {
    this.db.prepare("UPDATE leads SET stage = ?, data = ? WHERE id = ?").run(lead.stage, JSON.stringify(lead), lead.id);
  }

  leadIds(): string[] {
    return (this.db.prepare("SELECT id FROM leads ORDER BY id").all() as { id: string }[]).map((r) => r.id);
  }

  // ---- gelen olaylar -------------------------------------------------------

  /** Olayı kaydeder. Aynı event_id daha önce geldiyse `false` döner ve hiçbir şey yapmaz. */
  recordEvent(e: InboundEvent): boolean {
    const result = this.db
      .prepare(
        "INSERT OR IGNORE INTO messages (key, lead_id, day, direction, channel, text, status) VALUES (?, ?, ?, 'in', ?, ?, 'received')",
      )
      .run(e.eventId, e.leadId, e.day, e.channel, e.text);
    return result.changes > 0;
  }

  unhandledEvents(): InboundEvent[] {
    const rows = this.db
      .prepare("SELECT key, lead_id, day, channel, text FROM messages WHERE direction = 'in' AND status = 'received' ORDER BY id")
      .all() as { key: string; lead_id: string; day: number; channel: Channel; text: string }[];
    return rows.map((r) => ({ eventId: r.key, leadId: r.lead_id, day: r.day, channel: r.channel, text: r.text }));
  }

  markHandled(eventId: string): void {
    this.db.prepare("UPDATE messages SET status = 'handled' WHERE key = ?").run(eventId);
  }

  /** Modelin bir müşteri mesajından anladığını saklar: değerlendirme ve dashboard için. */
  saveUnderstanding(eventId: string, understanding: unknown): void {
    this.db.prepare("UPDATE messages SET understanding = ? WHERE key = ?").run(JSON.stringify(understanding), eventId);
  }

  /** Son konuşma, eskiden yeniye. Yalnızca gerçekten gönderilen ve alınan mesajlar. */
  history(leadId: string, limit = 8): { from: "us" | "customer"; text: string }[] {
    const rows = this.db
      .prepare(
        "SELECT direction, text FROM messages WHERE lead_id = ? AND status IN ('sent', 'received', 'handled', 'call') AND text != '[sesli görüşme]' ORDER BY id DESC LIMIT ?",
      )
      .all(leadId, limit) as { direction: string; text: string }[];
    return rows.reverse().map((r) => ({ from: r.direction === "out" ? "us" : "customer", text: r.text }));
  }

  // ---- gönderim kuyruğu ----------------------------------------------------

  /** Mesajı kuyruğa yazar. Aynı anahtar daha önce yazıldıysa `false` döner: çift mesaj çıkmaz. */
  enqueue(m: QueuedMessage): boolean {
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO messages (key, lead_id, day, direction, channel, text, action, rule_id, is_reply, status)
         VALUES (?, ?, ?, 'out', ?, ?, ?, ?, ?, 'pending')`,
      )
      .run(m.key, m.leadId, m.day, m.channel, m.text, m.action, m.ruleId, m.isReply ? 1 : 0);
    return result.changes > 0;
  }

  /** Bugün ya da daha önce gönderilmesi gereken bekleyen mesajlar, yazılış sırasıyla. */
  due(day: number): QueuedMessage[] {
    const rows = this.db
      .prepare(
        "SELECT key, lead_id, day, channel, text, action, rule_id, is_reply FROM messages WHERE direction = 'out' AND status = 'pending' AND day <= ? ORDER BY id",
      )
      .all(day) as Record<string, any>[];
    return rows.map((r) => ({
      key: r.key,
      leadId: r.lead_id,
      day: r.day,
      channel: r.channel,
      text: r.text,
      action: r.action,
      ruleId: r.rule_id,
      isReply: r.is_reply === 1,
    }));
  }

  /** Kuyruktaki ya da gönderilmiş tek bir mesaj, anahtarıyla. */
  outbound(key: string): (QueuedMessage & { status: string }) | undefined {
    const r = this.db
      .prepare("SELECT key, lead_id, day, channel, text, action, rule_id, is_reply, status FROM messages WHERE key = ? AND direction = 'out'")
      .get(key) as Record<string, any> | undefined;
    return r && { key: r.key, leadId: r.lead_id, day: r.day, channel: r.channel, text: r.text, action: r.action, ruleId: r.rule_id, isReply: r.is_reply === 1, status: r.status };
  }

  markOutbound(key: string, status: "sent" | "failed" | "cancelled", day: number, detail?: string): void {
    this.db.prepare("UPDATE messages SET status = ?, day = ?, detail = ? WHERE key = ?").run(status, day, detail ?? null, key);
  }

  /** Bu müşteriye son gönderdiğimiz mesajlar; alıntı ayıklama için. */
  ourRecentMessages(leadId: string, limit = 5): string[] {
    const rows = this.db
      .prepare("SELECT text FROM messages WHERE lead_id = ? AND direction = 'out' AND status IN ('sent', 'call') ORDER BY id DESC LIMIT ?")
      .all(leadId, limit) as { text: string }[];
    return rows.map((r) => r.text);
  }

  /** Sınırların baktığı sayaçlar. Bekleyen mesajlar da sayılır: kuyruktaki mesaj hakkı harcanmış demektir. */
  counters(leadId: string, day: number): LeadCounters {
    const out = this.db
      .prepare(
        "SELECT id, day, action, is_reply FROM messages WHERE lead_id = ? AND direction = 'out' AND status IN ('pending', 'sent') ORDER BY id",
      )
      .all(leadId) as { id: number; day: number; action: string; is_reply: number }[];
    const lastIn = this.db.prepare("SELECT MAX(id) AS id FROM messages WHERE lead_id = ? AND direction = 'in'").get(leadId) as {
      id: number | null;
    };

    const today = out.filter((m) => m.day === day);
    const lastOffer = out.findLastIndex((m) => OFFERS.includes(m.action));
    return {
      sentToday: today.length,
      repliesToday: today.filter((m) => m.is_reply === 1).length,
      sentTotal: out.length,
      unansweredTouches: out.filter((m) => m.id > (lastIn.id ?? 0)).length,
      // Son tekliften itibaren: teklifin kendi kapanış sorusu + sonraki onay soruları.
      confirmationAsksForQuote:
        lastOffer < 0 ? 0 : 1 + out.slice(lastOffer + 1).filter((m) => m.action === "ask_confirmation").length,
      lastCallSent: out.some((m) => m.action === "last_call"),
      lastOutboundDay: out.length > 0 ? Math.max(...out.map((m) => m.day)) : undefined,
    };
  }

  // ---- teklifler ve siparişler --------------------------------------------

  /** Yeni teklifi kaydeder; müşterinin önceki teklifleri geçersiz olur. */
  saveQuote(quote: Quote, day: number): void {
    this.db.prepare("UPDATE quotes SET status = 'expired' WHERE lead_id = ? AND id != ?").run(quote.leadId, quote.id);
    this.db
      .prepare(
        `INSERT INTO quotes (id, lead_id, status, day, data) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data`,
      )
      .run(quote.id, quote.leadId, quote.status, day, JSON.stringify(quote));
  }

  /** Teklifi geçersiz sayar (süresi doldu, bayatladı ya da bileti tükendi). */
  expireQuote(quoteId: string): void {
    this.db.prepare("UPDATE quotes SET status = 'expired' WHERE id = ?").run(quoteId);
  }

  activeQuote(leadId: string): Quote | undefined {
    const row = this.db
      .prepare("SELECT data FROM quotes WHERE lead_id = ? AND status = 'active' ORDER BY rowid DESC LIMIT 1")
      .get(leadId) as { data: string } | undefined;
    return row ? { ...JSON.parse(row.data), status: "active" } : undefined;
  }

  saveOrder(order: { id: string; leadId: string; quoteId: string; holdId: string; state: string; day: number; evidence: string }): void {
    this.db
      .prepare("INSERT OR IGNORE INTO orders (id, lead_id, quote_id, hold_id, state, day, evidence) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(order.id, order.leadId, order.quoteId, order.holdId, order.state, order.day, order.evidence);
  }

  /**
   * Siparişi kaydedilmiş ama müşteri kaydı "sipariş verdi" olarak güncellenmemiş müşterileri onarır.
   * Süreç, sipariş yazıldıktan sonra ve müşteri kaydı yazılmadan önce kesilirse (elle kapatma, çökme) oluşur.
   * Onarılmazsa agent bilet almış müşteriye yeniden satış yapmaya çalışır. Onarılan müşterileri döndürür.
   */
  reconcileOrders(): string[] {
    const rows = this.db
      .prepare("SELECT o.lead_id AS leadId, o.id AS orderId, o.quote_id AS quoteId FROM orders o JOIN leads l ON l.id = o.lead_id WHERE l.stage != 'ordered'")
      .all() as { leadId: string; orderId: string; quoteId: string }[];
    for (const row of rows) {
      const lead = this.getLead(row.leadId);
      this.saveLead({ ...lead, stage: "ordered", orderId: lead.orderId ?? row.orderId, activeQuoteId: lead.activeQuoteId ?? row.quoteId, engaged: true, readiness: "high" });
    }
    return rows.map((row) => row.leadId);
  }

  /** Mesaj dışı bir olayı ilk kez görüyorsak `true` döner; tekrar gelen olay işlenmez. */
  firstTime(eventId: string): boolean {
    return this.db.prepare("INSERT OR IGNORE INTO events_seen (key) VALUES (?)").run(eventId).changes > 0;
  }

  // ---- sesli görüşme --------------------------------------------------------

  /**
   * Görüşmeyi günün teması olarak kaydeder (sınır sayaçlarına girer). Bir görüşme, kaç tur sürerse
   * sürsün tek temastır. Aynı anahtar daha önce yazıldıysa `false` döner.
   */
  addCallTouch(touch: { key: string; leadId: string; day: number; action: string; ruleId: string }): boolean {
    return (
      this.db
        .prepare(
          `INSERT OR IGNORE INTO messages (key, lead_id, day, direction, channel, text, action, rule_id, status)
           VALUES (?, ?, ?, 'out', 'voice', '[sesli görüşme]', ?, ?, 'sent')`,
        )
        .run(touch.key, touch.leadId, touch.day, touch.action, touch.ruleId).changes > 0
    );
  }

  /** Görüşmenin bir cümlesi (bizim ya da müşterinin). Döküm içindir; sayaçlara girmez. */
  addCallTurn(turn: { key: string; leadId: string; day: number; from: "us" | "customer"; text: string; action?: string }): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO messages (key, lead_id, day, direction, channel, text, action, status)
         VALUES (?, ?, ?, ?, 'voice', ?, ?, 'call')`,
      )
      .run(turn.key, turn.leadId, turn.day, turn.from === "us" ? "out" : "in", turn.text, turn.action ?? null);
  }

  // ---- karar günlüğü -------------------------------------------------------

  logDecision(d: {
    leadId: string;
    day: number;
    trigger: string;
    ruleId: string;
    ruleName: string;
    action: string;
    final: string;
    allowed: string[];
    blockedBy?: string;
    note?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO decisions (lead_id, day, trigger, rule_id, rule_name, action, final, allowed, blocked_by, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(d.leadId, d.day, d.trigger, d.ruleId, d.ruleName, d.action, d.final, JSON.stringify(d.allowed), d.blockedBy ?? null, d.note ?? null);
  }

  /** Bu müşteri için bugün bir karar verildi mi ya da bugüne bir mesaj kuyruklandı mı? */
  touchedToday(leadId: string, day: number): boolean {
    const decided = this.db.prepare("SELECT 1 FROM decisions WHERE lead_id = ? AND day = ? LIMIT 1").get(leadId, day);
    const queued = this.db
      .prepare("SELECT 1 FROM messages WHERE lead_id = ? AND day = ? AND direction = 'out' AND status IN ('pending', 'sent') LIMIT 1")
      .get(leadId, day);
    return Boolean(decided || queued);
  }

  // ---- model kullanımı -----------------------------------------------------

  logLlmCall(day: number, u: { kind: string; model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; ms: number; refused: boolean }): void {
    this.db
      .prepare(
        "INSERT INTO llm_calls (day, kind, model, input_tokens, output_tokens, cache_read, cache_write, ms, refused) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(day, u.kind, u.model, u.inputTokens, u.outputTokens, u.cacheReadTokens, u.cacheWriteTokens, u.ms, u.refused ? 1 : 0);
  }

  /** İlk teması bugün kurulan (ya da bugüne kuyruklanan) müşteri sayısı. */
  firstTouchesOn(day: number): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM (
           SELECT lead_id, MIN(day) AS first_day FROM messages
           WHERE direction = 'out' AND status IN ('pending', 'sent') GROUP BY lead_id
         ) WHERE first_day = ?`,
      )
      .get(day) as { n: number };
    return row.n;
  }

  // ---- genel ---------------------------------------------------------------

  getMeta(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  /** Dashboard ve özetler için serbest sorgu (yalnızca okuma amaçlı kullanın). */
  all<T = Record<string, unknown>>(sql: string, ...params: (string | number)[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }
}
