import test from "node:test";
import assert from "node:assert/strict";
import { Conversation, Message } from "../models/index.js";
import {
  applyWhatsappDeliveryStatus,
  nextDeliveryStatus,
  readGraphMessageId,
} from "./whatsappDeliveryService.js";

const originalFindOne = Message.findOne;
const originalConversationUpdate = Conversation.update;

test.afterEach(() => {
  Message.findOne = originalFindOne;
  Conversation.update = originalConversationUpdate;
});

test("nextDeliveryStatus no retrocede y failed no pisa read", () => {
  assert.equal(nextDeliveryStatus(null, "delivered"), "delivered");
  assert.equal(nextDeliveryStatus("sent", "delivered"), "delivered");
  assert.equal(nextDeliveryStatus("delivered", "sent"), "delivered");
  assert.equal(nextDeliveryStatus("read", "delivered"), "read");
  assert.equal(nextDeliveryStatus("sent", "failed"), "failed");
  assert.equal(nextDeliveryStatus("read", "failed"), "read");
  assert.equal(nextDeliveryStatus("failed", "delivered"), "failed");
  assert.equal(nextDeliveryStatus("sent", "played"), "sent");
});

test("readGraphMessageId toma messages[0].id", () => {
  assert.equal(readGraphMessageId({ messages: [{ id: "wamid.out" }] }), "wamid.out");
  assert.equal(readGraphMessageId({}), null);
});

test("applyWhatsappDeliveryStatus avanza el mensaje y el preview", async () => {
  const patches = [];
  const preview = [];
  const message = {
    id: "msg-1",
    conversationId: "conv-1",
    text: "Hola",
    deliveryStatus: "sent",
    update: async (patch) => {
      patches.push(patch);
      Object.assign(message, patch);
    },
  };
  Message.findOne = async ({ where }) => (where.providerMessageId === "wamid.out" ? message : null);
  Conversation.update = async (values, options) => {
    preview.push({ values, where: options.where });
    return [1];
  };

  const result = await applyWhatsappDeliveryStatus({
    providerMessageId: "wamid.out",
    status: "read",
    recipientId: "526241681528",
  });

  assert.equal(result.updated, true);
  assert.equal(result.deliveryStatus, "read");
  assert.deepEqual(patches, [{ deliveryStatus: "read" }]);
  assert.deepEqual(preview[0].where, { id: "conv-1", lastMessage: "Hola" });
  assert.equal(preview[0].values.lastDeliveryStatus, "read");
});

test("applyWhatsappDeliveryStatus guarda el código cuando falla", async () => {
  const message = {
    id: "msg-1",
    conversationId: "conv-1",
    text: "Hola",
    deliveryStatus: "sent",
    update: async (patch) => Object.assign(message, patch),
  };
  Message.findOne = async () => message;
  Conversation.update = async () => [1];

  const result = await applyWhatsappDeliveryStatus({
    providerMessageId: "wamid.out",
    status: "failed",
    errorCode: 131026,
  });

  assert.equal(result.deliveryStatus, "failed");
  assert.equal(message.deliveryStatus, "failed");
  assert.equal(message.deliveryErrorCode, 131026);
});

test("applyWhatsappDeliveryStatus ignora un wamid que todavía no existe", async () => {
  Message.findOne = async () => null;
  const result = await applyWhatsappDeliveryStatus({
    providerMessageId: "wamid.missing",
    status: "delivered",
  });
  assert.equal(result.missing, true);
});
