// Model katmanının OpenAI yolu, sahte bir ağ katmanıyla sınanır: hiçbir gerçek istek atılmaz.
// Gerçek modelin kalitesi burada ölçülmez; onun için: npm run eval:extract

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { UnderstandingSchema, YesCheckSchema } from "../brain/schema.ts";
import { detectProvider, isFatalLlmError, Llm, type LlmUsage, MODELS, toOpenAiSchema } from "./llm.ts";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";

const saved = { ...process.env };
beforeEach(() => {
  for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "LLM_PROVIDER", "MODEL_EXTRACT", "MODEL_COMPOSE", "MODEL_VERIFY", "OPENAI_REASONING_EFFORT"]) delete process.env[name];
  process.env.OPENAI_API_KEY = "sk-test";
  process.env.OPENAI_MODEL = "test-model";
});
afterEach(() => {
  process.env = { ...saved };
});

type Reply = { status?: number; body: unknown; headers?: Record<string, string> };

function setup(replies: Reply[]) {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  const usage: LlmUsage[] = [];
  const waits: number[] = [];
  const llm = new Llm({
    onUsage: (u) => usage.push(u),
    sleep: async (ms) => void waits.push(ms),
    fetch: async (url, init) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
      const reply = replies.shift()!;
      return new Response(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body), { status: reply.status ?? 200, headers: reply.headers });
    },
  });
  return { llm, calls, usage, waits };
}

const answer = (content: unknown, extra: Record<string, unknown> = {}) => ({
  body: {
    choices: [{ finish_reason: "stop", message: { content: typeof content === "string" ? content : JSON.stringify(content), refusal: null }, ...extra }],
    usage: { prompt_tokens: 1200, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 1000 } },
  },
});
const ask = (llm: Llm) => llm.structured({ kind: "yes_check", model: MODELS.verify, system: "S", user: "U", schema: YesCheckSchema, effort: "low" });

describe("sağlayıcı seçimi", () => {
  test("yalnızca OpenAI anahtarı varsa OpenAI; ikisi de varsa Anthropic; açıkça seçilebilir", () => {
    assert.equal(detectProvider({ OPENAI_API_KEY: "x" }), "openai");
    assert.equal(detectProvider({ OPENAI_API_KEY: "x", ANTHROPIC_API_KEY: "y" }), "anthropic");
    assert.equal(detectProvider({ OPENAI_API_KEY: "x", ANTHROPIC_API_KEY: "y", LLM_PROVIDER: "openai" }), "openai");
    assert.equal(detectProvider({}), "anthropic");
  });

  test("model adı: adıma özel ayar, yoksa sağlayıcının varsayılanı; OpenAI'da ad zorunlu", () => {
    assert.equal(MODELS.extract, "test-model");
    process.env.MODEL_EXTRACT = "ucuz-model";
    assert.deepEqual([MODELS.extract, MODELS.compose], ["ucuz-model", "test-model"]);
    delete process.env.OPENAI_MODEL;
    assert.throws(() => MODELS.compose, /OPENAI_MODEL/);
    process.env.ANTHROPIC_API_KEY = "y";
    assert.equal(MODELS.compose, "claude-opus-5-5");
    process.env.ANTHROPIC_MODEL = "claude-haiku-5-5";
    assert.equal(MODELS.compose, "claude-haiku-5-5");
  });
});

describe("OpenAI yolu", () => {
  test("istek: katı şema, sistem ve kullanıcı mesajı, kimlik başlığı", async () => {
    const { llm, calls } = setup([answer({ accepted: true, reason: "açıkça onayladı" })]);
    assert.deepEqual(await ask(llm), { accepted: true, reason: "açıkça onayladı" });

    const [call] = calls;
    assert.equal(call.url, "https://api.openai.com/v1/chat/completions");
    assert.equal(call.headers.Authorization, "Bearer sk-test");
    assert.equal(call.body.model, "test-model");
    assert.deepEqual(call.body.messages, [{ role: "system", content: "S" }, { role: "user", content: "U" }]);
    assert.deepEqual([call.body.response_format.type, call.body.response_format.json_schema.strict, call.body.response_format.json_schema.name], ["json_schema", true, "yes_check"]);
    assert.equal(call.body.reasoning_effort, undefined, "istenmedikçe gönderilmez");
  });

  test("anlama şeması OpenAI'ın katı kurallarına uyuyor: her enum tipli, her alan zorunlu, fazladan alan yok", () => {
    const schema = toOpenAiSchema(zodOutputFormat(UnderstandingSchema).schema) as any;
    const visit = (node: any, path: string) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node.enum)) assert.ok(node.type !== undefined, `${path}: enum tipsiz`);
      if (node.type === "object") {
        assert.equal(node.additionalProperties, false, path);
        assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), path);
      }
      for (const [key, child] of Object.entries(node)) if (typeof child === "object") visit(child, `${path}.${key}`);
    };
    visit(schema, "understanding");
    assert.equal(schema.properties.quality.type, "string");
  });

  test("kullanım: önbellekten gelen kısım ayrı sayılır", async () => {
    const { llm, usage } = setup([answer({ accepted: false, reason: "x" })]);
    await ask(llm);
    assert.deepEqual(
      [usage[0].kind, usage[0].model, usage[0].inputTokens, usage[0].cacheReadTokens, usage[0].outputTokens, usage[0].refused],
      ["yes_check", "test-model", 200, 1000, 40, false],
    );
  });

  test("ret, yarım kalan cevap, bozuk JSON ve şemaya uymayan cevap: null döner, çağıran güvenli yola düşer", async () => {
    const refusal = { body: { choices: [{ finish_reason: "stop", message: { content: null, refusal: "yapamam" } }], usage: {} } };
    const { llm, usage } = setup([refusal, answer("{}", { finish_reason: "length" }), answer("{bozuk"), answer({ accepted: "evet" })]);
    assert.equal(await ask(llm), null);
    assert.equal(usage[0].refused, true);
    assert.equal(await ask(llm), null);
    assert.equal(await ask(llm), null);
    assert.equal(await ask(llm), null);
  });

  test("kota aşımında beklenip tekrar denenir", async () => {
    const { llm, calls, waits } = setup([
      { status: 429, body: { error: { code: "rate_limit_exceeded" } }, headers: { "retry-after": "2" } },
      { status: 503, body: "meşgul" },
      answer({ accepted: true, reason: "x" }),
    ]);
    assert.deepEqual(await ask(llm), { accepted: true, reason: "x" });
    assert.equal(calls.length, 3);
    assert.deepEqual(waits, [2000, 2000]);
  });

  test("kimlik ve bakiye hataları tekrar denenmez ve döngüyü durduracak türdendir", async () => {
    for (const reply of [
      { status: 401, body: { error: { code: "invalid_api_key" } } },
      { status: 429, body: { error: { code: "insufficient_quota" } } },
      { status: 400, body: { error: { message: "unknown model" } } },
    ]) {
      const { llm, calls } = setup([reply]);
      await assert.rejects(ask(llm), (error) => isFatalLlmError(error));
      assert.equal(calls.length, 1);
    }
  });

  test("eşzamanlılık sınırı aşılmaz", async () => {
    let running = 0;
    let peak = 0;
    const llm = new Llm({
      concurrency: 2,
      fetch: async () => {
        peak = Math.max(peak, ++running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return new Response(JSON.stringify(answer({ accepted: true, reason: "x" }).body));
      },
    });
    await Promise.all(Array.from({ length: 7 }, () => ask(llm)));
    assert.equal(peak, 2);
  });
});
