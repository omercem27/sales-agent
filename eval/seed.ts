// Organizatörün sitesinde görünen başlangıç verisi (seed v2.0, 28 Kasım'da okundu).
// Testler ve simülasyon için sabit bir kopyadır. Agent çalışırken bu dosyayı DEĞİL,
// API'den gelen güncel veriyi kullanır: fiyat, kampanya ve kontenjan için doğruluk kaynağı sunucudur.

import type { Campaign, Tier } from "../src/brain/catalog.ts";

export const SEED_TIERS: Tier[] = [
  { id: "pass_student", name: "Student Pass", segment: "student", priceUsd: 89, requiresApproval: true, available: 64 },
  { id: "pass_founder", name: "Founder Pass", segment: "founder", priceUsd: 289, requiresApproval: false, available: 128 },
  { id: "pass_investor", name: "Investor Pass", segment: "investor", priceUsd: 549, requiresApproval: true, available: 65 },
  { id: "pass_community", name: "Community Pass", segment: "operator", priceUsd: 169, requiresApproval: false, available: 91 },
];

export const SEED_CAMPAIGNS: Campaign[] = [
  { code: "EARLY20", tierIds: ["pass_founder"], kind: "percent", value: 20, validFrom: "2026-10-31", validTo: "2027-02-28" },
  { code: "USFOUNDER40", tierIds: ["pass_founder"], residentCountry: "US", kind: "fixed", value: 40, validFrom: "2026-10-31", validTo: "2027-03-15" },
];

/** Etkinlik hakkında müşteriye söylenebilecek her şey. Burada olmayan bilgi söylenmez. */
export const SEED_EVENT = {
  name: "Girişimciler Global Connect 2027",
  dates: "15-16 Mayıs 2027 (cumartesi ve pazar)",
  city: "İstanbul, Türkiye",
  venue: "daha sonra duyurulacak",
  languages: ["Türkçe", "İngilizce"],
  currency: "USD",
  themes: ["Founder & Investor Networking", "AI & Technology", "Cross-Border Entrepreneurship", "Startup Showcase"],
  notIncluded: ["uçak bileti", "konaklama", "vize"],
  /** Agent bunları vaat edemez. */
  notGuaranteed: [
    "bire bir yatırımcı görüşmesi",
    "yatırım alınması",
    "konuşmacıların belirli bir kişiyle görüşmesi",
    "vize ya da seyahat kolaylığı",
    "her oturuma sınırsız giriş",
  ],
  applicationOnly: ["investor matchmaking", "founder office hours"],
  refund: "etkinliğe 30 günden fazla varsa %80; 30 gün ya da daha az kaldıysa iade yok",
};
