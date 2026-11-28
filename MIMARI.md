# Mimari taslağı

Durum: **taslak.** API dokümanı henüz elimizde değil; endpoint ayrıntıları gelince `src/core/api` ve bu dosya güncellenecek. Geri kalan tasarım API'nin ayrıntısından bağımsız kurulacak şekilde yazıldı.

## Tek cümleyle

Model konuşur ve yorumlar; kod hatırlar, karar verir ve kuralları uygular.

## Akış

Her olay (müşteri cevabı, yeni gün) şu hattan geçer:

```mermaid
flowchart TD
    A[Olayları al<br/>/events, event_id tekrar kontrolü] --> B[Anla<br/>model: niyet ve bilgiler]
    B --> C[Karar ver<br/>kod: bekle, sor, teklif, kapat]
    C --> D[Yaz<br/>model: kanala göre mesaj]
    D --> E[Denetle<br/>kod: izin, rakam, onay]
    E --> F[Gönder ve CRM'e yaz<br/>tekrar güvenli kuyruk]
    C <--> DB[(Veritabanı)]
    DB --> G[Değerlendirici<br/>model: konuşma puanı]
    G --> H[Dashboard]
```

## Dikkat edilecek dokuz şey

### 1. API tek bir dosyanın arkasında durur

Organizatör API'sini yalnızca `src/core/api` bilir. Sistemin geri kalanı bizim kendi tiplerimizle konuşur. API hakkındaki bir varsayım yanlış çıkarsa tek dosya değişir.

### 2. Veritabanı tek doğruluk kaynağıdır

Agent hiçbir şeyi hafızasında tutmaz; her adımda kaydı veritabanından okur, sonucu oraya yazar. Böylece agent'ı istediğimiz an durdurup yeniden başlatabiliriz. Saat başı iyileştirme yayınlayacağımız için bu şart.

### 3. Her yazma işlemi önce kuyruğa girer

Gönderilecek her mesaj, teklif ve sipariş önce `actions` tablosuna sabit bir anahtarla yazılır, sonra gönderilir. Anahtar içerikten türetilir (`müşteri : gün : kanal : işlem türü`) ve `Idempotency-Key` olarak kullanılır. Agent çökerse ya da istek zaman aşımına uğrarsa aynı anahtarla tekrar denenir; müşteriye çift mesaj ya da çift sipariş gitmez.

### 4. Dışarı çıkan her şey tek kapıdan geçer

Mesaj gönderen tek bir fonksiyon, sipariş onaylayan tek bir fonksiyon vardır. Kurallar orada uygulanır:

| Kural | Kontrol |
|---|---|
| İzne saygı | Kanalın izni kapalıysa istek hiç atılmaz |
| Fiyat sunucudan | Metindeki her rakam o müşterinin teklifinde ya da liste fiyatında bulunmalı |
| Garanti yok | Yatırımcı eşleşmesi için söz veren ifadeler reddedilir |
| Onaysız sipariş yok | Sipariş için üç kanıt gerekir: geçerli teklif, müşterinin net "evet" mesajı, daha önce sipariş olmaması |

Denetimden geçemeyen mesaj gönderilmez ve günlüğe nedeniyle yazılır.

### 5. Kararı kod verir, cümleyi model yazar

Model "bugün ne yapalım" sorusuna cevap vermez. Karar, kayıttaki aşamaya ve hazır olma puanına bakan düz kurallardır. Model iki yerde çalışır: müşterinin cevabını yapılandırılmış veriye çevirirken ve verilen kararı doğal bir mesaja dökerken. Böylece "sürekli satmaya çalışma" hatası yapısal olarak engellenir ve her kararın nedeni açıklanabilir.

Kuralların tamamı kodda değil, [policy/rules.yaml](policy/rules.yaml) dosyasında durur. Ayrıntısı aşağıda, "Kapsama" bölümünde.

Müşteri aşamaları:

```
yeni → görüşüldü → ihtiyaç anlaşıldı → teklif verildi → sözlü evet → sipariş
                                                      ↘ kaybedildi
her aşamadan → kanal kapalı (kanal bazında)
```

### 6. Sesli görüşme ayrı bir alt döngüdür

Mesaj kanallarında tek metin üretilir. Görüşmede agent tur tur konuşur; her turda aynı "anla → karar ver → yaz → denetle" hattı çalışır ve görüşmenin ne zaman biteceğine kod karar verir. Görüşme sonunda öğrenilenler kayda işlenir.

### 7. Saat bütçesi

Bir saat bir gündür ve 1000 müşteri vardır. Tur, saat dolmadan bitmelidir:

- Model çağrıları paralel ama sınırlı sayıda çalışır; limit hatasında bekleyip tekrar dener.
- Müşteriler önceliğe göre işlenir: cevap vermiş ve sıcak olanlar önce. Süre yetmezse en düşük değerli müşteriler atlanır.
- Sık ve basit iş (cevabı sınıflandırma) hızlı ve ucuz modele, görüşme ve teklif mesajı güçlü modele gider.

### 8. Her karar nedeniyle kaydedilir

`decisions` tablosu her müşteri için her gün neye karar verildiğini ve nedenini tutar. Değerlendirici, dashboard ve jüri sunumu aynı kayıttan beslenir. Hangi prompt sürümünün hangi mesajı ürettiği de yazılır; böylece bir değişikliğin işe yarayıp yaramadığını ölçebiliriz.

### 9. Gerçek API'ye dokunmadan test

Sahte müşteri cevapları üreten yerel bir taklit API ve "gönderme, sadece göster" modu olur. Saatlik istek hakkını deneme için harcamayız.

## Kapsama: bütün durumlar nasıl karşılanıyor

Senaryoları tek tek saymak hiçbir zaman tamamlanmaz. Bunun yerine kapsama yapıyla sağlanır.

### Mesaj tek bir etikete değil, bağımsız boyutlara ayrılır

Tek bir "niyet" alanı yetmez, çünkü müşteri aynı mesajda birden fazla şey söyler ("alıyorum ama bir daha aramayın"). `extract` her mesaj için sekiz ayrı soruyu cevaplar:

| Boyut | Soru | Değerler |
|---|---|---|
| `quality` | Mesaj anlaşılıyor mu? | clear, ambiguous, garbled, empty, auto_reply, off_topic |
| `purchase` | Satın almaya ne kadar yakın? | explicit_yes, conditional_yes, leaning_yes, no_signal, leaning_no, explicit_no |
| `refers_to_quote` | "Evet" neye evet? | this_quote, unclear, not_about_purchase |
| `condition` | Evet neye bağlı? | no_condition, price, approval, dates, team_size, travel, needs_info, other |
| `contact` | İletişim hakkında ne istiyor? | no_request, later, switch_channel, slow_down, stop_channel, stop_all |
| `request` | Bizden şu an ne istiyor? | no_request, question, price, change, callback, other |
| `tone` | Ruh hali | positive, neutral, irritated |
| `language` | Hangi dilde yazıyor? | tr, en, mixed |

Her boyut kapalı bir listedir ve her listede "belli değil" anlamına gelen bir değer vardır. Yazım hatalı, yarım ya da hiç görülmemiş bir mesaj da bu değerlerden birine düşmek zorundadır.

`refers_to_quote` ayrı bir boyuttur çünkü "tamam" kelimesinin anlamı bizim son sorumuza bağlıdır: "Yarın arayayım mı?" sorusuna verilen "tamam" satın alma onayı değildir. Bu yüzden `extract` müşterinin mesajını tek başına değil, bizim son mesajımız ve geçerli teklifle birlikte okur.

### Karar tablosu veridir ve eksiksizdir

[policy/rules.yaml](policy/rules.yaml) sıralı bir kural listesidir; koşulları tutan ilk kural uygulanır. Katmanlar öncelik sırasındadır:

| Katman | Konu | Örnek |
|---|---|---|
| 0 | Temizlik | Boş mesaj, otomatik cevap |
| 1 | İzin | "Yazmayın", "aramayın", "başka kanaldan" |
| 2 | Taahhüt | Evetin her türü, hayır, hayıra yakın |
| 3 | Açık istek | "Sonra yazın", fiyat sorusu, değişiklik |
| 4 | Anlaşılmayan mesaj | Bir kere netleştir, döngüye girme |
| 5 | Satış ilerlemesi | İlk temas, keşif, teklif, takip, son çağrı |
| 9 | Varsayılan | Bekle ve incelemeye işaretle |

İzin katmanındaki bazı kurallar yalnızca kaydı günceller ve aramaya devam eder; iki şey birden söyleyen müşteri böyle işlenir.

Son kural her şeyi yakalar: tabloda karşılığı olmayan durumda agent bekler ve durumu işaretler. Bilinmeyen durumda satışa zorlamak mümkün değildir.

### Kapsama ölçülür, varsayılmaz

- **Yapı kontrolü:** Motor açılışta her kuralın geçerli boyut ve değer kullandığını, her aksiyonun tanımlı olduğunu doğrular.
- **Boşluk ölçümü:** Boyutların rastgele 200.000 birleşimi tablodan geçirildi. İlk sürümde %7,9'u varsayılana düşüyordu; eksik kurallar eklendikten sonra %0,03.
- **Canlı izleme:** Varsayılan kurala ve `ambiguous` değerine düşen gerçek mesajlar her tur sayılır ve okunur. Tablo bu kayıtlardan büyür.

Bu ölçüm tablonun her duruma **bir** cevap verdiğini gösterir, verdiği cevabın **doğru** olduğunu göstermez. Doğruluk test setiyle ve değerlendiriciyle ölçülür.

### Sınırlar kuralların üstündedir

Hangi kural çalışırsa çalışsın motor şunları aşmaz: müşteri başına günde bir mesaj, en çok iki teklif, teklif başına bir onay sorusu, üç cevapsız temastan sonra ara, kapalı kanala gönderim yok, müşterinin istediği tarihten önce yazmak yok.

### Verimlilik

- **Mesaj başına tek anlama çağrısı.** Sekiz boyut tek istekte dolar.
- **İkinci kontrol yalnızca pahalı kararda.** Net evet ve sipariş onayı öncesinde dar bir doğrulama çağrısı çalışır; başka hiçbir yerde çalışmaz.
- **Olay yoksa model yok.** Müşteri yazmadıysa ve karar "bekle" ise hiç çağrı yapılmaz. 1000 müşterinin çoğu çoğu gün bu durumdadır.
- **Yazma yalnızca mesajı olan aksiyonda.** 15 aksiyonun dördü mesaj üretmez.
- **Ortak başlangıç önbelleğe alınır.** Katalog, kurallar ve şema her çağrıda aynıdır.

## Modüller ve sahipleri

| Klasör | Sahip | İçerik |
|---|---|---|
| `src/types.ts` | Ortak | Aşağıdaki sözleşmeler; değişiklik herkese haber verilerek yapılır |
| `src/core/` | 1 | `api`, `db`, `actions` (kuyruk), `llm` (model sarmalayıcı), `loop` |
| `src/brain/` | 2 | `extract` (anla), `score` (hazır olma), `policy` (karar), `ticket` (bilet seçimi), `compose` (yaz), `call` (görüşme) |
| `policy/rules.yaml` | 2 | Karar tablosu; değişiklik 3 ile birlikte gözden geçirilir |
| `prompts/` | 2 | Kanal promptları, sürüm numaralı |
| `src/guard/` | 3 | `consent`, `numbers`, `claims`, `order` |
| `eval/` | 3 | Taklit API, test senaryoları, değerlendirici |
| `dashboard/` | 4 | Veritabanını yalnızca okur |

## Modüller arası sözleşme

Dört kişinin paralel çalışabilmesi için önce bunlarda anlaşmak gerekiyor. Alan adları taslaktır.

```ts
// Müşteri kaydı: veritabanındaki satır
type Lead = {
  id: string;
  region: "US" | "EU_UK" | "OTHER";
  stage: "new" | "contacted" | "discovered" | "quoted" | "verbal_yes" | "ordered" | "lost";
  facts: {                    // extract doldurur
    budget?: string;
    availableDays?: number;
    teamSize?: number;
    wantsBooth?: boolean;
    objections: string[];
  };
  readiness: number;          // 0-100, score hesaplar
  consent: { voice: boolean; whatsapp: boolean; email: boolean };
  offersMade: number;
  activeQuoteId?: string;
  orderId?: string;
};

// brain/extract çıktısı — değer listeleri policy/rules.yaml'daki "dimensions" ile aynıdır
type Understanding = {
  quality: "clear" | "ambiguous" | "garbled" | "empty" | "auto_reply" | "off_topic";
  purchase: "explicit_yes" | "conditional_yes" | "leaning_yes" | "no_signal" | "leaning_no" | "explicit_no";
  refersToQuote: "this_quote" | "unclear" | "not_about_purchase";
  condition: "no_condition" | "price" | "approval" | "dates" | "team_size" | "travel" | "needs_info" | "other";
  contact: "no_request" | "later" | "switch_channel" | "slow_down" | "stop_channel" | "stop_all";
  contactWhenDays?: number;   // "iki hafta sonra" → 14
  request: "no_request" | "question" | "price" | "change" | "callback" | "other";
  tone: "positive" | "neutral" | "irritated";
  language: "tr" | "en" | "mixed";
  facts: Partial<Lead["facts"]>;
  evidence: { purchase?: string; contact?: string };  // mesajdan birebir alıntı; kod doğrular
};

// brain/policy çıktısı
type Decision = {
  ruleId: string;             // rules.yaml'daki kural, ör. "R203"
  action: string;             // rules.yaml'daki "actions" listesinden
  effects: Record<string, unknown>;  // kayıtta yapılacak güncellemeler
  channel?: "voice" | "whatsapp" | "email";
  ticketType?: string;
  reason: string;             // decisions tablosuna yazılır
};

// brain/compose çıktısı, guard girdisi
type Draft = { leadId: string; channel: Decision["channel"]; text: string; promptVersion: string };

// guard çıktısı
type GuardResult = { ok: true } | { ok: false; rule: string; detail: string };
```

## Veritabanı tabloları

| Tablo | Ne tutar |
|---|---|
| `leads` | Müşteri kaydı |
| `events` | Gelen olaylar, `event_id` ile tekil |
| `messages` | Üç kanaldaki bütün konuşma, iki yönlü |
| `quotes` | Sunucudan gelen teklifler |
| `orders` | Onaylanan siparişler ve dayandığı kanıt |
| `actions` | Gönderim kuyruğu ve idempotency anahtarları |
| `decisions` | Günlük kararlar ve nedenleri |
| `evals` | Değerlendirici puanları |

## Yapım sırası

1. **İskelet:** `api`, `db`, `actions` ve tek bir müşteriyle üç kanalı geçen en basit akış. Üç kanal çalışmadan başka hiçbir şeye geçilmez.
2. **Kurallar:** `guard` dört kontrolüyle devreye girer.
3. **Zekâ:** `extract`, `score`, `policy` basit sürümleriyle bağlanır.
4. **Ölçek:** 1000 müşteri, paralel çalışma, saat bütçesi.
5. **Öğrenme:** Değerlendirici ve dashboard; saat saat ayar.

## API dokümanı gelince netleşecekler

- `/events` çekilerek mi okunuyor, yoksa bize mi gönderiliyor?
- `/simulations` görüşmesi tek istekte mi dönüyor, tur tur mu ilerliyor?
- İzin durumu `/policies` üzerinden mi, müşteri kaydından mı okunuyor?
- İstek limiti ve gün sayacı nasıl işliyor?
