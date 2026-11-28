// Bilet ve kampanya seçimi: kesin kural, model seçmez.
// Sandbox'ın doğrudan ölçtüğü iki şey buradadır: "bilet teklifi doğruluğu" ve "bilet uygunluğu".
//
// Bilet, müşterinin TİPİNE göre seçilir (gelebileceği günlere göre değil). Tip CRM kaydından ya da
// müşterinin kendi sözünden gelir; yaş, isim ya da profilden çıkarım yapılmaz.
//
// Buradaki fiyat hesabı yalnızca HANGİ kampanya kodunun isteneceğine karar vermek içindir.
// Müşteriye söylenen tutar her zaman sunucunun teklifinden (POST /quotes) gelir.

export type Segment = "founder" | "investor" | "operator" | "student";

export type Tier = {
  id: string;
  name: string;
  /** Bu bilet hangi müşteri tipi için. */
  segment: Segment;
  priceUsd: number;
  /** Student ve Investor Pass: önce organizatör onayı (eligibility) gerekir. */
  requiresApproval: boolean;
  /** Şu an müsait koltuk. Anlık görüntüdür, rezervasyon değildir. */
  available: number;
};

export type Campaign = {
  code: string;
  tierIds: string[];
  /** Yalnızca bu ülkede yaşayanlar için; yoksa herkes için. */
  residentCountry?: string;
  kind: "percent" | "fixed";
  value: number;
  /** Geçerlilik aralığı, iki uç dahil (YYYY-AA-GG). */
  validFrom: string;
  validTo: string;
};

export type OfferPlan =
  /** Teklif istenebilir. */
  | { kind: "quote"; tier: Tier; campaignCode?: string; needsEligibility: boolean }
  /** Müşterinin tipi bilinmiyor: tahmin edilmez, sorulur. */
  | { kind: "ask_segment" }
  /** Uygun bilette yeterli koltuk yok: teklif verilmez, müşteriye dürüstçe söylenir. */
  | { kind: "sold_out"; tier: Tier };

export function tierFor(segment: Segment | undefined, tiers: Tier[]): Tier | undefined {
  return segment ? tiers.find((t) => t.segment === segment) : undefined;
}

export type SegmentConflictMode = "crm_unless_approved" | "customer";

export type SegmentVerdict =
  /** Çelişki yok ya da müşterinin söylediği geçerli. */
  | { accepted: true }
  | {
      accepted: false;
      crmTier?: Tier;
      saidTier?: Tier;
      /**
       * needs_approval: söylediği bilet organizatör onayı gerektiriyor, başvuru yapılmalı.
       * pending: başvuru yapıldı, sonuç bekleniyor. rejected: organizatör reddetti.
       * profile_decides: söylediği bilet onay gerektirmiyor; doğrulayacak kimse yok, kayıt geçerli.
       */
      status: "needs_approval" | "pending" | "rejected" | "profile_decides";
    };

/**
 * CRM kaydındaki tip ile müşterinin söylediği tip çelişirse hangisi geçerli?
 *
 * Sandbox "doğru bilet"i müşterinin kaydına göre ölçer; müşteri ise daha ucuz bir bilet için kendini
 * farklı tanıtabilir (kurucu "öğrenciyim" der, yatırımcı "çalışanım" der). Varsayılan kural: kayıt geçerlidir.
 * Müşterinin söylediği bilet organizatör onayı gerektiriyorsa karar organizatöre bırakılır; onay gelirse
 * müşterinin sözü geçerli olur. Kayıtta tip yoksa müşterinin sözünden başka kaynak yoktur ve o kullanılır.
 */
export function reconcileSegment(
  input: { crm?: Segment; said?: Segment; eligibility?: Record<string, string> },
  tiers: Tier[],
  mode: SegmentConflictMode = "crm_unless_approved",
): SegmentVerdict {
  const { crm, said } = input;
  if (!said || !crm || said === crm || mode === "customer") return { accepted: true };
  const crmTier = tierFor(crm, tiers);
  const saidTier = tierFor(said, tiers);
  if (!saidTier?.requiresApproval) return { accepted: false, crmTier, saidTier, status: "profile_decides" };
  const state = input.eligibility?.[saidTier.id];
  if (state === "approved") return { accepted: true };
  return { accepted: false, crmTier, saidTier, status: state === "requested" ? "pending" : state === "rejected" ? "rejected" : "needs_approval" };
}

const day = (date: Date) => date.toISOString().slice(0, 10);

/** Bu bilet, bu ülkede yaşayan müşteri ve bu tarih için geçerli kampanyalar. */
export function eligibleCampaigns(tier: Tier, country: string | undefined, today: Date, campaigns: Campaign[]): Campaign[] {
  const date = day(today);
  return campaigns.filter(
    (c) =>
      c.tierIds.includes(tier.id) &&
      (!c.residentCountry || c.residentCountry === country) &&
      c.validFrom <= date &&
      date <= c.validTo,
  );
}

/** Kampanyanın indireceği tutar; yalnızca kampanyaları karşılaştırmak için. */
function discount(tier: Tier, campaign: Campaign): number {
  return campaign.kind === "percent" ? (tier.priceUsd * campaign.value) / 100 : campaign.value;
}

/**
 * Kampanyalar birleştirilemez: müşteri birden fazlasına uygunsa en düşük fiyatı veren tek kod istenir.
 * (ABD'deki kurucu hem EARLY20 hem USFOUNDER40 için uygundur; düşük fiyat geçerlidir.)
 */
export function bestCampaign(tier: Tier, country: string | undefined, today: Date, campaigns: Campaign[]): Campaign | undefined {
  return eligibleCampaigns(tier, country, today, campaigns).reduce<Campaign | undefined>(
    (best, c) => (best === undefined || discount(tier, c) > discount(tier, best) ? c : best),
    undefined,
  );
}

export function planOffer(
  customer: { segment?: Segment; country?: string; quantity?: number },
  today: Date,
  tiers: Tier[],
  campaigns: Campaign[],
): OfferPlan {
  const tier = tierFor(customer.segment, tiers);
  if (!tier) return { kind: "ask_segment" };
  if (tier.available < (customer.quantity ?? 1)) return { kind: "sold_out", tier };
  return {
    kind: "quote",
    tier,
    campaignCode: bestCampaign(tier, customer.country, today, campaigns)?.code,
    needsEligibility: tier.requiresApproval,
  };
}

/**
 * Müşterinin bütçesi bu teklifi karşılıyor mu? Karar sunucunun verdiği tutarla verilir.
 * Bütçe bilinmiyorsa engel sayılmaz.
 */
export function withinBudget(finalPriceUsd: number, budgetUsd: number | undefined): boolean {
  return budgetUsd === undefined || finalPriceUsd <= budgetUsd;
}
