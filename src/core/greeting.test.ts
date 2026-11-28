import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { onlyGreeting, openTier, usOnlyOffer } from "./pipeline.ts";

describe("görüşme açılışı: yalnızca selam mı, yoksa müşteri bir şey söyledi mi", () => {
  test("selamlar", () => {
    for (const text of ["Evet, buyrun.", "Merhaba, dinliyorum.", "Evet, konuşabiliriz.", "Evet, buyrun. Aradığınız için teşekkürler!", "Hello, speaking."]) {
      assert.equal(onlyGreeting(text), true, text);
    }
  });
  test("selamdan fazlası: ilk sözümüz buna karşılık olmalı", () => {
    for (const text of [
      "Çok vaktim yok, kısa tutabilir miyiz?",
      "Şu an uzun konuşamam, detayları WhatsApp’tan yazabilir misiniz?",
      "Evet, buyrun. Çok vaktim yok, kısa tutabilir miyiz?",
      "Şirket adına fatura gerekir; bu mümkün mü?",
      "Merhaba, dinliyorum. Bilet fiyatı bana biraz yüksek geliyor.",
    ]) {
      assert.equal(onlyGreeting(text), false, text);
    }
  });
});

test("tipi bilinmeyen müşteriye varsayılan bilet: onay gerektirmeyen, yeri olan en uygun fiyatlı bilet", () => {
  const tier = (id: string, segment: string, priceUsd: number, requiresApproval: boolean, available = 10) =>
    ({ id, name: id, segment, priceUsd, requiresApproval, available }) as never;
  const tiers = [tier("pass_student", "student", 89, true), tier("pass_founder", "founder", 289, false), tier("pass_community", "operator", 169, false), tier("pass_investor", "investor", 549, true)];
  assert.equal(openTier(tiers)?.id, "pass_community");
  // Yeri kalmayan bilet önerilmez.
  assert.equal(openTier([tier("pass_community", "operator", 169, false, 0), tier("pass_founder", "founder", 289, false)])?.id, "pass_founder");
  assert.equal(openTier([tier("pass_investor", "investor", 549, true)]), undefined);
});

test("ABD'ye özel indirim iddiası: katılımcı profilini anlatan cümle sayılmaz", () => {
  assert.equal(usOnlyOffer("ABD'de yaşayan kuruculara özel yüzde 40 indirim var."), true);
  assert.equal(usOnlyOffer("USFOUNDER40 kodunu kullanabilirsiniz."), true);
  assert.equal(usOnlyOffer("There is a discount for founders living in the US."), true);
  assert.equal(usOnlyOffer("Katılımcılar ağırlıklı olarak ABD'de yaşayan Türk girişimciler, yatırımcılar ve profesyoneller."), false);
  assert.equal(usOnlyOffer("Katılımcılar ABD'de yaşayan Türk girişimciler. EARLY20 indirimi ise herkese açık."), false);
});
