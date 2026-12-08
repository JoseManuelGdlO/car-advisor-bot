import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sequelize } from "../config/database.js";
import { env } from "../config/env.js";
import {
  BlackListEntry,
  BotSetting,
  ChannelConversationContext,
  ChannelCredential,
  ChannelEventReceipt,
  ChannelIntegration,
  ClientLead,
  Conversation,
  Message,
  User,
  Vehicle,
} from "../models/index.js";
import { ApiError } from "../utils/errors.js";
import { encryptCredentialsPayload } from "../utils/credentialsCrypto.js";
import { _resetMessageDebounceBufferForTests } from "./messageDebounceBuffer.js";
import {
  ingestWhatsappCloudEvent,
  UNSUPPORTED_INBOUND_CRM_CLIENT_MESSAGE,
  UNSUPPORTED_INBOUND_OUTBOUND_REPLY,
} from "./whatsappCloudWebhookIngestionService.js";

const originalPublicUrl = process.env.BACKEND_PUBLIC_URL;

const unlinkStoredImage = (text) => {
  const match = String(text || "").match(/\/uploads\/autobot\/([^\s]+)/);
  if (!match) return;
  fs.rmSync(path.resolve(process.cwd(), "autobot", match[1]), { force: true });
};

const imageFetch = ({ graphBodies, onChat, mediaStatus = 200 } = {}) => async (url, options) => {
  const u = String(url);
  const method = String(options?.method || "GET").toUpperCase();
  if (u.includes("/chat")) {
    onChat?.(options);
    return { ok: true, status: 200, text: async () => JSON.stringify({ reply: "Hola bot" }) };
  }
  if (u.includes("lookaside.fbsbx.com")) {
    const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
    return {
      ok: true,
      status: 200,
      url: u,
      headers: { get: () => String(bytes.byteLength) },
      arrayBuffer: async () => bytes.buffer,
      text: async () => "",
    };
  }
  if (u.includes("graph.facebook.com") && method === "GET") {
    return {
      ok: mediaStatus >= 200 && mediaStatus < 300,
      status: mediaStatus,
      url: u,
      headers: { get: () => null },
      text: async () =>
        JSON.stringify(
          mediaStatus === 200
            ? {
                url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1",
                mime_type: "image/jpeg",
                file_size: 4,
                id: "media-1",
              }
            : { error: { message: "bad media" } }
        ),
    };
  }
  if (u.includes("graph.facebook.com")) {
    graphBodies?.push(JSON.parse(String(options?.body || "{}")));
    return { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ id: "wamid.out" }] }) };
  }
  throw new Error(`unexpected fetch ${u}`);
};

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
const originalIntegrationFindByPk = ChannelIntegration.findByPk;
const originalCredentialFindOne = ChannelCredential.findOne;
const originalLeadFindOne = ClientLead.findOne;
const originalLeadCreate = ClientLead.create;
const originalVehicleFindOne = Vehicle.findOne;
const originalVehicleFindAll = Vehicle.findAll;
const originalConversationFindOrCreate = Conversation.findOrCreate;
const originalConversationFindOne = Conversation.findOne;
const originalConversationUpdate = Conversation.update;
const originalTransaction = sequelize.transaction.bind(sequelize);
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
  sequelize.transaction = async (work) => work({ LOCK: { UPDATE: "UPDATE" } });
  Conversation.findOne = async () => null;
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
  if (originalPublicUrl == null) delete process.env.BACKEND_PUBLIC_URL;
  else process.env.BACKEND_PUBLIC_URL = originalPublicUrl;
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
  ChannelIntegration.findByPk = originalIntegrationFindByPk;
  ChannelCredential.findOne = originalCredentialFindOne;
  ClientLead.findOne = originalLeadFindOne;
  ClientLead.create = originalLeadCreate;
  Vehicle.findOne = originalVehicleFindOne;
  Vehicle.findAll = originalVehicleFindAll;
  Conversation.findOrCreate = originalConversationFindOrCreate;
  Conversation.findOne = originalConversationFindOne;
  Conversation.update = originalConversationUpdate;
  sequelize.transaction = originalTransaction;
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

test("imagen sin caption se guarda como [Imagen] y el bot no se llama", async () => {
  process.env.BACKEND_PUBLIC_URL = "https://api.example.com";
  const graphBodies = [];
  let botCalled = false;
  global.fetch = imageFetch({
    graphBodies,
    onChat: () => {
      botCalled = true;
    },
  });

  try {
    const result = await ingestWhatsappCloudEvent({
      normalizedEvent: {
        ...baseEvent,
        eventId: "wamid.image",
        messageId: "wamid.image",
        text: "",
        unsupportedMediaOnly: true,
        imageMedia: { id: "media-1", mimeType: "image/jpeg" },
      },
      credentials,
    });

    const client = createdMessages.find((row) => row.from === "client");
    assert.equal(result.ok, true);
    assert.equal(result.unsupportedMediaOnly, true);
    assert.equal(result.repliesSent, 1);
    assert.equal(botCalled, false);
    assert.match(client?.text || "", /^\[Imagen\] https:\/\/api\.example\.com\/uploads\/autobot\/\S+\.jpg$/);
    assert.equal(graphBodies.at(-1).text.body, UNSUPPORTED_INBOUND_OUTBOUND_REPLY);
  } finally {
    unlinkStoredImage(createdMessages.find((row) => row.from === "client")?.text);
  }
});

test("imagen con caption guarda el marcador y el bot recibe solo el caption", async () => {
  process.env.BACKEND_PUBLIC_URL = "https://api.example.com";
  const graphBodies = [];
  const botCalls = [];
  global.fetch = imageFetch({
    graphBodies,
    onChat: (options) => {
      botCalls.push(JSON.parse(String(options?.body || "{}")));
    },
  });

  try {
    const result = await ingestWhatsappCloudEvent({
      normalizedEvent: {
        ...baseEvent,
        eventId: "wamid.image-caption",
        messageId: "wamid.image-caption",
        text: "Mira este auto",
        unsupportedMediaOnly: false,
        imageMedia: { id: "media-1", mimeType: "image/jpeg" },
      },
      credentials,
    });

    const client = createdMessages.find((row) => row.from === "client");
    assert.equal(result.ok, true);
    assert.equal(result.repliesSent, 1);
    assert.match(
      client?.text || "",
      /^\[Imagen\] https:\/\/api\.example\.com\/uploads\/autobot\/\S+\.jpg\nMira este auto$/
    );
    assert.equal(botCalls.length, 1);
    assert.equal(botCalls[0].message, "Mira este auto");
    assert.equal(graphBodies.at(-1).text.body, "Hola bot");
  } finally {
    unlinkStoredImage(createdMessages.find((row) => row.from === "client")?.text);
  }
});

test("si Graph rechaza el media id, la foto sin caption sigue el camino de media no soportada", async () => {
  const graphBodies = [];
  let botCalled = false;
  global.fetch = imageFetch({
    graphBodies,
    mediaStatus: 400,
    onChat: () => {
      botCalled = true;
    },
  });

  const result = await ingestWhatsappCloudEvent({
    normalizedEvent: {
      ...baseEvent,
      eventId: "wamid.image-fail",
      messageId: "wamid.image-fail",
      text: "",
      unsupportedMediaOnly: true,
      imageMedia: { id: "media-1", mimeType: "image/jpeg" },
    },
    credentials,
  });

  const client = createdMessages.find((row) => row.from === "client");
  assert.equal(result.ok, true);
  assert.equal(result.failed, undefined);
  assert.equal(result.unsupportedMediaOnly, true);
  assert.equal(botCalled, false);
  assert.equal(client?.text, UNSUPPORTED_INBOUND_CRM_CLIENT_MESSAGE);
  assert.equal(graphBodies.at(-1).text.body, UNSUPPORTED_INBOUND_OUTBOUND_REPLY);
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

test("sin espera no reenvía un texto de asesor", async () => {
  const graphBodies = [];
  global.fetch = async (url, options) => {
    const u = String(url);
    if (u.includes("/chat")) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ reply: "Hola bot" }) };
    }
    if (u.includes("graph.facebook.com")) {
      graphBodies.push(JSON.parse(String(options?.body || "{}")));
      return { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ id: "wamid.out" }] }) };
    }
    throw new Error(`unexpected fetch ${u}`);
  };

  await ingestWhatsappCloudEvent({
    normalizedEvent: { ...baseEvent, eventId: "wamid.nohold", messageId: "wamid.nohold" },
    credentials,
  });

  assert.equal(graphBodies.some((body) => body?.text?.body === "texto pendiente"), false);
  assert.equal(graphBodies.at(-1)?.text?.body, "Hola bot");
});

test("mensaje del cliente reenvía el texto pendiente del asesor", async () => {
  const hold = {
    id: "conv-1",
    ownerUserId: "owner-1",
    channel: "whatsapp",
    awaitingClientReply: true,
    pendingOutboundText: "Quiero el Swift",
    pendingOutboundFrom: "seller",
    isHumanControlled: true,
    client: { phone: "5215512345678" },
    update: async (patch) => {
      Object.assign(hold, patch);
      return hold;
    },
  };
  Conversation.findOne = async () => hold;
  Conversation.findOrCreate = async () => [
    {
      id: "conv-1",
      isHumanControlled: true,
      lastMessage: "",
      lastTime: null,
      update: async (patch) => Object.assign(hold, patch),
    },
    false,
  ];
  ChannelConversationContext.findOne = async ({ where } = {}) => {
    if (where?.conversationId) {
      return { channelIntegrationId: "int-meta", externalUserId: "5215512345678" };
    }
    return null;
  };
  const metaRow = {
    id: "int-meta",
    provider: "meta",
    channel: "whatsapp",
    status: "active",
    ownerUserId: "owner-1",
    phoneNumberId: "PNID",
  };
  ChannelIntegration.findByPk = async () => metaRow;
  ChannelIntegration.findOne = async () => metaRow;
  ChannelCredential.findOne = async () => ({
    cipherText: encryptCredentialsPayload({ accessToken: "tok", phoneNumberId: "PNID" }),
  });
  const clears = [];
  Conversation.update = async (patch, options) => {
    clears.push({ patch, where: options?.where });
    if (patch.awaitingClientReply === false) Object.assign(hold, patch);
    return [1];
  };
  const graphBodies = [];
  global.fetch = async (url, options) => {
    const u = String(url);
    if (u.includes("/chat")) throw new Error("el bot no debe contestar");
    graphBodies.push(JSON.parse(String(options?.body || "{}")));
    return { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ id: "wamid.seller" }] }) };
  };

  const result = await ingestWhatsappCloudEvent({
    normalizedEvent: { ...baseEvent, eventId: "wamid.hold", messageId: "wamid.hold" },
    credentials,
  });

  assert.equal(result.suppressed, true);
  assert.equal(graphBodies.length, 1);
  assert.equal(graphBodies[0].type, "text");
  assert.equal(graphBodies[0].text.body, "Quiero el Swift");
  const seller = createdMessages.find((row) => row.from === "seller");
  assert.equal(seller?.text, "Quiero el Swift");
  assert.equal(seller?.providerMessageId, "wamid.seller");
  assert.equal(seller?.deliveryStatus, "sent");
  assert.equal(hold.awaitingClientReply, false);
  assert.equal(hold.pendingOutboundText, null);
  assert.ok(clears.some((item) => item.where?.pendingOutboundText === "Quiero el Swift"));
});

test("si el reenvío falla, la espera sigue y el mensaje del cliente queda", async () => {
  const hold = {
    id: "conv-1",
    awaitingClientReply: true,
    pendingOutboundText: "Quiero el Swift",
    pendingOutboundFrom: "seller",
    channel: "whatsapp",
    client: { phone: "5215512345678" },
    update: async (patch) => {
      Object.assign(hold, patch);
      return hold;
    },
  };
  Conversation.findOne = async () => hold;
  Conversation.findOrCreate = async () => [
    {
      id: "conv-1",
      isHumanControlled: true,
      update: async () => hold,
    },
    false,
  ];
  ChannelConversationContext.findOne = async ({ where } = {}) =>
    where?.conversationId ? { channelIntegrationId: "int-meta", externalUserId: "5215512345678" } : null;
  const metaRow = { id: "int-meta", provider: "meta", channel: "whatsapp", status: "active", phoneNumberId: "PNID" };
  ChannelIntegration.findByPk = async () => metaRow;
  ChannelIntegration.findOne = async () => metaRow;
  ChannelCredential.findOne = async () => ({
    cipherText: encryptCredentialsPayload({ accessToken: "tok", phoneNumberId: "PNID" }),
  });
  let errorPatch;
  Conversation.update = async (patch, options) => {
    if (patch.pendingOutboundError) errorPatch = patch;
    return [1];
  };
  global.fetch = async () => ({
    ok: false,
    status: 400,
    text: async () => JSON.stringify({ error: { message: "fallo", code: 131000 } }),
  });

  const result = await ingestWhatsappCloudEvent({
    normalizedEvent: { ...baseEvent, eventId: "wamid.failflush", messageId: "wamid.failflush" },
    credentials,
  });

  assert.equal(result.ok, true);
  assert.equal(result.suppressed, true);
  assert.equal(createdMessages.some((row) => row.from === "client"), true);
  assert.equal(createdMessages.some((row) => row.from === "seller"), false);
  assert.equal(hold.awaitingClientReply, true);
  assert.equal(hold.pendingOutboundText, "Quiero el Swift");
  assert.match(errorPatch.pendingOutboundError, /WhatsApp no pudo enviar/);
});

test("cancelar a la vez que el reenvío no revive la espera", async () => {
  const hold = {
    id: "conv-1",
    awaitingClientReply: true,
    pendingOutboundText: "Quiero el Swift",
    pendingOutboundFrom: "seller",
    channel: "whatsapp",
    client: { phone: "5215512345678" },
    update: async (patch) => {
      Object.assign(hold, patch);
      return hold;
    },
  };
  Conversation.findOne = async () => hold;
  Conversation.findOrCreate = async () => [
    { id: "conv-1", isHumanControlled: true, update: async () => hold },
    false,
  ];
  ChannelConversationContext.findOne = async ({ where } = {}) =>
    where?.conversationId ? { channelIntegrationId: "int-meta", externalUserId: "5215512345678" } : null;
  const metaRow = { id: "int-meta", provider: "meta", channel: "whatsapp", status: "active", phoneNumberId: "PNID" };
  ChannelIntegration.findByPk = async () => metaRow;
  ChannelIntegration.findOne = async () => metaRow;
  ChannelCredential.findOne = async () => ({
    cipherText: encryptCredentialsPayload({ accessToken: "tok", phoneNumberId: "PNID" }),
  });
  Conversation.update = async (patch) => {
    if (patch.awaitingClientReply === true) Object.assign(hold, patch);
    return [0];
  };
  global.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ messages: [{ id: "wamid.seller" }] }),
  });

  await ingestWhatsappCloudEvent({
    normalizedEvent: { ...baseEvent, eventId: "wamid.race", messageId: "wamid.race" },
    credentials,
  });

  assert.equal(hold.awaitingClientReply, true);
  assert.equal(createdMessages.some((row) => row.from === "seller" && row.text === "Quiero el Swift"), true);
});

test("webhook duplicado no reenvía el texto pendiente", async () => {
  let lookups = 0;
  Conversation.findOne = async () => {
    lookups += 1;
    return { awaitingClientReply: true, pendingOutboundText: "Quiero el Swift" };
  };
  ChannelEventReceipt.create = async () => {
    const error = new Error("dup");
    error.name = "SequelizeUniqueConstraintError";
    throw error;
  };

  await assert.rejects(
    () =>
      ingestWhatsappCloudEvent({
        normalizedEvent: { ...baseEvent, eventId: "wamid.dup" },
        credentials,
      }),
    (error) => error instanceof ApiError && error.status === 409,
  );
  assert.equal(lookups, 0);
});

test("teléfono en lista negra no reenvía el texto pendiente", async () => {
  let lookups = 0;
  Conversation.findOne = async () => {
    lookups += 1;
    return { awaitingClientReply: true, pendingOutboundText: "Quiero el Swift" };
  };
  BlackListEntry.findOne = async () => ({ id: "blocked-1" });

  const result = await ingestWhatsappCloudEvent({
    normalizedEvent: { ...baseEvent, eventId: "wamid.block" },
    credentials,
  });

  assert.equal(result.blocked, true);
  assert.equal(lookups, 0);
});
