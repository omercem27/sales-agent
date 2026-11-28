import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { onlyGreeting } from "./pipeline.ts";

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
