import { sequelize } from "../config/database.js";
import { ChannelConversationContext, ChannelIntegration, Conversation } from "../models/index.js";
import { ApiError } from "../utils/errors.js";
import { sendConversationTemplateMessage, sendConversationTextMessage } from "./conversationService.js";
import { findLastClientMessageAt, isWhatsappCustomerWindowOpen } from "./whatsappCustomerWindow.js";
import { assertReopenTemplateUsable, getReopenTemplate } from "./whatsappReopenTemplateService.js";

export const AWAITING_CLIENT_BLOCK_MESSAGE =
  "Esperando la respuesta del cliente. Cancela la espera para enviar otro mensaje.";

const ALLOWED_SENDER = new Set(["seller", "assistant", "bot", "system"]);
const SENDING_PREFIX = "sending:";

const sendingMark = (senderRole) => `${SENDING_PREFIX}${senderRole}`;

const isSendingMark = (value) => String(value || "").startsWith(SENDING_PREFIX);

export const clearedAwaitingClientFields = () => ({
  awaitingClientReply: false,
  pendingOutboundText: null,
  pendingOutboundFrom: null,
  pendingOutboundByUserId: null,
  pendingOutboundError: null,
});

const normalizeSender = (senderRole) => (ALLOWED_SENDER.has(senderRole) ? senderRole : "seller");

async function resolveWhatsappProvider({ ownerUserId, conversationId }) {
  const context = await ChannelConversationContext.findOne({
    where: { ownerUserId, conversationId },
    order: [["updatedAt", "DESC"]],
  });
  if (!context?.channelIntegrationId) return { context, provider: null };
  const integration = await ChannelIntegration.findByPk(context.channelIntegrationId);
  const provider = integration?.provider == null || integration.provider === "" ? null : String(integration.provider);
  return { context, provider };
}

export async function sendAdvisorConversationMessage({
  ownerUserId,
  conversationId,
  text,
  senderRole = "seller",
  senderUserId = null,
  sendTextMessage = sendConversationTextMessage,
  sendTemplateMessage = sendConversationTemplateMessage,
  getLastClientAt = findLastClientMessageAt,
  loadReopenTemplate = getReopenTemplate,
} = {}) {
  const normalizedText = String(text || "").trim();
  if (!normalizedText) throw new ApiError(400, "text is required");
  const conversation = await Conversation.findOne({
    where: { id: conversationId, ownerUserId },
  });
  if (!conversation) throw new ApiError(404, "Conversation not found");
  if (conversation.awaitingClientReply) {
    throw new ApiError(409, AWAITING_CLIENT_BLOCK_MESSAGE);
  }

  const channel = String(conversation.channel || "web").toLowerCase();
  const sender = normalizeSender(senderRole);
  const sessionArgs = { ownerUserId, conversationId, text: normalizedText, senderRole: sender };
  if (channel !== "whatsapp") return sendTextMessage(sessionArgs);

  const { provider } = await resolveWhatsappProvider({ ownerUserId, conversationId });
  if (provider !== "meta") return sendTextMessage(sessionArgs);

  const lastClientAt = await getLastClientAt(conversationId);
  if (isWhatsappCustomerWindowOpen(lastClientAt)) return sendTextMessage(sessionArgs);

  const loaded = await loadReopenTemplate({ ownerUserId });
  const template = loaded?.template || null;
  assertReopenTemplateUsable(template);

  const templateMessage = await sendTemplateMessage({
    ownerUserId,
    conversationId,
    templateName: template.name,
    language: template.language,
    persistText: template.body,
    from: "system",
  });
  if (templateMessage?.deliveryStatus !== "sent") {
    throw new ApiError(502, "No se pudo enviar el aviso al cliente. Tu mensaje no se envió.");
  }

  const holdPatch = {
    awaitingClientReply: true,
    pendingOutboundText: normalizedText,
    pendingOutboundFrom: sender,
    pendingOutboundByUserId: senderUserId || null,
    pendingOutboundError: null,
  };
  try {
    await conversation.update(holdPatch);
  } catch (error) {
    console.error("[reopen] no se pudo guardar la espera tras enviar el HSM", error?.message || error);
    throw new ApiError(500, "Se avisó al cliente, pero no se pudo guardar el mensaje pendiente. Inténtalo de nuevo.");
  }

  return {
    outcome: "awaiting_client",
    templateMessage,
    awaitingClientReply: true,
    pendingOutboundText: normalizedText,
  };
}

export async function cancelAwaitingClientReply({ ownerUserId, conversationId }) {
  const conversation = await Conversation.findOne({
    where: { id: conversationId, ownerUserId },
  });
  if (!conversation) throw new ApiError(404, "Conversation not found");
  await conversation.update(clearedAwaitingClientFields());
  return conversation;
}

export async function flushAwaitingAdvisorText({
  conversationId,
  ownerUserId,
  sendTextMessage = sendConversationTextMessage,
} = {}) {
  const snapshot = await sequelize.transaction(async (transaction) => {
    const conv = await Conversation.findOne({
      where: { id: conversationId, ownerUserId },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (!conv?.awaitingClientReply || isSendingMark(conv.pendingOutboundFrom)) return null;
    const text = String(conv.pendingOutboundText || "");
    if (!text.trim()) return null;
    const from = normalizeSender(conv.pendingOutboundFrom);
    const byUserId = conv.pendingOutboundByUserId ?? null;
    const mark = sendingMark(from);
    await conv.update(
      { pendingOutboundFrom: mark, pendingOutboundError: null },
      { transaction },
    );
    return { text, from, byUserId, mark };
  });
  if (!snapshot) return { flushed: false };

  const claimedWhere = {
    id: conversationId,
    ownerUserId,
    awaitingClientReply: true,
    pendingOutboundText: snapshot.text,
    pendingOutboundFrom: snapshot.mark,
  };

  try {
    await sendTextMessage({
      ownerUserId,
      conversationId,
      text: snapshot.text,
      senderRole: snapshot.from,
      recordCloudFailure: false,
    });
  } catch (error) {
    const pendingOutboundError = String(error?.message || "No se pudo reenviar el mensaje.").slice(0, 500);
    await Conversation.update(
      {
        awaitingClientReply: true,
        pendingOutboundText: snapshot.text,
        pendingOutboundFrom: snapshot.from,
        pendingOutboundByUserId: snapshot.byUserId,
        pendingOutboundError,
      },
      { where: claimedWhere },
    );
    return { flushed: false, error };
  }

  await Conversation.update(clearedAwaitingClientFields(), { where: claimedWhere });
  return { flushed: true };
}
