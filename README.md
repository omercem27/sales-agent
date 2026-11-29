# Aksiyon: bilet satan AI satış agent'ı

**Global Connect — Diaspora AI Sales Challenge** için yazıldı. Agent, organizatörün sandbox'ındaki 1000 yapay
müşteriye üç kanaldan (sesli görüşme, WhatsApp, e-posta) ulaşır; müşteriyi dinler, doğru bileti seçer, teklif verir,
müşteri açıkça onaylarsa siparişi açar ve her adımı CRM'e yazar.

Takım: Ömer Cem Batırel, Ahmet Berk Güneli, Yiğit Baykut.

> **English summary.** An outbound AI sales agent that sells event tickets to 1,000 synthetic customers over voice
> (AI-to-AI, text), WhatsApp and e-mail. A plain-YAML decision table decides *what* to do; Claude Haiku 5.5 only
> understands the customer and writes the message; code-level guards check consent, prices and the customer's
> explicit "yes" before anything is sent or ordered. Live result on the sandbox: 310 orders (about $71k), empty
> audit log, no duplicate orders. Docs and code comments are in Turkish.

## Sonuç: canlı sandbox, 1000 müşteri

Rakamlar 29 Kasım 15:16 (Türkiye saati) itibarıyla, agent'ın hafızasından ve sunucunun durum kaydından alındı; ikisi aynı.

| | |
|---|---|
| Müşteri | 1000 (999'uyla konuşuldu) |
| **Sipariş** | **310** (yaklaşık **71.200 dolar**) |
| Teklif aldı, karar vermedi | 90 |
| Konuşuldu, teklif yok | 123 (çoğunun bileti tükenmişti) |
| Vazgeçti | 477 |
| Sunucunun denetim kaydı (engellenen temas, kural işareti) | **boş** |
| Çift sipariş | 0 |
| Sesli görüşme / gönderilen yazılı mesaj | 997 / yaklaşık 2.330 |

| Bilet | Sipariş | Tutar | Kalan yer |
|---|---|---|---|
| Founder Pass | 110 | $25.432 | 18 |
| Community Pass | 91 | $15.379 | tükendi |
| Investor Pass | 45 | $24.705 | 20 |
| Student Pass | 64 | $5.696 | tükendi |

**Asıl sınır ikna değil, koltuk sayısı oldu.** Müşterilerin yarısı Community Pass adayıydı ve bu bilet ilk saatte tükendi.
Agent bileti tükenen müşteriyi yine arar ve durumu açıkça söyler; olmayan bileti satmaz.

Konuşmaların tamamı depoda: [sonuclar/CANLI-KONUSMALAR.md](sonuclar/CANLI-KONUSMALAR.md) (özet tablo ve her sonuç
türünden örnekler), `sonuclar/canli-konusmalar.jsonl` (bütün müşteriler, hiçbir satır düzeltilmedi).
Açık 10 test senaryosunun 10'u geçti (28 Kasım; ayrıntı ve çekinceler [SANDBOX.md](SANDBOX.md) içinde).

## Nasıl çalışıyor

```mermaid
flowchart LR
    A[Olaylar<br/>müşteri mesajı, izin, uygunluk] --> B[Anla<br/>model]
    B --> C[Karar tablosu<br/>kod, rules.yaml]
    C --> D[Ticaret<br/>teklif, koltuk, sipariş]
    D --> E[Yaz<br/>model]
    E --> F[Denetle<br/>kod]
    F --> G[Gönder ve CRM<br/>tekrar güvenli kuyruk]
    C <--> M[(Hafıza<br/>SQLite)]
```

Temel fikir: **kod çiti çizer, model çitin içinde konuşur.**

- **Ne yapılacağına model karar vermez.** Model müşterinin mesajını bir forma çevirir (ne soruyor, almaya ne kadar yakın,
  itirazı ne). Hangi durumda ne yapılacağı düz bir tabloda yazar: [policy/rules.yaml](policy/rules.yaml).
  Tablonun testleri düz cümlelerle yazılıdır: [policy/tests.yaml](policy/tests.yaml).
- **Fiyatı model uydurmaz.** Tutar ve kampanya sunucunun verdiği tekliften gelir. Gönderimden önce mesajdaki her para tutarı
  ve yüzde sunucudan gelen değerlerle karşılaştırılır; uymuyorsa mesaj gitmez.
- **Sipariş yalnızca açık "evet" ile açılır.** "Bütçemin üzerinde", "düşüneyim", "olabilir" evet sayılmaz; onay ayrı bir
  kontrolden de geçer (`src/guard/`).
- **"Yazmayın" kalıcıdır.** İzin, gönderimden hemen önce yeniden kontrol edilir. Müşteri bir kanalı kapatırsa o kanal,
  hepsini kapatırsa müşteri kapanır.
- **Aynı iş iki kez yapılmaz.** Her mesaj önce kuyruğa girer, her yazma isteği sabit bir anahtarla gider. Agent çökerse
  kaldığı yerden devam eder; çift mesaj ya da çift sipariş çıkmaz.
- **Her karar nedeniyle kaydedilir.** Hangi kural çalıştı, hangi sınır engelledi, veritabanında durur.

Ayrıntı: [MIMARI.md](MIMARI.md) (tasarım), [SANDBOX.md](SANDBOX.md) (organizatörün sistemi, ölçümler, canlı çalışmadan bulgular).

## Beş dakikada denemek (anahtar gerekmez)

Node.js 24 ya da üstü gerekir.

```bash
npm install
```

```bash
npm test
```

```bash
npm run simulate
```

- `npm test`: 330 test. Karar tablosu senaryoları, sınırlar, denetim, sipariş akışı, sunucu hataları.
- `npm run simulate`: 21 günlük satış sürecini taklit API ve yazılı müşterilerle baştan sona oynatır; ihlal sayısını ve
  en çok çalışan kuralları gösterir.
- `npm run decide -- '{"purchase":"deferred"}'`: tek bir durumda hangi kuralın çalıştığını gösterir.

## Komutlar

| Komut | Ne yapar |
|---|---|
| `npm test` | Bütün testler |
| `npm run simulate` | 21 günlük simülasyon, taklit API ile; `-- 91` ile 1001 müşteri |
| `npm run policy:check` | Karar tablosunun katman katman özeti |
| `npm run decide -- '{"purchase":"deferred"}'` | Tek bir durumu elle dene |
| `npm run chat` | Agent ile sohbet: sen müşterisin, agent gerçek modelle cevap verir. **Para harcar.** `--scripted` modelsiz çalışır ama serbest yazılan mesajı anlamaz |
| `npm run eval:extract` | Anlama adımını gerçek modelle ölçer. **Para harcar.** Sonuçlar: [eval/RESULTS.md](eval/RESULTS.md) |
| `npm run sandbox:check` | Gerçek sandbox'tan yalnızca okur; veri eşlemesini doğrular |
| `npm start` | Agent'ı **gerçek sandbox'a** karşı çalıştırır; `-- --once` tek tur |
| `npm run export:conversations` | Hafızadaki konuşmaları `sonuclar/` klasörüne döker. Yalnızca okur |
| `npm run sandbox:sweep -- 1 200` | Agent'ı yapay müşterilerle kümeler hâlinde konuşturur. **Her kümede geliştirme çalışmasını sıfırlar**; agent çalışırken kullanma |
| `npm run sandbox:first-touch` | İlk mesajın sürümlerini dener. **Geliştirme çalışmasına yazar**; agent çalışırken kullanma |

## Gerçek sandbox'a karşı çalıştırmak

1. `.env.example` dosyasını `.env` adıyla kopyala; `HACKATHON_API_KEY` ve bir model anahtarı (`ANTHROPIC_API_KEY`) gir.
2. `npm run sandbox:check`: yalnızca okur, bağlantıyı doğrular.
3. `npm start -- --once`: tek tur. **Gerçek temas kurar.**
4. `npm start`: sürekli çalışır. Durdurmak için proje klasöründe `STOP` adlı boş bir dosya oluştur.

Agent'ın hafızası yerel dosyadadır (`data/agent.db`). Bu yüzden aynı çalışmaya karşı `npm start` komutunu **tek bir
bilgisayar** çalıştırır; ikincisi herkese ilk kez yazıyormuş gibi davranır. Sandbox çalışması sıfırlanırsa agent bunu
fark eder, eski hafızayı kenara alır (silmez) ve temiz başlar.

## Durum ve bilinen sınırlamalar

| Parça | Durum |
|---|---|
| Karar tablosu, denetim, sipariş kapısı | Hazır, test edildi |
| Akış: bilet seçimi → teklif → koltuk ayırma → sipariş, uygunluk başvurusu, CRM | Hazır; canlı sandbox'ta 1000 müşteriyle çalıştı |
| Üç kanal: sesli görüşme, WhatsApp, e-posta | Hazır; aynı müşteri kaydı üzerinden |
| Anlama, mesaj yazma, onay kontrolü | Claude Haiku 5.5; ölçümler `eval/RESULTS.md` içinde |
| Tipi bilinmeyen müşteri | Hazır: tip cevaptan öğrenilir |
| Değerlendirici (kendi kendine öğrenme), dashboard | Yok; MIMARI.md'de tasarım olarak duruyor |

Bilmeniz gerekenler:

- Bütün ölçümler takımın geliştirme çalışmasından. Gizli senaryolarda nasıl sonuç verdiğini bilmiyoruz.
- Bütçesi yetmeyen müşteriye daha ucuz bilet önerme (downsell) yok; ucuz biletler tükendiği için denenemedi.
- Onay gerektiren bilette uygunluk reddedilirse başka bilet kendiliğinden önerilmez; durum açıkça söylenir.
- Matchmaking başvurusu yapılmıyor; agent yalnızca başvurunun mümkün olduğunu söyler.
- Webhook yok; olaylar dakikada bir çekilir.
- Canlı çalışmada modelin yazdığı bir onay mesajında, kaynağı olmayan bir cümle ("sipariş kesinleşmeden önce bir kez
  daha kontrol edilecek") görüldü. Denetim rakamları ve yasak vaatleri yakalıyor, bu tür cümleyi yakalamadı.
- Canlı çalışmada bulunan ve düzeltilen kusurlar SANDBOX.md'nin sonunda, nedenleriyle birlikte listeli.

## Nerede ne var

| Yer | İçerik |
|---|---|
| `policy/rules.yaml` | Karar tablosu: hangi durumda ne yapılır; sınırlar |
| `policy/tests.yaml` | Karar tablosu testleri, düz cümlelerle |
| `policy/playbook.yaml` | Satış rehberi ve hazır ilk mesaj sürümleri |
| `prompts/` | Anlama, yazma ve onay promptları; düz metin |
| `src/brain/policy.ts`, `state.ts` | Karar tablosunu çalıştıran motor; müşteri kaydını tabloya bağlar |
| `src/brain/llm-brain.ts`, `schema.ts` | Modeli çağıran katman; modelin doldurduğu form ve cevabın temizliği |
| `src/brain/catalog.ts` | Bilet ve kampanya seçimi |
| `src/guard/` | Gönderim öncesi denetim ve sipariş kapısı |
| `src/core/pipeline.ts` | Tek bir olayı baştan sona işler: karar, ticaret, yazma, denetim; sesli görüşme ve CRM |
| `src/core/loop.ts` | Bir turu çalıştırır: olaylar, gönderim, yeni gün kararları |
| `src/core/db.ts` | Hafıza: müşteriler, konuşmalar, kuyruk, teklifler, siparişler, karar günlüğü |
| `src/core/sandbox-client.ts`, `real-api.ts` | Gerçek sandbox API'si: istekler, tekrar deneme, veri çevirisi |
| `src/core/fake-api.ts`, `eval/personas.ts` | Taklit API ve yazılı müşteri senaryoları (testler ve simülasyon) |
| `eval/` | Anlama test setleri ve ölçüm sonuçları |
| `sonuclar/` | Canlı çalışmanın konuşma dökümü |
| [ORNEK-KONUSMALAR.md](ORNEK-KONUSMALAR.md) | 28 Kasım'daki geliştirme çalışmasından on konuşma, düzeltilmeden |
| [EKIP.md](EKIP.md) | Hackathon başındaki iş bölümü planı |

## Kurallar

- `.env` dosyası ve API anahtarları depoya girmez.
- Agent'ı aynı anda yalnızca tek bir bilgisayar çalıştırır.
