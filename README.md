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
| `npm run trial -- reset` | Müşteri rolüyle çok adımlı deneme konuşması; komutlar `scripts/trial.ts` başında |
| `npm run simulate` | 21 günlük simülasyon, taklit API ve yazılı müşterilerle; `-- 143` ile 1001 müşteri |
| `npm run eval:extract` | Anlama adımını gerçek modelle ölçer (14 örnek). **Para harcar**, model anahtarı gerekir |
| `npm run chat` | Agent ile sohbet: sen müşterisin, agent gerçek modelle cevap verir. **Para harcar** |

`policy/rules.yaml` ya da `policy/tests.yaml` dosyasını her değiştirdiğinde `npm test` çalıştır.

## Durum

| Parça | Durum |
|---|---|
| Karar tablosu, denetim, sipariş kapısı | Hazır, test edildi |
| Veritabanı, gönderim kuyruğu, saatlik döngü | Hazır; taklit API'ye karşı 21 gün uçtan uca test edildi |
| Organizatör API istemcisi | **Yazıldı, hiç gerçek istek atılmadı.** `src/core/sandbox-client.ts`; sözleşmeye göre, sahte ağ katmanıyla test edildi |
| Gerçek bilet ve kampanya seçimi | Hazır: `src/brain/catalog.ts` (müşteri tipine göre dört bilet, iki kampanya) |
| İşleme hattının gerçek akışa bağlanması | **Yok.** Hat hâlâ eski varsayımla (gün bazlı bilet, hold'suz sipariş) çalışıyor; bkz. [SANDBOX.md](SANDBOX.md) |
| Anlama, mesaj yazma, onay kontrolü (model) | **Yazıldı, hiç çalıştırılmadı.** Model anahtarı gelince `npm run eval:extract` ile ölçülecek |
| Sesli görüşme, kademeli yayın, değerlendirici, dashboard | Yok |

Agent'ı durdurmak için proje klasöründe `STOP` adlı boş bir dosya oluştur; silince kaldığı yerden devam eder.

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
| `src/brain/ticket.ts` | Bilet seçimi |
| `src/brain/conversation.test.ts` | Gerçek bir deneme konuşmasının çok adımlı testi |
| `eval/extract-cases.yaml` | Anlama test seti: gerçek müşteri mesajları ve beklenen sonuçlar |
| `src/guard/` | Gönderim öncesi denetim ve sipariş kapısı |
| `src/core/sandbox-client.ts` | Gerçek sandbox API'si için HTTP istemcisi: adresler, tekrar deneme, hata biçimi |
| `src/brain/catalog.ts`, `eval/seed.ts` | Bilet ve kampanya seçimi; sitedeki başlangıç verisinin kopyası |
| `src/core/api.ts` | (Eski varsayım) işleme hattının kullandığı arayüz; gerçek akışa göre yeniden yazılacak |
| `src/core/db.ts` | Veritabanı: müşteriler, konuşmalar, kuyruk, teklifler, siparişler, karar günlüğü |
| `src/core/pipeline.ts` | Tek bir olayı baştan sona işler; mesajı kuyruğa yazar |
| `src/core/loop.ts` | Bir günü çalıştırır: olaylar, gönderim, yeni gün kararları, CRM |
| `src/core/fake-api.ts`, `eval/personas.ts` | Taklit API ve yazılı müşteri senaryoları |
| `src/brain/brain.ts`, `templates.ts` | Model arayüzü, model yokken kullanılan sahte beyin, güvenli şablonlar |
| `src/brain/llm-brain.ts`, `schema.ts` | Modeli çağıran gerçek beyin; modelin doldurduğu form ve gelen cevabın temizliği |
| `prompts/` | Anlama, yazma ve onay promptları; düz metin, kod bilmeden düzenlenir |
| `src/core/llm.ts` | Model çağrıları: eşzamanlılık sınırı, tekrar deneme, kullanım kaydı |

## Kurallar

- `.env` dosyası ve API anahtarları repoya girmez.
- Agent'ı aynı anda yalnızca tek bir bilgisayar çalıştırır.
