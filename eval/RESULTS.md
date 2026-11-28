# Anlama ölçümleri

`npm run eval:extract` çıktıları. Test seti: `eval/extract-cases.yaml`, 14 gerçek müşteri mesajı, 60 alan.
Her satır tek bir çalıştırmadır; modelin çalıştırmadan çalıştırmaya değişkenliği ölçülmedi.

| Tarih | Model | Prompt sürümü | Tam doğru örnek | Doğru alan | Çağrı başına |
|---|---|---|---|---|---|
| 28 Kas | gemini-3.5-flash-lite | d9d55dd7 (ilk sürüm) | 10 / 14 | 51 / 60 | 1,5 sn |
| 28 Kas | gemini-3.5-flash-lite | 3f39ac75 (dört genel kural eklendi) | 9 / 14 | 51 / 60 | 1,6 sn |
| 28 Kas | gemini-3.5-flash | 3f39ac75 | ölçülemedi | — | ücretsiz kota doldu (429) |

Çağrı başına yaklaşık 3.000 girdi ve 220 çıktı token.

## Güvenlik açısından kritik örnekler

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
- Daha güçlü bir modelle karşılaştırma yapılamadı (ücretsiz kota). Ücretli bir anahtar gelirse ilk yapılacak ölçüm bu.
