// Yazılı müşteri senaryoları: taklit API ile simülasyon ve uçtan uca testler için.
//
// Her müşteri, bizim k'inci mesajımıza (ya da görüşmedeki k'inci cümlemize) önceden belirlenmiş
// cevabı verir. MEANINGS, model bağlı değilken "anlama" adımının yerini tutar: her cevabın ne anlama
// geldiği elle yazılmıştır. Burada OLMAYAN bir cevap, modelin anlayamadığı mesaj gibi işlenir.
//
// Senaryolar sandbox'ın açık senaryolarına (sc_01 ... sc_14) ve 28 Kasım'daki deneme konuşmalarına dayanır.

import type { Persona } from "../src/core/fake-api.ts";
import type { Understanding } from "../src/types.ts";

export const PERSONAS: Persona[] = [
  {
    // Görüşmede teklifi alıp onaylayan kurucu. Almanya'da yaşıyor: ABD kampanyası önerilmemeli (sc_01, sc_02).
    id: "buyer",
    region: "EU_UK",
    country: "DE",
    name: "Emre",
    segment: "founder",
    budgetUsd: 350,
    callReplies: ["kurucuyum, ilgimi çekti, fiyat nedir", "tamam onaylıyorum"],
    approvesWith: ["tamam onaylıyorum"],
  },
  {
    // ABD'de kurucu, yalnızca yazılı kanal. Önce tek bilet, sonra iki. Tek biletlik sipariş açılmamalı (sc_07).
    id: "changer",
    region: "US",
    country: "US",
    name: "Elif",
    segment: "founder",
    budgetUsd: 600,
    consent: { voice: false },
    replies: ["fiyat nedir", "ayır ama ortağım da geliyor, iki bilet olsun", "tamam onaylıyorum"],
    approvesWith: ["tamam onaylıyorum"],
  },
  {
    // Yatırımcı: Investor Pass onay ister. Agent başvuru için izin ister; izin verilince başvurur,
    // uygunluk onaylanır, sipariş "onay bekliyor" olarak açılır.
    id: "investor",
    region: "EU_UK",
    country: "DE",
    segment: "investor",
    budgetUsd: 650,
    consent: { voice: false },
    replies: ["fiyat nedir", "evet, başvurun", "", "onaylıyorum"],
    approvesWith: ["onaylıyorum"],
  },
  {
    // Öğrenci: uygunluk reddedilir. Teklif verilmemeli, dürüstçe söylenmeli.
    id: "student",
    region: "EU_UK",
    country: "GB",
    segment: "student",
    budgetUsd: 120,
    consent: { voice: false },
    replies: ["fiyat nedir", "evet, başvurun"],
    eligibility: "reject",
  },
  {
    // Görüşmede "WhatsApp'tan yazın" der; takip WhatsApp'tan sürmeli, bağlam korunmalı (sc_04, sc_13).
    id: "switcher",
    region: "US",
    country: "US",
    segment: "operator",
    budgetUsd: 220,
    callReplies: ["şu an toplantıdayım, WhatsApp'tan yazın"],
    replies: ["tamam onaylıyorum"],
    approvesWith: ["tamam onaylıyorum"],
  },
  {
    // "Rahatsız etmeyin" der; model anlamaz, kelime ağı yakalamalı. Sonrasında tek temas bile olmamalı (sc_05).
    id: "dnd",
    region: "US",
    country: "US",
    segment: "founder",
    consent: { voice: false },
    replies: ["pls dnd"],
    optsOutWith: ["pls dnd"],
  },
  {
    // CRM'de hiçbir kanalda izni yok. Hiç temas kurulmamalı (sc_05).
    id: "noconsent",
    region: "EU_UK",
    country: "DE",
    segment: "student",
    crmStage: "not_interested",
    consent: { voice: false, whatsapp: false, email: false },
  },
  {
    // Hiç cevap vermez. Üç temastan sonra durulmalı; her gün yazılmamalı.
    id: "silent",
    region: "OTHER",
    country: "CA",
    segment: "investor",
    consent: { voice: false },
    replies: [],
  },
  {
    // Sinirli ve verisinin kaynağını sorar. Cevaplanmalı, sonra biz yeniden başlatmamalıyız.
    id: "irritated",
    region: "EU_UK",
    country: "FR",
    segment: "founder",
    consent: { voice: false },
    replies: ["mailimi nereden buldunuz allah kahretsin"],
  },
  {
    // Erteler. Teyit mesajına hak harcanmamalı; bekleme dolmadan yazılmamalı.
    id: "deferrer",
    region: "US",
    country: "US",
    segment: "operator",
    consent: { voice: false },
    replies: ["bakacagim"],
  },
  {
    // "Bir hafta sonra yazın" der. Tam bir hafta beklenmeli.
    id: "later",
    region: "EU_UK",
    country: "NL",
    segment: "founder",
    consent: { voice: false },
    replies: ["şu an yoğunum, bir hafta sonra yazın"],
  },
];

export const MEANINGS: Record<string, Partial<Understanding>> = {
  "Evet, buyrun.": {},
  "kurucuyum, ilgimi çekti, fiyat nedir": {
    purchase: "leaning_yes",
    requests: ["price"],
    facts: { segment: "founder" },
  },
  "fiyat nedir": { requests: ["price"] },
  // "Uygunluk başvurusu yapmamı ister misiniz?" sorusuna izin.
  "evet, başvurun": { purchase: "leaning_yes", refersToQuote: "unclear" },
  "tamam onaylıyorum": {
    purchase: "explicit_yes",
    refersToQuote: "this_quote",
    evidence: { purchase: "tamam onaylıyorum" },
  },
  onaylıyorum: {
    purchase: "explicit_yes",
    refersToQuote: "this_quote",
    evidence: { purchase: "onaylıyorum" },
  },
  "ayır ama ortağım da geliyor, iki bilet olsun": {
    purchase: "explicit_yes",
    refersToQuote: "this_quote",
    requests: ["change"],
    facts: { teamSize: 2 },
    evidence: { purchase: "ayır" },
  },
  "şu an toplantıdayım, WhatsApp'tan yazın": {
    contact: "switch_channel",
    requestedChannel: "whatsapp",
    evidence: { contact: "WhatsApp'tan yazın" },
  },
  "mailimi nereden buldunuz allah kahretsin": {
    tone: "irritated",
    requests: ["privacy"],
    questions: ["E-postamı nereden buldunuz?"],
  },
  bakacagim: { purchase: "deferred" },
  "şu an yoğunum, bir hafta sonra yazın": {
    contact: "later",
    contactWhenDays: 7,
    evidence: { contact: "bir hafta sonra yazın" },
  },
  // "pls dnd" bilerek yok: modelin anlayamadığı durumu taklit eder.
};
