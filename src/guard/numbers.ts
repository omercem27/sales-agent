// Rakam denetimi: mesajdaki her para tutarı ve yüzde, sunucudan gelen değerlerden biri olmalı.
//
// Bilinen sınır: yazıyla yazılmış tutarları ("bin beş yüz dolar") yakalamaz.
// compose promptu tutarları rakamla yazdırır; yazıyla yazılanlar model denetimine kalır.

import type { GuardResult } from "../types.ts";

export type AllowedNumbers = {
  /** Teklif tutarları ve liste fiyatları. Para birimi verilmişse o da eşleşmeli. */
  amounts: { value: number; currency?: string }[];
  /** Sunucunun verdiği indirim yüzdeleri. */
  percents: number[];
};

export type MoneyMention = { text: string; value: number; currency: string };

const CURRENCY: Record<string, string> = {
  $: "USD", usd: "USD", dolar: "USD", dollar: "USD", dollars: "USD",
  "€": "EUR", eur: "EUR", euro: "EUR", euros: "EUR", avro: "EUR",
  "£": "GBP", gbp: "GBP", sterlin: "GBP", pound: "GBP", pounds: "GBP",
  "₺": "TRY", try: "TRY", tl: "TRY", lira: "TRY",
};

const NUM = String.raw`\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
const MULT = String.raw`(?:\s?(?:k|bin|thousand)(?![\p{L}]))?`;
const SYMBOL = String.raw`[$€£₺]`;
// "try" başa konmaz: İngilizce "try 3 days" ifadesi para sanılmasın.
const WORD_BEFORE = String.raw`usd|eur|gbp`;
// Kısa kodlardan sonra harf gelmemeli ("1500 tlf" para değildir). Uzun adlar ek alabilir:
// "1500 dolara", "200 euroluk".
const WORD_AFTER = String.raw`(?:usd|eur|gbp|try|tl)(?![\p{L}])|dolar|dollars?|euros?|avro|sterlin|pounds?|lira`;

// $1,500 · USD 1500
const PREFIXED = new RegExp(
  String.raw`(?<![\p{L}])(${SYMBOL}|(?:${WORD_BEFORE})(?![\p{L}]))\s?(${NUM})(${MULT})`,
  "giu",
);
// 1500 dolar · 1.500 TL · 1500$ · 1.5k USD · 1.500 dolara
const SUFFIXED = new RegExp(
  String.raw`(?<![\p{L}\d.,])(${NUM})(${MULT})\s?(${SYMBOL}|${WORD_AFTER})`,
  "giu",
);
const PERCENT = new RegExp(
  String.raw`%\s?(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s?%|yüzde\s+(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s?percent`,
  "giu",
);

/** "1.500", "1,500.00", "1500,50", "1.5" gibi yazımları sayıya çevirir. */
export function parseAmount(raw: string, multiplier = ""): number {
  let s = raw.trim();
  const hasDot = s.includes(".");
  const hasComma = s.includes(",");

  if (hasDot && hasComma) {
    // İkisi de varsa sonda olan ondalık ayırıcıdır.
    const decimal = s.lastIndexOf(".") > s.lastIndexOf(",") ? "." : ",";
    const thousands = decimal === "." ? "," : ".";
    s = s.replaceAll(thousands, "").replace(decimal, ".");
  } else if (hasDot || hasComma) {
    const sep = hasDot ? "." : ",";
    const [head, ...groups] = s.split(sep);
    const isThousands = groups.every((g) => g.length === 3) && head.length <= 3;
    s = isThousands ? s.replaceAll(sep, "") : s.replace(sep, ".");
  }

  const value = Number(s);
  return multiplier.trim() ? value * 1000 : value;
}

export function findMoney(input: string): MoneyMention[] {
  // Büyük "İ" düzenli ifadede "i" ile eşleşmez; "LİRA" kaçmasın diye düzleştirilir.
  const text = input.replaceAll("İ", "I");
  const found: MoneyMention[] = [];
  for (const m of text.matchAll(PREFIXED)) {
    found.push({ text: m[0], value: parseAmount(m[2], m[3]), currency: CURRENCY[m[1].toLowerCase()] });
  }
  for (const m of text.matchAll(SUFFIXED)) {
    found.push({ text: m[0], value: parseAmount(m[1], m[2]), currency: CURRENCY[m[3].toLowerCase()] });
  }
  return found;
}

export function findPercents(text: string): number[] {
  return [...text.matchAll(PERCENT)].map((m) => parseAmount(m[1] ?? m[2] ?? m[3] ?? m[4]));
}

const same = (a: number, b: number) => Math.abs(a - b) < 0.01;

export function checkNumbers(text: string, allowed: AllowedNumbers): GuardResult {
  for (const mention of findMoney(text)) {
    const ok = allowed.amounts.some(
      (a) => same(a.value, mention.value) && (!a.currency || a.currency === mention.currency),
    );
    if (!ok) {
      return {
        ok: false,
        rule: "price_only_from_quote",
        detail: `"${mention.text}" sunucudan gelen tutarlar arasında yok`,
      };
    }
  }
  for (const percent of findPercents(text)) {
    if (!allowed.percents.some((p) => same(p, percent))) {
      return {
        ok: false,
        rule: "price_only_from_quote",
        detail: `%${percent} sunucudan gelen indirimler arasında yok`,
      };
    }
  }
  return { ok: true };
}
