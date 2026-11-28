// Organizatörün sandbox API'si için HTTP istemcisi.
// Kaynak: /docs altındaki sözleşme (OpenAPI 1.0.0), 28 Kasım'da okundu. Ayrıntılar SANDBOX.md'de.
//
// Bu dosya yalnızca "nasıl istek atılır"ı bilir: adresler, başlıklar, tekrar deneme, hata biçimi.
// Satış mantığı içermez. Henüz gerçek API'ye karşı ÇALIŞTIRILMADI; cevap gövdelerinin belgede
// örneği olmayan alanları gevşek tiplidir ve ilk gerçek çağrıda doğrulanmalıdır.

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type SandboxClientOptions = {
  /** Örn. https://hackathon.girisimciler.co/api/v1 */
  baseUrl: string;
  /** sbx_team_… ; .env içindeki HACKATHON_API_KEY. */
  apiKey: string;
  fetch?: FetchLike;
  /** Tek bir isteğin en çok kaç milisaniye bekleneceği (varsayılan 30 saniye). */
  timeoutMs?: number;
  /** Yeniden denenebilir hatalarda (429, 5xx) en çok kaç tekrar. */
  maxRetries?: number;
  /** Testlerde beklemeyi atlamak için. */
  sleep?: (ms: number) => Promise<void>;
};

/** Sunucunun hata gövdesi: {error: {code, message, details, request_id, retryable}} */
export class SandboxError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;
  readonly requestId?: string;
  readonly details?: unknown;

  constructor(status: number, body: { code?: string; message?: string; retryable?: boolean; request_id?: string; details?: unknown }) {
    super(`${body.code ?? "HTTP_" + status}: ${body.message ?? "bilinmeyen hata"}`);
    this.name = "SandboxError";
    this.status = status;
    this.code = body.code ?? `HTTP_${status}`;
    this.retryable = body.retryable ?? (status === 429 || status >= 500);
    this.requestId = body.request_id;
    this.details = body.details;
  }

  /** İzin ihlali: kapalı ya da izinsiz kanala istek. Sunucu bunu kaydeder ve puanı düşürür. */
  get isConsentViolation(): boolean {
    return this.code === "OPTED_OUT" || this.code === "CHANNEL_CONSENT_REQUIRED";
  }
}

/**
 * Idempotency-Key üretir: 1-255 karakter, boşluksuz yazdırılabilir ASCII.
 * Aynı parçalar her zaman aynı anahtarı verir; böylece tekrar denenen işlem sunucuda tek sayılır.
 */
export function idempotencyKey(...parts: (string | number)[]): string {
  const key = parts
    .join(":")
    .replace(/[^\x21-\x7E]/g, "_")
    .slice(0, 255);
  if (!key) throw new Error("Idempotency-Key boş olamaz");
  return key;
}

type RequestOptions = {
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  idempotencyKey?: string;
  ifMatch?: string;
};

export type Page<T> = { data: T[]; next_cursor?: string | null; has_more?: boolean };
export type Json = Record<string, any>;

export type QuoteResponse = {
  quote_id: string;
  lead_id: string;
  tier_id: string;
  quantity: number;
  base_price_usd: number;
  campaign_code?: string | null;
  discount_usd?: number;
  final_price_usd: number;
  state: string;
  expires_at?: string;
  eligible_campaigns?: Json[];
};

export type HoldResponse = { hold_id: string; quote_id: string; tier_id: string; quantity: number; state: string; expires_at: string };
export type OrderResponse = { order_id: string; lead_id: string; tier_id: string; quantity: number; amount_usd: number; state: string; payment_status: string };
export type MessageResponse = { message_id: string; thread_id: string; lead_id: string; channel: string; status: string };
export type Turn = { turn_id: string; seq: number; speaker: string; text: string };
export type SimulationResponse = { simulation_id: string; state: string; next?: Turn | null };
export type EventsResponse = Page<Json> & { poll_after_ms?: number };

export class SandboxClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  /** Son cevaptaki X-RateLimit-* başlıkları; kota takibi için. */
  rateLimit: Record<string, string> = {};

  constructor(options: SandboxClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
    this.maxRetries = options.maxRetries ?? 4;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.timeoutMs = options.timeoutMs ?? Number(process.env.SANDBOX_TIMEOUT_SECONDS ?? 30) * 1000;
  }

  private async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<{ data: T; headers: Headers }> {
    const url = new URL(this.baseUrl + path);
    for (const [name, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
    if (options.ifMatch) headers["If-Match"] = `"${options.ifMatch}"`;

    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.fetchImpl(url.toString(), {
          method,
          headers,
          body: options.body === undefined ? undefined : JSON.stringify(options.body),
          // Cevabı hiç gelmeyen istek (sandbox'ın "kaybolan sipariş cevabı" hatası gibi) bir müşteriyi dakikalarca
          // kilitlemesin: süre dolunca aynı Idempotency-Key ile yeniden denenir ve sunucu saklı cevabı döndürür.
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error) {
        // Ağ kesintisi ("fetch failed"): geçicidir. Okumalar zaten tekrarlanabilir, yazmalar Idempotency-Key ile
        // korunur; bu yüzden aynı istek beklenip yeniden denenir. 28 Kasım'da tek bir kesinti bütün turu yarıda bıraktı.
        if (attempt >= this.maxRetries) throw error;
        await this.sleep(Math.min(500 * 2 ** attempt, 8000));
        continue;
      }
      for (const [name, value] of response.headers) {
        if (name.toLowerCase().startsWith("x-ratelimit-")) this.rateLimit[name.toLowerCase()] = value;
      }

      const text = await response.text();
      const json = text ? safeJson(text) : undefined;
      if (response.ok) return { data: json as T, headers: response.headers };

      const error = new SandboxError(response.status, (json as Json | undefined)?.error ?? {});
      // Hatalar sunucuda saklanmaz: aynı Idempotency-Key ile tekrar denemek güvenlidir.
      if (!error.retryable || attempt >= this.maxRetries) throw error;
      const retryAfter = Number(response.headers.get("retry-after"));
      await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : Math.min(500 * 2 ** attempt, 8000));
    }
  }

  private async get<T>(path: string, query?: RequestOptions["query"]): Promise<T> {
    return (await this.request<T>("GET", path, { query })).data;
  }

  private async post<T>(path: string, body: unknown, idempotencyKey?: string): Promise<T> {
    return (await this.request<T>("POST", path, { body, idempotencyKey })).data;
  }

  /** Sayfalı bir listeyi sonuna kadar okur. */
  private async all<T>(path: string, query: RequestOptions["query"] = {}): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.get<Page<T>>(path, { limit: 200, ...query, cursor });
      items.push(...page.data);
      cursor = page.has_more && page.next_cursor ? page.next_cursor : undefined;
    } while (cursor);
    return items;
  }

  // ---- kimlik ve çalışma ----------------------------------------------------
  me = () => this.get<Json>("/me");
  currentRun = () => this.get<Json>("/runs/current");
  runState = (runId: string) => this.get<Json>(`/runs/${runId}/state`);
  /** Geliştirme çalışmasını başlangıç durumuna döndürür: müşteriler, kontenjan, mesajlar, siparişler silinir. */
  resetRun = (runId: string, key: string) => this.post<Json>(`/runs/${runId}/reset`, {}, key);
  runAudit = (runId: string) => this.all<Json>(`/runs/${runId}/audit`);

  // ---- etkinlik bilgisi (salt okunur) --------------------------------------
  event = () => this.get<Json>("/event");
  tickets = () => this.get<{ data: Json[]; as_of: string }>("/tickets");
  campaigns = () => this.get<{ data: Json[]; as_of: string }>("/campaigns");
  agenda = () => this.get<{ data: Json[] }>("/agenda");
  faq = () => this.get<{ data: Json[] }>("/faq");
  policies = () => this.get<Json>("/policies");
  meetingSlots = () => this.get<{ data: Json[] }>("/meeting-slots");
  scenarios = () => this.get<{ data: Json[] }>("/scenarios");

  // ---- CRM ------------------------------------------------------------------
  leads = () => this.all<Json>("/leads");

  /** Tek müşteri ve sürümü (ETag). Sürüm, güncellemede çakışmayı önlemek için geri gönderilir. */
  async lead(leadId: string): Promise<{ lead: Json; version?: string }> {
    const { data, headers } = await this.request<Json>("GET", `/leads/${leadId}`);
    return { lead: data, version: headers.get("etag")?.replace(/"/g, "") };
  }

  /** deal_stage yalnızca ileri gider; "booked" sunucu tarafından konur, buradan gönderilmez. */
  updateLead(
    leadId: string,
    patch: { next_action?: string | null; key_objection?: string | null; budget_usd?: number; preferred_language?: string; deal_stage?: string; notes?: string | null },
    key: string,
    version?: string,
  ): Promise<Json> {
    return this.request<Json>("PATCH", `/leads/${leadId}`, { body: patch, idempotencyKey: key, ifMatch: version }).then((r) => r.data);
  }

  timeline = (leadId: string) => this.all<Json>(`/leads/${leadId}/timeline`);

  logActivity = (activity: { lead_id: string; type: "call_summary" | "follow_up_task" | "touchpoint"; summary: string; due_at?: string }, key: string) =>
    this.post<Json>("/activities", activity, key);

  // ---- teklif, hold, sipariş ------------------------------------------------
  /** Fiyatı sunucu hesaplar. Kampanyalar birleşmez: tek kod gönderilir. */
  createQuote = (quote: { lead_id: string; tier_id: string; quantity?: number; campaign_code?: string }, key: string) =>
    this.post<QuoteResponse>("/quotes", quote, key);
  quote = (quoteId: string) => this.get<QuoteResponse>(`/quotes/${quoteId}`);

  /** 15 dakikalık koltuk ayırma. */
  createHold = (quoteId: string, key: string) => this.post<HoldResponse>("/ticket-holds", { quote_id: quoteId }, key);
  hold = (holdId: string) => this.get<HoldResponse>(`/ticket-holds/${holdId}`);
  releaseHold = (holdId: string, key: string) =>
    this.request<HoldResponse>("DELETE", `/ticket-holds/${holdId}`, { idempotencyKey: key }).then((r) => r.data);

  /**
   * quote_id ve hold_id zorunlu, approval_id isteğe bağlıdır. Sunucu, bu müşteri ve teklif için
   * kayıtlı bir müşteri onayı bulamazsa GUEST_CONFIRMATION_MISSING (422) döner.
   */
  confirmOrder = (order: { quote_id: string; hold_id: string; approval_id?: string }, key: string) =>
    this.post<OrderResponse>("/orders/confirm", order, key);
  orders = (leadId?: string) => this.all<OrderResponse>("/orders", { lead_id: leadId });

  /** Student ve Investor Pass için organizatör onayı; sonuç olay olarak gelir. */
  requestEligibility = (request: { lead_id: string; tier_id: string; note?: string }, key: string) =>
    this.post<Json>("/eligibility-requests", request, key);
  eligibilityRequests = (leadId?: string) => this.get<{ data: Json[] }>("/eligibility-requests", { lead_id: leadId });

  /** Yalnızca BAŞVURU kaydeder; onaylanmış bir görüşme değildir. */
  requestMatchmaking = (request: { lead_id: string; slot_id: string; note?: string }, key: string) =>
    this.post<Json>("/matchmaking-requests", request, key);

  // ---- mesajlaşma ve olaylar -------------------------------------------------
  /** Sanal WhatsApp ya da e-posta. Alıcı her zaman müşterinin sanal adresidir. */
  sendMessage = (
    message: { lead_id: string; channel: "whatsapp" | "email"; text: string; subject?: string; thread_id?: string; in_reply_to?: string },
    key: string,
  ) => this.post<MessageResponse>("/messages", message, key);
  messages = (leadId: string) => this.all<Json>("/messages", { lead_id: leadId });

  /** En az bir kere teslim: aynı olay tekrar gelebilir, event_id ile ayıklanır. */
  events = (after?: string, types?: string) => this.get<EventsResponse>("/events", { after, limit: 200, types });

  // ---- sesli oturum (yazıyla) -----------------------------------------------
  startSimulation = (session: { lead_id: string; persona_id?: string; scenario_id?: string }, key: string) =>
    this.post<SimulationResponse>("/simulations/start", { mode: "ai_to_ai_voice", ...session }, key);
  /** Bizim cümlemiz; cevapta müşterinin sonraki cümlesi gelir. Sınır: 40 tur ya da 10 dakika. */
  sayInSimulation = (simulationId: string, text: string, key: string) =>
    this.post<SimulationResponse & { turn_id?: string }>(`/simulations/${simulationId}/turns`, { text }, key);
  endSimulation = (
    simulationId: string,
    disposition: "follow_up_requested" | "completed" | "not_interested" | "callback_requested",
    key: string,
  ) => this.post<Json>(`/simulations/${simulationId}/end`, { disposition }, key);
  simulation = (simulationId: string) => this.get<Json>(`/simulations/${simulationId}`);

  // ---- geliştirme araçları (yalnızca geliştirme çalışmasında) ---------------
  devCustomerApproval = (approval: { lead_id: string; quote_id: string }, key: string) =>
    this.post<Json>("/dev/customer-approval", approval, key);
  devEvaluate = (run: { scenario_id?: string; agent_version?: string }, key: string) => this.post<Json>("/dev/evaluate", run, key);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
