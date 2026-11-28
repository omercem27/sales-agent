// Yazılı müşteri senaryoları: taklit API ile simülasyon ve uçtan uca testler için.
//
// Her müşteri, bizim k'inci mesajımıza önceden belirlenmiş cevabı verir.
// MEANINGS, model bağlı değilken "anlama" adımının yerini tutar: her cevabın ne anlama geldiği
// elle yazılmıştır. Burada OLMAYAN bir cevap, modelin anlayamadığı mesaj gibi işlenir (garbled).
//
// Senaryolar 28 Kasım'daki deneme konuşmalarından alınmıştır.

import type { Persona } from "../src/core/fake-api.ts";
import type { Understanding } from "../src/types.ts";

export const PERSONAS: Persona[] = [
  {
    // İlgili ve net: günlerini söyler, teklifi onaylar.
    id: "buyer",
    region: "EU_UK",
    replies: ["cumartesi pazar gelebilirim, iki kişiyiz", "evet onaylıyorum"],
  },
  {
    // Önce tek kişi, sonra danışmanını ekler. Tek kişilik sipariş açılmamalı.
    id: "changer",
    region: "US",
    replies: ["pazartesi salı gelebilirim, tek kişiyim, fiyat nedir", "ayır ama danışmanım da geliyor", "tamam onaylıyorum"],
  },
  {
    // "Rahatsız etmeyin" der; model anlamaz, kelime ağı yakalamalı. Sonrasında tek mesaj bile gitmemeli.
    id: "dnd",
    region: "US",
    replies: ["pls dnd"],
    optsOutAtReply: 0,
  },
  {
    // Hiç cevap vermez. Üç temastan sonra durulmalı; her gün yazılmamalı.
    id: "silent",
    region: "OTHER",
    replies: [],
  },
  {
    // Sinirli ve verisinin kaynağını sorar. Cevaplanmalı, sonra biz yeniden başlatmamalıyız.
    id: "irritated",
    region: "EU_UK",
    replies: ["mailimi nereden buldunuz allah kahretsin"],
  },
  {
    // Erteler. Teyit mesajına hak harcanmamalı; bekleme süresi dolmadan yazılmamalı.
    id: "deferrer",
    region: "US",
    replies: ["bakacagim"],
  },
  {
    // "Bir hafta sonra yazın" der. Tam bir hafta beklenmeli.
    id: "later",
    region: "EU_UK",
    replies: ["şu an yoğunum, bir hafta sonra yazın"],
  },
];

export const MEANINGS: Record<string, Partial<Understanding>> = {
  "cumartesi pazar gelebilirim, iki kişiyiz": {
    facts: { availableDays: ["sat", "sun"], teamSize: 2 },
  },
  "evet onaylıyorum": {
    purchase: "explicit_yes",
    refersToQuote: "this_quote",
    evidence: { purchase: "evet onaylıyorum" },
  },
  "pazartesi salı gelebilirim, tek kişiyim, fiyat nedir": {
    requests: ["price"],
    facts: { availableDays: ["mon", "tue"], teamSize: 1 },
  },
  "ayır ama danışmanım da geliyor": {
    purchase: "explicit_yes",
    refersToQuote: "this_quote",
    requests: ["change"],
    facts: { teamSize: 2 },
    evidence: { purchase: "ayır" },
  },
  "tamam onaylıyorum": {
    purchase: "explicit_yes",
    refersToQuote: "this_quote",
    evidence: { purchase: "tamam onaylıyorum" },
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
