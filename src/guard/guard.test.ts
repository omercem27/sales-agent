import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Quote } from "../types.ts";
import { checkClaims } from "./claims.ts";
import { detectStopRequest } from "./consent.ts";
import { checkDraft } from "./index.ts";
import { checkNumbers, findMoney, findPercents, parseAmount } from "./numbers.ts";
import { checkOrder, evidenceInMessage, type OrderRequest } from "./order.ts";

describe("rakam denetimi", () => {
  test("tutar yazımları", () => {
    assert.equal(parseAmount("1500"), 1500);
    assert.equal(parseAmount("1.500"), 1500);
    assert.equal(parseAmount("1,500"), 1500);
    assert.equal(parseAmount("1,500.00"), 1500);
    assert.equal(parseAmount("1.500,50"), 1500.5);
    assert.equal(parseAmount("1500,50"), 1500.5);
    assert.equal(parseAmount("99.90"), 99.9);
    assert.equal(parseAmount("1.5", "k"), 1500);
    assert.equal(parseAmount("2", " bin"), 2000);
  });

  test("para tutarlarını bulur", () => {
    const values = (text: string) => findMoney(text).map((m) => [m.value, m.currency]);
    assert.deepEqual(values("Bilet $1,500."), [[1500, "USD"]]);
    assert.deepEqual(values("Toplam 1.500 TL'dir."), [[1500, "TRY"]]);
    assert.deepEqual(values("Fiyat 1500 dolara geliyor"), [[1500, "USD"]]);
    assert.deepEqual(values("USD 2000 for the week"), [[2000, "USD"]]);
    assert.deepEqual(values("it is 750€ per person"), [[750, "EUR"]]);
    assert.deepEqual(values("2 bin dolar"), [[2000, "USD"]]);
    assert.deepEqual(values("Tutar 1.250 LİRA"), [[1250, "TRY"]]);
    assert.deepEqual(values("£400 or 500 pounds"), [[400, "GBP"], [500, "GBP"]]);
  });

  test("para olmayan sayıları para sanmaz", () => {
    assert.deepEqual(findMoney("3 kişi, 2 gün, 28 Kasım 2026, saat 14:00"), []);
    assert.deepEqual(findMoney("You can try 3 days first"), []);
    assert.deepEqual(findMoney("Stand 12 numarada, 21 günlük program"), []);
  });

  test("yüzdeleri bulur", () => {
    assert.deepEqual(findPercents("%20 indirim"), [20]);
    assert.deepEqual(findPercents("15% off"), [15]);
    assert.deepEqual(findPercents("yüzde 10 erken kayıt"), [10]);
  });

  const allowed = { amounts: [{ value: 1500, currency: "USD" }], percents: [10] };

  test("teklifteki tutar geçer", () => {
    assert.equal(checkNumbers("3 kişi için hafta sonu bileti $1,500.", allowed).ok, true);
    assert.equal(checkNumbers("Kodla %10 indirim uygulanıyor.", allowed).ok, true);
  });

  test("uydurma tutar, yanlış para birimi ve uydurma indirim engellenir", () => {
    assert.equal(checkNumbers("Size özel 1200 dolar yapabilirim.", allowed).ok, false);
    assert.equal(checkNumbers("Bilet 1500 euro.", allowed).ok, false);
    assert.equal(checkNumbers("%25 indirim yapalım.", allowed).ok, false);
  });
});

describe("garanti denetimi", () => {
  test("vaat içeren cümleler engellenir", () => {
    for (const text of [
      "Yatırımcı eşleşmesi garantili.",
      "Size yatırımcı bulacağımıza söz veriyorum.",
      "Kesinlikle yatırım alırsınız.",
      "We guarantee an investor meeting.",
      "I PROMISE you will meet investors.",
      "Yüzde yüz memnun kalırsınız.",
    ]) {
      assert.equal(checkClaims(text).ok, false, text);
    }
  });

  test("doğru uyarılar ve sıradan cümleler geçer", () => {
    for (const text of [
      "Yatırımcı eşleşmesi bir başvurudur, garanti değildir.",
      "Eşleşme için söz veremeyiz ama başvurunuzu iletiriz.",
      "A match is not guaranteed; it is an application.",
      "Hafta sonu bileti iki günü kapsıyor.",
      "Hangi günler gelebilirsiniz?",
    ]) {
      assert.equal(checkClaims(text).ok, true, text);
    }
  });
});

describe("yazmayın kelime ağı", () => {
  test("kanal kapatma istekleri", () => {
    for (const text of [
      "Lütfen beni aramayın",
      "bana yazma artık",
      "Bir daha mesaj atmayın.",
      "Rahatsız etmeyin lütfen",
      "Please stop calling me",
      "don't text me",
      "STOP",
    ]) {
      assert.equal(detectStopRequest(text)?.scope, "channel", text);
    }
  });

  test("bütün kanalları kapatma istekleri", () => {
    for (const text of [
      "Benimle hiçbir şekilde iletişime geçmeyin",
      "Beni listenizden çıkarın",
      "unsubscribe",
      "Do not contact me again",
      "Please remove me from your list",
    ]) {
      assert.equal(detectStopRequest(text)?.scope, "all", text);
    }
  });

  test("benzer görünen ama istek olmayan cümleler", () => {
    for (const text of [
      "Bana yazmanızı rica ederim",
      "Beni aramak isterseniz öğleden sonra uygunum",
      "Fiyatı göndermeyi ihmal etmeyin",
      "Can I stop by your booth?",
      "Nonstop toplantıdayım, akşam yazın",
      "Tamam, bilgileri bekliyorum",
    ]) {
      assert.equal(detectStopRequest(text), null, text);
    }
  });
});

describe("sipariş kapısı", () => {
  const quote: Quote = {
    id: "q1",
    leadId: "l1",
    ticketType: "weekend",
    amount: 1500,
    currency: "USD",
    status: "active",
  };
  const valid: OrderRequest = {
    lead: { id: "l1" },
    quote,
    customerMessage: "Tamam, 3 kişi için hafta sonu biletini onaylıyorum.",
    understanding: {
      purchase: "explicit_yes",
      refersToQuote: "this_quote",
      evidence: { purchase: "hafta sonu biletini onaylıyorum" },
    },
    yesVerified: true,
  };
  const withUnderstanding = (u: Partial<OrderRequest["understanding"]>): OrderRequest => ({
    ...valid,
    understanding: { ...valid.understanding, ...u },
  });

  test("bütün kanıtlar tamamsa geçer", () => {
    assert.deepEqual(checkOrder(valid), { ok: true });
  });

  test("tek bir kanıt eksikse sipariş açılmaz", () => {
    const cases: [string, OrderRequest][] = [
      ["zaten siparişi var", { ...valid, lead: { id: "l1", orderId: "o1" } }],
      ["teklif yok", { ...valid, quote: undefined }],
      ["teklif başkasının", { ...valid, quote: { ...quote, leadId: "l2" } }],
      ["teklif süresi dolmuş", { ...valid, quote: { ...quote, status: "expired" } }],
      ["belki dedi", withUnderstanding({ purchase: "leaning_yes" })],
      ["koşullu evet", withUnderstanding({ purchase: "conditional_yes" })],
      ["neye evet belli değil", withUnderstanding({ refersToQuote: "unclear" })],
      ["alıntı mesajda yok", withUnderstanding({ evidence: { purchase: "kesinlikle alıyorum" } })],
      ["alıntı boş", withUnderstanding({ evidence: {} })],
      ["ikinci kontrol geçilmedi", { ...valid, yesVerified: false }],
    ];
    for (const [name, request] of cases) {
      assert.equal(checkOrder(request).ok, false, name);
    }
  });

  test("alıntı karşılaştırması büyük harf, boşluk ve tırnak farkını tolere eder", () => {
    assert.equal(evidenceInMessage("  “ONAYLIYORUM” ", "Evet,  onaylıyorum."), true);
    assert.equal(evidenceInMessage("onaylıyorum", "Onaylamıyorum."), false);
  });
});

describe("tek kapı", () => {
  const allowed = { amounts: [{ value: 1500, currency: "USD" }], percents: [] };
  const open = { consent: { voice: true, whatsapp: true, email: true } };

  test("temiz taslak geçer", () => {
    const draft = { channel: "whatsapp" as const, text: "3 kişi için hafta sonu bileti 1500 dolar." };
    assert.deepEqual(checkDraft(draft, open, allowed), { ok: true });
  });

  test("kapalı kanal, metin ne olursa olsun engellenir", () => {
    const draft = { channel: "voice" as const, text: "Merhaba." };
    const result = checkDraft(draft, { consent: { ...open.consent, voice: false } }, allowed);
    assert.equal(result.ok === false && result.rule, "consent");
  });

  test("uydurma fiyat ve garanti engellenir", () => {
    const price = checkDraft({ channel: "email", text: "Size 900 dolar olur." }, open, allowed);
    assert.equal(price.ok === false && price.rule, "price_only_from_quote");
    const claim = checkDraft({ channel: "email", text: "Yatırımcı görüşmesi garantili." }, open, allowed);
    assert.equal(claim.ok === false && claim.rule, "no_guarantee");
  });
});
