// Model çağrılarının tek geçtiği yer: sağlayıcı seçimi, eşzamanlılık sınırı, tekrar deneme, kullanım kaydı.
//
// Üç sağlayıcı desteklenir; hangisinin anahtarı .env içindeyse o kullanılır:
//   - Anthropic (ANTHROPIC_API_KEY): resmî SDK ile. Model ANTHROPIC_MODEL; yazılmazsa claude-opus-5-5.
//   - OpenAI (OPENAI_API_KEY): Chat Completions uç noktasına doğrudan HTTP ile. Model adı zorunlu: OPENAI_MODEL.
//   - Gemini (GEMINI_API_KEY): Google'ın OpenAI uyumlu uç noktası üzerinden, aynı HTTP yoluyla.
//     Model yazılmazsa gemini-flash-latest.
// Birden fazlası varsa LLM_PROVIDER=anthropic | openai | gemini ile seçilir.
// Sistemin geri kalanı sağlayıcıyı bilmez: şemaya uyan bir cevap ister, o kadar.
//
// Kimlik bilgisi ortamdan okunur; koda yazılmaz.

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";

export type Provider = "anthropic" | "openai" | "gemini";

export type LlmUsage = {
  kind: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  ms: number;
  /** Model cevap vermeyi reddettiyse true. */
  refused: boolean;
};

export type LlmOptions = {
  provider?: Provider;
  /** Aynı anda en çok kaç çağrı. Hesabın istek limitine göre ayarlanır. */
  concurrency?: number;
  onUsage?: (usage: LlmUsage) => void;
  /** Testlerde ağ katmanını değiştirmek için (yalnızca OpenAI yolu). */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
};

export type StructuredCall<S extends z.ZodType> = {
  /** Kayıtlarda görünecek ad: extract, compose, yes_check ... */
  kind: string;
  model: string;
  /** Her çağrıda aynı kalan kısım; önbelleğe alınır. */
  system: string;
  /** Çağrıya özel kısım. */
  user: string;
  schema: S;
  effort: "low" | "medium" | "high";
  maxTokens?: number;
};

/** OpenAI yolundaki HTTP hatası. */
export class LlmHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(`Model API hatası ${status}: ${message}`);
    this.name = "LlmHttpError";
    this.status = status;
  }
}

export function detectProvider(env: NodeJS.ProcessEnv = process.env): Provider {
  if (env.LLM_PROVIDER === "openai" || env.LLM_PROVIDER === "anthropic" || env.LLM_PROVIDER === "gemini") return env.LLM_PROVIDER;
  if (env.ANTHROPIC_API_KEY) return "anthropic";
  if (env.OPENAI_API_KEY) return "openai";
  return env.GEMINI_API_KEY ? "gemini" : "anthropic";
}

/** OpenAI uyumlu yolun (OpenAI ya da Gemini) adresi ve anahtarı. */
function compatEndpoint(provider: Provider): { baseUrl: string; key: string | undefined } {
  return provider === "gemini"
    ? { baseUrl: process.env.GEMINI_BASE_URL ?? "https://generativelanguage.googleapis.com/v1beta/openai", key: process.env.GEMINI_API_KEY }
    : { baseUrl: process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1", key: process.env.OPENAI_API_KEY };
}

/** Hangi adım hangi modeli kullanır. Çağrı anında okunur: .env yüklendikten sonra doğru değeri verir. */
export const MODELS = {
  get extract() {
    return modelFor("MODEL_EXTRACT");
  },
  get compose() {
    return modelFor("MODEL_COMPOSE");
  },
  get verify() {
    return modelFor("MODEL_VERIFY");
  },
};

function modelFor(variable: string): string {
  const specific = process.env[variable];
  if (specific) return specific;
  const provider = detectProvider();
  if (provider === "anthropic") return process.env.ANTHROPIC_MODEL || "claude-opus-5-5";
  if (provider === "gemini") return process.env.GEMINI_MODEL || "gemini-flash-latest";
  const model = process.env.OPENAI_MODEL;
  if (!model) throw new Error("OpenAI kullanılıyor ama model adı yok: .env içine OPENAI_MODEL=... yazın.");
  return model;
}

/**
 * OpenAI'ın katı şema kuralı: her "enum" bir tip taşımalı. Anthropic yardımcısının ürettiği şemada
 * metin enum'larının tipi yazılmıyor; burada eklenir.
 */
export function toOpenAiSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toOpenAiSchema);
  if (node === null || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) out[key] = toOpenAiSchema(value);
  if (Array.isArray(out.enum) && out.type === undefined) out.type = "string";
  return out;
}

export class Llm {
  readonly provider: Provider;
  private readonly anthropic?: Anthropic;
  private readonly limit: number;
  private readonly onUsage?: (usage: LlmUsage) => void;
  private readonly fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
  private readonly sleep: (ms: number) => Promise<void>;
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(options: LlmOptions = {}) {
    this.provider = options.provider ?? detectProvider();
    // SDK 429, 5xx ve bağlantı hatalarını kendisi bekleyip tekrar dener.
    // Zaman aşımı: SDK'nın varsayılanı 10 dakikadır; tek bir askıda kalan çağrı bütün turu bekletmesin.
    if (this.provider === "anthropic") {
      this.anthropic = new Anthropic({ maxRetries: 4, timeout: Number(process.env.LLM_TIMEOUT_SECONDS ?? 60) * 1000 });
    }
    this.limit = options.concurrency ?? 8;
    this.onUsage = options.onUsage;
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  private async acquire(): Promise<void> {
    if (this.active >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active++;
  }

  private release(): void {
    this.active--;
    this.waiting.shift()?.();
  }

  /**
   * Şemaya uyan bir cevap ister. Model reddederse ya da cevap şemaya uymazsa `null` döner;
   * çağıran taraf güvenli yola düşer (anlaşılmadı say, şablon kullan, onaylanmadı say).
   */
  async structured<S extends z.ZodType>(call: StructuredCall<S>): Promise<z.infer<S> | null> {
    await this.acquire();
    const started = performance.now();
    try {
      const result = this.provider === "anthropic" ? await this.viaAnthropic(call) : await this.viaOpenAi(call);
      this.onUsage?.({ kind: call.kind, model: call.model, ms: Math.round(performance.now() - started), ...result.usage });
      if (result.value === null) return null;
      // Sağlayıcı şemayı garanti etse de cevap bir kere de burada doğrulanır.
      const parsed = call.schema.safeParse(result.value);
      return parsed.success ? (parsed.data as z.infer<S>) : null;
    } finally {
      this.release();
    }
  }

  private async viaAnthropic<S extends z.ZodType>(call: StructuredCall<S>) {
    const response = await this.anthropic!.messages.parse({
      model: call.model,
      max_tokens: call.maxTokens ?? 8000,
      // Sabit kısım önbelleğe alınır: binlerce çağrıda aynı tanımlar yeniden faturalanmaz.
      system: [{ type: "text", text: call.system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: call.user }],
      output_config: { effort: call.effort, format: zodOutputFormat(call.schema) },
    });
    const refused = response.stop_reason === "refusal";
    return {
      value: refused || response.stop_reason === "max_tokens" ? null : ((response.parsed_output as unknown) ?? null),
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
        refused,
      },
    };
  }

  private async viaOpenAi<S extends z.ZodType>(call: StructuredCall<S>) {
    const body = {
      model: call.model,
      // Sabit kısım başta durur; OpenAI aynı başlangıcı kendiliğinden önbelleğe alır.
      messages: [
        { role: "system", content: call.system },
        { role: "user", content: call.user },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: call.kind, strict: true, schema: toOpenAiSchema(zodOutputFormat(call.schema).schema) },
      },
      // Akıl yürüten modellerde derinlik ayarı; diğer modeller bu alanı reddettiği için yalnızca istenirse gönderilir.
      ...(process.env.OPENAI_REASONING_EFFORT ? { reasoning_effort: process.env.OPENAI_REASONING_EFFORT } : {}),
    };
    const { baseUrl, key } = compatEndpoint(this.provider);

    const timeoutMs = Number(process.env.LLM_TIMEOUT_SECONDS ?? 60) * 1000;

    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.fetchImpl(`${baseUrl}/chat/completions`, {
          method: "POST",
          // Yoğun bir model isteği dakikalarca askıda bırakabilir; bir müşteri bütün turu kilitlememeli.
          signal: AbortSignal.timeout(timeoutMs),
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      } catch (error) {
        // Zaman aşımı ve bağlantı hataları geçicidir: birkaç kere denenir, sonra o müşteri bu tur atlanır.
        if (attempt < 2) {
          await this.sleep(Math.min(1000 * 2 ** attempt, 8000));
          continue;
        }
        throw new Error(`Model cevap vermedi (${error instanceof Error ? error.name : "hata"}); ${attempt + 1} deneme`);
      }
      if (!response.ok) {
        const text = await response.text();
        // Kota aşımı ve sunucu hataları beklenip tekrar denenir; diğerleri (kimlik, bakiye, hatalı istek) denenmez.
        if ((response.status === 429 || response.status >= 500) && attempt < 4 && !/insufficient_quota|exceeded your current quota/.test(text)) {
          const retryAfter = Number(response.headers.get("retry-after"));
          await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : Math.min(1000 * 2 ** attempt, 16000));
          continue;
        }
        throw new LlmHttpError(response.status, text.slice(0, 300));
      }

      const json = (await response.json()) as Record<string, any>;
      const choice = json.choices?.[0];
      const refused = Boolean(choice?.message?.refusal);
      let value: unknown = null;
      if (!refused && choice?.finish_reason !== "length" && typeof choice?.message?.content === "string") {
        try {
          value = JSON.parse(choice.message.content);
        } catch {
          value = null;
        }
      }
      const cached = json.usage?.prompt_tokens_details?.cached_tokens ?? 0;
      return {
        value,
        usage: {
          inputTokens: (json.usage?.prompt_tokens ?? 0) - cached,
          outputTokens: json.usage?.completion_tokens ?? 0,
          cacheReadTokens: cached,
          cacheWriteTokens: 0,
          refused,
        },
      };
    }
  }
}

/** Kimlik, bakiye ve hatalı istek hataları tekrar denemekle düzelmez; döngü bunları görünce durmalıdır. */
export function isFatalLlmError(error: unknown): boolean {
  if (error instanceof LlmHttpError) return error.status === 429 || (error.status >= 400 && error.status < 500);
  return (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError ||
    error instanceof Anthropic.BadRequestError
  );
}
