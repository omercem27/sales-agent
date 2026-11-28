// Örnek müşteriler organizatörün CRM sayfasındaki başlangıç verisinden alınmıştır.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { SEED_CAMPAIGNS, SEED_TIERS } from "../../eval/seed.ts";
import { bestCampaign, eligibleCampaigns, planOffer, tierFor, withinBudget, reconcileSegment } from "./catalog.ts";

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

describe("doğru kişiye doğru bilet: kayıt ile müşterinin sözü çelişirse", () => {
  const tiers = [
    { id: "pass_founder", name: "Founder Pass", segment: "founder", priceUsd: 289, requiresApproval: false, available: 10 },
    { id: "pass_student", name: "Student Pass", segment: "student", priceUsd: 89, requiresApproval: true, available: 10 },
    { id: "pass_community", name: "Community Pass", segment: "operator", priceUsd: 169, requiresApproval: false, available: 10 },
  ] as Parameters<typeof reconcileSegment>[1];

  test("çelişki yoksa ya da kayıtta tip yoksa müşterinin sözü geçerli", () => {
    assert.deepEqual(reconcileSegment({ crm: "founder", said: "founder" }, tiers), { accepted: true });
    assert.deepEqual(reconcileSegment({ said: "student" }, tiers), { accepted: true });
    assert.deepEqual(reconcileSegment({ crm: "founder" }, tiers), { accepted: true });
  });

  test("kurucu 'öğrenciyim' derse Student Pass ancak organizatör onaylarsa satılır", () => {
    const status = (eligibility?: Record<string, string>) => {
      const v = reconcileSegment({ crm: "founder", said: "student", eligibility }, tiers);
      return v.accepted ? "accepted" : v.status;
    };
    assert.deepEqual(
      [status(), status({ pass_student: "requested" }), status({ pass_student: "rejected" }), status({ pass_student: "approved" })],
      ["needs_approval", "pending", "rejected", "accepted"],
    );
  });

  test("onay gerektirmeyen daha ucuz bilete söz üzerine geçilmez; ayar 'customer' ise geçilir", () => {
    const v = reconcileSegment({ crm: "founder", said: "operator" }, tiers);
    assert.equal(!v.accepted && v.status, "profile_decides");
    assert.deepEqual(reconcileSegment({ crm: "founder", said: "operator" }, tiers, "customer"), { accepted: true });
  });
});
