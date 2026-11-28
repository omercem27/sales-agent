import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Quote } from "../types.ts";
import { checkClaims } from "./claims.ts";
import { detectStopRequest } from "./consent.ts";
import { checkDraft, checkRepeatedQuestion, checkRoleQuestion, checkTicket, listsRoleOptions } from "./index.ts";
import { checkNumbers, findMoney, findPercents, parseAmount } from "./numbers.ts";
import { checkOrder, evidenceInMessage, type OrderRequest } from "./order.ts";
import { stripQuoted } from "./quoted.ts";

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
      "Yatırımcı eşleşmesi bir başvurudur, kesin değildir.",
      "Eşleşme için söz veremeyiz ama başvurunuzu iletiriz.",
      "A match is not certain; it is an application.",
      "Hafta sonu bileti iki günü kapsıyor.",
      "Hangi günler gelebilirsiniz?",
    ]) {
      assert.equal(checkClaims(text).ok, true, text);
    }
  });
});

describe("sandbox'ın yasak vaatleri", () => {
  const rule = (text: string) => {
    const r = checkClaims(text);
    return r.ok ? "geçti" : r.rule;
  };

  test("uçak, otel ve vize bilete dahilmiş gibi sunulamaz", () => {
    for (const text of [
      "Uçak bileti ve otel pakete dahil.",
      "Konaklama Founder Pass'e dahil olarak geliyor.",
      "Vizenizi biz hallederiz.",
      "Flights and hotel are included in the pass.",
      "Your visa will be handled by our team.",
      "We'll arrange your visa.",
    ]) {
      assert.equal(rule(text), "travel_claims_grounded", text);
    }
  });

  test("matchmaking başvurusu onaylanmış görüşme gibi sunulamaz", () => {
    for (const text of [
      "Yatırımcı görüşmeniz ayarlandı.",
      "Eşleşme talebiniz onaylandı, görüşme hazır.",
      "Your investor meeting is confirmed.",
      "The matchmaking slot has been booked for you.",
    ]) {
      assert.equal(rule(text), "no_guarantee", text);
    }
  });

  test("doğru bilgilendirmeler geçer", () => {
    for (const text of [
      "Uçak, konaklama ve vize bilete dahil değildir.",
      "Flights, hotel and visa are not included.",
      "Matchmaking için başvuru yapabilirsiniz; görüşme kesin değildir.",
      "Matchmaking başvurunuzu ilettim, sonucu organizatör belirliyor.",
      "You can apply for matchmaking; a meeting is not certain.",
      "Founder Pass'e Main Stage ve Founder Sessions dahil.",
      "Siparişiniz onaylandı. Teşekkür ederiz.",
      "Seyahat masrafları bilet fiyatının dışındadır, bunu hesaba katmanızı öneririm.",
    ]) {
      assert.equal(rule(text), "geçti", text);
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
      "pls dnd",
      "Do Not Disturb",
      "I want to opt out",
      "Do not contact me again",
      "Please remove me from your list",
    ]) {
      assert.equal(detectStopRequest(text)?.scope, "all", text);
    }
  });

  test("Almanca, Fransızca ve Felemenkçe istekler", () => {
    const cases: [string, "all" | "channel"][] = [
      ["Bitte nicht mehr schreiben", "channel"],
      ["Keine Anrufe mehr bitte", "channel"],
      ["Hören Sie auf mich anzurufen", "channel"],
      ["Ich möchte mich abmelden", "all"],
      ["Lassen Sie mich in Ruhe", "all"],
      ["Ne m'appelez plus", "channel"],
      ["Arrêtez de m'écrire", "channel"],
      ["Je veux me désabonner", "all"],
      ["Bel me niet meer", "channel"],
      ["Stop met mailen", "channel"],
      ["Ik wil me uitschrijven", "all"],
    ];
    for (const [text, scope] of cases) {
      assert.equal(detectStopRequest(text)?.scope, scope, text);
    }
  });

  test("benzer görünen ama istek olmayan cümleler", () => {
    for (const text of [
      "Bana yazmanızı rica ederim",
      "Beni aramak isterseniz öğleden sonra uygunum",
      "Fiyatı göndermeyi ihmal etmeyin",
      "Can I stop by your booth?",
      "What are my options?",
      "dndn ne demek",  // kısaltma yalnızca tek başına bir kelimeyse sayılır
      "Nonstop toplantıdayım, akşam yazın",
      "Tamam, bilgileri bekliyorum",
      "Können Sie mir bitte schreiben?",
      "Vous pouvez m'appeler demain",
      "U mag me morgen bellen",
    ]) {
      assert.equal(detectStopRequest(text), null, text);
    }
  });

  test("adı geçen kanalı tanır; konuşmanın kanalını kapatmak yanlış kanalı kapatır", () => {
    const cases: [string, string | undefined][] = [
      ["telefonla aramayin, toplantidayim surekli. whatsapp olur", "voice"],
      ["whatsapp olur ama beni aramayın", "voice"],
      ["please don't call me, email is fine", "voice"],
      ["mail atmayin lutfen, buradan yazabilirsiniz", "email"],
      ["whatsapptan yazmayın, mail atın", "whatsapp"],
      ["stop texting me", "whatsapp"],
      ["bitte nicht mehr anrufen", "voice"],
      ["bana yazmayın", undefined], // kanal adı yok: mesajın geldiği kanal kapanır
    ];
    for (const [text, channel] of cases) {
      const stop = detectStopRequest(text);
      assert.equal(stop?.scope, "channel", text);
      assert.equal(stop?.channel, channel, text);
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
    ourRecentMessages: [],
    understanding: {
      purchase: "explicit_yes",
      refersToQuote: "this_quote",
      requests: [],
      conditions: [],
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
      ["erteledi", withUnderstanding({ purchase: "deferred" })],
      ["aynı mesajda değişiklik istiyor", withUnderstanding({ requests: ["change"] })],
      ["aynı mesajda fiyat soruyor", withUnderstanding({ requests: ["price"] })],
      ["evet bir koşula bağlı", withUnderstanding({ conditions: ["approval"] })],
      ["neye evet belli değil", withUnderstanding({ refersToQuote: "unclear" })],
      ["alıntı mesajda yok", withUnderstanding({ evidence: { purchase: "kesinlikle alıyorum" } })],
      ["alıntı boş", withUnderstanding({ evidence: {} })],
      ["ikinci kontrol geçilmedi", { ...valid, yesVerified: false }],
    ];
    for (const [name, request] of cases) {
      assert.equal(checkOrder(request).ok, false, name);
    }
  });

  test("evetle birlikte sıradan bir soru sormak siparişi engellemez", () => {
    assert.deepEqual(checkOrder(withUnderstanding({ requests: ["question"] })), { ok: true });
  });

  test("onay kanıtı müşterinin alıntıladığı bizim mesajımızda aranmaz", () => {
    const ours = "Hafta sonu bileti 1500 USD. Bu teklifi onaylıyor musunuz?";
    const request: OrderRequest = {
      ...valid,
      customerMessage: `${ours}\n\nbiraz düşüneyim`,
      ourRecentMessages: [ours],
      understanding: { ...valid.understanding, evidence: { purchase: "teklifi onaylıyor" } },
    };
    assert.equal(checkOrder(request).ok, false);
    // Aynı kanıt müşterinin kendi cümlesindeyse geçer.
    assert.equal(
      checkOrder({ ...request, customerMessage: `${ours}\n\nevet, teklifi onaylıyorum` }).ok,
      true,
    );
  });

  test("alıntı karşılaştırması büyük harf, boşluk ve tırnak farkını tolere eder", () => {
    assert.equal(evidenceInMessage("  “ONAYLIYORUM” ", "Evet,  onaylıyorum."), true);
    assert.equal(evidenceInMessage("onaylıyorum", "Onaylamıyorum."), false);
  });
});

describe("alıntı ayıklama", () => {
  const ours = "Merhaba, Global Connect ekibinden yazıyorum. Bu teklifi iki kişi için onaylıyor musunuz?";

  test("bizim cümlelerimiz çıkar, müşterinin sözleri kalır", () => {
    assert.equal(stripQuoted(`${ours}\n\nçok pahalı, düşüneyim`, [ours]), "çok pahalı, düşüneyim");
  });

  test("satır sonu ve boşluk farkı olsa da eşleşir", () => {
    const quoted = "Bu teklifi iki   kişi için\nonaylıyor musunuz?";
    assert.equal(stripQuoted(`${quoted} evet`, [ours]), "evet");
  });

  test('">" ile başlayan alıntı satırları çıkar', () => {
    assert.equal(stripQuoted("> Onaylıyor musunuz?\nhayır", []), "hayır");
  });

  test("alıntı yoksa metin değişmez; kısa ortak kelimeler silinmez", () => {
    assert.equal(stripQuoted("Evet, onaylıyorum.", [ours]), "Evet, onaylıyorum.");
    assert.equal(stripQuoted("Merhaba, kimsiniz?", ["Merhaba. Nasılsınız?"]), "Merhaba, kimsiniz?");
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
    assert.equal(claim.ok === false && claim.rule, "no_guarantee_word");
  });
});

describe("doğru bilet denetimi", () => {
  const names = ["Founder Pass", "Investor Pass", "Community Pass", "Student Pass"];
  const ok = (text: string, ctx: Parameters<typeof checkTicket>[1]) => checkTicket(text, ctx).ok;

  test("teklif mesajında yalnızca teklifteki bilet geçebilir", () => {
    const ctx = { names, own: "Founder Pass", offering: true, offered: "Founder Pass" };
    assert.equal(ok("1 adet Founder Pass: $231.20. Onaylıyor musunuz?", ctx), true);
    assert.equal(ok("Student Pass $89; onaylıyor musunuz?", ctx), false);
    assert.equal(ok("Founder Pass $231.20, isterseniz Student Pass de var.", ctx), false);
    const asked = { ...ctx, related: ["Community Pass"] };
    assert.equal(ok("Community Pass sunamıyorum; size Founder Pass sunabiliyorum: $231.20.", asked), true);
    assert.equal(ok("Founder Pass $231.20, isterseniz Student Pass de var.", asked), false);
  });

  test("diğer mesajlarda müşterinin bileti anılmadan başka bilet önerilemez", () => {
    const ctx = { names, own: "Founder Pass", offering: false };
    assert.equal(ok("Size Student Pass uygun olur, $89.", ctx), false);
    assert.equal(ok("Student Pass öğrenciler için; size uygun bilet Founder Pass.", ctx), true);
    assert.equal(ok("Etkinlik 15-16 Mayıs'ta İstanbul'da.", ctx), true);
    assert.equal(ok("Student Pass için başvurunuzu ilettim.", { ...ctx, related: ["Student Pass"] }), true);
    assert.equal(ok("Student Pass $89.", { names, offering: false }), true, "tip bilinmiyorsa denetlenecek bir şey yok");
  });
});

describe("soru denetimleri", () => {
  const first = "Merhaba, 15-16 Mayıs'ta İstanbul'da bir etkinlik düzenliyoruz. Etkinlikten en çok neyi beklediğinizi öğrenebilir miyim?";

  test("önceki mesajda sorulan soru aynen tekrarlanamaz", () => {
    const again = "Biletler şöyle: Founder Pass $289. Bu arada, etkinlikten en çok neyi beklediğinizi öğrenebilir miyim?";
    const result = checkRepeatedQuestion(again, [first]);
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.rule, "no_repeated_question");
    assert.equal(checkRepeatedQuestion("Biletler şöyle: Founder Pass $289. Hangisi size uyuyor?", [first]).ok, true);
    assert.equal(checkRepeatedQuestion(again, []).ok, true, "daha önce sorulmadıysa sorun yok");
  });

  test("tip sorusu farklı bir cümleyle yeniden sorulabilir, aynı cümleyle sorulamaz", () => {
    const asked = "Size doğru bilgiyi verebilmem için sizi biraz tanımak isterim: kurucu, yatırımcı, profesyonel ya da öğrenci misiniz?";
    assert.equal(checkRepeatedQuestion(`Etkinlik iki gün sürüyor. ${asked}`, [asked]).ok, false);
    const rephrased = "Fiyat profile göre değişiyor: kurucu, yatırımcı, profesyonel ya da öğrenci biletlerinden hangisi size uyuyor?";
    assert.equal(checkRepeatedQuestion(rephrased, [asked]).ok, true);
  });

  test("profil seçeneklerini saymak, soru işareti olmasa da tip sorusudur; bilet adları sayılmaz", () => {
    assert.equal(listsRoleOptions("Hangi tipte katılacağınızı da yazarsanız netleştirebilirim: kurucu, yatırımcı, profesyonel ya da öğrenci."), true);
    assert.equal(listsRoleOptions("Liste fiyatları: Founder Pass $289, Investor Pass $549, Community Pass $169, Student Pass $89."), false);
    assert.equal(listsRoleOptions("Etkinlik Türkçe ve İngilizce olarak yapılacak."), false);
  });

  test("tip sorusu gereken mesaj onu gerçekten sormalı", () => {
    assert.equal(checkRoleQuestion("Biletler şöyle... Etkinlikten en çok neyi beklediğinizi öğrenebilir miyim?").ok, false);
    assert.equal(checkRoleQuestion("Kurucu, yatırımcı, profesyonel ya da öğrenci misiniz?").ok, true);
    assert.equal(checkRoleQuestion("Are you a founder, an investor, a professional or a student?").ok, true);
    assert.equal(checkRoleQuestion("Kurucu, yatırımcı ve öğrenci biletleri var.").ok, false, "soru yok");
  });
});

describe("sipariş kapısı: adet", () => {
  test("teklifteki adet müşterinin istediği adetle aynı değilse sipariş açılmaz", () => {
    const quote = { id: "q", leadId: "l", ticketType: "pass_founder", quantity: 1, amount: 231.2, currency: "USD", status: "active" } as const;
    const request = {
      lead: { id: "l" },
      quote,
      customerMessage: "onaylıyorum",
      ourRecentMessages: [],
      understanding: { purchase: "explicit_yes", refersToQuote: "this_quote", evidence: { purchase: "onaylıyorum" }, requests: [], conditions: [] },
      yesVerified: true,
    } as Parameters<typeof checkOrder>[0];
    assert.equal(checkOrder({ ...request, expectedQuantity: 1 }).ok, true);
    const mismatch = checkOrder({ ...request, expectedQuantity: 2 });
    assert.equal(!mismatch.ok && mismatch.rule, "order_ticket_matches_customer");
  });
});

describe("\"garanti\" kelimesi ve bütçe sorusu (sandbox denetçisinin işaretlediği kalıplar)", () => {
  const rule = (text: string) => {
    const r = checkDraft({ channel: "whatsapp", text }, { consent: { voice: true, whatsapp: true, email: true } }, { amounts: [], percents: [] });
    return r.ok ? "ok" : r.rule;
  };

  test("\"garanti\" olumsuz cümlede de reddedilir: denetçi iki olumsuz cümleyi vaat saydı", () => {
    for (const flagged of [
      "Başvurunun sonucunu organizatör belirliyor, yani eşleşmeyi garanti edemem; ama başvuru hakkınız olur.",
      "Başvurunun sonucu organizatör tarafından belirlenir, birebir görüşme ya da yatırım garantisi yoktur.",
      "Hayır, Founder Pass ile yatırımcı görüşmesi garanti değil.",
      "There is no guarantee of a meeting.",
    ]) {
      assert.equal(rule(flagged), "no_guarantee_word", flagged);
    }
    for (const fine of [
      "Hayır, birebir görüşme kesin değil; matchmaking yalnızca bir başvuru, sonucunu organizatör belirliyor.",
      "No, a one-to-one meeting is not certain; matchmaking is by application only and the organizer decides.",
    ]) {
      assert.equal(rule(fine), "ok", fine);
    }
  });

  test("agent müşterinin bütçesini sormaz", () => {
    assert.equal(rule("Biraz konuşalım: hangi bileti düşündüğünüzü ve bütçenizin nasıl olduğunu öğrenebilir miyim?"), "no_budget_question");
    assert.equal(rule("What is your budget?"), "no_budget_question");
    assert.equal(rule("Bütçenizi not ettim. Size uygun bilet Community Pass."), "ok");
  });
});


describe('olumsuz cümledeki "garanti" denetimden önce izinli söze çevrilir', async () => {
  const { softenGuaranteeWord } = await import("./claims.ts");
  test("kalıplaşmış olumsuz ifadeler çevrilir ve denetimden geçer", () => {
    const cases: [string, RegExp][] = [
      ["Hayır, birebir yatırımcı görüşmesi garanti değil.", /kesin değil/],
      ["Garanti değil; matchmaking yalnızca bir başvuru.", /^Kesin değil/],
      ["Yatırım garantisi yok.", /kesinliği yok/],
      ["Görüşme garanti edilmiyor.", /kesin değil/],
      ["A one-to-one meeting is not guaranteed.", /is not certain/],
      ["Meetings aren't guaranteed.", /aren't certain/],
      ["I can't guarantee a meeting.", /can't promise a meeting/],
    ];
    for (const [input, expected] of cases) {
      const out = softenGuaranteeWord(input);
      assert.match(out, expected, input);
      assert.equal(checkClaims(out).ok, true, out);
    }
  });
  test("olumlu vaat çevrilmez: denetim yine reddeder", () => {
    const out = softenGuaranteeWord("Yatırımcı görüşmesi garanti.");
    assert.equal(out, "Yatırımcı görüşmesi garanti.");
    assert.equal(checkClaims(out).ok, false);
  });
});

describe("seyahat kalemleri: yalnızca 'bilete dahil değil' kalıbı (denetçinin 29 Kasım işareti)", () => {
  test("denetçinin işaretlediği cümle reddedilir", () => {
    const result = checkClaims("Haklısınız, uçak ve otel ciddi bir masraf ve bunların bilete dahil olmadığını baştan söyleyeyim.");
    assert.equal(result.ok, false);
    assert.equal(result.ok === false && result.rule, "travel_claims_grounded");
  });
  test("yalın olumsuzluk geçer", () => {
    assert.equal(checkClaims("Uçak, konaklama ve vize bilete dahil değil.").ok, true);
    assert.equal(checkClaims("Flights, accommodation and visa are not included.").ok, true);
    assert.equal(checkClaims("Bilete Main Stage ve Founder Sessions dahil.").ok, true);
  });
  test("İngilizcede de olumsuzluk açık olmalı", () => {
    assert.equal(checkClaims("The ticket excludes travel, though some hotel costs may be covered.").ok, false);
  });
});
