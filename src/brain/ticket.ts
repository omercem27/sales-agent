// Bilet seçimi kesin kuraldır; model seçmez.
// Seçim gün SAYISINA değil, HANGİ günlere bakar: pazartesi-salı gelebilen müşteriye
// "iki gün" diye hafta sonu bileti satılmaz.

import type { Day, Facts } from "../types.ts";

/** Katalogdaki bir bilet tipi. Alanlar API kataloğu gelince netleşecek. */
export type TicketType = {
  id: string;
  /** Biletin kapsadığı günler. */
  days: Day[];
  /** Stand hakkı içeriyor mu? */
  booth: boolean;
};

/**
 * Müşterinin gelebileceği bütün günleri kapsayan en dar bileti seçer.
 * Uyan bilet yoksa ya da günler bilinmiyorsa `null` döner; çağıran taraf soru sorar, tahmin etmez.
 */
export function chooseTicket(facts: Pick<Facts, "availableDays" | "wantsBooth">, catalog: TicketType[]): TicketType | null {
  const days = facts.availableDays;
  if (!days || days.length === 0) return null;
  const wantsBooth = facts.wantsBooth ?? false;

  const fitting = catalog
    .filter((ticket) => ticket.booth === wantsBooth)
    .filter((ticket) => days.every((day) => ticket.days.includes(day)));

  // En dar kapsam: müşteriye kullanmayacağı günleri satmayız. Eşitlikte katalog sırası geçerlidir.
  return fitting.reduce<TicketType | null>(
    (best, ticket) => (best === null || ticket.days.length < best.days.length ? ticket : best),
    null,
  );
}
