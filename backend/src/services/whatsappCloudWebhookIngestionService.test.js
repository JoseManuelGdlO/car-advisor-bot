import test from "node:test";
import assert from "node:assert/strict";
import { env } from "../config/env.js";
import {
  BlackListEntry,
  BotSetting,
  ChannelConversationContext,
  ChannelEventReceipt,
  ChannelIntegration,
  ClientLead,
  Conversation,
  Message,
  User,
  Vehicle,
} from "../models/index.js";
import { _resetMessageDebounceBufferForTests } from "./messageDebounceBuffer.js";
import {
  ingestWhatsappCloudEvent,
  UNSUPPORTED_INBOUND_OUTBOUND_REPLY,
} from "./whatsappCloudWebhookIngestionService.js";

const originalFetch = global.fetch;
const originalDebounceMs = env.bot.messageDebounceMs;
const originalEngineUrl = env.bot.engineUrl;
const originalGraphVersion = env.meta.graphApiVersion;
const originalTimeoutMs = env.meta.timeoutMs;

const originalReceiptCreate = ChannelEventReceipt.create;
const originalContextFindOne = ChannelConversationContext.findOne;
const originalContextUpsert = ChannelConversationContext.upsert;
const originalBlacklistFindOne = BlackListEntry.findOne;
const originalBotSettingFindOrCreate = BotSetting.findOrCreate;
const originalIntegrationFindOne = ChannelIntegration.findOne;
const originalLeadFindOne = ClientLead.findOne;
const originalLeadCreate = ClientLead.create;
const originalVehicleFindOne = Vehicle.findOne;
const originalVehicleFindAll = Vehicle.findAll;
const originalConversationFindOrCreate = Conversation.findOrCreate;
const originalConversationUpdate = Conversation.update;
const originalMessageCreate = Message.create;
const originalUserFindByPk = User.findByPk;

const alwaysOnSettings = {
  isEnabled: true,
  timezone: "UTC",
  weeklySchedule: {
    monday: [{ start: "00:00", end: "23:59" }],
    tuesday: [{ start: "00:00", end: "23:59" }],
    wednesday: [{ start: "00:00", end: "23:59" }],
    thursday: [{ start: "00:00", end: "23:59" }],
    friday: [{ start: "00:00", end: "23:59" }],
    saturday: [{ start: "00:00", end: "23:59" }],
    sunday: [{ start: "00:00", end: "23:59" }],
  },
};

const credentials = { phoneNumberId: "PNID", accessToken: "tok" };
let createdMessages = [];

const baseEvent = {
  ownerUserId: "owner-1",
  integrationId: "int-1",
  eventId: "wamid.in",
  eventType: "message",
  isInboundMessage: true,
  text: "Hola",
  unsupportedMediaOnly: false,
  externalUserId: "5215512345678",
  displayPhone: "5215512345678",
  channel: "whatsapp",
  messageId: "wamid.in",
  deviceId: null,
  tenantId: null,
  adContext: null,
};

const stubPipelineDb = () => {
  createdMessages = [];
  Conversation.update = async () => [1];
  ChannelEventReceipt.create = async (data) => ({
    id: "receipt-1",
    ...data,
    update: async (patch) => Object.assign(data, patch),
  });
  ChannelConversationContext.findOne = async () => null;
  ChannelConversationContext.upsert = async () => [{}, true];
  BlackListEntry.findOne = async () => null;
  BotSetting.findOrCreate = async () => [alwaysOnSettings];
  ChannelIntegration.findOne = async () => null;
  let lead = null;
  ClientLead.findOne = async () => lead;
  ClientLead.create = async (data) => {
    lead = {
      id: "lead-1",
      notes: null,
      interestedIn: "",
      lastMessage: "",
      lastMessageAt: null,
      ...data,
      update: async (patch) => Object.assign(lead, patch),
    };
    return lead;
  };
  Vehicle.findOne = async () => null;
  Vehicle.findAll = async () => [];
  const conv = {
    id: "conv-1",
    isHumanControlled: false,
    lastMessage: "",
    lastTime: null,
    update: async (patch) => Object.assign(conv, patch),
  };
  Conversation.findOrCreate = async () => [conv, true];
  Message.create = async (data) => {
    const row = {
      id: `msg-${createdMessages.length + 1}`,
      ...data,
      update: async (patch) => Object.assign(row, patch),
    };
    createdMessages.push(row);
    return row;
  };
  User.findByPk = async () => null;
};

test.beforeEach(() => {
  env.bot.messageDebounceMs = 0;
  env.bot.engineUrl = "http://bot.test";
  env.meta.graphApiVersion = "v21.0";
  env.meta.timeoutMs = 8000;
  stubPipelineDb();
});

test.afterEach(() => {
  global.fetch = originalFetch;
  env.bot.messageDebounceMs = originalDebounceMs;
  env.bot.engineUrl = originalEngineUrl;
  env.meta.graphApiVersion = originalGraphVersion;
  env.meta.timeoutMs = originalTimeoutMs;
  ChannelEventReceipt.create = originalReceiptCreate;
  ChannelConversationContext.findOne = originalContextFindOne;
  ChannelConversationContext.upsert = originalContextUpsert;
  BlackListEntry.findOne = originalBlacklistFindOne;
  BotSetting.findOrCreate = originalBotSettingFindOrCreate;
  ChannelIntegration.findOne = originalIntegrationFindOne;
  ClientLead.findOne = originalLeadFindOne;
  ClientLead.create = originalLeadCreate;
  Vehicle.findOne = originalVehicleFindOne;
  Vehicle.findAll = originalVehicleFindAll;
  Conversation.findOrCreate = originalConversationFindOrCreate;
  Conversation.update = originalConversationUpdate;
  Message.create = originalMessageCreate;
  User.findByPk = originalUserFindByPk;
  _resetMessageDebounceBufferForTests();
});

test("texto inbound dispara sendWhatsappText (Graph POST /messages)", async () => {
  const graphBodies = [];
  const botCalls = [];
  global.fetch = async (url, options) => {
    const u = String(url);
    if (u.includes("/chat")) {
      botCalls.push(JSON.parse(String(options?.body || "{}")));
      return { ok: true, status: 200, text: async () => JSON.stringify({ reply: "Hola bot" }) };
    }
    if (u.includes("graph.facebook.com")) {
      graphBodies.push(JSON.parse(String(options?.body || "{}")));
      return { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ id: "wamid.out" }] }) };
    }
    throw new Error(`unexpected fetch ${u}`);
  };

  const result = await ingestWhatsappCloudEvent({
    normalizedEvent: { ...baseEvent, eventId: "wamid.text", messageId: "wamid.text" },
    credentials,
  });

  assert.equal(result.ok, true);
  assert.equal(result.repliesSent, 1);
  assert.equal(botCalls.length, 1);
  assert.equal(botCalls[0].message, "Hola");
  assert.equal(graphBodies.length, 3);
  assert.equal(graphBodies[0].status, "read");
  assert.equal(graphBodies[0].message_id, "wamid.text");
  assert.equal(graphBodies[0].typing_indicator, undefined);
  assert.deepEqual(graphBodies[1].typing_indicator, { type: "text" });
  assert.equal(graphBodies[1].message_id, "wamid.text");
  assert.equal(graphBodies[2].messaging_product, "whatsapp");
  assert.equal(graphBodies[2].to, "525512345678");
  assert.equal(graphBodies[2].type, "text");
  assert.equal(graphBodies[2].text.body, "Hola bot");
  const outbound = createdMessages.filter((row) => row.from === "assistant");
  assert.equal(outbound.at(-1)?.providerMessageId, "wamid.out");
  assert.equal(outbound.at(-1)?.deliveryStatus, "sent");
});

test("media no soportada responde el texto fijo y no llama al bot", async () => {
  const graphBodies = [];
  let botCalled = false;
  global.fetch = async (url, options) => {
    const u = String(url);
    if (u.includes("/chat")) {
      botCalled = true;
      return { ok: true, status: 200, text: async () => JSON.stringify({ reply: "no" }) };
    }
    if (u.includes("graph.facebook.com")) {
      graphBodies.push(JSON.parse(String(options?.body || "{}")));
      return { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ id: "wamid.out" }] }) };
    }
    throw new Error(`unexpected fetch ${u}`);
  };

  const result = await ingestWhatsappCloudEvent({
    normalizedEvent: {
      ...baseEvent,
      eventId: "wamid.media",
      messageId: "wamid.media",
      text: "",
      unsupportedMediaOnly: true,
    },
    credentials,
  });

  assert.equal(result.ok, true);
  assert.equal(result.unsupportedMediaOnly, true);
  assert.equal(result.repliesSent, 1);
  assert.equal(botCalled, false);
  assert.equal(graphBodies.length, 3);
  assert.equal(graphBodies[0].status, "read");
  assert.equal(graphBodies[0].message_id, "wamid.media");
  assert.deepEqual(graphBodies[1].typing_indicator, { type: "text" });
  assert.equal(graphBodies[2].type, "text");
  assert.equal(graphBodies[2].text.body, UNSUPPORTED_INBOUND_OUTBOUND_REPLY);
});

test("si el pipeline falla tras persistir el recibo, no relanza y marca failed", async () => {
  let receiptPatch = null;
  ChannelEventReceipt.create = async (data) => ({
    id: "receipt-fail",
    ...data,
    update: async (patch) => {
      receiptPatch = patch;
      Object.assign(data, patch);
    },
  });
  Conversation.findOrCreate = async () => {
    throw new Error("lead roto");
  };

  const result = await ingestWhatsappCloudEvent({
    normalizedEvent: { ...baseEvent, eventId: "wamid.fail" },
    credentials,
  });

  assert.equal(result.ok, true);
  assert.equal(result.persisted, true);
  assert.equal(result.failed, true);
  assert.equal(receiptPatch?.status, "failed");
  assert.match(receiptPatch?.error || "", /lead roto/);
});

test("si read o typing fallan, el texto del bot igual se envía", async () => {
  const graphBodies = [];
  global.fetch = async (url, options) => {
    const u = String(url);
    if (u.includes("/chat")) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ reply: "sigo aquí" }) };
    }
    if (u.includes("graph.facebook.com")) {
      const body = JSON.parse(String(options?.body || "{}"));
      graphBodies.push(body);
      if (body.status === "read") {
        return {
          ok: false,
          status: 400,
          text: async () => JSON.stringify({ error: { message: "presence rejected", code: 100 } }),
        };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ id: "wamid.out" }] }) };
    }
    throw new Error(`unexpected fetch ${u}`);
  };

  const result = await ingestWhatsappCloudEvent({
    normalizedEvent: { ...baseEvent, eventId: "wamid.presence-fail", messageId: "wamid.presence-fail" },
    credentials,
  });

  assert.equal(result.ok, true);
  assert.equal(result.failed, undefined);
  assert.equal(result.repliesSent, 1);
  assert.equal(graphBodies.filter((body) => body.status === "read" && !body.typing_indicator).length, 1);
  assert.equal(graphBodies.filter((body) => body.typing_indicator?.type === "text").length, 1);
  assert.equal(graphBodies.at(-1).text.body, "sigo aquí");
});

test("sin respuesta automática no marca read ni typing", async () => {
  Conversation.findOrCreate = async () => {
    const conv = {
      id: "conv-human",
      isHumanControlled: true,
      lastMessage: "",
      lastTime: null,
      update: async (patch) => Object.assign(conv, patch),
    };
    return [conv, false];
  };
  let fetchCalled = false;
  global.fetch = async () => {
    fetchCalled = true;
    return { ok: true, status: 200, text: async () => "{}" };
  };

  const result = await ingestWhatsappCloudEvent({
    normalizedEvent: { ...baseEvent, eventId: "wamid.human" },
    credentials,
  });

  assert.equal(result.suppressed, true);
  assert.equal(fetchCalled, false);
});

test("inbound con profileName crea el lead con ese nombre", async () => {
  Conversation.findOrCreate = async () => {
    const conv = {
      id: "conv-profile",
      isHumanControlled: true,
      lastMessage: "",
      lastTime: null,
      update: async (patch) => Object.assign(conv, patch),
    };
    return [conv, false];
  };
  let createdLead = null;
  const innerCreate = ClientLead.create;
  ClientLead.create = async (data) => {
    createdLead = data;
    return innerCreate(data);
  };

  const result = await ingestWhatsappCloudEvent({
    normalizedEvent: {
      ...baseEvent,
      eventId: "wamid.profile",
      messageId: "wamid.profile",
      profileName: "Luis WA",
    },
    credentials,
  });

  assert.equal(result.ok, true);
  assert.equal(createdLead?.name, "Luis WA");
});

test("evento no inbound no envía a Graph", async () => {
  let fetchCalled = false;
  global.fetch = async () => {
    fetchCalled = true;
    return { ok: true, status: 200, text: async () => "{}" };
  };

  const result = await ingestWhatsappCloudEvent({
    normalizedEvent: { ...baseEvent, eventId: "wamid.status", isInboundMessage: false },
    credentials,
  });

  assert.deepEqual(result, { ok: true, ignored: true });
  assert.equal(fetchCalled, false);
});
