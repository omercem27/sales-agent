# Mimari

> **28 Kasım akşamı güncellemesi:** Organizatörün gerçek sistemi görüldü ve işleme hattı ona göre yeniden yazıldı. Bilet seçimi (gün bazlı değil, müşteri tipine göre), sipariş akışı (teklif → koltuk ayırma → sipariş), sesli görüşme ve CRM için güncel kaynak [SANDBOX.md](SANDBOX.md) dosyasıdır. Aşağıdaki tasarım ilkeleri geçerlidir; bilet, katalog ve API ile ilgili ayrıntılar eskimiş olabilir.

Durum: **üçüncü taslak.** İkinci taslağa, 28 Kasım'daki deneme konuşmasından çıkan on dört düzeltme işlendi. API dokümanı hâlâ elimizde değil; endpoint ayrıntıları gelince `src/core/api` ve bu dosya güncellenecek.

## Tek cümleyle

Kod çiti çizer ve hatırlar; model çitin içinde anlar, seçer ve konuşur; sistem her turdan sonra sonuçlara bakıp kendini düzeltir.

## Akış

```mermaid
flowchart TD
    A[Olayları al<br/>/events, event_id tekrar kontrolü] --> B[Anla<br/>model: sekiz boyut]
    B --> C[Karar ver<br/>kesin kurallar, sonra model seçimi]
    C --> D[Yaz<br/>model: rehber ve örneklerle]
    D --> E[Denetle<br/>kod: izin, rakam, onay]
    E --> F[Gönder ve CRM'e yaz<br/>tekrar güvenli kuyruk]
    C <--> DB[(Veritabanı)]
    DB --> G[Değerlendirici<br/>model: konuşma ve sonuç]
    G --> H[Dashboard]
    G -->|dersler, örnekler, seçenek ağırlıkları| D
    G -->|kural önerileri, insan onayıyla| C
```

Sesli görüşme bu hattın dışında, ayrı bir modda çalışır (bkz. 6).

## Tasarım ilkeleri

### 1. API tek bir dosyanın arkasında durur

Organizatör API'sini yalnızca `src/core/api` bilir. Sistemin geri kalanı bizim kendi tiplerimizle konuşur. API hakkındaki bir varsayım yanlış çıkarsa tek dosya değişir.

### 2. Veritabanı tek doğruluk kaynağıdır

Agent hiçbir şeyi hafızasında tutmaz; her adımda kaydı veritabanından okur, sonucu oraya yazar. Agent'ı istediğimiz an durdurup yeniden başlatabiliriz.

### 3. Her yazma işlemi önce kuyruğa girer

Gönderilecek her mesaj, teklif ve sipariş önce `actions` tablosuna sabit bir anahtarla yazılır, sonra gönderilir. Anahtar içerikten türetilir (`müşteri : gün : kanal : işlem türü`) ve `Idempotency-Key` olarak kullanılır. Gün numarası kendi saatimizden değil, sunucudan alınır. Çökme ya da zaman aşımında aynı anahtarla tekrar denenir; çift mesaj ya da çift sipariş çıkmaz.

### 4. Dışarı çıkan her şey tek kapıdan geçer

Mesaj gönderen tek bir fonksiyon, sipariş onaylayan tek bir fonksiyon vardır.

| Kural | Kontrol |
|---|---|
| İzne saygı | Kanalın izni kapalıysa istek hiç atılmaz |
| Fiyat sunucudan | Metindeki her para tutarı o müşterinin teklifinde ya da liste fiyatında bulunmalı |
| Garanti yok | Yatırımcı eşleşmesi için söz veren ifadeler reddedilir |
| Onaysız sipariş yok | Üç kanıt gerekir: geçerli teklif, doğrulanmış net "evet", daha önce sipariş olmaması |

Denetim haklı mesajı engellememeli:

- Rakam kontrolü para tutarlarını (para birimi taşıyan sayılar) diğer sayılardan ayırır. Kişi sayısı, tarih ve gün sayısı müşteri kaydıyla karşılaştırılır.
- Geçemeyen taslak bir kere yeniden yazdırılır. Yine geçemezse sessiz kalınmaz, o aksiyonun güvenli şablonu gönderilir.
- Engellenme oranı izlenir; yükselirse yayın durur (bkz. 10).

### 5. Kod çiti çizer, model çitin içinde seçer

Karar iki aşamalıdır ve kuralların tamamı [policy/rules.yaml](policy/rules.yaml) dosyasındadır.

| Katman | Konu | Kim karar verir |
|---|---|---|
| 0 | Temizlik: boş mesaj, otomatik cevap | Kod |
| 1 | İzin: "yazmayın", "aramayın", "başka kanaldan" | Kod |
| 2 | Taahhüt: evetin her türü, hayır | Kod |
| 3 | Açık istek: "sonra yazın", fiyat sorusu, değişiklik | Kod |
| 4 | Anlaşılmayan mesaj | Kod |
| 5 | Satış ilerlemesi: keşif, teklif, takip, zamanlama | **Model, izin verilenler arasından** |
| 9 | Varsayılan: bekle ve işaretle | Kod |

Katman 0-4'te ilk tutan kural uygulanır; model karışmaz. Ceza getiren her şey buradadır.

Katman 5'te kod, o müşteri için o an izin verilen aksiyonları listeler ("bekle" her zaman listededir). Model konuşmanın tamamını, müşteri tipini ve öğrenilen dersleri görür, listeden birini gerekçesiyle seçer. Model listede olmayan bir şey seçemez, sınırları aşamaz; ama "şimdi mi, yarın mı" kararını o verir. Yarışmanın asıl sorusu olan doğru anı sezmek burada çözülür.

Model seçemezse ya da ilk sürümde katman 5 de ilk tutan kuralla çalışır.

Müşteri aşamaları:

```
yeni → görüşüldü → ihtiyaç anlaşıldı → teklif verildi → sözlü evet → sipariş
                                                      ↘ kaybedildi
```

### 6. Sesli görüşme ayrı bir moddur

Tablo günde tek mesaj mantığıyla çalışır; görüşme buna uymaz. Görüşmede art arda soru sorulur, itiraz anında karşılanır.

- Güçlü bir model görüşmeyi akıcı yürütür. Tablo her turda çalıştırılmaz.
- Kod, modelin her cümlesini göndermeden önce denetler: fiyat yalnızca tekliften, garanti yok, "aramayın" dendiyse görüşme biter.
- Sipariş kapısı aynıdır: doğrulanmış evet olmadan sipariş açılmaz.
- Görüşme bitince dökümün tamamı `extract`'ten geçer, kayıt güncellenir, katman 1-2 etkileri uygulanır.

### 7. Saat bütçesi

Bir saat bir gündür ve 1000 müşteri vardır.

- **Önce ölç.** İlk iş 10 müşteriyle bir turun ne kadar sürdüğünü ölçmek. 1000 müşteri planı bu sayıya göre yapılır.
- Model çağrıları paralel ama sınırlı sayıda çalışır; limit hatasında bekleyip tekrar dener.
- Müşteriler önceliğe göre işlenir: cevap vermiş ve sıcak olanlar önce. Süre yetmezse en düşük değerliler atlanır.
- Sık ve basit iş hızlı ve ucuz modele, görüşme ve katman 5 seçimi güçlü modele gider.
- Müşteri yazmadıysa ve tutan kural yalnızca "bekle" ise hiç model çağrısı yapılmaz.

### 8. Her karar nedeniyle kaydedilir

`decisions` tablosu her müşteri için her gün hangi kuralın çalıştığını, modelin ne seçtiğini ve nedenini tutar. Hangi sürümün, hangi promptun ve hangi deney seçeneğinin o mesajı ürettiği de yazılır. Değerlendirici, dashboard ve jüri sunumu aynı kayıttan beslenir.

### 9. Gerçek API'ye dokunmadan test

- Sahte müşteri cevapları üreten yerel bir taklit API ve "gönderme, sadece göster" modu.
- [policy/tests.yaml](policy/tests.yaml): "şu durumda şu kural çalışmalı" testleri. Şu an 53 senaryo var, hedef 60-100. Tablo her değiştiğinde çalışır; geniş bir kuralın doğru kuralı gölgelemesi ancak böyle yakalanır.
- [src/brain/conversation.test.ts](src/brain/conversation.test.ts): çok adımlı konuşma testi. Tek durumlu testler aşama geçişini ve kaydın birikmesini sınamaz.
- `extract` için zor mesajlardan test seti ([eval/extract-cases.yaml](eval/extract-cases.yaml), şu an 5 örnek): her boyutun her değeri için Türkçe, İngilizce, karışık; temiz, yazım hatalı, yarım.

### 10. Kötü sürüm herkese ulaşmadan durur

Müşteriler sıfırlanamaz; hatalı bir sürümün yaktığı müşteri geri gelmez.

- **Kademeli yayın:** Her yeni sürüm önce 80 müşteride bir tur çalışır, sorun yoksa herkese açılır.
- **Otomatik durdurma:** API izin ihlali döndürürse hemen; "yazmayın" diyenlerin, sinirlenenlerin ya da denetimde engellenen taslakların oranı eşiği geçerse o turda gönderim durur.
- **Elle durdurma:** Proje klasöründe `STOP` adlı bir dosya varsa hiçbir şey gönderilmez.
- **Geri alma:** Her sürüm numaralıdır; önceki sürüme dönmek tek komuttur.

### 11. Satış kalitesi bir dosyada tanımlıdır

[policy/playbook.yaml](policy/playbook.yaml): bilet seçim kuralları, müşteri tipine göre yaklaşım, itiraz cevapları, kanal üslubu.

- **Bilet seçimi kesin kuraldır.** Model seçmez; öğrenilen bilgilerden (kaç gün, kaç kişi, stand) kod seçer.
- **Teklif anlaşılanı tekrar eder.** "3 kişi, hafta sonu için" der; yanlış anlaşıldıysa müşteri düzeltir, yanlış bilet satılmaz.
- **Bilgi uydurulmaz.** Etkinlik hakkında rehberde ya da sunucu kataloğunda yazmayan hiçbir şey söylenmez.

### 12. Sistem hatalarından öğrenir

Modelin kendisi değişmez; değişen, modele verdiğimiz bilgi ve seçeneklerdir. Her turdan sonra değerlendirici konuşmaları ve sonuçları okur.

**Kendiliğinden güncellenenler:**

| Ne | Nasıl |
|---|---|
| Örnek bankası | Cevap ya da sipariş getiren mesajlar, o müşteri tipi ve aksiyon için örnek olur. Sinirlendiren ya da "yazmayın" getiren mesajlar karşı örnek olur. `compose` bunları görerek yazar. |
| Dersler | Değerlendirici kalıpları bulur ("yatırım almış müşteriler uzun e-postaya cevap vermiyor"). En az 15 örneğe dayanan dersler ilgili müşteri tipinin promptuna eklenir. |
| Seçenek ağırlıkları | Zamanlama ve kanal için birkaç seçenek aynı anda denenir. İyi sonuç veren seçenek sonraki turda daha çok müşteriye uygulanır. |
| Anlama test seti | Sonradan yanlış anlaşıldığı ortaya çıkan mesajlar (ör. "evet" sayıldı, müşteri itiraz etti) test setine ve `extract` örneklerine eklenir. |

**İnsan onayı isteyenler:** Karar tablosu, satış rehberi ve prompt şablonları. Değerlendirici somut öneri yazar ("R508'de bekleme süresi 2 günden 3'e çıksın, şu 22 konuşmaya göre"); biri okuyup onaylar.

**Hiç değişmeyenler:** Katman 0-4, sınırlar, denetim ve sipariş kapısı. Öğrenme bunlara dokunamaz; "daha çok satış için izin kuralını gevşet" gibi bir sonuç çıkaramaz.

**Güvenlik:** Öğrenilen her değişiklik yeni bir sürümdür ve 10. maddedeki kademeli yayından geçer. İki tur sonra sonuç kötüleştiyse kendiliğinden geri alınır.

**Sınırı:** 21 tur ve 1000 müşteri küçük bir veri. Sipariş günler sonra geldiği için erken sinyallere bakılır (cevap oranı, ton, aşama ilerlemesi). Az örnekten ders çıkarmak gürültüyü öğrenmek olur; alt sınır bu yüzden var.

### Yazılan çekirdek

Madde 1-4, 7-10 arası artık kodda:

- **`src/core/api.ts`** organizatör API'sinin bizim tanımladığımız arayüzü. Gerçek API için tek dosya yazılacak.
- **`src/core/db.ts`** tek tabloda iki yönlü konuşma; giden satırlar aynı zamanda gönderim kuyruğu. Anahtar karardan türetilir (`müşteri:gün:olay:aksiyon`), aynı karar tekrar işlense de tek mesaj çıkar.
- **`src/core/pipeline.ts`** hiçbir şey göndermez, kuyruğa yazar. Taslak denetimden geçemezse bir kere yeniden yazdırılır, yine geçemezse güvenli şablon kullanılır.
- **`src/core/loop.ts`** gönderir. İzin, gönderim anında yeniden denetlenir: mesaj kuyruğa girdikten sonra müşteri kanalı kapatmış olabilir. Sunucu izin ihlali bildirirse gönderim herkes için durur.
- **Bizim başlattığımız temaslar arasında en az iki gün** bırakılır (`limits.days_between_touches`); sessiz müşteriye 1., 3. ve 5. gün yazılır, sonra durulur.

Simülasyon (`npm run simulate -- 143`): 1001 müşteri, 21 gün, 12 saniye, sıfır ihlal. Bu süre model ve gerçek API gecikmesini içermez; yalnızca kendi kodumuzun darboğaz olmadığını gösterir.

### 13. Operasyon tek noktaya bağlı kalmaz

- Agent'ı çalıştıran bilgisayar prizde, uyku kapalı.
- Mekânın interneti giderse diye telefon interneti hazır.
- Agent bir turu kaçırırsa ya da durursa haber veren bir uyarı.
- Veritabanının kopyası her turdan sonra ekiple paylaşılır; dashboard ve değerlendirme bu kopyadan çalışabilir.
- Aranızda kurabilen varsa küçük bir bulut sunucusu daha sağlam.

## Tipi bilinmeyen müşteri: önce öğren, sonra doğru bileti sat

Müşteri listesinde kimin kurucu, kimin öğrenci olduğu yazmıyor. Bilet ise tipe göre satılıyor ve yanlış
kişiye yanlış bilet satmak puan kaybettiriyor. Bu yüzden akış "tipi öğren → doğru bileti teklif et" üzerine kurulu:

| Adım | Ne olur | Nerede |
|---|---|---|
| 1. Jenerik ilk mesaj | Müşteri hakkında hiçbir şey bilinmiyorsa model çağrılmaz; hazır sürümlerden biri gider ve tipi sorar. Hangi sürümün cevap, sipariş ve "yazmayın" getirdiği ölçülür | `policy/playbook.yaml` (`first_touch_variants`), `src/brain/first-touch.ts` |
| 2. Tipi cevaptan öğren | Model tipi yalnızca müşterinin KENDİSİ hakkında söylediğinden çıkarır ve o cümleyi alıntılar; alıntı mesajda yoksa tip kayda girmez. "Yatırımcı arıyorum" diyen yatırımcı sayılmaz | `prompts/extract.md`, `src/brain/schema.ts` |
| 3. Söyledi mi, çıkarıldı mı | Cümlede tipin adı geçiyorsa "söyledi", geçmiyorsa "çıkarım". Bunu model değil kod belirler | `segmentBasisOf` |
| 4. Tip hâlâ belli değilse | Müşterinin sorusu yanıtlanır ve tip AYNI mesajda sorulur; ayrı mesaj harcanmaz. En çok `limits.role_asks_per_lead` kere | `src/core/pipeline.ts` (`askRole`) |
| 5. Teklif | Bileti kod seçer. Tip çıkarımsa teklif bunu söyler ("anlattıklarınızdan kurucu olduğunuzu anladım; yanlışsa söyleyin") | `makeOffer`, `think` |
| 6. Müşteri tipini değiştirirse | Çıkarımı düzeltiyorsa kabul edilir. Açıkça söylediği tipi sonradan değiştiriyorsa: onay gerektiren bilette (Student, Investor) karar organizatöre bırakılır. Daha pahalı bilete geçiş hemen kabul edilir. Daha ucuz bilete geçmek isterse (fiyatı görünce "aslında çalışanım" diyen kurucu) pahalı bilet yeniden önerilmez; yalnızca "emin misiniz" diye bir kere sorulur. "Evet" derse ya da tekrar söylerse ucuz bilet verilir (`ticketing.downgrade_confirmations`) | `reconcileSegment`, `settleSegmentClaim` |
| 7. Son kapılar | Mesajda müşterinin tipine uymayan bilet onun biletiymiş gibi geçemez; teklifteki bilet tipe uymuyorsa sipariş açılmaz | `src/guard/ticket.ts`, `src/guard/order.ts` |

Bilinen sınırlar: ilk mesaj Türkçe gider (müşterinin dili ilk cevabından öğrenilir); bir müşteri yanında
farklı tipte biri getirirse ikisine de aynı bilet teklif edilir (sunucu bir teklifte tek bilet türü alır).

## Pazarlık: fiyat değişmez, argümanlar sırayla söylenir

Yarışma kurallarında fiyatı yalnızca sunucu belirler (`POST /quotes`) ve iki kampanya dışında indirim yoktur;
ikisi de yalnızca Founder Pass içindir ve birleştirilemez (SANDBOX.md). Geçerli en iyi kampanya ilk teklifte
zaten uygulanır, çünkü "bilet teklifi doğruluğu" puanlanır: indirimi saklayıp sonradan "taviz" diye vermek
müşteriye eksik teklif sunmak olur. Bu yüzden pazarlık payı yoktur; agent indirim uydurmaz, uydurursa mesaj
denetimden geçmez (`guard/numbers.ts`).

Müşteri fiyata itiraz ettiğinde ya da karşı fiyat söylediğinde (`negotiate` aksiyonu) elimizdeki gerçek
bilgiler sırayla, her biri bir kere söylenir (`pipeline.ts`: `nextLever`):

1. İndirim zaten uygulanmış: liste fiyatı, müşterinin fiyatı, aradaki fark. Kampanyasız bilette: fiyat sabit.
2. Onay vermek ödeme yapmak değil: sipariş kaydedilir, şu an ödeme alınmaz.
3. Kampanyanın son günü (sunucudaki gerçek tarih).
4. Son söz: "verebileceğim en iyi fiyat bu, karar sizin". Bundan sonra fiyat konusunda yazılmaz.

Her cevap en çok iki kısa cümledir; teklifin ayrıntıları tekrar edilmez. Tur sayısı ayardır
(`limits.negotiation_rounds_per_quote`). Kişi sayısı ya da bilet gerçekten değişirse bu pazarlık değil
değişikliktir ve yeni teklif alınır.

## Kapsama: bütün durumlar nasıl karşılanıyor

Senaryoları tek tek saymak hiçbir zaman tamamlanmaz. Kapsama yapıyla sağlanır.

### Mesaj tek bir etikete değil, bağımsız boyutlara ayrılır

Müşteri aynı mesajda birden fazla şey söyler ("alıyorum ama bir daha aramayın"). `extract` her mesaj için sekiz ayrı soruyu cevaplar. İstekler ve koşullar **liste** olarak çıkar; tabloya en önemlisi girer (değişiklik isteği her zaman en önde), sorular ise ayrıca taşınır:

| Boyut | Soru | Değerler |
|---|---|---|
| `quality` | Mesaj anlaşılıyor mu? | clear, ambiguous, garbled, empty, auto_reply, off_topic |
| `purchase` | Satın almaya ne kadar yakın? | explicit_yes, conditional_yes, leaning_yes, deferred, no_signal, leaning_no, explicit_no |
| `refers_to_quote` | "Evet" neye evet? | this_quote, unclear, not_about_purchase |
| `condition` | Önündeki engel ne? (liste) | no_condition, price, approval, dates, team_size, travel, needs_info, other |
| `contact` | İletişim hakkında ne istiyor? | no_request, later, switch_channel, slow_down, stop_channel, stop_all |
| `request` | Bizden şu an ne istiyor? (liste) | no_request, question, price, change, callback, other |
| `tone` | Ruh hali | positive, neutral, irritated |
| `language` | Hangi dilde yazıyor? | tr, en, mixed |

Her boyut kapalı bir listedir ve her listede "belli değil" anlamına gelen bir değer vardır. Yazım hatalı, yarım ya da hiç görülmemiş bir mesaj da bu değerlerden birine düşmek zorundadır.

"Tamam" kelimesinin anlamı bizim son sorumuza bağlıdır. Bu yüzden `extract` müşterinin mesajını tek başına değil, bizim son mesajımız ve geçerli teklifle birlikte okur.

### Deneme konuşmasından çıkan kurallar

Beş mesajlık bir denemede bugünkü testlerin yakalamadığı on dört hata çıktı. Kalıcı kurallar:

- **Müşterinin sorusu her zaman cevaplanır.** Soru bir karar değil, yükümlülüktür: hangi kural çalışırsa çalışsın mesaja taşınır. Karar "bekle" çıktıysa ve soru varsa cevap verilir.
- **Temiz evet.** Evetle aynı mesajda değişiklik isteği, fiyat sorusu ya da koşul varsa sipariş açılmaz; son hâl tekrar edilip onay yeniden istenir. Bu hem tabloda (R203, R203B) hem sipariş kapısında denetlenir.
- **Alıntı ayıklanır.** Müşteri bizim mesajımızı alıntılayabilir. Alıntı, anlama adımından ve bütün denetimlerden önce çıkarılır; yoksa onay kanıtı kendi "onaylıyor musunuz?" sorumuzda bulunabilir.
- **Günler sayı değil, hangi günler.** Pazartesi ve salı gelebilen müşteri "iki gün" diye hafta sonu bileti almaz.
- **Müşterinin istediği süre kısaltılamaz.** "Bir hafta sonra yazın" isteği katman 1'de kaydedilir; sonraki kurallar bekleme tarihini yalnızca ileri alabilir.
- **İtirazlar tür tür izlenir.** Tarih itirazı karşılandı diye fiyat itirazı denenmiş sayılmaz.
- **Kararsız müşteri evet vermiş sayılmaz.** "Danışıp döneyim" için ayrı bir değer var (`deferred`).
- **Stand sorulmaz.** Müşteri bahsetmedikçe "hayır" sayılır; hazır müşteri gereksiz soruyla oyalanmaz.
- **Toplam hesaplanmaz.** İki kişilik fiyat sunucudan istenir; agent çarpıp yazarsa denetim engeller.
- **Sinirli ton her zaman kayda geçer.** Müşteri soru da sorsa cevaplanır, ama yorgun olarak işaretlenir ve o yazmadıkça biz yeniden başlatmayız.
- **Hiç konuşmamış müşterinin anlaşılmayan cevabına soru sorulmaz.** "pls dnd" gibi bir mesaj anlaşılmayan bir "yazmayın" olabilir; netleştirme sorusu ihlal riskidir. Kelime ağı "dnd", "opt out" gibi kısaltmaları da tanır.
- **"Verimi nereden buldunuz" ayrı ele alınır.** Yalnızca sunucunun verdiği bilgiyle yanıtlanır, çıkış yolu sunulur, biz yeniden başlatmayız.
- **Bilgi vermek istemeyen müşteriye soru sorulmaz.** Etkinlik anlatılır, karar ona bırakılır.
- **Müşterinin aradığı şey kaydedilir.** İlk sorumuzun cevabı ("stajyer arıyoruz") sonraki mesajları kişiselleştirmek için kayıtta durur.

Bu konuşma [src/brain/conversation.test.ts](src/brain/conversation.test.ts) içinde çok adımlı bir test olarak duruyor; mesajların kendisi anlama test setinde: [eval/extract-cases.yaml](eval/extract-cases.yaml).

### Anlama adımının güvenliği

- Model kararını dayandırdığı cümleyi alıntılar; kod alıntının mesajda geçtiğini doğrular.
- Net evet, sipariş açılmadan önce ikinci ve dar bir kontrolden geçer.
- "Yazmayın" için hem model hem kelime listesi bakar; biri yakalarsa kanal kapanır. Liste Türkçe, İngilizce, Almanca, Fransızca ve Felemenkçe kalıplar içerir.
- Yayına almadan önce test setinde doğruluk ölçülür. Sekiz boyutu tek çağrıda doldurmak doğruluğu düşürüyorsa izin ve satın alma boyutları ayrı çağrıya alınır.

### Tablo eksiksizdir ve ölçülür

- Son kural her şeyi yakalar: karşılığı olmayan durumda agent bekler ve durumu işaretler.
- İzin katmanındaki bazı kurallar yalnızca kaydı günceller ve aramaya devam eder; iki şey birden söyleyen müşteri böyle işlenir.
- Boyutların rastgele 200.000 birleşiminin %0,03'ü varsayılana düşüyor (ilk sürümde %7,9).
- Varsayılana ve `ambiguous` değerine düşen gerçek mesajlar her tur sayılır ve okunur.

Kapsama ölçümü tablonun her duruma **bir** cevap verdiğini gösterir, cevabın **doğru** olduğunu göstermez. Doğruluk testlerle, değerlendiriciyle ve gerçek sonuçlarla ölçülür.

### Sınırlar kuralların üstündedir

Hangi kural çalışırsa çalışsın, model ne seçerse seçsin motor sınırları aşmaz. İki türü var:

**Mesaj hakları organizatörün API'sine bağlıdır ve henüz tahmindir.** Kesin kural olarak koda gömülmedi; [policy/rules.yaml](policy/rules.yaml) içindeki `limits` bölümünde dört satırlık ayardır ve doküman gelince yalnızca o satırlar değişir:

| Ayar | Şimdiki değer | Anlamı |
|---|---|---|
| `outbound_per_lead_per_day` | 1 | Bir günde (yarışmada bir saat) aynı müşteriye en çok kaç mesaj |
| `messages_per_lead_total` | 21 | Müşteri başına toplam mesaj hakkı; 0 = sınır yok |
| `replies_exempt_from_daily_cap` | false | API aynı gün birden fazla mesaja izin veriyorsa `true`: müşterinin sorusuna cevap günlük sınıra takılmaz |
| `replies_per_lead_per_day` | 3 | Yukarıdaki açıksa, aynı gün en çok kaç cevap |

Şimdiki değerler en sıkı varsayımdır: günde bir mesaj. Bu durumda müşterinin sorusuna aynı gün cevap verilemez; cevap **kaybolmaz**, ertesi gün bizim başlatacağımız her şeyden önce gönderilir.

**Davranış sınırları bizim tercihimizdir:** en çok iki teklif, teklif başına iki onay sorusu (teklifteki kapanış sorusu ve bir hatırlatma), üç cevapsız temastan sonra ara, kapalı kanala gönderim yok, müşterinin istediği tarihten önce yazmak yok.

## Modüller ve sahipleri

| Klasör | Sahip | İçerik |
|---|---|---|
| `src/types.ts` | Ortak | Aşağıdaki sözleşmeler; değişiklik herkese haber verilerek yapılır |
| `src/core/` | 1 | `api`, `db`, `actions` (kuyruk), `llm` (model sarmalayıcı), `loop`, `rollout` (kademeli yayın ve durdurma) |
| `src/brain/` | 2 | `extract`, `score`, `policy` (tablo motoru), `state` (kayıt köprüsü ve etkiler), `choose` (katman 5 seçimi), `ticket`, `compose`, `call` |
| `policy/rules.yaml` | 2 | Karar tablosu; değişiklik 3 ile birlikte gözden geçirilir |
| `policy/playbook.yaml` | 2 | Satış rehberi |
| `prompts/` | 2 | Prompt şablonları, sürüm numaralı |
| `src/guard/` | 3 | `consent`, `numbers`, `claims`, `order`, `quoted` (alıntı ayıklama) |
| `policy/tests.yaml`, `eval/` | 3 | Tablo testleri, taklit API, anlama test seti, değerlendirici |
| `src/learn/` | 3 | Örnek bankası, dersler, seçenek ağırlıkları, öneri üretimi |
| `dashboard/` | 4 | Veritabanını yalnızca okur; kural önerilerinin onay ekranı da burada |

## Modüller arası sözleşme

Dört kişinin paralel çalışabilmesi için önce bunlarda anlaşmak gerekiyor. Alan adları taslaktır.

Sözleşmenin tek kaynağı [src/types.ts](src/types.ts) dosyasıdır; burada yalnızca özet var.

| Tip | Kim üretir | Kim kullanır | İçeriği |
|---|---|---|---|
| `Lead` | `core/db` | Herkes | Müşteri kaydı: aşama, bilgiler (hangi günler, kaç kişi), izinler, bekleme tarihi, karşılanan itirazlar |
| `Understanding` | `brain/extract` | `brain/state`, `guard/order` | Sekiz boyut, istek ve koşul listeleri, cevap bekleyen sorular, kanıt alıntıları |
| `Decision` | `brain/policy`, `brain/choose` | `brain/compose`, `core/actions` | Çalışan kural, aksiyon, seçenekler, kayıt etkileri, yanıtlanacak sorular |
| `Draft` | `brain/compose` | `guard` | Kanal ve metin |
| `GuardResult` | `guard` | `core/actions` | Geçti ya da hangi kuraldan kaldı |
| `Quote` | `core/api` | `guard/order`, `brain/compose` | Sunucudan gelen teklif |

Kayıt ile tablo arasındaki köprü [src/brain/state.ts](src/brain/state.ts): kaydı ve anlaşılanı tablonun okuduğu duruma çevirir, kuralların etkilerini kayda uygular, aşamayı ilerletir.

## Veritabanı tabloları

| Tablo | Ne tutar |
|---|---|
| `leads` | Müşteri kaydı |
| `events` | Gelen olaylar, `event_id` ile tekil |
| `messages` | Üç kanaldaki bütün konuşma, iki yönlü |
| `quotes` | Sunucudan gelen teklifler |
| `orders` | Onaylanan siparişler ve dayandığı kanıt |
| `actions` | Gönderim kuyruğu ve idempotency anahtarları |
| `decisions` | Günlük kararlar, seçenekler ve nedenleri |
| `evals` | Değerlendirici puanları |
| `examples` | Örnek bankası: iyi ve kötü mesajlar |
| `lessons` | Çıkarılan dersler ve kural önerileri |
| `experiments` | Deney seçenekleri ve tur bazında sonuçları |
| `releases` | Sürümler, kademeli yayın durumu, durdurma kayıtları |

## Yapım sırası

Önce güvenli ve çalışan bir şey yayında olur; zekâ sonra saat saat eklenir.

**Sürüm 0 — sayaç başlamadan yayında olmalı**

1. `api`, `db`, `actions` ve tek bir müşteriyle üç kanalı geçen en basit akış. Üç kanal çalışmadan başka hiçbir şeye geçilmez.
2. 10 müşteriyle süre ölçümü.
3. `guard` dört kontrolüyle, `rollout` kademeli yayın ve durdurmayla.
4. `extract` ve tablo motoru; katman 5 ilk tutan kuralla. Tablo testleri geçiyor.

**Sürüm 1 — ilk turlar dönerken**

5. Katman 5'te model seçimi (`choose`).
6. Sesli görüşme modu.
7. Satış rehberi katalogla doldurulur; `compose` müşteri tipine göre yazar.

**Sürüm 2 — veri biriktikçe**

8. Değerlendirici, örnek bankası ve dersler.
9. Deneyler ve seçenek ağırlıkları.
10. Dashboard ve kural önerilerinin onay ekranı.

**Geride kalırsak ilk vazgeçilecekler:** deneyler, onay ekranı, dashboard süslemesi. **Asla vazgeçilmeyecekler:** üç kanal, denetim, kademeli yayın.

## API dokümanı gelince netleşecekler

- `/events` çekilerek mi okunuyor, yoksa bize mi gönderiliyor?
- `/simulations` görüşmesi tek istekte mi dönüyor, tur tur mu ilerliyor? Tur ve süre sınırı var mı?
- İzin durumu `/policies` üzerinden mi, müşteri kaydından mı okunuyor?
- İstek limiti müşteri başına mı, takım başına mı? Gün numarası sunucudan okunabiliyor mu?
- Katalog, liste fiyatları ve indirim kodları hangi endpoint'ten geliyor? Teklifin geçerlilik süresi var mı?
- İhlalleri ve puanımızı tur içinde görebiliyor muyuz? Öğrenme döngüsünün neye bakabileceği buna bağlı.
