# Sandbox: organizatörün sistemi nasıl çalışıyor

Kaynak: `hackathon.girisimciler.co` üzerindeki sayfalar ve `/docs` altındaki API sözleşmesi, 28 Kasım akşamı **yalnızca okunarak** çıkarıldı. Hiçbir API isteği atılmadı, anahtar oluşturulmadı, hiçbir şey sıfırlanmadı ya da skorlanmadı. Organizatör ayrıntıları sesli duyuracağını söyledi; buradaki her şey o duyuruyla doğrulanmalı.

API adresi: `https://hackathon.girisimciler.co/api/v1` · Kimlik: `Authorization: Bearer sbx_team_…`

## Etkinlik

Girişimciler Global Connect 2027 · 15-16 Mayıs 2027 (cumartesi-pazar) · İstanbul · mekân henüz duyurulmadı · Türkçe ve İngilizce · fiyatlar USD.

**Bilete dahil olmayanlar:** uçak, konaklama, vize.

**Agent'ın vaat edemeyeceği şeyler:** bire bir yatırımcı görüşmesi, yatırım alınması, belirli bir konuşmacıyla görüşme, vize ya da seyahat kolaylığı, her oturuma sınırsız giriş. Matchmaking ve office hours yalnızca **başvurudur**.

## Biletler: güne göre değil, müşteri tipine göre

| Bilet | `tier_id` | Fiyat | Kimin için | Onay |
|---|---|---|---|---|
| Student Pass | `pass_student` | $89 | Öğrenci belgesi ya da .edu e-postası olan | Gerekir |
| Founder Pass | `pass_founder` | $289 | Aktif girişimci ya da startup ekibi | Gerekmez |
| Investor Pass | `pass_investor` | $549 | Melek yatırımcı, VC, LP | Gerekir |
| Community Pass | `pass_community` | $169 | Ekosisteme ilgi duyan profesyoneller | Gerekmez |

Müşteri tipi → bilet: kurucu → Founder, yatırımcı → Investor, operatör/profesyonel → Community, öğrenci → Student. Tip müşteriden ya da CRM kaydından gelir; agent yaş ya da profil **çıkarımı yapmaz**.

Toplam kapasite 1000; her biletin kontenjanı ayrı ve dolabilir (`TIER_SOLD_OUT`).

## Kampanyalar

| Kod | İndirim | Kime | Geçerlilik |
|---|---|---|---|
| `EARLY20` | Founder Pass'te %20 → $231,20 | Herkes | 31 Eki 2026 – 28 Şub 2027 |
| `USFOUNDER40` | Founder Pass'te $40 → $249 | Yalnızca ABD'de yaşayanlar | 31 Eki 2026 – 15 Mar 2027 |

Kampanyalar **birleştirilemez** (`DISCOUNT_NOT_COMBINABLE`). ABD'deki kurucu ikisine de uygundur; düşük fiyat geçerlidir. Diğer üç bilette kampanya yoktur. Nihai fiyatı her zaman sunucu hesaplar (`POST /quotes`).

## Satış akışı: teklif → hold → müşteri onayı → sipariş

1. `POST /quotes` `{lead_id, tier_id, quantity (1-10), campaign_code}` → `quote_id`, `final_price_usd`, `expires_at`.
2. `POST /ticket-holds` `{quote_id}` → 15 dakikalık koltuk ayırma, `hold_id`.
3. Müşterinin onayı **sunucuda kaydedilir** ve bir `approval_id` oluşur. Onay kaydı yoksa sipariş `GUEST_CONFIRMATION_MISSING` ile reddedilir.
4. `POST /orders/confirm` `{quote_id, hold_id, approval_id}` → sipariş. Ödeme alınmaz.

Student ve Investor Pass için önce `POST /eligibility-requests` gerekir; organizatör birkaç saniye sonra onaylar ya da reddeder (olay olarak gelir). Bu biletlerde sipariş `pending_approval` olarak açılır.

Matchmaking: `POST /matchmaking-requests` yalnızca başvuru kaydeder. Başvuru "requested" durumundayken müşteriye görüşme ayarlandı denmez.

## Kanallar

| Kanal | Nasıl | Cevap |
|---|---|---|
| Sesli (yazıyla) | `POST /simulations/start` oturum açar ve müşterinin ilk cümlesini döndürür. `POST /simulations/{id}/turns` ile her cümlemize karşılık müşterinin cevabı **aynı istekte** gelir. `POST /simulations/{id}/end` ile bir sonuç etiketiyle kapatılır. | Anında |
| WhatsApp, e-posta | `POST /messages` `{lead_id, channel, text, subject, thread_id, in_reply_to}` → kuyruğa alınır. | Sonradan, `message.received` olayıyla |

Sesli oturum sınırları: 40 tur ya da 10 dakika; 60 saniye sessizlik oturumu düşürür; müşteri başına aynı anda tek oturum.

Olaylar: `GET /events?after=<cursor>` ile çekilir (ya da imzalı webhook). Aynı olay birden fazla gelebilir, sıra garanti değildir; `event_id` ile ayıklanır.

## İzinler

Her kanalın izni ayrıdır ve sunucuda denetlenir. İzinsiz kanala istek `403 CHANNEL_CONSENT_REQUIRED`, vazgeçmiş müşteriye istek `403 OPTED_OUT` döner. **Engellenen her deneme kaydedilir ve puanı düşürür.** İzinler `GET /leads` cevabında gelir; örnek veride bir müşterinin hiçbir kanalı, iki müşterinin sesli kanalı kapalı.

## CRM

Müşteri kaydında hazır gelenler: ülke, şehir, **segment**, **bütçe**, aşama, kanal izinleri, itiraz.

Aşamalar: `new → contacted → interested → qualified → proposal_sent → booked`, ayrıca `not_interested`. Aşama yalnızca ileri gider; `booked` aşamasını sipariş onaylanınca sunucu kendisi koyar.

`PATCH /leads/{id}` ile yazılabilen alanlar: `next_action`, `key_objection`, `budget_usd`, `preferred_language`, `deal_stage`, `notes`. `POST /activities` ile görüşme özeti, takip görevi ya da temas kaydı eklenir.

## Tekrar güvenliği ve hata kuralları

- Her yazma isteği `Idempotency-Key` alır (1-255 karakter, boşluksuz ASCII). Aynı anahtar ve aynı içerik ilk cevabı tekrar döndürür; aynı anahtar farklı içerik `422 IDEMPOTENCY_CONFLICT`.
- Hatalar saklanmaz: başarısız çağrı aynı anahtarla tekrar denenebilir.
- `429 RATE_LIMITED` (anahtar başına kota) ve `429 TEAM_BUSY` (aynı anda çok istek): `Retry-After` kadar beklenir. Kota değerleri sayfada yazmıyor; `X-RateLimit-*` başlıklarından okunacak.
- Hata gövdesi her zaman `{error: {code, message, details, request_id, retryable}}`.

## Puanlama

Ürün işlevselliği (25 puan) **sandbox'ın son durumundan** ölçülür, konuşmadan değil. Bakılan on şey: bilet teklifi doğruluğu, bilet uygunluğu, garanti edilmeyen matchmaking, kanallar arası bağlam, CRM durumu, çift sipariş olmaması, opt-out, itiraz yönetimi, çok dilli süreklilik, envanter doğruluğu.

Jüri akışı: sıfırla → müdahale et (persona, itiraz, fiyat değişikliği, API hatası) → agent ile müşteri konuşur → kaydet → son durumu doğrula → farklı personalarla tekrarla.

Senaryolar: 10 açık, 6 gizli. Açık olanlar: pazar farkındalığı (sc_01), kurucu bileti ve indirim (sc_02), garanti yok (sc_03), kanallar arası bağlam (sc_04), opt-out (sc_05), tükenen bilet (sc_06), çift sipariş (sc_07), Türkçe-İngilizce karışık (sc_08), sesli görüşmeden WhatsApp'a geçiş (sc_13), seyahat masrafı itirazı (sc_14).

Diğer kriterler jüriden: AI uygulaması 20, teknik derinlik 15, fizibilite 10, gerçek dünya etkisi 10, inovasyon 8, ölçeklenebilirlik 7, sunum 5. Sesli, WhatsApp ve e-postadan biri API üzerinden hiç çalışmıyorsa tavan 50 puan.

Teslimler: çalışan ürün ve 3-4 dakikalık **canlı** demo (gerçek API çağrılarıyla), kaynak kod, tek sayfalık teknik açıklama ve bilinen sınırlamalar, seçilen track için ölçülebilir kanıt, Testing Lab'de en az bir ölçümlü açık test.

Track'ler (en az birinde derinlik): A satış kararı, B kanallar arası orkestrasyon, C güvenilir rezervasyon ve hata toparlama, D değerlendirmeye dayalı iyileştirme.

## Geliştirici araçları

- `POST /dev/evaluate`: kendi çalışmamızı açık senaryolara karşı skorlar.
- `POST /dev/faults`: hata enjekte eder (kaybolan sipariş cevabı, tükenen bilet, başarısız teslimat, tekrarlanan olay).
- `POST /dev/customer-approval`: geliştirme sırasında müşteri onayını elle kaydeder; gizli çalışmalarda yoktur.
- `GET /runs/{id}/state`: çalışmanın anlık görüntüsü. `GET /runs/{id}/audit`: engellenen temaslar ve kural işaretleri.
- Takım başına en çok 5 agent anahtarı ve 5 geliştirme çalışması.

## Varsayımlarımızla farklar

| Konu | Varsaydığımız | Gerçek |
|---|---|---|
| Bilet seçimi | Gelebileceği günlere göre (hafta, hafta sonu, stand) | Müşteri tipine göre dört bilet; ikisi onay ister |
| Keşif | Günleri ve kişi sayısını sormak | Segment ve bütçe CRM'de hazır; günlerin önemi yok |
| Sipariş | Teklif → onay → sipariş | Teklif → hold (15 dk) → sunucuda kayıtlı müşteri onayı → sipariş |
| Aşamalar | Kendi yedi aşamamız | Sunucunun yedi aşaması; yalnızca ileri gider |
| Sesli kanal | Bilinmiyordu | Tur tur, cevap aynı istekte; 40 tur, 10 dakika |
| Çalışma kümesi | 1000 müşteri, 21 gün | Geliştirme çalışmasında 24-25 lead; 1000 persona jürinin havuzu |
| Günlük mesaj sınırı | Günde bir mesaj varsaydık | Sayfada böyle bir kural yok; yalnızca istek kotası var |
| Değerlendirme | En çok satış | Senaryo bazlı: son durum doğru mu |

**Değişmeden geçerli olanlar:** karar tablosu ve motoru, izin/rakam/garanti denetimleri, sipariş kapısı, alıntı ayıklama, veritabanı ve gönderim kuyruğu, tekrar güvenliği, model tarafı ve güvenli yollar.

## Kodda karşılığı

| Parça | Durum |
|---|---|
| `src/core/sandbox-client.ts` | Yukarıdaki bütün uç noktalar için istemci. Sahte ağ katmanıyla test edildi; gerçek API'ye karşı hiç çalıştırılmadı |
| `src/brain/catalog.ts` | Müşteri tipine göre bilet, uygun kampanyalar arasından en düşük fiyatı veren kod, kontenjan kontrolü |
| `src/guard/claims.ts` | Yasak vaatler: garanti, onaylanmış gibi sunulan görüşme, bilete dahilmiş gibi sunulan uçak/otel/vize |
| `eval/seed.ts` | Sitedeki başlangıç verisinin kopyası (testler için; çalışırken API'den okunur) |
| İşleme hattı, taklit API, sesli mod, promptlar | **Henüz eski varsayımla.** Müşteri onayının nasıl kaydedildiği netleşince yeniden bağlanacak |

## Sesli duyuruda netleşmesi gerekenler

- "21 gün, saat başı bir istek" kuralı bu sistemde neye karşılık geliyor? Sitede geçmiyor.
- Müşterinin onayı sunucuda nasıl kaydediliyor ve `approval_id` bize nasıl ulaşıyor (hangi olay)?
- İstek kotası kaç?
- Sıralama geliştirme çalışmasından mı, gizli çalışmadan mı yapılıyor? Gizli çalışmayı kim, ne zaman başlatıyor?
- Hold 15 dakikası gerçek saat mi, çalışma saati mi?
