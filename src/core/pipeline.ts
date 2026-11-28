// İşleme hattı: tek bir olayı (müşteri mesajı ya da yeni gün) baştan sona işler.
//
//   ayıkla → anla → kayda işle → karar ver → yükümlülük → etkiler → sınırlar
//   → (teklif al / sipariş kapısı) → yaz → denetle → kuyruğa yaz
//
// Bu dosya hiçbir şey GÖNDERMEZ; mesajları kuyruğa yazar. Gönderim loop.ts içindeki flush'tadır.
// Böylece çökme, tekrar çalıştırma ya da ertesi güne taşıma çift mesaj üretmez.

import type { Brain, ComposeInput } from "../brain/brain.ts";
import { NEUTRAL_UNDERSTANDING } from "../brain/brain.ts";
import { applyLimits, decide, type Policy } from "../brain/policy.ts";
import { absorb, applyEffects, buildState, type Context, withObligations } from "../brain/state.ts";
import { safeTemplate } from "../brain/templates.ts";
import { chooseTicket, type TicketType } from "../brain/ticket.ts";
import { checkDraft, checkOrder, detectStopRequest, stripQuoted } from "../guard/index.ts";
import type { Channel, Lead, Understanding } from "../types.ts";
import type { InboundEvent, SalesApi } from "./api.ts";
import type { Store } from "./db.ts";

export type Deps = {
  api: SalesApi;
  store: Store;
  brain: Brain;
  policy: Policy;
  catalog: TicketType[];
  totalDays: number;
};

const CHANNEL_ORDER: Channel[] = ["whatsapp", "email", "voice"];
const OFFERS = ["quote_and_offer", "requote"];

/** Müşterinin tercih ettiği, yoksa konuşmanın sürdüğü, o da kapalıysa açık olan ilk kanal. */
function pickChannel(lead: Lead, current?: Channel): Channel | undefined {
  const candidates = [lead.preferredChannel, current, ...CHANNEL_ORDER];
  return candidates.find((c): c is Channel => c !== undefined && lead.consent[c]);
}

export async function handleCustomerMessage(deps: Deps, event: InboundEvent, today: number): Promise<void> {
  const { store, brain } = deps;
  let lead = store.getLead(event.leadId);
  const ourMessages = store.ourRecentMessages(lead.id);
  const quote = store.activeQuote(lead.id);

  // 1. Müşterinin kendi sözleri: alıntıladığı bizim mesajımız çıkarılır.
  const own = stripQuoted(event.text, ourMessages);

  // 2. Anla. Boş mesaj için modele gidilmez.
  const understanding: Understanding =
    own.length === 0
      ? { ...NEUTRAL_UNDERSTANDING, quality: "empty" }
      : await brain.extract({ text: own, ourLast: ourMessages[0], quote, lead });

  // 3. "Yazmayın" kelime ağı model ile birlikte çalışır: biri yakalarsa kanal kapanır.
  const stop = detectStopRequest(own);
  if (stop && understanding.contact !== "stop_all") {
    understanding.contact = stop.scope === "all" ? "stop_all" : "stop_channel";
  }

  store.saveUnderstanding(event.eventId, understanding);
  lead = absorb(lead, understanding);
  await act(deps, lead, {
    today,
    event: "customer_message",
    channel: event.channel,
    trigger: event.eventId,
    understanding,
    customerText: event.text,
    ourMessages,
  });
  store.markHandled(event.eventId);
}

export async function handleDayTick(deps: Deps, leadId: string, today: number): Promise<void> {
  const lead = deps.store.getLead(leadId);
  // Siparişi olan, kaybedilen ya da bütün kanalları kapalı müşteri için karar aranmaz.
  await act(deps, lead, { today, event: "day_tick", trigger: "tick", ourMessages: [] });
}

type Trigger = {
  today: number;
  event: "customer_message" | "day_tick";
  channel?: Channel;
  trigger: string;
  understanding?: Understanding;
  customerText?: string;
  ourMessages: string[];
};

async function act(deps: Deps, startLead: Lead, t: Trigger): Promise<void> {
  const { store, policy, api, brain } = deps;
  const u = t.understanding;
  let lead = startLead;
  let quote = store.activeQuote(lead.id);

  const channelForContext = t.channel ?? pickChannel(lead) ?? "whatsapp";
  const ctx: Context = {
    today: t.today,
    totalDays: deps.totalDays,
    event: t.event,
    quote: quote ? "active" : lead.activeQuoteId ? "expired" : "no_quote",
    channel: channelForContext,
  };

  // Karar: tablo → yükümlülük → etkiler → sınırlar.
  const decision = decide(policy, buildState(lead, ctx, u));
  const obligated = withObligations(policy, decision, u);
  lead = applyEffects(lead, decision, { policy, today: t.today, channel: channelForContext, understanding: u });

  const limited = applyLimits(
    policy,
    { action: obligated.action, layer: decision.layer },
    {
      today: t.today,
      event: t.event,
      notBefore: startLead.notBefore,
      ...store.counters(lead.id, t.today),
      cadence: lead.cadence,
      offersMade: lead.offersMade,
      anyChannelOpen: Object.values(lead.consent).some(Boolean),
    },
  );

  // Günlük sınıra takılan cevap kaybolmaz: aynı karar yarın gönderilmek üzere kuyruğa girer.
  let action = limited.retryNextDay ? obligated.action : limited.action;
  const sendDay = limited.retryNextDay ? t.today + 1 : t.today;
  let willSend = limited.sendMessage || limited.retryNextDay === true;
  const notes: string[] = [];

  // --- Sipariş kapısı --------------------------------------------------------
  if (action === "confirm_order") {
    const yesVerified = !decision.verify || (quote !== undefined && (await brain.verifyYes({ text: t.customerText ?? "", quote })));
    const gate = checkOrder({
      lead,
      quote,
      customerMessage: t.customerText ?? "",
      ourRecentMessages: t.ourMessages,
      understanding: u ?? NEUTRAL_UNDERSTANDING,
      yesVerified,
    });
    const confirmed = gate.ok
      ? await api.confirmOrder({ leadId: lead.id, quoteId: quote!.id, idempotencyKey: `${lead.id}:order` })
      : undefined;

    if (confirmed?.ok) {
      store.saveOrder({
        id: confirmed.orderId,
        leadId: lead.id,
        quoteId: quote!.id,
        day: t.today,
        evidence: u?.evidence.purchase ?? "",
      });
      lead = { ...lead, orderId: confirmed.orderId, stage: "ordered" };
    } else {
      // Kapıdan geçemedi: sipariş açılmaz. Teklif varsa onay yeniden istenir.
      notes.push(`sipariş açılmadı: ${gate.ok ? (confirmed as { reason: string }).reason : gate.detail}`);
      action = quote ? "ask_confirmation" : "wait";
      willSend = willSend && action !== "wait";
    }
  }

  // --- Teklif: fiyatı sunucu verir -------------------------------------------
  if (OFFERS.includes(action) && willSend) {
    const ticket = chooseTicket(lead.facts, deps.catalog);
    if (!ticket || lead.facts.teamSize === undefined) {
      notes.push("uyan bilet bulunamadı ya da bilgi eksik: teklif yerine soru");
      action = "ask_discovery";
    } else {
      quote = {
        ...(await api.requestQuote({
          leadId: lead.id,
          ticketType: ticket.id,
          teamSize: lead.facts.teamSize,
          idempotencyKey: `${lead.id}:quote:${ticket.id}:${lead.facts.teamSize}:${lead.offersMade}`,
        })),
        teamSize: lead.facts.teamSize,
      };
      store.saveQuote(quote, lead.facts.teamSize, t.today);
      lead = { ...lead, activeQuoteId: quote.id };
    }
  }

  // --- Yaz ve denetle --------------------------------------------------------
  const channel = pickChannel(lead, t.channel);
  if (willSend && !channel) {
    notes.push("açık kanal yok");
    willSend = false;
  }
  if (willSend && channel) {
    const text = await writeMessage(deps, {
      action,
      channel,
      language: u?.language ?? "tr",
      lead,
      quote,
      mustAnswer: obligated.mustAnswer,
      history: store.history(lead.id),
    }, notes);

    if (text === null) {
      willSend = false;
    } else {
      store.enqueue({
        // Anahtar karardan türetilir: aynı karar tekrar işlense de tek mesaj çıkar.
        key: `${lead.id}:d${t.today}:${t.trigger}:${action}`,
        leadId: lead.id,
        day: sendDay,
        channel,
        text,
        action,
        ruleId: decision.ruleId,
        isReply: t.event === "customer_message",
      });
    }
  }

  store.logDecision({
    leadId: lead.id,
    day: t.today,
    trigger: t.trigger,
    ruleId: decision.ruleId,
    ruleName: decision.ruleName,
    action: decision.action,
    final: willSend ? action : action === "confirm_order" ? "confirm_order" : "wait",
    allowed: decision.allowed,
    blockedBy: limited.blockedBy,
    note: [limited.retryNextDay ? "yarın gönderilecek" : "", ...notes].filter(Boolean).join("; ") || undefined,
  });
  store.saveLead(lead);
}

/**
 * Mesajı yazdırır ve denetler. Geçemezse bir kere yeniden yazdırır; yine geçemezse güvenli şablona düşer.
 * Şablon da geçemezse (olmamalı) `null` döner ve mesaj gönderilmez.
 */
async function writeMessage(deps: Deps, input: ComposeInput, notes: string[]): Promise<string | null> {
  const { brain } = deps;
  const quote = input.quote;
  const allowed = { amounts: quote ? [{ value: quote.amount, currency: quote.currency }] : [], percents: [] };
  const check = (text: string) => checkDraft({ channel: input.channel, text }, input.lead, allowed);

  let text = await brain.compose(input);
  let result = check(text);
  if (!result.ok) {
    notes.push(`taslak reddedildi (${result.rule}), yeniden yazdırıldı`);
    text = await brain.compose({ ...input, rejected: { text, rule: result.rule, detail: result.detail } });
    result = check(text);
  }
  if (!result.ok) {
    notes.push(`ikinci taslak da reddedildi (${result.rule}), şablon kullanıldı`);
    text = safeTemplate({ action: input.action, language: input.language, facts: input.lead.facts, quote });
    result = check(text);
  }
  if (!result.ok) {
    notes.push(`şablon da reddedildi (${result.rule}): mesaj gönderilmedi`);
    return null;
  }
  return text;
}
