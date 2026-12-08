import test from "node:test";
import assert from "node:assert/strict";
import { sequelize } from "../config/database.js";
import {
  ChannelConversationContext,
  ChannelCredential,
  ChannelIntegration,
  Conversation,
  Message,
} from "../models/index.js";
import { ApiError } from "../utils/errors.js";
import { encryptCredentialsPayload } from "../utils/credentialsCrypto.js";
import { META_REOPEN_DEFAULT_BODY } from "../utils/whatsappTemplateBody.js";
import {
  cancelAwaitingClientReply,
  flushAwaitingAdvisorText,
  sendAdvisorConversationMessage,
} from "./conversationReopenService.js";
import { wcClient } from "./wcClient.js";

const originalConversationFindOne = Conversation.findOne;
const originalConversationUpdate = Conversation.update;
const originalContextFindOne = ChannelConversationContext.findOne;
const originalIntegrationFindByPk = ChannelIntegration.findByPk;
const originalIntegrationFindOne = ChannelIntegration.findOne;
const originalCredentialFindOne = ChannelCredential.findOne;
const originalMessageCreate = Message.create;
const originalMessageFindOne = Message.findOne;
const originalWcSend = wcClient.sendMessageWithRetry;
const originalFetch = global.fetch;
const originalTransaction = sequelize.transaction.bind(sequelize);

const metaIntegration = {
  id: "int-meta",
  ownerUserId: "owner-1",
  channel: "whatsapp",
  provider: "meta",
  status: "active",
  wabaId: "waba-1",
  phoneNumberId: "PNID",
};

const approvedTemplate = () => ({
  metaConnected: true,
  template: {
    name: "cab_re_abcd1234",
    language: "es_MX",
    status: "APPROVED",
    body: META_REOPEN_DEFAULT_BODY,
    rejectedReason: null,
  },
});

const makeConversation = (overrides = {}) => {
  const conversation = {
    id: "conv-1",
    ownerUserId: "owner-1",
    channel: "whatsapp",
    isHumanControlled: true,
    awaitingClientReply: false,
    pendingOutboundText: null,
    pendingOutboundFrom: null,
    pendingOutboundByUserId: null,
    pendingOutboundError: null,
    client: { phone: "5215512345678" },
    patches: [],
    ...overrides,
  };
  conversation.update = async (patch) => {
    conversation.patches.push(patch);
    Object.assign(conversation, patch);
    return conversation;
  };
  return conversation;
};

const stubMetaChannel = (conversation) => {
  Conversation.findOne = async () => conversation;
  ChannelConversationContext.findOne = async () => ({
    channelIntegrationId: metaIntegration.id,
    externalUserId: "5215512345678",
  });
  ChannelIntegration.findByPk = async () => metaIntegration;
  ChannelIntegration.findOne = async () => metaIntegration;
  ChannelCredential.findOne = async () => ({
    cipherText: encryptCredentialsPayload({
      accessToken: "tok",
      phoneNumberId: "PNID",
      wabaId: "waba-1",
    }),
  });
};

test.afterEach(() => {
  Conversation.findOne = originalConversationFindOne;
  Conversation.update = originalConversationUpdate;
  ChannelConversationContext.findOne = originalContextFindOne;
  ChannelIntegration.findByPk = originalIntegrationFindByPk;
  ChannelIntegration.findOne = originalIntegrationFindOne;
  ChannelCredential.findOne = originalCredentialFindOne;
  Message.create = originalMessageCreate;
  Message.findOne = originalMessageFindOne;
  wcClient.sendMessageWithRetry = originalWcSend;
  global.fetch = originalFetch;
  sequelize.transaction = originalTransaction;
});

test("ventana abierta en Cloud API envía texto libre y no abre espera", async () => {
  const conversation = makeConversation();
  stubMetaChannel(conversation);
  Message.findOne = async () => ({ createdAt: new Date() });
  Message.create = async (data) => ({ id: "msg-1", ...data });
  Conversation.update = async () => [1];
  let body;
  global.fetch = async (_url, options) => {
    body = JSON.parse(String(options.body));
    return { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ id: "wamid.text" }] }) };
  };

  const result = await sendAdvisorConversationMessage({
    ownerUserId: "owner-1",
    conversationId: "conv-1",
    text: "Hola desde el asesor",
    senderUserId: "user-1",
    loadReopenTemplate: async () => {
      throw new Error("no debe leer la plantilla");
    },
  });

  assert.equal(body.type, "text");
  assert.equal(body.text.body, "Hola desde el asesor");
  assert.equal(result.outcome, undefined);
  assert.equal(result.text, "Hola desde el asesor");
  assert.equal(conversation.patches.length, 0);
  assert.equal(conversation.isHumanControlled, true);
  assert.equal(conversation.awaitingClientReply, false);
});

test("ventana cerrada envía la plantilla y guarda el texto del asesor", async () => {
  const conversation = makeConversation();
  stubMetaChannel(conversation);
  Message.findOne = async () => null;
  let created;
  Message.create = async (data) => {
    created = { id: "msg-hsm", ...data };
    return created;
  };
  Conversation.update = async () => [1];
  let body;
  global.fetch = async (_url, options) => {
    body = JSON.parse(String(options.body));
    return { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ id: "wamid.hsm" }] }) };
  };

  const result = await sendAdvisorConversationMessage({
    ownerUserId: "owner-1",
    conversationId: "conv-1",
    text: "Te escribo por el Swift",
    senderUserId: "user-9",
    loadReopenTemplate: async () => approvedTemplate(),
  });

  assert.equal(body.type, "template");
  assert.equal(body.template.name, "cab_re_abcd1234");
  assert.equal(body.template.language.code, "es_MX");
  assert.equal(body.text, undefined);
  assert.equal(created.from, "system");
  assert.equal(created.text, META_REOPEN_DEFAULT_BODY);
  assert.equal(created.deliveryStatus, "sent");
  assert.notEqual(created.text, "Te escribo por el Swift");
  assert.equal(result.outcome, "awaiting_client");
  assert.equal(result.pendingOutboundText, "Te escribo por el Swift");
  assert.equal(conversation.awaitingClientReply, true);
  assert.equal(conversation.pendingOutboundText, "Te escribo por el Swift");
  assert.equal(conversation.pendingOutboundFrom, "seller");
  assert.equal(conversation.pendingOutboundByUserId, "user-9");
  assert.equal(conversation.pendingOutboundError, null);
  assert.equal(conversation.isHumanControlled, true);
  assert.equal("isHumanControlled" in conversation.patches[0], false);
});

test("cliente con más de 24 h también usa la plantilla", async () => {
  const conversation = makeConversation();
  stubMetaChannel(conversation);
  Message.findOne = async () => ({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) });
  Message.create = async (data) => ({ id: "msg-hsm", ...data });
  Conversation.update = async () => [1];
  let body;
  global.fetch = async (_url, options) => {
    body = JSON.parse(String(options.body));
    return { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ id: "wamid.hsm" }] }) };
  };

  await sendAdvisorConversationMessage({
    ownerUserId: "owner-1",
    conversationId: "conv-1",
    text: "Sigo por aquí",
    loadReopenTemplate: async () => approvedTemplate(),
  });

  assert.equal(body.type, "template");
  assert.equal(conversation.pendingOutboundText, "Sigo por aquí");
});

test("WhatsApp Connect no usa plantilla de reapertura", async () => {
  const conversation = makeConversation();
  Conversation.findOne = async () => conversation;
  ChannelConversationContext.findOne = async () => ({
    channelIntegrationId: "int-wc",
    externalUserId: "5215512345678",
    deviceId: "dev-1",
    tenantId: "tenant-1",
  });
  const wcIntegration = {
    id: "int-wc",
    provider: "whatsapp-connect",
    channel: "whatsapp",
    status: "active",
    ownerUserId: "owner-1",
  };
  ChannelIntegration.findByPk = async () => wcIntegration;
  ChannelIntegration.findOne = async () => wcIntegration;
  ChannelCredential.findOne = async () => ({
    cipherText: encryptCredentialsPayload({
      webhookSecret: "secret",
      deviceId: "dev-1",
      tenantId: "tenant-1",
    }),
  });
  Message.create = async (data) => ({ id: "msg-wc", ...data });
  Conversation.update = async () => [1];
  let wcPayload;
  wcClient.sendMessageWithRetry = async (params) => {
    wcPayload = params;
    return { ok: true };
  };
  let graphCalls = 0;
  global.fetch = async () => {
    graphCalls += 1;
    return { ok: true, status: 200, text: async () => "{}" };
  };

  const result = await sendAdvisorConversationMessage({
    ownerUserId: "owner-1",
    conversationId: "conv-1",
    text: "Hola WC",
    loadReopenTemplate: async () => {
      throw new Error("Connect no lee HSM");
    },
  });

  assert.equal(graphCalls, 0);
  assert.equal(wcPayload.type, "text");
  assert.equal(wcPayload.text, "Hola WC");
  assert.equal(result.text, "Hola WC");
  assert.equal(conversation.awaitingClientReply, false);
});

test("Instagram no usa plantilla de reapertura", async () => {
  const conversation = makeConversation({ channel: "instagram" });
  Conversation.findOne = async () => conversation;
  let sent;
  let templateCalls = 0;

  const result = await sendAdvisorConversationMessage({
    ownerUserId: "owner-1",
    conversationId: "conv-1",
    text: "Hola IG",
    sendTextMessage: async (args) => {
      sent = args;
      return { id: "msg-ig", text: args.text, from: "seller" };
    },
    sendTemplateMessage: async () => {
      templateCalls += 1;
    },
    loadReopenTemplate: async () => {
      throw new Error("Instagram no lee HSM");
    },
  });

  assert.equal(templateCalls, 0);
  assert.equal(sent.text, "Hola IG");
  assert.equal(result.text, "Hola IG");
  assert.equal(conversation.awaitingClientReply, false);
});

test("plantilla PENDING, REJECTED o ausente rechaza sin persistir ni esperar", async () => {
  const cases = [
    { template: { status: "PENDING", name: "cab_re_x", language: "es_MX", body: "x" }, match: /revisión/ },
    {
      template: { status: "REJECTED", name: "cab_re_x", language: "es_MX", body: "x", rejectedReason: "categoria" },
      match: /rechazó/,
    },
    { template: null, match: /No hay plantilla/ },
  ];

  for (const item of cases) {
    const conversation = makeConversation();
    stubMetaChannel(conversation);
    Message.findOne = async () => null;
    let creates = 0;
    Message.create = async () => {
      creates += 1;
      return { id: "no" };
    };
    let graphCalls = 0;
    global.fetch = async () => {
      graphCalls += 1;
      return { ok: true, status: 200, text: async () => "{}" };
    };

    await assert.rejects(
      () =>
        sendAdvisorConversationMessage({
          ownerUserId: "owner-1",
          conversationId: "conv-1",
          text: "No debe perderse",
          loadReopenTemplate: async () => ({ metaConnected: true, template: item.template }),
        }),
      (error) => error instanceof ApiError && error.status === 409 && item.match.test(error.message),
    );
    assert.equal(creates, 0);
    assert.equal(graphCalls, 0);
    assert.equal(conversation.awaitingClientReply, false);
    assert.equal(conversation.isHumanControlled, true);
  }
});

test("una segunda petición con espera no manda otro HSM", async () => {
  const conversation = makeConversation({ awaitingClientReply: true, pendingOutboundText: "ya guardado" });
  stubMetaChannel(conversation);
  let graphCalls = 0;
  global.fetch = async () => {
    graphCalls += 1;
    return { ok: true, status: 200, text: async () => "{}" };
  };

  await assert.rejects(
    () =>
      sendAdvisorConversationMessage({
        ownerUserId: "owner-1",
        conversationId: "conv-1",
        text: "otro",
        loadReopenTemplate: async () => approvedTemplate(),
      }),
    (error) => error instanceof ApiError && error.status === 409 && /Cancela la espera/.test(error.message),
  );
  assert.equal(graphCalls, 0);
  assert.equal(conversation.pendingOutboundText, "ya guardado");
});

test("si Meta rechaza el HSM no queda espera y el mensaje de sistema queda failed", async () => {
  const conversation = makeConversation();
  stubMetaChannel(conversation);
  Message.findOne = async () => null;
  let created;
  Message.create = async (data) => {
    created = { id: "msg-fail", ...data };
    return created;
  };
  Conversation.update = async () => [1];
  global.fetch = async () => ({
    ok: false,
    status: 400,
    text: async () => JSON.stringify({ error: { message: "Template name does not exist", code: 132001 } }),
  });

  await assert.rejects(
    () =>
      sendAdvisorConversationMessage({
        ownerUserId: "owner-1",
        conversationId: "conv-1",
        text: "Texto del asesor",
        loadReopenTemplate: async () => approvedTemplate(),
      }),
    (error) => error instanceof ApiError,
  );

  assert.equal(created.from, "system");
  assert.equal(created.text, META_REOPEN_DEFAULT_BODY);
  assert.equal(created.deliveryStatus, "failed");
  assert.notEqual(created.text, "Texto del asesor");
  assert.equal(conversation.awaitingClientReply, false);
  assert.equal(conversation.patches.length, 0);
  assert.equal(conversation.isHumanControlled, true);
});

test("cancelar espera limpia el texto pendiente y no borra mensajes", async () => {
  const conversation = makeConversation({
    awaitingClientReply: true,
    pendingOutboundText: "guardado",
    pendingOutboundFrom: "seller",
    pendingOutboundByUserId: "user-1",
    pendingOutboundError: "falló",
  });
  Conversation.findOne = async () => conversation;
  const originalDestroy = Message.destroy;
  Message.destroy = async () => {
    throw new Error("no debe borrar el HSM");
  };

  try {
    const result = await cancelAwaitingClientReply({ ownerUserId: "owner-1", conversationId: "conv-1" });
    assert.equal(result.awaitingClientReply, false);
    assert.equal(result.pendingOutboundText, null);
    assert.equal(result.pendingOutboundFrom, null);
    assert.equal(result.pendingOutboundByUserId, null);
    assert.equal(result.pendingOutboundError, null);
    assert.equal(result.isHumanControlled, true);
  } finally {
    Message.destroy = originalDestroy;
  }
});

test("reenviar con Graph en error mantiene la espera y no crea Message del asesor", async () => {
  const conversation = makeConversation({
    awaitingClientReply: true,
    pendingOutboundText: "Quiero el Swift",
    pendingOutboundFrom: "seller",
  });
  stubMetaChannel(conversation);
  sequelize.transaction = async (work) => work({ LOCK: { UPDATE: "UPDATE" } });
  let creates = 0;
  Message.create = async () => {
    creates += 1;
    return { id: "no" };
  };
  let errorPatch;
  Conversation.update = async (patch, options) => {
    errorPatch = { patch, where: options.where };
    return [1];
  };
  global.fetch = async () => ({
    ok: false,
    status: 400,
    text: async () => JSON.stringify({ error: { message: "algo salió mal", code: 131000 } }),
  });

  const result = await flushAwaitingAdvisorText({ conversationId: "conv-1", ownerUserId: "owner-1" });

  assert.equal(result.flushed, false);
  assert.equal(creates, 0);
  assert.equal(conversation.awaitingClientReply, true);
  assert.equal(conversation.pendingOutboundText, "Quiero el Swift");
  assert.match(errorPatch.patch.pendingOutboundError, /WhatsApp no pudo enviar/);
  assert.equal(errorPatch.patch.pendingOutboundText, "Quiero el Swift");
  assert.equal(errorPatch.patch.pendingOutboundFrom, "seller");
  assert.equal(errorPatch.where.pendingOutboundText, "Quiero el Swift");
  assert.equal(errorPatch.where.pendingOutboundFrom, "sending:seller");
  assert.equal(errorPatch.where.awaitingClientReply, true);
});

test("reenviar limpia la espera solo si el snapshot sigue igual", async () => {
  const conversation = makeConversation({
    awaitingClientReply: true,
    pendingOutboundText: "Quiero el Swift",
    pendingOutboundFrom: "seller",
  });
  stubMetaChannel(conversation);
  sequelize.transaction = async (work) => work({ LOCK: { UPDATE: "UPDATE" } });
  let created;
  Message.create = async (data) => {
    created = { id: "msg-seller", ...data };
    return created;
  };
  let clearUpdate;
  Conversation.update = async (patch, options) => {
    clearUpdate = { patch, where: options?.where };
    return [0];
  };
  global.fetch = async (_url, options) => {
    const body = JSON.parse(String(options.body));
    assert.equal(body.type, "text");
    assert.equal(body.text.body, "Quiero el Swift");
    return { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ id: "wamid.seller" }] }) };
  };

  const result = await flushAwaitingAdvisorText({ conversationId: "conv-1", ownerUserId: "owner-1" });

  assert.equal(result.flushed, true);
  assert.equal(created.from, "seller");
  assert.equal(created.text, "Quiero el Swift");
  assert.equal(created.providerMessageId, "wamid.seller");
  assert.equal(created.deliveryStatus, "sent");
  assert.equal(clearUpdate.where.pendingOutboundText, "Quiero el Swift");
  assert.equal(clearUpdate.where.pendingOutboundFrom, "sending:seller");
  assert.equal(clearUpdate.patch.awaitingClientReply, false);
  assert.equal(conversation.awaitingClientReply, true);
});

test("dos reenvíos simultáneos envían el texto pendiente una sola vez", async () => {
  const conversation = makeConversation({
    awaitingClientReply: true,
    pendingOutboundText: "Quiero el Swift",
    pendingOutboundFrom: "seller",
    pendingOutboundByUserId: "user-1",
  });
  stubMetaChannel(conversation);
  Conversation.update = async (patch) => {
    Object.assign(conversation, patch);
    return [1];
  };
  let locked = false;
  const queue = [];
  sequelize.transaction = async (work) => {
    if (locked) await new Promise((resolve) => queue.push(resolve));
    locked = true;
    try {
      return await work({ LOCK: { UPDATE: "UPDATE" } });
    } finally {
      locked = false;
      const next = queue.shift();
      if (next) next();
    }
  };
  let sends = 0;
  const sendTextMessage = async ({ text, senderRole }) => {
    sends += 1;
    assert.equal(text, "Quiero el Swift");
    assert.equal(senderRole, "seller");
    await new Promise((resolve) => setTimeout(resolve, 40));
    return { id: "msg-seller" };
  };

  const results = await Promise.all([
    flushAwaitingAdvisorText({ conversationId: "conv-1", ownerUserId: "owner-1", sendTextMessage }),
    flushAwaitingAdvisorText({ conversationId: "conv-1", ownerUserId: "owner-1", sendTextMessage }),
  ]);

  assert.equal(sends, 1);
  assert.equal(results.filter((result) => result.flushed).length, 1);
});

test("si se cancela durante el reenvío, un fallo de Graph no revive la espera", async () => {
  const conversation = makeConversation({
    awaitingClientReply: true,
    pendingOutboundText: "Quiero el Swift",
    pendingOutboundFrom: "seller",
    pendingOutboundByUserId: "user-1",
  });
  stubMetaChannel(conversation);
  sequelize.transaction = async (work) => work({ LOCK: { UPDATE: "UPDATE" } });
  Conversation.update = async (patch, options) => {
    const where = options?.where || {};
    const matches = Object.entries(where).every(([key, value]) => conversation[key] === value);
    if (!matches) return [0];
    Object.assign(conversation, patch);
    return [1];
  };
  const sendTextMessage = async () => {
    Object.assign(conversation, {
      awaitingClientReply: false,
      pendingOutboundText: null,
      pendingOutboundFrom: null,
      pendingOutboundByUserId: null,
      pendingOutboundError: null,
    });
    throw new Error("WhatsApp no pudo enviar el mensaje.");
  };

  const result = await flushAwaitingAdvisorText({
    conversationId: "conv-1",
    ownerUserId: "owner-1",
    sendTextMessage,
  });

  assert.equal(result.flushed, false);
  assert.equal(conversation.awaitingClientReply, false);
  assert.equal(conversation.pendingOutboundText, null);
  assert.equal(conversation.pendingOutboundFrom, null);
});
