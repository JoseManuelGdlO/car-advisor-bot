import test from "node:test";
import assert from "node:assert/strict";
import { stampFirstClientMessageAt } from "./conversationService.js";

test("stampFirstClientMessageAt guarda la hora solo en el primer mensaje del cliente", () => {
  const now = new Date("2026-04-20T15:00:00.000Z");
  const first = stampFirstClientMessageAt(null, { isInboundClientMessage: true, now });
  assert.equal(first, now);
  const kept = stampFirstClientMessageAt(first, { isInboundClientMessage: true, now: new Date("2026-04-20T15:05:00.000Z") });
  assert.equal(kept, first);
  assert.equal(stampFirstClientMessageAt(null, { isInboundClientMessage: false, now }), null);
});
