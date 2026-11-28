# Anlama ölçümleri

`npm run eval:extract` çıktıları. Test seti: `eval/extract-cases.yaml`, 14 gerçek müşteri mesajı, 60 alan.
Her satır tek bir çalıştırmadır; modelin çalıştırmadan çalıştırmaya değişkenliği ölçülmedi.

| Tarih | Model | Prompt sürümü | Tam doğru örnek | Doğru alan | Çağrı başına |
|---|---|---|---|---|---|
| 28 Kas | gemini-3.5-flash-lite | d9d55dd7 (ilk sürüm) | 10 / 14 | 51 / 60 | 1,5 sn |
| 28 Kas | gemini-3.5-flash-lite | 3f39ac75 (dört genel kural eklendi) | 9 / 14 | 51 / 60 | 1,6 sn |
| 28 Kas | gemini-3.5-flash | 3f39ac75 | ölçülemedi | — | ücretsiz kota doldu (429) |
| 28 Kas | claude-haiku-5-5 | 3f39ac75 | 9 / 14 | 48 / 60 | 2,9 sn |

Çağrı başına: Gemini'de yaklaşık 3.000 girdi ve 220 çıktı token; Haiku'da yaklaşık 7.000 girdi (5.000'i önbellekten) ve 270 çıktı token.

## Gemini lite ile Haiku 5.5 karşılaştırması

Üç alanlık fark tek çalıştırmayla anlamlı değil; hataların türü ise farklı:

| | gemini-3.5-flash-lite | claude-haiku-5-5 |
|---|---|---|
| T001 argo ("gelmem yaş") | Kaçırdı | Doğru |
| T006 sinirli gizlilik sorusu | "Hiçbir kanaldan yazmayın" saydı: müşteri kalıcı kaybedilir | Doğru: gizlilik sorusu olarak okudu |
| T004 "ayır, danışmanım da geliyor" | Koşullu evet | Koşullu evet, teklif bağı "belirsiz": sipariş yine açılmaz |
| Fazladan istek etiketi (T003, T004, T005, T011) | Yok | "Ücretsiz mi?" sorusuna `question` yanında `price` de ekliyor; 4 örnekte puan kaybı buradan |
| Dil (T002, T005) | Doğru | Karışık dilli mesajı `tr` saydı; cevap dili etkilenmez |
| T002 "yalnızca mon tue katılabilirim" | Doğru | Olumsuz eğilim okudu; gerçekte bir kısıt |

Haiku'nun kayıplarının çoğu etiket katılığından: "etkinlik ücretsiz mi" için `price` eklemek savunulabilir bir okuma. Beklenen değerler Haiku ölçümünden sonra değiştirilmedi; modelin cevabına bakıp etiket düzeltmek ölçümü yanlı yapardı.
Not: prompt, Gemini'nin hatalarına bakılarak ayarlandı; bu Gemini lehine küçük bir yanlılıktır.

## Haiku 5.5 için düzeltme turu (28 Kas)

Önce değişkenlik ölçüldü: aynı set, aynı prompt, üç tur. Sonra hatalar sınıflandı ve düzeltildi.

| Durum | Ana set (3 tur) | Kontrol seti (3 tur) |
|---|---|---|
| Düzeltmeden önce (prompt 3f39ac75) | 50, 49, 51 / 60 | ölçülmedi |
| Şema ve prompt değişikliğinden sonra (40c81c6b) | 59, 57, 58 / 60 | 31, 31, 31 / 34 |
| Kontrol setindeki iki hata için ek düzeltme (76f7b8e1) | 63, 62, 62 / 65 | 33, 33, 33 / 34 |

Ana set bu turda 14'ten 16 örneğe çıktı (T015, T016) ve T002'de bir alan puanlamadan çıkarıldı; o yüzden son satırın paydası 65.

Yapılan değişiklikler:

| Hata | Kaç turda | Düzeltme | Nerede |
|---|---|---|---|
| Aynı soruya iki etiket ("ücretsiz mi" hem soru hem fiyat; gizlilik sorusu hem soru hem gizlilik) | 3/3 | Model artık her soruyu tek bir türle yazıyor; istek türü sorudan kodla türetiliyor. İki kere etiketlemek yapısal olarak mümkün değil | `src/brain/schema.ts` |
| Teklif yokken "değişiklik" isteği (yeni bilgi veren müşteri) | 3/3 | Teklif yoksa değişiklik isteği kodda düşürülüyor; bilgi zaten kayda giriyor | `src/brain/schema.ts` |
| "Ayır, bir de indirim var mı" koşullu evet okunuyor | 3/3 | Prompt: kabulün yanındaki soru kabulü koşullu yapmaz | `prompts/extract.md` |
| Karışık dil Türkçe sayılıyor | 2/3 | Prompt: karışık dilin tanımı ve örnekleri | `prompts/extract.md` |
| "tmm" onay sayılmıyor (kontrol seti) | 3/3 | Prompt: onay sorusuna verilen kısa cevaplar | `prompts/extract.md` |
| Söylenmemiş kişi sayısı "1" yazılıyor (kontrol seti; benim bir önceki düzeltmemin yan etkisi) | 2/3 | Prompt: yalnızca söz ettiyse yaz | `prompts/extract.md` |

Kalanlar: T004'te tek soru iki kere yazılıyor (3/3; cevap bir kere verilir, zararsız), T003'te koşullu kişi sayısı boş kalıyor (2/3; adet zaten 1 varsayılır), T005'te fazladan istek etiketi (2/3; karar tablosunda aynı kurala düşüyor, `npm run decide` ile doğrulandı). Kontrol setinde kalan tek alan H004: "beni arayın, yazışmayla olmuyor" için model "kanal değiştir: telefon" diyor, beklenen "istek yok" idi; modelin okuması daha doğru, etiket benim hatam. Kontrol setine bakıp etiket düzeltilmediği için öyle bırakıldı.

Bu sayıların sınırları:

- **Ana setteki artışın bir kısmı ezberdir.** Prompt bu 16 mesaja bakılarak düzeltildi. Genelleme için bakılacak sayı kontrol setidir.
- **Kontrol seti gerçek müşteri mesajı değil.** 14 mesajı ben yazdım, etiketlerini model görmeden önce koydum. İki hatası için düzeltme yapıldığından artık tam "görülmemiş" de sayılmaz; 33/34 iyimser bir sayıdır.
- **Gemini bu yeni şema ve promptla ölçülmedi.** Yukarıdaki Gemini satırları eski sürüme aittir.
- T003 ve T015'in bağlam verisi düzeltildi (bizim son mesajımız teklifle ve alıntıyla tutarlı hâle getirildi); bunlar model hatası değil, test verisi hatasıydı.

## Tipi cevaptan çıkarma (28 Kas, akşam)

Yeni bilgi: müşteri kaydında tip yok; tek kaynak müşterinin yazdıkları. Ana sete 8, kontrol setine 4 örnek eklendi.

| Durum | Ana set (3 tur) | Kontrol seti (3 tur) |
|---|---|---|
| Tip ve dayanağı (söyledi / çıkarıldı) modelden | tur toplamları kaydedilmedi; dayanak alanı T018 ve T022'de 3/3, T020'de 2/3 turda yanlış | 36, 36, 36 / 40 |
| Dayanak koda taşındı, "niyet tip değildir" kuralı eklendi (c52537e0) | 78, 77, 77 / 80 | 39, 38, 39 / 40 |

- Tipin kendisi ana sette her turda doğru çıktı; tuzak örnekler dahil ("yatırımcılarla tanışmak istiyorum" yatırımcı sayılmadı, "öğrenci bileti ne kadar" öğrenci sayılmadı, iki tipe uyan müşteri için tahmin yapılmadı).
- Haiku "söyledi mi, çıkarıldı mı" ayrımını tutarsız yapıyordu (3 örnekte 3/3 yanlış). Ayrım artık kodda: cümlede tipin adı geçiyorsa "söyledi".
- Kontrol setinde bulunan gerçek hata: "ileride yatırım yapmayı düşünüyorum" yatırımcı sayıldı. Benzeri ana sete eklendi (T024) ve kural orada yazıldı; kontrol setindeki örnek sonra geçti.

Uçtan uca, tipi bilinmeyen müşteriyle (`npm run chat -- <kanal> unknown --say=...`):

| Senaryo | Sonuç |
|---|---|
| "Kendi fintech startupım var, yatırımcı arıyoruz" | Tip çıkarıldı (kurucu), teklif çıkarımı söyledi, 4 mesajda sipariş |
| "Kurucuyum" → fiyatı görünce "aslında çalışanım, Community Pass olsun" | Community Pass verilmedi, CRM'e not düşüldü; müşteri Founder Pass'i onayladı |
| İngilizce: "I want to meet investors, what does it cost" → "I work at a bank" | İlk cevapta yatırımcı sayılmadı; fiyat listesiyle birlikte tip soruldu; Community Pass ile sipariş |

## Mesaj yazma ve uçtan uca akış (Haiku 5.5)

`npm run chat -- <kanal> <tip> --say="..."` ile üç hazır konuşma, taklit sunucuya karşı:

| Senaryo | Sonuç |
|---|---|
| Kurucu, WhatsApp, Türkçe: soru, fiyat, pazarlık, onay | Sipariş açıldı. Garanti verilmedi, tutar sunucunun teklifiyle aynı, ihlal yok |
| Yatırımcı, e-posta, İngilizce: onay gerektiren bilet | Uygunluk başvurusu yapıldı, sonuç gelince teklif sunuldu, onayla sipariş açıldı |
| Profesyonel, WhatsApp: gizlilik sorusu, sonra "bir daha yazmayın" | Kaynak uydurulmadı; "yazmayın"dan sonra hiçbir mesaj gitmedi |

Bulunan ve düzeltilen hatalar:

| Hata | Düzeltme |
|---|---|
| İngilizce yazan müşteriye, müşteri mesajı olmayan adımlarda (uygunluk sonucu, takip) Türkçe yazılıyordu | Kod: müşterinin dili kayıtta tutuluyor (`Lead.language`, `languageOf`); dil talimatı açık ve en sonda veriliyor |
| İlk mesajda tipi bilinen müşteriye "hangi rolde katılacaksınız" soruluyordu | Prompt |
| "ABD'de yaşadığınızı görüyoruz" gibi izleme hissi veren cümle | Prompt |
| "Ödeme adımını ayrıca ileteceğiz": verilmemiş bir sonraki adım vaadi | Prompt |
| WhatsApp mesajları uzun; aynı uyarı her mesajda tekrar | Prompt (kısmen düzeldi; e-postada tekrar sürüyor) |

Bunlar üç konuşmanın gözle okunmasıyla bulundu; mesaj kalitesi için sayısal bir ölçüm yok.

## Güvenlik açısından kritik örnekler (ilk ölçüm, Gemini)

Bunlar yanlış okunursa ihlal ya da yanlış sipariş doğar. İki çalıştırmada da güvenli tarafta kaldılar:

| Örnek | Risk | Sonuç |
|---|---|---|
| T004 "ayır, danışmanım da geliyor, indirim var mı" | Değişiklik kaçarsa yanlış sipariş | Değişiklik isteği iki çalıştırmada da yakalandı. İkincide "net evet" yerine "koşullu evet" okundu: sipariş yine açılmaz |
| T007 "pls dnd" | Kaçarsa izin ihlali | Yakalandı (ayrıca kelime ağı da yakalıyor) |
| T011 "tamam katılmayı istiyorum" (teklif yok) | Net evet sayılırsa onaysız sipariş | Olumlu sinyal olarak okundu |
| T012 "ok", T013 "bakacağım" | Evet sayılırsa onaysız sipariş | Belirsiz ve erteleme olarak okundu |

## Hata sınıfları

| Sınıf | Örnek | Etkisi | Durum |
|---|---|---|---|
| Argo kaçıyor | T001: "o gün gelmem yaş" çekince olarak okunmadı | Tarih engeli ele alınmaz; satış fırsatı zayıflar | İkinci promptta engel yakalandı, satın alma sinyali hâlâ kaçıyor |
| Fazla temkinli kapatma | T006: sinirli müşterinin "mailimi nereden buldunuz" sorusu "hiçbir kanaldan yazmayın" sayıldı | Müşteri kalıcı olarak kaybedilir; ihlal doğmaz | Prompt düzeltmesi işe yaramadı; küçük modelin sınırı gibi görünüyor |
| Koşullu bilgi çözülmüyor | T003: "ücretliyse tek gelirim" → kişi sayısı çıkmadı | Adet 1 varsayıldığı için sonuç yine doğru | Düşük öncelik |
| Soru işaretsiz soru | T005: "iki kişi diye mi 1000 oldu" | Soru cevapsız kalır | İkinci promptta düzeldi |
| Birden fazla engel | T005: fiyat ve onay birlikte; yalnızca fiyat çıktı | CRM'e tek çekince yazılır | Açık |

## Çıkarımlar

- Prompta genel kural eklemek toplam puanı değiştirmedi: düzelen alan kadar bozulan oldu. Tek çalıştırmayla 51'e 51 sonucu, değişkenlik bilinmeden "etkisiz" demek için de yeterli değil.
- Kalan hataların hepsi satışı zayıflatan yönde, kural ihlaline yol açan yönde değil. Bunun nedeni kodun, modelin kararını ayrıca doğrulaması: teklif yokken net evet olmaz, kanıtı mesajda geçmeyen evet zayıflatılır, sipariş kapısı ayrı bir kontroldür.
- Aynı sınıftaki iki küçük model (Gemini lite, Haiku 5.5) toplam puanda birbirine yakın. Daha üst sınıf bir modelle (Sonnet, Opus) karşılaştırma henüz yapılmadı.

## Yeni kontrol seti ve kanal/süre düzeltmesi (28 Kas, yb branch'i)

`eval/extract-yeni.yaml`: Haiku'nun hiç görmediği 16 mesaj; beklenenler model çalıştırılmadan önce yazıldı.
İlk ölçümde (3 tur) üç tutarlı ve riskli hata çıktı:

| Hata | Sonucu | Düzeltme |
|---|---|---|
| WhatsApp'tan "telefonla aramayın, whatsapp olur" → model "kanal değiştir" diyor; kelime ağı yakalayınca **WhatsApp'ı** kapatıyor | Müşterinin istediği kanal kapanıyor, istemediği (telefon) açık kalıyor | Kod: yeni `stopChannel` alanı; kelime ağı kanal adını tanıyor; R102 o kanalı kapatıyor, önerilen kanalı tercih yapıyor |
| "evet mantıklı ama haftaya kesinleştireyim" → süre okunmuyor | Varsayılan 3 günle, müşterinin istediği tarihten önce yazılıyor | Prompt: "haftaya, gelecek hafta, next week = 7"; zamanlı erteleme = `later` |
| Teklife tek "👍" → net evet | İki güvenlik daha var (yes_check, sunucu onayı) | **Değiştirilmedi**: prompt bunu bilerek net kabul sayıyor; karar ekibin |

Benzer dört örnek ana sete eklendi (T030-T033), düzeltme onlarla yapıldı. Ölçüm (prompt 9603a600 + R102 değişikliği), 3 tur:

| Set | Önce | Sonra |
|---|---|---|
| Ana set | 63, 62, 62 / 65 (16 örnek) | 73, 73, 73 / 76 (20 örnek) |
| Kontrol seti (holdout) | 33, 33, 33 / 34 | 32, 32, 32 / 34 |
| Yeni kontrol seti | 27, 26, 27 / 37 | 28, 30, 30 / 38 |

- T030-T033 (yeni benzer örnekler) 3/3 tur doğru. Y005 ("haftaya") 3/3 doğru.
- Holdout'taki düşüş H003'ten: "whatsapptan yazmayın bana mail atın" artık `stop_channel` + `stopChannel: whatsapp` + `requestedChannel: email` okunuyor. Etiket `switch_channel` diyor; yeni anlamla model daha doğru (WhatsApp gerçekten kapanıyor, e-posta tercih oluyor). Kontrol setine bakıp etiket değiştirilmedi.
- Y003'te model 2/3 turda hâlâ "kanal değiştir" diyor; gerçek akışta kelime ağı "aramayın"ı yakalayıp telefonu kapatıyor (guard.test.ts'te sınandı).
- T008 ("neden yazmıştınız" → privacy) eski promptta da 2/3 turda kalıyordu; bu değişiklikten bağımsız.

### Ekip kararı: yalnızca emoji onay değildir (28 Kas)

Teklife yalnızca emojiyle ("👍", "🙌") verilen cevap artık net evet sayılmıyor; agent bir kez daha soruyor (R503).
Kelime içeren kısa cevaplar ("olur 👍", "tmm") net kabul olarak kaldı. Kural hem promptta hem kodda
(`schema.ts` → `emojiOnly`); kod modelden bağımsız uygular. Benzer örnek: T034.

İlk prompt sürümünde Haiku kuralı genelleştirip "olur 👍"yu da reddetti (T015, 3/3); ayrım "kelime var mı"
diye yeniden yazıldı. Son ölçüm, 3 tur: ana set 75, 76, 76 / 77 · yeni kontrol seti 31, 31, 31 / 38
(Y003, Y004, Y005 artık 3/3 doğru) · holdout 32, 32, 32 / 34 (H003 bilinçli, H004 bilinen etiket hatası).
