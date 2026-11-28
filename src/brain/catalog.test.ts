// Örnek müşteriler organizatörün CRM sayfasındaki başlangıç verisinden alınmıştır.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { SEED_CAMPAIGNS, SEED_TIERS } from "../../eval/seed.ts";
import { bestCampaign, eligibleCampaigns, planOffer, tierFor, withinBudget, reconcileSegment, rankedCampaigns, residencyThatMatters } from "./catalog.ts";

const today = new Date("2026-11-28T12:00:00Z");
const plan = (customer: Parameters<typeof planOffer>[0], on = today, tiers = SEED_TIERS) =>
  planOffer(customer, on, tiers, SEED_CAMPAIGNS);
const founder = SEED_TIERS.find((t) => t.id === "pass_founder")!;

describe("bilet, müşteri tipine göre seçilir", () => {
  test("dört tip, dört bilet", () => {
    assert.equal(tierFor("founder", SEED_TIERS)?.id, "pass_founder");
    assert.equal(tierFor("investor", SEED_TIERS)?.id, "pass_investor");
    assert.equal(tierFor("operator", SEED_TIERS)?.id, "pass_community");
    assert.equal(tierFor("student", SEED_TIERS)?.id, "pass_student");
  });

  test("tip bilinmiyorsa tahmin edilmez, sorulur", () => {
    assert.deepEqual(plan({ country: "US" }), { kind: "ask_segment" });
  });

  test("Student ve Investor Pass önce uygunluk onayı ister; Founder ve Community istemez", () => {
    const needs = (segment: "founder" | "investor" | "operator" | "student") => {
      const p = plan({ segment });
      return p.kind === "quote" && p.needsEligibility;
    };
    assert.deepEqual([needs("student"), needs("investor"), needs("founder"), needs("operator")], [true, true, false, false]);
  });
});

describe("kampanya seçimi", () => {
  test("Elif Yılmaz (New York, kurucu): iki kampanyaya da uygun, düşük fiyatı veren EARLY20 istenir", () => {
    const codes = eligibleCampaigns(founder, "US", today, SEED_CAMPAIGNS).map((c) => c.code);
    assert.deepEqual(codes, ["EARLY20", "USFOUNDER40"]);
    assert.equal(bestCampaign(founder, "US", today, SEED_CAMPAIGNS)?.code, "EARLY20");
    assert.deepEqual(plan({ segment: "founder", country: "US" }), {
      kind: "quote",
      tier: founder,
      campaignCode: "EARLY20",
      needsEligibility: false,
    });
  });

  test("Can Yıldırım (Amsterdam, kurucu): USFOUNDER40 yalnızca ABD'de yaşayanlar için", () => {
    assert.deepEqual(eligibleCampaigns(founder, "NL", today, SEED_CAMPAIGNS).map((c) => c.code), ["EARLY20"]);
  });

  test("EARLY20 bitince ABD'deki kurucuya USFOUNDER40; ABD dışındakine kampanya yok", () => {
    const march = new Date("2027-03-05T12:00:00Z");
    assert.equal(bestCampaign(founder, "US", march, SEED_CAMPAIGNS)?.code, "USFOUNDER40");
    assert.equal(bestCampaign(founder, "DE", march, SEED_CAMPAIGNS), undefined);
    const p = plan({ segment: "founder", country: "DE" }, march);
    assert.equal(p.kind === "quote" && p.campaignCode, undefined);
  });

  test("geçerlilik aralığının iki ucu da dahil; sonrası hariç", () => {
    const on = (date: string) => bestCampaign(founder, "DE", new Date(`${date}T12:00:00Z`), SEED_CAMPAIGNS)?.code;
    assert.deepEqual([on("2026-10-30"), on("2026-10-31"), on("2027-02-28"), on("2027-03-01")], [undefined, "EARLY20", "EARLY20", undefined]);
  });

  test("Emre Demir (Berlin, yatırımcı), öğrenci ve operatör: kampanya yok, uydurulmaz", () => {
    for (const segment of ["investor", "student", "operator"] as const) {
      const p = plan({ segment, country: "US" });
      assert.equal(p.kind === "quote" && p.campaignCode, undefined, segment);
    }
  });
});

describe("kontenjan", () => {
  test("bilet tükendiyse teklif planlanmaz", () => {
    const soldOut = SEED_TIERS.map((t) => (t.id === "pass_founder" ? { ...t, available: 0 } : t));
    assert.equal(plan({ segment: "founder" }, today, soldOut).kind, "sold_out");
  });

  test("istenen adet müsait koltuktan fazlaysa teklif planlanmaz", () => {
    const few = SEED_TIERS.map((t) => (t.id === "pass_founder" ? { ...t, available: 2 } : t));
    assert.equal(plan({ segment: "founder", quantity: 3 }, today, few).kind, "sold_out");
    assert.equal(plan({ segment: "founder", quantity: 2 }, today, few).kind, "quote");
  });
});

describe("bütçe", () => {
  test("Kerem Şahin (Paris, kurucu, bütçe 280): liste fiyatı aşıyor, kampanyalı fiyat sığıyor", () => {
    assert.equal(withinBudget(289, 280), false);
    assert.equal(withinBudget(231.2, 280), true);
  });

  test("bütçe bilinmiyorsa engel sayılmaz", () => {
    assert.equal(withinBudget(549, undefined), true);
  });
});

describe("doğru kişiye doğru bilet: elimizdeki tip ile müşterinin yeni sözü çelişirse", () => {
  const tiers = [
    { id: "pass_founder", name: "Founder Pass", segment: "founder", priceUsd: 289, requiresApproval: false, available: 10 },
    { id: "pass_student", name: "Student Pass", segment: "student", priceUsd: 89, requiresApproval: true, available: 10 },
    { id: "pass_community", name: "Community Pass", segment: "operator", priceUsd: 169, requiresApproval: false, available: 10 },
  ] as Parameters<typeof reconcileSegment>[1];
  const status = (input: Parameters<typeof reconcileSegment>[0], mode?: Parameters<typeof reconcileSegment>[2]) => {
    const v = reconcileSegment(input, tiers, mode);
    return v.accepted ? "accepted" : v.status;
  };

  test("kayıt yoksa (1000 kişilik listede tip gelmez) müşterinin sözü de çıkarım da kullanılır", () => {
    assert.equal(status({ said: "student", saidBasis: "stated" }), "accepted");
    assert.equal(status({ said: "founder", saidBasis: "inferred" }), "accepted");
    assert.equal(status({ record: "founder", recordBasis: "stated", said: "founder" }), "accepted");
  });

  test("çıkarım düzeltilebilir: açık söz çıkarımı ezer, çıkarım açık sözü ezemez", () => {
    assert.equal(status({ record: "founder", recordBasis: "inferred", said: "investor", saidBasis: "stated" }), "accepted");
    assert.equal(status({ record: "founder", recordBasis: "inferred", said: "operator", saidBasis: "inferred" }), "accepted");
    assert.equal(status({ record: "founder", recordBasis: "stated", said: "operator", saidBasis: "inferred" }), "weak");
    assert.equal(status({ record: "founder", recordBasis: "crm", said: "student", saidBasis: "inferred" }), "weak");
  });

  test("'kurucuyum' diyen sonradan 'öğrenciyim' derse Student Pass ancak organizatör onaylarsa satılır", () => {
    const claim = (eligibility?: Record<string, string>) =>
      status({ record: "founder", recordBasis: "stated", said: "student", saidBasis: "stated", eligibility });
    assert.deepEqual(
      [claim(), claim({ pass_student: "requested" }), claim({ pass_student: "rejected" }), claim({ pass_student: "approved" })],
      ["needs_approval", "pending", "rejected", "accepted"],
    );
  });

  test("daha ucuz bilete geçmek isteyene pahalı olan bir kere daha önerilir; tekrar söylerse kabul edilir", () => {
    const down = { record: "founder", recordBasis: "stated", said: "operator", saidBasis: "stated" } as const;
    assert.equal(status(down), "confirm_downgrade");
    assert.equal(status({ ...down, priorDowngradeAsks: 1 }), "accepted", "ısrar etti: zorlanmaz");
    assert.equal(status(down, "customer"), "accepted");
    assert.equal(reconcileSegment(down, tiers, "crm_unless_approved", 0).accepted, true, "ayar 0: hiç sorulmaz");
  });

  test("aynı ya da daha pahalı bilete geçiş hemen kabul edilir", () => {
    assert.equal(status({ record: "operator", recordBasis: "stated", said: "founder", saidBasis: "stated" }), "accepted");
  });

  test("CRM kaydı varsa onay gerektirmeyen bilete söz üzerine geçilmez", () => {
    assert.equal(status({ record: "founder", recordBasis: "crm", said: "operator", saidBasis: "stated" }), "profile_decides");
    assert.equal(status({ record: "founder", recordBasis: "crm", said: "operator", saidBasis: "stated", priorDowngradeAsks: 3 }), "profile_decides");
  });
});

describe("kampanya uygunluğu: tarih ve yaşanılan ülke", () => {
  const founder = { id: "pass_founder", name: "Founder Pass", segment: "founder", priceUsd: 289, requiresApproval: false, available: 10 } as const;
  const early = { code: "EARLY20", tierIds: ["pass_founder"], kind: "percent", value: 20, validFrom: "2026-10-31", validTo: "2027-02-28" } as const;
  const us = { code: "USFOUNDER40", tierIds: ["pass_founder"], residentCountry: "US", kind: "fixed", value: 40, validFrom: "2026-10-31", validTo: "2027-03-15" } as const;
  const campaigns = [early, us];
  const november = new Date("2026-11-28T12:00:00Z");
  const march = new Date("2027-03-05T12:00:00Z");
  const april = new Date("2027-04-01T12:00:00Z");

  test("geçerli kampanyalar en çok indirim verenden başlar; tarihi geçen ve ülkesi tutmayan elenir", () => {
    const codes = (country: string | undefined, today: Date) => rankedCampaigns(founder, country, today, campaigns).map((c) => c.code);
    assert.deepEqual(codes("US", november), ["EARLY20", "USFOUNDER40"]);
    assert.deepEqual(codes("DE", november), ["EARLY20"]);
    assert.deepEqual(codes(undefined, november), ["EARLY20"], "ülke bilinmiyorsa ABD kampanyası uygulanmaz");
    assert.deepEqual(codes("US", march), ["USFOUNDER40"], "EARLY20'nin süresi doldu");
    assert.deepEqual(codes("US", april), []);
  });

  test("ülke yalnızca cevabı fiyatı değiştirebilecekse sorulur", () => {
    const ask = (country: string | undefined, today: Date) => residencyThatMatters(founder, country, today, campaigns);
    assert.deepEqual(ask(undefined, november), [], "EARLY20 daha iyi: sormak fiyatı değiştirmez");
    assert.deepEqual(ask(undefined, march), ["US"], "EARLY20 bitti: ABD'de yaşıyorsa 40 dolar indirim var");
    assert.deepEqual(ask("DE", march), [], "ülke biliniyor");
    assert.deepEqual(ask(undefined, april), [], "hiçbir kampanya geçerli değil");
  });
});
