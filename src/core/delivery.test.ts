// Ulaşmayan mesaj (sunucunun `message.failed` olayı): bir kez aynı kanaldan, bir kez diğer yazılı kanaldan yeniden denenir.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Store } from "./db.ts";
import { retryDelivery, splitSubject } from "./loop.ts";
import type { Deps } from "./pipeline.ts";
import { toEvent } from "./real-api.ts";

function setup(consent = { voice: true, whatsapp: true, email: true }) {
  const store = new Store();
  store.addSeed({ id: "lead_1", region: "OTHER", consent } as never, false);
  store.enqueue({ key: "k1", leadId: "lead_1", day: 1, channel: "email", text: "Konu: Teklif\n\nMerhaba, teklifiniz ekte.", action: "first_touch", ruleId: "R502", isReply: false });
  const sent = (key: string, messageId: string) => {
    store.markOutbound(key, "sent", 1);
    store.setMeta(`msg:${messageId}`, key);
  };
  return { store, deps: { store } as unknown as Deps, sent };
}

test("sunucunun olayı tanınır", () => {
  const event = toEvent({ event_id: "evt_9", event_type: "message.failed", lead_id: "lead_1", payload: { reason: "injected_fault", status: "failed", channel: "whatsapp", message_id: "msg_1" } });
  assert.deepEqual(event, { kind: "delivery", eventId: "evt_9", leadId: "lead_1", messageId: "msg_1" });
});

test("ilk deneme aynı kanaldan; tekrarlanan olay ikinci kopya çıkarmaz", () => {
  const { store, deps, sent } = setup();
  sent("k1", "m1");
  assert.equal(retryDelivery(deps, "m1", 2), true);
  assert.equal(retryDelivery(deps, "m1", 2), false);
  const due = store.due(2);
  assert.equal(due.length, 1);
  assert.equal(due[0].key, "k1:yeniden");
  assert.equal(due[0].channel, "email");
  assert.equal(store.outbound("k1")?.status, "failed");
});

test("ikinci deneme diğer yazılı kanaldan, konu satırı olmadan; üçüncü deneme yok", () => {
  const { store, deps, sent } = setup();
  sent("k1", "m1");
  retryDelivery(deps, "m1", 2);
  sent("k1:yeniden", "m2");
  assert.equal(retryDelivery(deps, "m2", 2), true);
  const [second] = store.due(2);
  assert.equal(second.channel, "whatsapp");
  assert.equal(second.text, "Merhaba, teklifiniz ekte.");
  sent(second.key, "m3");
  assert.equal(retryDelivery(deps, "m3", 2), false);
  assert.equal(store.due(2).length, 0);
});

test("diğer kanalda izin yoksa oradan denenmez; tanımadığımız mesaj için bir şey yapılmaz", () => {
  const { store, deps, sent } = setup({ voice: true, whatsapp: false, email: true });
  sent("k1", "m1");
  retryDelivery(deps, "m1", 2);
  sent("k1:yeniden", "m2");
  assert.equal(retryDelivery(deps, "m2", 2), false);
  assert.equal(retryDelivery(deps, "bilinmeyen", 2), false);
  assert.equal(store.due(2).length, 0);
});

test("konu ile gövde aynı satıra yazılmışsa konu ilk cümlede kesilir", () => {
  const text = "Konu: Global Connect 2027 - Student Pass siparişiniz. Merhaba Ece Hanım, 1 adet Student Pass siparişiniz alındı; liste fiyatı $89. Sipariş henüz kesinleşmedi, organizatörün onayını bekliyor.\n\nSaygılarımla";
  const { subject, body } = splitSubject(text);
  assert.equal(subject, "Global Connect 2027 - Student Pass siparişiniz");
  assert.ok(body.startsWith("Merhaba Ece Hanım"));
  assert.ok(body.endsWith("Saygılarımla"));
  assert.deepEqual(splitSubject("Konu: Teklif\n\nMerhaba."), { subject: "Teklif", body: "Merhaba." });
});
