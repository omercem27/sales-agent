import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { SEED_TIERS } from "../../eval/seed.ts";
import { checkClaims, checkRoleQuestion } from "../guard/index.ts";
import { firstTouchStats, isBlankLead, loadFirstTouchVariants, pickVariant, renderVariant } from "./first-touch.ts";

const variants = loadFirstTouchVariants();

describe("jenerik ilk mesaj", () => {
  test("playbook'ta en az iki sürüm var; her biri iki dilde, tarih ve şehirle, tek soruyla", () => {
    assert.ok(variants.length >= 2);
    for (const v of variants) {
      for (const text of [v.tr, v.en]) {
        assert.match(text, /15-16 Ma[yi]/i, v.id);
        assert.match(text, /[İI]stanbul/, v.id);
        assert.equal(text.split("?").length - 1, 1, `${v.id}: tek soru olmalı`);
        assert.equal(checkClaims(text).ok, true, `${v.id}: yasak vaat`);
        assert.doesNotMatch(text, /ilgilenmiyorsanız|not interested|unsubscribe/i, `${v.id}: vazgeçmeye davet`);
        // Müşteri etkinliği ilk kez duyuyor: soru etkinlik hakkında değil, kendisi hakkında olmalı.
        assert.equal(checkRoleQuestion(text).ok, true, `${v.id}: kurucu mu, yatırımcı mı, çalışan mı, öğrenci mi diye açıkça sormalı`);
        assert.doesNotMatch(text, /profil|segment/i, `${v.id}: müşterinin anlamayacağı kelime`);
        assert.doesNotMatch(text, /bekli(yor|rdi)|expect/i, `${v.id}: etkinlik hakkında soru`);
      }
    }
  });

  test("müşteriye düşen sürüm kimliğinden türetilir: tekrar çalıştırınca değişmez, müşterilere dağılır", () => {
    assert.equal(pickVariant("lead-42", variants)?.id, pickVariant("lead-42", variants)?.id);
    const used = new Set(Array.from({ length: 200 }, (_, i) => pickVariant(`lead-${i}`, variants)!.id));
    assert.equal(used.size, variants.length);
    assert.equal(pickVariant("x", []), undefined);
  });

  test("metin: ad varsa eklenir; fiyatlar katalogdan gelir, katalog yoksa fiyatlı sürüm kullanılmaz", () => {
    const priced = variants.find((v) => v.tr.includes("{min_price}"))!;
    const text = renderVariant(priced, "tr", { name: "Elif" }, SEED_TIERS)!;
    assert.match(text, /^Merhaba Elif,/);
    assert.match(text, /\$89 ile \$549/);
    assert.equal(renderVariant(priced, "tr", {}, []), undefined);
    assert.match(renderVariant(variants[0], "en", {}, [])!, /^Hi, /);
  });

  test("hiçbir şey bilmediğimiz müşteri: tip, çekince ve CRM bilgisi yok", () => {
    assert.equal(isBlankLead({ facts: { objections: [] }, crm: {} }), true);
    assert.equal(isBlankLead({ segment: "founder", facts: { objections: [] } }), false);
    assert.equal(isBlankLead({ facts: { objections: [] }, crm: { startup: "Acme" } }), false);
  });

  test("sürüm başına sonuç: cevap, öğrenilen tip, sipariş, vazgeçen", () => {
    const open = { voice: false, whatsapp: true, email: true };
    const closed = { voice: false, whatsapp: false, email: false };
    const stats = firstTouchStats([
      { variants: { first_touch: "a" }, engaged: true, facts: { segment: "founder", objections: [] }, orderId: "o1", consent: open },
      { variants: { first_touch: "a" }, engaged: false, facts: { objections: [] }, consent: closed },
      { variants: { first_touch: "b" }, engaged: true, facts: { objections: [] }, consent: open },
      { variants: {}, engaged: true, facts: { objections: [] }, consent: open },
    ]);
    assert.deepEqual(stats, [
      { variant: "a", sent: 2, replied: 1, typeLearned: 1, ordered: 1, stopped: 1 },
      { variant: "b", sent: 1, replied: 1, typeLearned: 0, ordered: 0, stopped: 0 },
    ]);
  });
});
