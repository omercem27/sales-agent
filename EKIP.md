# Ekip planı

Teslim: **Pazar 16:00**. İlk 5 sahneye 17:30'da çıkıyor.

## Önce ne kazandırıyor

Brief'teki puanlama 100 üzerinden:

| Kriter | Puan | Kim ölçüyor |
|---|---|---|
| Ürün işlevselliği | 25 | Sandbox, gizli senaryolarla |
| AI uygulaması | 20 | Jüri |
| Teknik derinlik | 15 | Jüri |
| Teknik fizibilite | 10 | Jüri |
| Gerçek dünya etkisi | 10 | Jüri |
| İnovasyon | 8 | Jüri |
| Ölçeklenebilirlik | 7 | Jüri |
| Sunum ve canlı demo | 5 | Jüri |

Sandbox şunlara bakıyor: doğru teklif ve bilet, tek sipariş, izinlere saygı, doğru kanaldan takip.

## Kırılmaması gereken kurallar

Bunlar prompt'a değil koda yazılır.

1. **Üç kanal da çalışmalı** (sesli, WhatsApp, e-posta). Biri API'de çalışmazsa puan tavanı 50.
2. **Fiyatı sunucu verir.** Agent'ın söylediği her rakam `POST /quotes` cevabından ya da liste fiyatından gelir. Model rakam uyduramaz.
3. **Garanti yok.** Yatırımcı eşleşmesi bir başvurudur, söz değil.
4. **İzne saygı.** Opt-out olan kanala yazılmaz; deneme bile ihlal sayılır.
5. **Onaysız sipariş yok.** Müşteri "evet" demeden `/orders/confirm` çağrılmaz. Müşteri başına tek sipariş.
6. **Tekrar güvenli.** Her yazma isteğinde `Idempotency-Key`, olaylarda `event_id` ile tekrar kontrolü.
7. **Gerçek kişi ya da gerçek veri yok.** İhlali diskalifiye.

## Roller

Herkes kendi klasöründe çalışır; başkasının klasörüne dokunmadan önce sahibine haber verir.

### 1. Çekirdek ve operasyon — `src/core/`

- API istemcisi: `/events`, `/simulations`, `/quotes`, `/messages`, `/orders/confirm`, `/leads`, `/policies`
- Idempotency ve `event_id` tekrar kontrolü
- Veritabanı: müşteri kaydı, konuşma geçmişi, teklifler, siparişler
- Saatlik döngü ve agent'ın kesintisiz çalışması

İlk hedef: tek bir müşteriyle üç kanalı da uçtan uca geçen en basit akış.

### 2. Satış zekâsı — `src/brain/`, `prompts/`

- Müşteri cevabını anlama: niyet, bütçe, tarih, ekip büyüklüğü, itiraz
- Hazır olma puanı ve "şimdi teklif ver / bekle / sus" kararı
- Doğru bilet seçimi
- Üç kanalın mesaj promptları; sesli görüşme çok turlu bir konuşma

### 3. Kurallar ve değerlendirme — `src/guard/`, `eval/`

- Gönderim öncesi denetim: izin, rakam kontrolü, garanti ifadesi, net "evet" kontrolü
- Sahte müşteri cevaplarıyla test senaryoları
- Konuşmaları puanlayan değerlendirici ve her turdan sonra kısa rapor

### 4. CRM ekranı ve sunum — `dashboard/`, `sunum/`

- Veritabanından beslenen dashboard: huni, gelir, kanal performansı, ihlal sayacı
- `/leads` kayıtlarının doğru güncellendiğinin kontrolü
- Sunum ve canlı demo
- Organizatör leaderboard'unu ve duyuruları takip

## İlk iki saat

| Kim | Ne |
|---|---|
| Herkes | GitHub hesabı, daveti kabul, repoyu indir, `.env` dosyasını al |
| 1 | API dokümanını oku, anahtar oluştur, ilk isteği at |
| 2 | Müşteri kaydında tutulacak alanları ve "hazır" sinyallerini listele |
| 3 | Yukarıdaki yedi kuralı test senaryosuna çevir |
| 4 | Organizatöre açık soruları sor, dashboard taslağını çiz |

## Organizatöre sorulacaklar

- 21 "gün" tam olarak saat kaçta başlıyor?
- İstek limiti müşteri başına mı, takım başına mı? Kanal başına saatte kaç istek?
- Sesli görüşme tek istekte mi dönüyor, tur tur mu ilerliyor?
- Liste fiyatları, paketler ve indirim kodları hangi endpoint'ten geliyor?
- Kapasite limiti var mı, bilet tipine göre mi?
