# sales-agent

Hackathon için bilet satışı yapan AI agent: 1000 personaya 21 günlük (21 saatlik) bir satış süreci yürütür.

## Kurulum

1. Repoyu indir (GitHub Desktop: File → Clone repository).
2. `.env.example` dosyasını `.env` adıyla kopyala ve anahtarları doldur.

3. Node.js 24 ya da üstü gerekir (`node --version`). Bağımlılıkları kur:

   ```bash
   npm install
   ```

## Komutlar

| Komut | Ne yapar |
|---|---|
| `npm test` | Bütün testler: karar tablosu senaryoları, sınırlar, denetim |
| `npm run policy:check` | Karar tablosunun katman katman özeti |
| `npm run decide -- '{"purchase":"deferred"}'` | Tek bir durumu elle dene: hangi kural çalışıyor |
| `npm start` | Agent'ı **gerçek sandbox'a** karşı çalıştırır; `-- --once` tek tur |
| `npm run sandbox:check` | Gerçek sandbox'tan yalnızca okur; veri eşlemesini doğrular |
| `npm run sandbox:sweep -- 1 200` | Gerçek agent'ı havuzdaki yapay müşterilerle kümeler hâlinde konuşturur; denetçinin işaretlerini toplar. **Her kümede geliştirme çalışmasını sıfırlar**; agent çalışırken kullanma. `SWEEP_RECORDS=1` ile müşteri kayıtları olduğu gibi kullanılır (gerçek çalışmaya en yakın ölçüm); onsuz kayıt boş sayılır (tipi bilinmeyen müşteri denemesi) |
| `npm run export:conversations` | Agent'ın hafızasındaki konuşmaları `sonuclar/` klasörüne döker: bütün konuşmalar (`canli-konusmalar.jsonl`) ve her sonuç türünden örnekler (`CANLI-KONUSMALAR.md`). Yalnızca okur; agent çalışırken de kullanılabilir |
| `npm run sandbox:first-touch` | İlk mesajın sürümlerini farklı müşteri kişilikleriyle dener. **Geliştirme çalışmasına yazar**; agent çalışırken kullanma |
| `npm run simulate` | 21 günlük simülasyon, taklit API ve yazılı müşterilerle; `-- 91` ile 1001 müşteri |
| `npm run eval:extract` | Anlama adımını gerçek modelle ölçer (16 örnek). **Para harcar**, model anahtarı gerekir. `-- --runs=3` üç tur, `-- --show` modelin doldurduğu form, `-- --set=holdout` prompt ayarlanırken bakılmayan kontrol seti |
| `npm run chat` | Agent ile sohbet: sen müşterisin, agent gerçek modelle cevap verir. **Para harcar**. `--scripted` modelsiz çalışır ama serbest yazılan mesajı anlamaz (agent cevap vermez); yalnızca akışı görmek içindir. `-- whatsapp founder --say="selam\|kaç para\|onaylıyorum"` ile hazır cevaplarla aynı konuşma yeniden oynatılır |

`policy/rules.yaml` ya da `policy/tests.yaml` dosyasını her değiştirdiğinde `npm test` çalıştır.

Gerçek müşteri kaydında tip yazıyor; yazmadığı durumda agent tipi cevaplardan öğrenir (MIMARI.md: "Tipi bilinmeyen müşteri").
Bunu denemek için: `npm run chat -- whatsapp unknown`. İlk mesajın hazır sürümleri `policy/playbook.yaml` içinde
`first_touch_variants` altında; sürüm eklemek ya da kapatmak için yalnızca o listeyi düzenle.

## Durum

| Parça | Durum |
|---|---|
| Karar tablosu, denetim, sipariş kapısı | Hazır, test edildi |
| Gerçek akış: bilet seçimi → teklif → koltuk ayırma → sipariş, uygunluk başvurusu, CRM | Hazır; sandbox'ın kurallarını uygulayan taklit API'ye karşı uçtan uca test edildi |
| Üç kanal: sesli görüşme (tur tur), WhatsApp, e-posta | Hazır; aynı müşteri kaydı üzerinden |
| Gerçek sandbox bağlantısı (`sandbox-client`, `real-api`) | Hazır; gerçek sandbox'a karşı 1000 yapay müşteriyle denendi (SANDBOX.md: "1000 müşterinin tamamı") |
| Anlama, mesaj yazma, onay kontrolü (model) | Claude Haiku 5.5 ile çalışıyor ve ölçüldü (`eval/RESULTS.md`); taklit sunucuya karşı uçtan uca denendi |
| Tipi bilinmeyen müşteri: jenerik ilk mesaj, tipi cevaptan öğrenme, doğru bilet | Hazır. Gerçek kayıtlarda tip her müşteride geliyor (`segment`, `interested_tier`); tip yoksa ve müşteri sorumuzu yanıtlamadan fiyat isterse herkese açık biletten teklif verilir |
| Kademeli yayın, değerlendirici, dashboard, sunum | Yok |

Agent'ı durdurmak için proje klasöründe `STOP` adlı boş bir dosya oluştur; silince kaldığı yerden devam eder.

## Gerçek sandbox'a karşı kim çalıştırır

Agent'ın hafızası yerel dosyadadır (`data/agent.db`): kime ne yazıldığı, hangi teklifin verildiği orada durur.
Bu yüzden **gerçek sandbox'a karşı `npm start` komutunu takımda tek kişi çalıştırır.** İki bilgisayar aynı
çalışmaya yazarsa ikincisi herkese ilk kez yazıyormuş gibi davranır: müşteriler çift mesaj alır, istekler
`IDEMPOTENCY_CONFLICT` ile reddedilir. `npm start` bunu fark ederse durur ve nedenini söyler.

Sandbox çalışması sıfırlanırsa ya da anahtar başka bir çalışmaya bağlanırsa eldeki hafıza eskir. `npm start` bunu
kendisi fark eder: eski dosyayı `data/agent-eski-<tarih>.db` adıyla kenara alır (silmez) ve temiz hafızayla başlar.

`.env` içinde olması gerekenler `.env.example` dosyasında. Son eklenenler: `LIMIT_REPLIES_PER_LEAD_PER_DAY=6`
(bir müşteriye bir günde en çok kaç cevap), isteğe bağlı `SANDBOX_TIMEOUT_SECONDS` (varsayılan 30).

Diğer herkes için güvenli komutlar: `npm run chat` (taklit sunucu), `npm run eval:extract` (yalnızca model),
`npm run sandbox:check` (sandbox'tan yalnızca okur).

Geliştirme çalışmasında 25 müşteri vardır. 1000 kişilik liste sunucuda yalnızca organizatöre açıktır.

## Gerçek sandbox'a ilk bağlanış

1. `.env.example` dosyasını `.env` adıyla kopyala; `HACKATHON_API_KEY` ve `ANTHROPIC_API_KEY` satırlarını doldur.
2. `npm run sandbox:check` — yalnızca okur (5 istek). Sunucunun cevaplarını doğru okuyup okumadığımızı gösterir.
3. `npm run eval:extract` — modelin müşteri mesajlarını doğru anlayıp anlamadığını ölçer.
4. `npm start -- --once` — tek tur. **Gerçek temas kurar**: mesaj gönderir, görüşme başlatır.
5. Sitedeki Agent Testing Lab'de sonucu skorla. Sorun yoksa `npm start` ile sürekli çalıştır.

## Nerede ne var

| Yer | İçerik |
|---|---|
| [EKIP.md](EKIP.md) | Kim neye bakıyor |
| [SANDBOX.md](SANDBOX.md) | Organizatörün sistemi: biletler, kampanyalar, API, puanlama, varsayımlarımızla farklar |
| [MIMARI.md](MIMARI.md) | Tasarım ve modüller arası sözleşme |
| `policy/rules.yaml` | Karar tablosu: hangi durumda ne yapılır |
| `policy/tests.yaml` | Karar tablosu testleri, düz cümlelerle |
| `policy/playbook.yaml` | Satış rehberi (iskelet) |
| `src/brain/policy.ts` | Karar tablosunu çalıştıran motor |
| `src/brain/state.ts` | Müşteri kaydını tabloya bağlar, kuralların etkilerini uygular |
| `eval/extract-cases.yaml` | Anlama test seti: gerçek müşteri mesajları ve beklenen sonuçlar |
| `src/guard/` | Gönderim öncesi denetim ve sipariş kapısı |
| `src/core/sandbox-client.ts` | Gerçek sandbox API'si için HTTP istemcisi: adresler, tekrar deneme, hata biçimi |
| `src/brain/catalog.ts`, `eval/seed.ts` | Bilet ve kampanya seçimi; sitedeki başlangıç verisinin kopyası |
| `src/core/api.ts` | İşleme hattının kullandığı arayüz: teklif, koltuk ayırma, sipariş, uygunluk, mesaj, görüşme |
| `src/core/real-api.ts` | Gerçek sandbox'ı bu arayüze bağlar; sunucu verisini bizim tiplerimize çevirir |
| `src/core/db.ts` | Veritabanı: müşteriler, konuşmalar, kuyruk, teklifler, siparişler, karar günlüğü |
| `src/core/pipeline.ts` | Tek bir olayı baştan sona işler: karar, ticaret, yazma, denetim; sesli görüşme ve CRM |
| `src/core/loop.ts` | Bir günü çalıştırır: olaylar, gönderim, yeni gün kararları, CRM |
| `src/core/fake-api.ts`, `eval/personas.ts` | Taklit API ve yazılı müşteri senaryoları |
| `src/brain/brain.ts`, `templates.ts` | Model arayüzü, model yokken kullanılan sahte beyin, güvenli şablonlar |
| `src/brain/llm-brain.ts`, `schema.ts` | Modeli çağıran gerçek beyin; modelin doldurduğu form ve gelen cevabın temizliği |
| `prompts/` | Anlama, yazma ve onay promptları; düz metin, kod bilmeden düzenlenir |
| `src/core/llm.ts` | Model çağrıları: eşzamanlılık sınırı, tekrar deneme, kullanım kaydı |

## Kurallar

- `.env` dosyası ve API anahtarları repoya girmez.
- Agent'ı aynı anda yalnızca tek bir bilgisayar çalıştırır.
