// Jenerik ilk mesaj: müşteri hakkında hiçbir şey bilmediğimizde gönderilen, hazır yazılmış açılış.
//
// 1000 kişilik listede kimin kurucu, kimin öğrenci olduğunu bilmiyoruz. Kişiye özel yazacak veri olmayınca
// model her müşteriye aşağı yukarı aynı metni üretir; bunun için 1000 model çağrısı yapmak hem pahalı hem
// denetimsizdir. Onun yerine birkaç hazır sürüm kullanılır (policy/playbook.yaml: first_touch_variants):
//   - her müşteriye kimliğinden türetilen sabit bir sürüm düşer (aynı müşteri hep aynı sürümü alır),
//   - hangi sürümün cevap, "yazmayın" ve sipariş getirdiği ölçülür (firstTouchStats),
//   - kötü bir sürüm playbook'tan silinerek kapatılır; kod değişmez.
// Vazgeçen müşteriye bir daha ulaşılamadığı için ilk mesaj en pahalı mesajdır; ölçmeden büyütülmez
// (rules.yaml: rollout.first_touches_per_day).

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { Lead } from "../types.ts";
import type { Tier } from "./catalog.ts";
import { formatUsd } from "./templates.ts";

export type FirstTouchVariant = { id: string; tr: string; en: string };

const PLAYBOOK = join(import.meta.dirname, "..", "..", "policy", "playbook.yaml");

export function loadFirstTouchVariants(path = PLAYBOOK): FirstTouchVariant[] {
  const raw = parse(readFileSync(path, "utf8")) as { first_touch_variants?: FirstTouchVariant[] };
  return (raw.first_touch_variants ?? []).filter((v) => v.id && v.tr && v.en);
}

/** Müşteri hakkında kişiye özel yazmaya yarayacak hiçbir şey bilmiyor muyuz? */
export function isBlankLead(lead: Pick<Lead, "segment" | "facts" | "crm" | "keyObjection">): boolean {
  return !lead.segment && !lead.facts.segment && !lead.keyObjection && Object.keys(lead.crm ?? {}).length === 0;
}

/** Müşteriye düşen sürüm: kimliğinden türetilir, çalıştırmadan çalıştırmaya değişmez. */
export function pickVariant(leadId: string, variants: FirstTouchVariant[]): FirstTouchVariant | undefined {
  if (variants.length === 0) return undefined;
  const hash = createHash("sha256").update(leadId).digest().readUInt32BE(0);
  return variants[hash % variants.length];
}

/** Sürüm metnini doldurur: {name}, {min_price}, {max_price}. Fiyatlar sunucunun kataloğundan gelir. */
export function renderVariant(variant: FirstTouchVariant, language: "tr" | "en" | "mixed", lead: Pick<Lead, "name">, tiers: Tier[]): string | undefined {
  const prices = tiers.map((t) => t.priceUsd);
  const text = language === "en" ? variant.en : variant.tr;
  // Fiyat isteyen sürüm, katalog yokken kullanılmaz: uydurma rakam yazılmaz.
  if (/\{(min|max)_price\}/.test(text) && prices.length === 0) return undefined;
  return text
    .replaceAll("{name}", lead.name ? ` ${lead.name}` : "")
    .replaceAll("{min_price}", prices.length ? formatUsd(Math.min(...prices)) : "")
    .replaceAll("{max_price}", prices.length ? formatUsd(Math.max(...prices)) : "")
    .trim();
}

export type VariantStats = { variant: string; sent: number; replied: number; typeLearned: number; ordered: number; stopped: number };

/**
 * Sürüm başına sonuçlar. "stopped": bütün kanalları kapanan müşteri (bir daha ulaşılamaz);
 * bir sürümde bu oran diğerlerinden belirgin yüksekse o sürüm kapatılmalıdır.
 */
export function firstTouchStats(leads: Pick<Lead, "variants" | "engaged" | "facts" | "segment" | "orderId" | "consent">[]): VariantStats[] {
  const byVariant = new Map<string, VariantStats>();
  for (const lead of leads) {
    const variant = lead.variants?.first_touch;
    if (!variant) continue;
    const row = byVariant.get(variant) ?? { variant, sent: 0, replied: 0, typeLearned: 0, ordered: 0, stopped: 0 };
    row.sent++;
    if (lead.engaged) row.replied++;
    if (lead.facts.segment ?? lead.segment) row.typeLearned++;
    if (lead.orderId) row.ordered++;
    if (!Object.values(lead.consent).some(Boolean)) row.stopped++;
    byVariant.set(variant, row);
  }
  return [...byVariant.values()].sort((a, b) => a.variant.localeCompare(b.variant));
}
