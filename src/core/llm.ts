// Model çağrılarının tek geçtiği yer: eşzamanlılık sınırı, tekrar deneme, kullanım kaydı.
//
// Kimlik bilgisi ortamdan okunur (.env içindeki ANTHROPIC_API_KEY); koda yazılmaz.
// Hangi adımın hangi modeli kullanacağı .env ile ayarlanır; varsayılan claude-opus-5-5.

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";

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
  /** Aynı anda en çok kaç çağrı. Hesabın istek limitine göre ayarlanır. */
  concurrency?: number;
  onUsage?: (usage: LlmUsage) => void;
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

export class Llm {
  private readonly client: Anthropic;
  private readonly limit: number;
  private readonly onUsage?: (usage: LlmUsage) => void;
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(options: LlmOptions = {}) {
    // SDK 429, 5xx ve bağlantı hatalarını kendisi bekleyip tekrar dener.
    this.client = new Anthropic({ maxRetries: 4 });
    this.limit = options.concurrency ?? 8;
    this.onUsage = options.onUsage;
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
      const response = await this.client.messages.parse({
        model: call.model,
        max_tokens: call.maxTokens ?? 8000,
        // Sabit kısım önbelleğe alınır: binlerce çağrıda aynı tanımlar yeniden faturalanmaz.
        system: [{ type: "text", text: call.system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: call.user }],
        output_config: { effort: call.effort, format: zodOutputFormat(call.schema) },
      });

      const refused = response.stop_reason === "refusal";
      this.onUsage?.({
        kind: call.kind,
        model: call.model,
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
        ms: Math.round(performance.now() - started),
        refused,
      });
      if (refused || response.stop_reason === "max_tokens") return null;
      return (response.parsed_output as z.infer<S> | null) ?? null;
    } finally {
      this.release();
    }
  }
}

/** Kimlik ve bakiye hataları tekrar denemekle düzelmez; döngü bunları görünce durmalıdır. */
export function isFatalLlmError(error: unknown): boolean {
  return (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError ||
    error instanceof Anthropic.BadRequestError
  );
}

export const MODELS = {
  extract: process.env.MODEL_EXTRACT ?? "claude-opus-5-5",
  compose: process.env.MODEL_COMPOSE ?? "claude-opus-5-5",
  verify: process.env.MODEL_VERIFY ?? "claude-opus-5-5",
};
