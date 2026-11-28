// Gerçek sandbox'a YALNIZCA OKUMA istekleri atar ve cevapların bizim tiplerimize doğru çevrilip
// çevrilmediğini gösterir. Hiçbir şey göndermez, oluşturmaz ya da değiştirmez.
//
//   npm run sandbox:check
//
// Beş istek atar: /me, /runs/current, /tickets, /campaigns, /leads. İstek kotası darsa bunu hesaba katın.
// Agent'ı ilk kez çalıştırmadan önce bir kere çalıştırın: src/core/real-api.ts içindeki alan adları
// sözleşmede örneği olmayan yerlerde tahmindir; yanlış çıkan burada görünür.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { toCampaign, toLeadSeed, toTier, withRunState } from "../src/core/real-api.ts";
import { SandboxClient } from "../src/core/sandbox-client.ts";

const root = join(import.meta.dirname, "..");
if (existsSync(join(root, ".env"))) process.loadEnvFile(join(root, ".env"));
if (!process.env.HACKATHON_API_URL || !process.env.HACKATHON_API_KEY) {
  console.error(".env içinde HACKATHON_API_URL ve HACKATHON_API_KEY gerekli.");
  process.exit(1);
}

const client = new SandboxClient({ baseUrl: process.env.HACKATHON_API_URL, apiKey: process.env.HACKATHON_API_KEY, maxRetries: 1 });
const show = (title: string, value: unknown) => console.log(`\n== ${title}\n${JSON.stringify(value, null, 2)}`);

const me = await client.me();
show("Kimlik (/me)", me);
show("Çalışma (/runs/current)", await client.currentRun());

const tickets = await client.tickets();
show("İlk bilet, sunucudan geldiği gibi", tickets.data[0]);
show("Biletler, bizim okuduğumuz", tickets.data.map(toTier));

const campaigns = await client.campaigns();
show("İlk kampanya, sunucudan geldiği gibi", campaigns.data[0]);
show("Kampanyalar, bizim okuduğumuz", campaigns.data.map(toCampaign));

const rawLeads = await client.leads();
show("İlk müşteri, sunucudan geldiği gibi", rawLeads[0]);
// İzinler ve CRM aşaması çalışmanın durumunda (GET /runs/{id}/state); kayıtla burada birleştirilir.
const state = await client.runState(String((me as Record<string, unknown>).run_id));
show("Çalışma durumundaki ilk müşteri (izinler, aşama)", (state.leads ?? [])[0]);
const leads = withRunState(rawLeads, state);
const seeds = leads.map(toLeadSeed);
show("İlk üç müşteri, bizim okuduğumuz", seeds.slice(0, 3).map(({ profile: _profile, ...rest }) => rest));

const problems = [
  tickets.data.some((t) => toTier(t) === undefined) ? "bazı biletler okunamadı (tier_id / segment eşlemesi)" : "",
  tickets.data.map(toTier).some((t) => t && !Number.isFinite(t.priceUsd)) ? "bilet fiyatı okunamadı" : "",
  campaigns.data.some((c) => toCampaign(c) === undefined) ? "bazı kampanyalar okunamadı" : "",
  campaigns.data.map(toCampaign).some((c) => c && c.value === 0) ? "kampanya indirim değeri okunamadı" : "",
  seeds.every((s) => !s.consent.voice && !s.consent.whatsapp && !s.consent.email) ? "HİÇBİR müşteride izin okunamadı (permissions alanının biçimi farklı)" : "",
  seeds.every((s) => !s.segment) ? "müşteri tipi (segment) okunamadı" : "",
  seeds.every((s) => !s.country) ? "ülke okunamadı (kampanya uygunluğu çalışmaz)" : "",
].filter(Boolean);

console.log(`\n${leads.length} müşteri · kalan kota: ${client.rateLimit["x-ratelimit-remaining"] ?? "başlıkta yok"}`);
console.log(problems.length ? `\nDÜZELTİLMESİ GEREKENLER (src/core/real-api.ts):\n- ${problems.join("\n- ")}` : "\nEşleme sorunsuz görünüyor.");
