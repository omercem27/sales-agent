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

`policy/rules.yaml` ya da `policy/tests.yaml` dosyasını her değiştirdiğinde `npm test` çalıştır.

## Nerede ne var

| Yer | İçerik |
|---|---|
| [EKIP.md](EKIP.md) | Kim neye bakıyor |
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

## Kurallar

- `.env` dosyası ve API anahtarları repoya girmez.
- Agent'ı aynı anda yalnızca tek bir bilgisayar çalıştırır.
