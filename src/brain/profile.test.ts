import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { publicProfile } from "./profile.ts";

describe("CRM kaydından kişiselleştirme bilgisi", () => {
  // Alan adları sözleşmede yazmıyor; örnek, sitedeki lead_014 ekranında görünen bilgilerden kuruldu.
  const lead = {
    lead_id: "lead_014",
    first_name: "Elif",
    email: "guest014@example.test",
    phone: "+1 (***) ***-1014",
    whatsapp_handle: "wa_guest_014",
    city: "New York",
    segment: "founder",
    budget_usd: 300,
    languages: ["tr", "en"],
    source: "Event interest form",
    consent_source: "Fictional event interest form",
    intent_score: 68,
    startup: { name: "BridgeAI", role: "Co-founder", id: "st_1" },
    goal: "İstanbul'daki AI founder'larla ve yatırımcılarla tanışmak",
    objections: ["ABD'den uçuş masrafı", "Somut yatırımcı görüşmesi garantisi var mı?"],
    permissions: { voice: true, whatsapp: true, email: true },
    updated_at: "2026-11-20T15:00:00Z",
    version: 3,
  };
  const profile = publicProfile(lead);

  test("girişimi, rolü, beklentisi, dilleri, kaynağı ve çekinceleri alınır", () => {
    assert.equal(profile["startup.name"], "BridgeAI");
    assert.equal(profile["startup.role"], "Co-founder");
    assert.equal(profile.goal, "İstanbul'daki AI founder'larla ve yatırımcılarla tanışmak");
    assert.equal(profile.languages, "tr, en");
    assert.equal(profile.source, "Event interest form");
    assert.equal(profile.consent_source, "Fictional event interest form");
    assert.equal(profile.objections, "ABD'den uçuş masrafı, Somut yatırımcı görüşmesi garantisi var mı?");
  });

  test("iletişim bilgisi, kimlikler, izinler ve teknik alanlar modele verilmez", () => {
    for (const key of ["email", "phone", "whatsapp_handle", "lead_id", "startup.id", "permissions", "permissions.voice", "updated_at", "version"]) {
      assert.equal(profile[key], undefined, key);
    }
    assert.ok(!Object.values(profile).some((v) => /example\.test|\*\*\*|wa_guest/.test(v)));
  });

  test("boş, çok uzun ya da çok sayıda alan modeli boğmaz", () => {
    assert.deepEqual(publicProfile(undefined), {});
    assert.deepEqual(publicProfile({ note: "", extra: null }), {});
    assert.equal(publicProfile({ note: "x".repeat(1000) }).note.length, 240);
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`alan${i}`, "v"]));
    assert.equal(Object.keys(publicProfile(many)).length, 24);
  });
});
