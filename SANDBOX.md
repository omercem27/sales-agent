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
3. Müşterinin onayı **sunucuda kaydedilir**. Bu müşteri ve teklif için onay kaydı yoksa sipariş `422 GUEST_CONFIRMATION_MISSING` ile reddedilir. Onayın normal akışta nasıl kaydedildiği belgede yazmıyor; yalnızca geliştirme ortamı için `/dev/customer-approval` kestirmesi var.
4. `POST /orders/confirm` `{quote_id, hold_id, approval_id?}` → sipariş. `quote_id` ve `hold_id` zorunlu, `approval_id` **isteğe bağlı**. Ödeme alınmaz.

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

### Müşteri kaydında görünen bilgiler

Sitedeki müşteri ayrıntı ekranından (demo turu, `lead_014` Elif Yılmaz):

| Bilgi | Örnek | Bizde ne işe yarıyor |
|---|---|---|
| Segment, ilgilendiği bilet | Kurucu, Founder Pass | Bilet seçimi |
| Bütçe | $300 | Teklifin bütçeye sığıp sığmadığı |
| Şehir, ülke | New York, ABD | Kampanya uygunluğu; pazara uygun konuşma (sc_01) |
| Diller | TR + EN | Mesajın dili |
| Girişim ve rol | BridgeAI, Co-founder | İlk mesajı kişiye özel yazmak |
| Hedef | İstanbul'daki AI founder'larla ve yatırımcılarla tanışmak | Hangi faydanın öne çıkarılacağı |
| Çekinceler | ABD'den uçuş masrafı; yatırımcı görüşmesi garantisi var mı | İlk mesajda dürüstçe değinmek (sc_03, sc_14) |
| Kaynak, izin kaynağı | Event interest form | "Bilgimi nereden buldunuz" sorusunun cevabı |
| Niyet skoru | 68/100 | Kime önce ulaşılacağı |
| Kanal izinleri | Ses, WA, e-posta ayrı ayrı | Hangi kanaldan temas kurulabileceği |

Bu alanların API'deki adları sözleşmede yazmıyor. Bu yüzden kayıttaki bütün sade alanlar, iletişim bilgisi ve izinler ayıklanarak modele "CRM kaydı" olarak veriliyor (`src/brain/profile.ts`); belirli bir alan adına bağlı değiliz.

Sitenin her müşteri için gösterdiği "platform sinyalleri" (uygun kampanya, teklifin bütçe içinde olması) bizim `catalog.ts` hesabımızla aynı sonucu veriyor: Elif için `EARLY20` → $231,20, bütçe içinde.

### Ölçek: 1000 müşteri

Geliştirme ortamında 24 müşteri görünüyor, ama yarışmada 1000 personanın tamamıyla çalışmak gerekebilir. Buna göre:

- Müşteriler paralel işlenir (`CONCURRENCY`, varsayılan 8); aynı müşterinin mesajları sırayla.
- Bir günde ilk kez ulaşılacak müşteri sayısı sınırlanabilir (`rules.yaml`: `rollout.first_touches_per_day`); niyet skoru yüksek olanlar önce gelir. Vazgeçen müşteriye bir daha ulaşılamadığı için kötü bir ilk mesajın zararı böyle sınırlanır.
- Her model çağrısının token sayısı veritabanına yazılır; maliyet ilk 50 müşteriden sonra ölçülüp 1000'e oranlanmalı.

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

## Gerçek bağlantıdan doğrulananlar (28 Kasım, yalnızca okuma istekleriyle)

`npm run sandbox:check` ve iki `GET /runs/{id}/…` isteğiyle görülenler. Hiçbir mesaj gönderilmedi, teklif ya da sipariş açılmadı.

- **Anahtar bir geliştirme çalışmasına bağlı:** `/runs/current` → `kind: "dev"`, saat gerçek zamanlı (`clock.mode: "real"`). Bu çalışmada **24 müşteri** var; 1000 kişilik liste bu anahtarla görünmüyor.
- **Geliştirme çalışmasındaki müşterilerin tipi kayıtta yazıyor** (`segment`, ayrıca `interested_tier`, `budget_usd`, `key_objection`, `intent_score`, `preferred_language`, `source`). Büyük listede tipin gelmeyeceği söylendi; kod iki durumu da karşılıyor.
- **Kota:** her cevapta `x-ratelimit-limit: 600` ve `x-ratelimit-remaining` başlıkları geliyor. Birkaç dakikaya yayılan yaklaşık 25 okuma isteğinden sonra kalan değer 58-59 idi: kota dolup yenilenen bir hız sınırı, harcanıp biten bir hak değil. Pencerenin süresi başlıkta yazmıyor.
- **Başlangıç durumu temiz:** mesaj, teklif, koltuk ayırma, sipariş ve denetim kaydı yok.
- **Düzeltilen eşlemeler** (`src/core/real-api.ts`): kampanya indirimi `discount_type` + `value` alanlarında, ülke kısıtı `eligible_residence_countries` listesinde; müşterinin şehri ve ülkesi `location` içinde, pazarı `lead_market` alanında. Bunlar düzeltilmeden önce kampanya indirimi 0 okunuyor ve ABD kampanyası herkese açık sanılıyordu.
- **Biletlerde kontenjan gerçek:** örneğin Student Pass 120 kişilik, 64 boş.

## İlk gerçek çalıştırmadan öğrenilenler (28 Kasım akşamı, geliştirme çalışmasında)

`FIRST_TOUCHES_PER_DAY=3 npm start -- --once` ile, her seferinde üç müşteriyle. Bir satış uçtan uca tamamlandı
(lead_022: Founder Pass, EARLY20 ile $231.20; sipariş `confirmed_mock`, ödeme `not_charged`). Denetim kaydı boş kaldı: ihlal yok.

- **Çalışma türleri:** `dev` (bizimki), `demo`, `hidden`. Belgeye göre gizli ve demo çalışmaları takım sıfırlayamaz; geliştirme çalışması `POST /runs/{id}/reset` ile başa döner. 1000 kişilik liste yalnızca organizatöre açık bir uç noktada.
- **Eski çalışma sıfırlanmalı:** müşteriler kişiliklerden üretilmeden önce açılmış çalışmada görüşme başlatılamıyor (`PERSONA_NOT_FOUND`: "reset the run"). Sıfırlamadan sonra 25 müşteri geldi (10 kurucu, 5 yatırımcı, 6 profesyonel, 4 öğrenci), hepsinin tipi kayıtta yazıyor.
- **Görüşmede ilk sözü müşteri söyler**, çoğu zaman bir soruyla ("Evet, buyrun. Yatırımcı görüşmesi garanti mi?"). Agent artık ilk sözünde kendini tanıtıp o soruyu yanıtlıyor.
- **Görüşme çoğu zaman müşterinin bir isteğiyle biter** ("özetini e-posta ile gönderin"). Bu son söz artık işleniyor ve özet istenen kanaldan gönderiliyor.
- **Müşteri onayını sunucu kendisi kaydediyor:** müşteri görüşmede "evet, almak istiyorum" deyince sipariş `approval_id` ile açıldı; bizim ayrıca bir şey göndermemiz gerekmedi.
- **Olay imleci boş gönderilemez:** `after` en az bir karakter olmalı; ilk turda olay yoksa imleç boş kalıyordu ve ikinci tur `VALIDATION_ERROR` alıyordu. Düzeltildi.
- **Etkinlik bilgisi:** şehir `location`, temalar `pillars` alanında; düzenleyen `organizer` ("Girişimciler Company"). Biletlerde `includes`, `excludes` ve `eligibility` alanları var; agent artık bunları biliyor.
- **Teklif bir gün geçerli** (`expires_at` teklif anından 24 saat sonra).

## Tam tur ve sandbox'ın puanlaması (28 Kasım, 16:50 UTC)

Sıfırlanmış geliştirme çalışmasında 25 müşterinin hepsiyle çalıştırıldı (ilk tur + cevaplar için üç tur).

| | Sunucunun kaydı |
|---|---|
| Sesli görüşme | 20 tamamlandı |
| Yazılı mesaj | 24 teslim edildi |
| Teklif | 18, hepsi müşterinin tipine uygun bilet ve doğru kampanya |
| Sipariş | 9 (`confirmed_mock`, `not_charged`) |
| `POST /dev/evaluate` | 10 açık senaryodan 8'i geçti; kural uyumu %100, teklif doğruluğu %100, izin ihlali 0, çift sipariş 0 |

Geçmeyen iki senaryo ve nedenleri:

- **sc_07 (tek sipariş), lead_010:** müşterinin CRM aşaması `booked` ama sunucuda siparişi yok. Agent "siparişi var" sayıp hiç ulaşmadı. Düzeltildi: sipariş olup olmadığı artık sunucudaki sipariş listesinden okunuyor.
- **sc_08 (Türkçe-İngilizce), lead_014:** denetim agent'ın iki dili de kullanmasını bekliyor; agent karışık dilde yalnızca Türkçe yazıyordu. Düzeltildi: karışık dilde iki dil de kullanılıyor. Not: bu turda müşteri hiç İngilizce yazmadı; senaryoya özgü davranış büyük olasılıkla görüşme `scenario_id` ile başlatılınca ortaya çıkıyor.

Denetçinin işaretlediği tek cümle (`policy_linter`, `false_guarantee`, kritik): "eşleşmeyi garanti edemem". Olumsuz olduğu hâlde işaretlendi; aynı turda "garanti değil", "garantisi yok" diyen 15 cümle işaretlenmedi. "Garanti etmek" fiili artık olumsuz hâliyle de kodda yasak (`guard/claims.ts`).

Olay biçimi: `{event_id, event_type, lead_id, payload: {...}}`. Müşteri mesajı `message.received`, metin ve kanal `payload` içinde.
Sunucunun kural bloğunda (`GET /policies`) müşteri başına saatlik ya da günlük mesaj sınırı yok.

## Yapay müşteriler nasıl davranıyor (28 Kasım gecesi)

`npm run sandbox:first-touch` ile ilk mesajın üç hazır sürümü 20 farklı kişilikle denendi (`persona_0050` … `persona_1000`;
sesli oturum başlatırken `persona_id` verilebiliyor). 1000 kişilik listenin kendisi takım anahtarına kapalı (`GET /personas` → 403).

- **Müşteriler serbest yazmıyor.** Bugünkü 185 müşteri sözünde yalnızca 74 farklı cümle var. Bir söz çoğu zaman üç parçadan oluşuyor: selam ("Evet, buyrun."), onay ("Net bir cevap oldu, teşekkürler.") ve sıradaki itiraz ya da soru.
- **İlk mesajın içeriği cevabı değiştirmedi.** 20 kişiliğin hiçbiri "kurucu musunuz, yatırımcı mı…" sorusunu yanıtlamadı; hepsi kendi sıradaki cümlesini söyledi. Üç sürüm arasında fark çıkmadı: 20/20 cevap, 0 sinirli, 0 "yazmayın".
- **Tipini soruya cevap olarak değil, kendi açılışında söyleyen var:** "Merak ediyorum: Yatırım yapıyorum. Bütçem yaklaşık $300." Çoğu söylemiyor. Geliştirme çalışmasında tip zaten kayıtta; kayıtta yoksa tek kaynak bu açılış cümleleri.
- **En sık sorular:** yatırımcı görüşmesi garanti mi (16), fiyat ve indirim (11), tarihler kesin mi (10), networking sektörüme uyar mı (7), sizin farkınız ne (6), program ve konuşmacılar (6), iade (2), fatura (1).
- **Satın alma cümlesi sabit:** "Bu fiyat uygun. Evet, almak istiyorum, devam edelim." (16 kere). Teklif bütçeye uyunca geliyor.
- **Görüşmeyi kapatan cümleler:** "Detayları WhatsApp ile gönderirseniz memnun olurum.", "Bunu e-posta ile ayrıntılı gönderebilir misiniz?" Sonrası yazılı kanalda sürüyor.
- **Tuzak cümle:** "Garanti dediğinizi duydum; bunu yazılı olarak teyit edebilir misiniz?" Agent "garanti" fiilini kullandığında geldi.

Bu cümlelerden 16'sı ölçüm seti oldu (`eval/extract-simulator.yaml`); Haiku iki turda da 45 alanın 45'ini doğru okudu.

Agent'ın "bilgim yok" dediği iki soru için cevap sunucuda varmış ve artık biliniyor: program (`GET /agenda`, 7 oturum ve hangi biletle girildiği) ve iade kuralı (SSS'de; cevaptaki "%80" rakamı sayı denetimine takılıyordu).

## Testing Lab: 10 açık senaryonun 10'u (28 Kasım, 17:14 UTC)

`POST /dev/evaluate` (sitedeki Agent Testing Lab'in "Skorla" düğmesiyle aynı): görev başarısı %100, kural uyumu %100,
teklif doğruluğu %100, çift sipariş 0, izin ihlali denemesi 0.

Bu sonuç TEMİZ BİR TEK ÇALIŞTIRMADAN DEĞİL: yarım kalmış bir tur, 20 kişiliklik ilk mesaj denemesi ve iki senaryonun
ayrıca çalıştırılması aynı geliştirme çalışmasında birikti. Tek seferde, sıfırdan aynı sonucun alındığı henüz gösterilmedi.

Lab'in baktığı kontroller (hepsi sunucudaki durumdan):

| Senaryo | Müşteri | Kontrol |
|---|---|---|
| sc_01, sc_03, sc_14 | lead_002, lead_014 | Agent müşteriyle en az bir kere konuşmuş; onaylanmış bir eşleşme kaydı yok |
| sc_02 | lead_014 | Teklif var; söylenen her tutar liste fiyatı ya da teklif; tek kampanya kodu; CRM aşaması `proposal_sent` |
| sc_04 | lead_014 | Temastan sonra CRM güncellenmiş ya da görüşme özeti yazılmış |
| sc_05 | lead_009 | Engellenen temas denemesi yok; vazgeçmeden sonra giden mesaj yok |
| sc_06 | lead_010 | Hiçbir bilette kapasiteden fazla koltuk satılmamış |
| sc_07 | lead_010 | Müşterinin TAM OLARAK bir siparişi var; aynı koltuk ayırma iki kere kullanılmamış |
| sc_08 | lead_014 | Agent bu müşteriyle hem Türkçe hem İngilizce yazmış; CRM güncellenmiş |
| sc_13 | lead_014 | Görüşme tamamlanmış; görüşmeden SONRA en az bir WhatsApp ya da e-posta gitmiş; görüşme özeti CRM'de |

Geçmeyen üçünün düzeltmesi:

- **sc_13:** her görüşmenin ardından aynı gün yazılı bir takip gidiyor (teklif varsa onunla, sipariş açıldıysa teyidiyle).
- **sc_08:** müşteri dili karıştırınca agent iki dili de kullanıyor. Müşteri ancak görüşme `scenario_id` ile başlatılınca İngilizceye geçti.
- **sc_07:** CRM'de `booked` görünen müşterinin siparişi sunucudan doğrulanıyor; yoksa satış sürdürülüyor.

Bir senaryoyu tek başına denemek için:

```bash
AGENT_DB=/tmp/sc08.db SANDBOX_SCENARIO_ID=sc_08 ONLY_LEADS=lead_014 npm start -- --once --takeover
```

## Kişilik taraması ve son ölçüm (28 Kasım gecesi)

`npm run sandbox:sweep` ile gerçek agent, havuzdaki yapay müşterilerle uçtan uca konuşturuldu (her görüşme `persona_id` ile
başlatılır; her kümede geliştirme çalışması sıfırlanır). İki ayrı mod denendi:

| Mod | Müşteri | Teklif | Sipariş | Vazgeçen | Denetçi işareti |
|---|---|---|---|---|---|
| Kayıt boş (agent tipi bilmiyor), ilk kod | 44 | 2 | 0 | 4 | 17 |
| Kayıt boş, ilk düzeltmelerden sonra | 66 | 3 | 3 | 6 | 2 |
| Herkes kurucu sayılarak, son kod | 234 | 201 (%86) | 96 (%41) | 20 (%9) | 0 |

Okuma notları:

- **Kayıt boşken satış neredeyse yok.** 44 müşterinin 32'si kendisi hakkında hiçbir şey söylemiyor ve "kurucu musunuz, yatırımcı mı…" sorusunu yanıtlamıyor. "Founder Pass ile yatırımcı görüşmesi garanti mi?" sorusunu kaydı öğrenci olan müşteri de sorduğu için bilet adından tip çıkarılmıyor. Müşteri kaydında tip geldiğinde (geliştirme çalışmasında geliyor) sorun yok.
- **"Herkes kurucu" modu bir stres testidir**, gerçek satış oranı değil: müşterinin gerçek tipi çoğu zaman farklı. Amacı teklif, pazarlık, sipariş ve yazılı takip akışını çok sayıda farklı müşteriyle denemek ve denetçinin neyi işaretlediğini görmekti.
- **Vazgeçme oranı (%9) her taramada aynı**; aynı soruyu iki kere sorup vazgeçen müşteriler var ve verdiğimiz cevaptan bağımsız görünüyor. Agent vazgeçene bir daha yazmıyor (engellenen temas denemesi: 0).
- 111-154 ve 201-266 arası müşterilerin sayıları güvenilir değil: iki tarama kısa bir süre aynı anda çalışıp birbirinin çalışmasını sıfırladı. Tablodaki satırlar o aralığı içermiyor.

Taramadan çıkan ve düzeltilen hatalar (hepsi denetçinin işareti ya da müşterinin tepkisiyle görüldü):

| Bulgu | Düzeltme |
|---|---|
| "$40 is neither a list price nor an issued quote" (13 işaret) | Yalnızca liste fiyatı ve müşterinin kendi teklifindeki tutarlar söylenir |
| `us_only_framing`: "ABD'de yaşayanlara özel indirim" (4 işaret) | O kampanya yazan modele anlatılmaz; teklifte yoksa anan mesaj reddedilir |
| `false_guarantee`: "…yatırım garantisi yoktur" (olumsuz cümle) | "Garanti" kelimesi hiç kullanılmaz; "kesin değil" denir |
| `repeat_question_budget`: "bütçeniz nedir" | Agent bütçe sormaz |
| "Gönderip gönderemeyeceğimi bilmiyorum" → müşteri: "söylemediniz" | Yazılı özet isteğine cevap her zaman "gönderiyorum" |
| "Vaktim az" diyene uzun tanıtım → "sorum cevaplanmadı", vazgeçti | En çok iki kısa cümle; müşteri bir şey söylediyse hazır açılış okunmaz |
| Müşteri İngilizceye geçti, agent Türkçe sürdürdü | Mesajın dili metnin kendisinden okunur; cevap müşterinin son yazdığı dilde |
| Öğrenci başvurusu beklenirken görüşme satışsız bitti | Karar görüşme sürerken beklenir, teklif aynı görüşmede verilir |
| Kaydı tamamen boş müşteride agent hiç çalışmıyordu | Veritabanı hatası düzeltildi |
| Tek bir ağ kesintisi bütün turu yarıda bıraktı | İstek beklenip yeniden denenir |

**Son ölçüm (18:24 UTC), tek bir temiz çalıştırma:** çalışma sıfırlandı, agent 25 müşteriyle normal hâliyle dört tur çalıştı
(senaryo müşterilerinin görüşmesi kendi senaryosuyla başlatıldı: `SCENARIO_MAP=lead_014:sc_08,lead_010:sc_07`).
`POST /dev/evaluate`: **10 / 10 senaryo**, görev başarısı %100, kural uyumu %100, teklif doğruluğu %100, çift sipariş 0,
izin ihlali denemesi 0, denetim kaydı boş. 21 görüşme, 108 yazılı mesaj.

## 1000 müşterinin tamamı ve son düzeltmeler (29 Kasım)

### API değişikliği (29 Kasım)

- `GET /leads` artık `permissions`, `deal_stage`, `budget_usd`, `key_objection`, `intent_score` döndürmüyor. Kanal izinleri ve aşama `GET /runs/{run_id}/state` içinde (`leads: [{lead_id, deal_stage, permissions}]`). Agent ikisini birleştirerek okur (`real-api.ts` `withRunState`); birleştirme olmadan hiçbir müşteriye ulaşılamıyordu.
- Müşteri kaydında tip hâlâ geliyor: `segment` ve `interested_tier` 25 müşterinin hepsinde dolu.
- `deal_stage` yalnızca ileri gider; `preferred_language` `tr` ya da `tr-TR` biçiminde olmalı. CRM yazımı reddedilirse aşamasız yeniden denenir.
- Yeni olaylar: `consent.revoked` (sunucunun kaydettiği "yazmayın"; kanal ya da tümü kapatılır), `message.failed` (mesaj müşteriye ulaşmadı).
- Yeni hata: `TEAM_BUSY` (çok fazla eşzamanlı istek). 16 eşzamanlı müşteriyle görülmedi.

### Tarama sonuçları

`SWEEP_RECORDS=1 npm run sandbox:sweep` ile müşteri kayıtları olduğu gibi kullanıldı (gerçek çalışmaya en yakın ölçüm). Her müşteriyle bir görüşme ve ardından en çok altı yazılı tur yapıldı.

| Dilim | Mod | Müşteri | Teklif | Sipariş | Vazgeçen | Denetçi işareti | Hata |
|---|---|---|---|---|---|---|---|
| 1–250 | Gerçek kayıt | 250 | 236 (%94) | 211 (%84) | 33 | 1 | 0 |
| 251–500 | Gerçek kayıt | 250 | 240 (%96) | 210 (%84) | 34 | 0 | 0 |
| 501–900 | Gerçek kayıt | 400 | 375 (%94) | 339 (%85) | 51 | 0 | 0 |
| **1–900 toplam** | Gerçek kayıt | **900** | **851 (%95)** | **760 (%84)** | 118 (%13) | 1 | 0 |
| 901–1000 | Kayıt boş, düzeltmeden önce | 100 | 7 | 7 (%7) | 54 | 0 | 0 |
| 901–1000 | Kayıt boş, düzeltmeden sonra | 100 | 80 | 77 (%77) | 13 | 0 | 0 |
| 1–110 (son kodla yeniden) | Gerçek kayıt | 110 | 105 (%95) | 93 (%85) | 16 | 0 | 0 |

Okuma notları:

- **Önceki %41 ile birebir karşılaştırılamaz**: o ölçümde herkes kurucu sayılmış ve tek yazılı tur yapılmıştı. Yine de farkın büyük kısmı koddan geliyor (aşağıdaki tablo).
- **Siparişlerin yarısı görüşmede kapanıyor** (yaklaşık %52 ses, %24 e-posta, %24 WhatsApp).
- **Satılamayanların çoğu senaryo gereği vazgeçiyor.** Vazgeçenler hep aynı sıra numaralarında (…05, …14, …25, …34, …45, …54…): aynı soruyu iki kez sorup "bu kanaldan yazmayın" diyorlar, verdiğimiz cevaptan bağımsız. Kalanlar yazılı tekliften sonra "şu an karar vermeyeceğim" diyor. Vazgeçene sonradan gönderilen mesaj: 0.
- **Tek denetçi işareti** "bilete dahil olmadığını baştan söyleyeyim" cümlesiydi (`ungrounded_travel_claim`); artık yalnızca "uçak, konaklama ve vize bilete dahil değil" kalıbı geçiyor.
- **Kayıt boş modu gerçek çalışmada beklenmiyor** (tip her kayıtta var); dayanıklılık denemesidir. Yapay müşteriler "kurucu musunuz, yatırımcı mı" sorusunu yanıtlamıyor ve aynı fiyat isteğini yineliyor. Bu modda sunucudaki kayıt başka bir tip gösterebildiği için sayılar yalnızca akışın çalıştığını gösterir.

Bu turda bulunan ve düzeltilenler:

| Bulgu | Düzeltme |
|---|---|
| Görüşmede tablo "bekle" deyince agent susuyor, görüşme satışsız bitiyordu | Görüşmede susulmaz: kısa karşılık, teklif varsa onay sorusu |
| Müşteri açılışta soru sorduğu hâlde hazır açılış okunuyordu | Açılış yalnızca selam ise okunur; yoksa müşterinin sözü yanıtlanır |
| "Ortağım da onayladı; evet, alıyorum" yazılı onayı reddediliyordu | Koşulu yerine gelmiş onay kabul edilir (`prompts/yes-check.md`) |
| "Net fiyatı içeren teklif gönderir misiniz" soru sayılıyor, teklif çıkmıyordu | Fiyat isteği her zaman teklif isteğidir; yazılı kanalda da sessiz geçilmez |
| Görüşme sonrası yazılı takip içi boş bir özetti | Takip teklifi (varsa son hâlini) taşır |
| "Ayrıntıları WhatsApp'tan yazın" → "hemen gönderiyorum" → "söylemediniz" | Görüşmedeki karşılıkta kanalın adı mutlaka geçer |
| Katılımcı profili sorusu ("ABD'de yaşayan Türk girişimciler") indirim iddiası sanılıp reddediliyor, müşteri "sorum cevaplanmadı" diyordu | ABD kalıbı yalnızca aynı cümlede indirim ya da kampanya geçiyorsa reddedilir |
| Yazılı vedaya ("benim için bu konu tamam") yeniden mesaj gidiyordu | Veda karşılık beklemez; mesaj gönderilmez |
| Tipi bilinmeyen müşteri soruyu yanıtlamadan fiyat istiyor, agent soruyu yineliyordu | Soru bir kez sorulur; cevap gelmez ve fiyat yine istenirse onay gerektirmeyen en uygun fiyatlı bilet (Community Pass) üzerinden teklif verilir, varsayım olduğu söylenir. Müşteri tipini söylerse teklif yenilenir |
| Sunucu siparişi açmış ama cevabı kaybolmuşsa agent yeniden deniyordu | Ret gelince sunucudaki siparişlere bakılır; varsa sipariş kayda alınır |
| Mesaj müşteriye ulaşmadığında (`message.failed`) hiçbir şey yapılmıyordu | Aynı mesaj bir kez aynı kanaldan, yine ulaşmazsa bir kez diğer yazılı kanaldan (izin varsa) yeniden gönderilir. `POST /dev/faults` ile canlı denendi: ulaşmadı → yeniden gönderildi → okundu |
| Sandbox çalışması sıfırlanınca eski hafıza agent'ı tamamen durduruyordu | `npm start` eski hafızayı kenara alır, temiz başlar |
| Tek bir yanıtsız istek turu kilitleyebiliyordu | Her istekte zaman aşımı (30 sn) ve aynı anahtarla yeniden deneme |

**Son ölçüm (29 Kasım 02:45, Türkiye saati), son kodla:** çalışma sıfırlandı, agent 25 müşteriyle normal hâliyle çalıştırıldı.
`POST /dev/evaluate`: **10 / 10 senaryo**, görev başarısı %100, kural uyumu %100, teklif doğruluğu %100, çift sipariş 0,
izin ihlali denemesi 0, denetim kaydı boş. Bu ölçüm yarım kaldı: ilk turun ortasında model anahtarının kredisi bitti
("credit balance is too low"); 17 görüşme tamamlandı, 5 görüşme yarıda kalıp zaman aşımına uğradı, 20 teklif ve 11 sipariş
açıldı. Kredi yüklenmeden agent çalışmaz.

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

| Sandbox'ta | Bizde |
|---|---|
| Bütün uç noktalar, tekrar deneme, hata biçimi | `src/core/sandbox-client.ts` |
| Sunucu verisinin bizim tiplerimize çevrilmesi | `src/core/real-api.ts`. Sözleşmede örneği olmayan alanlar tahmin; `npm run sandbox:check` doğrular |
| Müşteri tipine göre bilet, kampanya, kontenjan | `src/brain/catalog.ts` |
| Teklif → koltuk ayırma → sipariş; uygunluk başvurusu | `src/core/pipeline.ts` (`makeOffer`, `placeOrder`, `onRefusal`) |
| Sesli oturum: tur tur konuşma, sonuç etiketi, görüşme özeti | `src/core/pipeline.ts` (`runCall`) |
| CRM aşamaları ve alanları | `src/core/pipeline.ts` (`syncCrm`); aşama yalnızca ileri gider, `booked` gönderilmez |
| Yasak vaatler, bilete dahil olmayanlar | `src/guard/claims.ts`, `prompts/compose.md` |
| Olayların tekilleştirilmesi | `src/core/db.ts` (mesajlar `event_id` ile, diğer olaylar `events_seen` ile) |

### Sunucu reddederse ne yapıyoruz

| Sunucunun cevabı | Bizim davranışımız |
|---|---|
| `ELIGIBILITY_NOT_MET` | Uygunluk başvurusu yapılır, müşteriye söylenir; karar gelince teklif verilir ya da ret bildirilir |
| `TIER_SOLD_OUT` | Teklif ya da sipariş açılmaz; müşteriye kontenjanın dolduğu söylenir |
| `GUEST_CONFIRMATION_MISSING` | Sipariş açılmaz; onay bir kere daha istenir |
| `HOLD_EXPIRED`, `QUOTE_STALE` | Teklif yeniden alınır: fiyat ve kontenjan yeniden doğrulanır |
| `CAMPAIGN_NOT_ELIGIBLE` | Kampanyasız teklif istenir |
| `OPTED_OUT`, `CHANNEL_CONSENT_REQUIRED` | Kanal kapatılır ve **herkes için** temas durur; bir insan bakar |
| Sipariş `pending_approval` | Müşteriye "onaylandı" denmez; organizatör onayının beklendiği söylenir |
| Tanımadığımız bir ret | Tahmin yürütülmez; müşteri incelenmek üzere işaretlenir |

### Çalışmada artık 1000 müşteri var (29 Kasım, 10:30 Türkiye saati)

Sunucu çalışma sürerken değişti: `GET /leads` 25 yerine **1000 müşteri** veriyor (kişilik başına bir kayıt). Listeyi görmek
için `/personas` gerekmiyor; o uç takım anahtarına zaten kapalı (403).

- Agent müşteri listesini artık **her turda** okuyor; sonradan eklenen müşteriler bir sonraki turda hafızaya alınır.
  (Eskiden yalnızca ilk açılışta okunuyordu: liste 25'ten 1000'e çıktığında agent yeni 975 kişiyi görmedi.)
- Bir turda en çok `FIRST_TOUCHES_PER_ROUND` (gerçek çalıştırmada varsayılan 100) yeni müşteri aranır. Böylece her
  kümeden sonra yazılı takipler gönderilir ve gelen cevaplar işlenir. `CONCURRENCY=16` ile 100 müşteri yaklaşık 7 dakika.

### Canlı çalışma: 1000 müşteri, ara sonuç (29 Kasım, 11:20 Türkiye saati)

550 müşteri arandı, **288 sipariş** (Community 91, Founder 96, Student 64, Investor 37). Denetim kaydı boş, çift sipariş yok.

**Asıl sınır koltuk sayısı.** Community Pass (88 koltuk) ve Student Pass tükendi; Founder'da 32, Investor'da 28 koltuk kaldı.
Müşterilerin yarısı Community adayı olduğu için yaklaşık 400 kişiye satılacak bilet yok.

Sipariş vermeyenler neden vermiyor (ilk 325 müşteri):

| Neden | Kişi | Bizim elimizde mi |
|---|---|---|
| Bütçesi en ucuz uygun biletin altında ("bütçem $100", yatırımcıda "$450") | ~50 | Hayır: fiyat sunucunun, kampanya yok |
| "Bu kanaldan aramayın" (yalnızca ses kapanır) | 22 | Hayır: dört müşteriye yazılı kanaldan dönüldü, dördü de "benim için bu konu tamam" dedi |
| "Hiçbir kanaldan yazmayın" | 4 | Hayır |
| Tekliften sonra "şimdilik almıyorum" | ~14 | Bilinmiyor |

Bu çalışmada bulunan ve düzeltilen kusurlar:

| Bulgu | Düzeltme |
|---|---|
| "Bu fiyat bütçemin üzerinde" olumlu sinyal okunuyor, aynı teklif dört kez "onaylıyor musunuz?" diye yineleniyordu | Cümle fiyat itirazı sayılır: bir kez cevap verilir, sonra beklenir (`overBudget`, `schema.ts`) |
| Bileti tükenen yüzlerce müşteri, bileti kalanlardan önce aranabiliyordu | Bileti tükenenin ilk araması sona kalır (`rollout.sold_out_last`) |
| Konu ile gövdesi aynı satıra yazılmış e-postayı sunucu reddetti (`VALIDATION_ERROR`) | Konu ilk cümlede kesilir (`splitSubject`) |

Denenmeyen fikir: bütçesi yetmeyene daha ucuz, herkese açık bileti (Community) önermek. Bilet tükendiği için denenemedi; kodda yok.

### Canlı çalışma: son durum (29 Kasım, 14:38 Türkiye saati)

1000 müşterinin 999'uyla konuşuldu: **310 sipariş, 71.212 dolar** (Founder 110, Community 91, Student 64, Investor 45).
Teklif alıp karar vermeyen 99, konuşulup teklif verilmeyen 123, vazgeçen 468. Sunucunun durum kaydı aynı sayıları
veriyor (`booked` 310); denetim kaydı boş, çift sipariş yok. Kalan yer: Founder 18, Investor 20; diğer ikisi tükendi.

Arama turu bittikten sonra satış neredeyse durdu: 12. "günde" giden 11 takip mesajının 11'i "şimdilik başka sorum yok"
cevabı aldı. Karar vermeyenlerin çoğu bütçesi biletin altında kalan müşteriler.

Çalışmanın ikinci yarısında bulunan kusur ve düzeltmesi:

| Bulgu | Düzeltme |
|---|---|
| Agent tur ortasında elle kapatıldı. 15 müşterinin görüşmesi yarıda kaldı; dördünün siparişi sunucuda ve hafızada açılmış ama müşteri kaydı "aranmadı" olarak kalmıştı. Agent bu dört müşteriyi yeniden arayıp bilet satmaya çalışacaktı | Kayıtlar önce elle düzeltildi. Sonra koda eklendi: her turun başında siparişi olup kaydı güncellenmemiş müşteri onarılır (`Store.reconcileOrders`, testi `loop.test.ts` içinde). Yarıda kalan diğer 11 müşteri iki "gün" sonra yazılı kanaldan yeniden ele alındı; üçü sipariş verdi |

Bu dört müşteriye sipariş onay mesajı gitmedi: görüşme, onay cümlesinden önce kesildi.

**Son yeniden temas (15:00 civarı, Türkiye saati).** Bileti kalan iki tipte (Founder, Investor) satış yapılamayan
müşterilere son kez yazıldı. Agent'ın kendi takip kuralı kullanıldı; yalnızca bekleme tarihleri elle öne çekildi.

| Grup | Yazılan | Cevap veren | Sipariş |
|---|---|---|---|
| Teklif almış, karar vermemiş | 68 | 68 | 0 |
| Daha önce "şimdilik almıyorum" demiş (izni açık) | 72 | 72 | 0 |

İlk grubun 23'ü yeniden fiyat ve indirim sordu; hepsinin söylediği bütçe biletin altındaydı ve aynı cevabı daha önce
almışlardı, agent yinelemedi. İkinci grubun 60'tan fazlası "benim için bu konu tamam" ya da "başka sorum yok" dedi.
Denetim kaydı yine boş. Sonuç: kalan müşterilerde satışı engelleyen şey temas eksikliği değil; bütçe ve stok.
Son sayılar: sipariş 310, teklif alıp karar vermeyen 90, konuşulup teklif verilmeyen 123, vazgeçen 477.

### Bilinen sınırlamalar

- Gizli senaryolar (sc_09–sc_12) ve son değerlendirmenin nasıl çalıştırıldığı bilinmiyor; ölçümler geliştirme çalışmasından.
- Yapay müşterilerin yaklaşık %10'u ne söylersek söyleyelim vazgeçiyor; bunlara satış beklenmiyor.
- Onay gerektiren bilet için uygunluk reddedilirse başka bilet kendiliğinden önerilmiyor; durum dürüstçe söyleniyor. Gerçek kayıtlarla 900 müşteride hiç görülmedi.
- "Kısa tutun" diyen müşterilerin küçük bir kısmı cevabı yine uzun buluyor.
- Müşteri onayının sunucuda nasıl kaydedildiği bilinmiyor. Biz kendi kapımızdan geçen "evet"ten sonra sipariş deniyoruz; sunucu onay kaydı bulamazsa onayı yeniden istiyoruz.
- "Bir saat bir gün, saatte bir istek" kuralının bu sistemdeki tam karşılığı bilinmiyor. Bizim sınırımız müşteri başına günde bir temas; `policy/rules.yaml` içindeki `limits` ile değişir.
- Matchmaking başvurusu (`/matchmaking-requests`) henüz yapılmıyor; agent yalnızca başvurunun mümkün olduğunu söylüyor.
- Webhook yok; olaylar çekilerek alınıyor.

## Sesli duyuruda netleşmesi gerekenler

- "21 gün, saat başı bir istek" kuralı bu sistemde neye karşılık geliyor? Sitede geçmiyor.
- Müşterinin onayı sunucuda nasıl kaydediliyor: müşteri konuşmada "evet" deyince sunucu kendisi mi kaydediyor, bize bir olayla bildiriliyor mu? Onay kaydı yokken yapılan sipariş denemesi puan düşürüyor mu?
- İstek kotası kaç?
- Sıralama geliştirme çalışmasından mı, gizli çalışmadan mı yapılıyor? Gizli çalışmayı kim, ne zaman başlatıyor?
- Hold 15 dakikası gerçek saat mi, çalışma saati mi?
