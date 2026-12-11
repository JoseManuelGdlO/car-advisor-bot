import { Op } from "sequelize";
import { ChannelConversationContext, ChannelIntegration, ClientLead, Conversation, Message, Vehicle } from "../models/index.js";
import { ApiError } from "../utils/errors.js";
import { isWithinBotSchedule } from "../utils/botSettings.js";
import {
  buildVehicleMatchIndex,
  formatVehicleDisplayName,
  matchInterestToVehicle,
  normalizeInterestedInLabel,
} from "../utils/dashboardTopProducts.js";
import { channelAllowsAutoReply, normalizeInboundChannel } from "../utils/integrationChannel.js";
import { getOrCreateBotSettings } from "./botSettingsService.js";
import {
  resolveInstagramMetaIntegrationById,
  resolveMetaWhatsappIntegrationById,
  resolveWhatsappConnectIntegrationById,
} from "./integrationResolverService.js";
import { sendInstagramImageMessage, sendInstagramTextMessage } from "./metaInstagramClient.js";
import { sendWhatsappImage, sendWhatsappTemplate, sendWhatsappText } from "./metaWhatsappClient.js";
import { metaErrorCode, readGraphMessageId } from "./whatsappDeliveryService.js";
import { setBotSessionDisabled } from "./botEngineClient.js";
import { sendPushToLeadRecipients } from "./leadNotificationService.js";
import { maybeAssignOnInboundMessage } from "./sellerLeadAssignment.js";
import { runWithWcToken } from "./wcAuthCache.js";
import { wcClient } from "./wcClient.js";
import { isWhatsappChannelId, resolveDisplayPhone } from "../utils/whatsappIdentity.js";

const GENERIC_LEAD_NAMES = new Set(["cliente", "client"]);

/** Fija la hora del primer mensaje del cliente y no la vuelve a mover. */
export const stampFirstClientMessageAt = (current, { isInboundClientMessage, now }) => {
  if (!isInboundClientMessage) return current ?? null;
  if (current) return current;
  return now;
};

const hasUsableCustomerInfo = (c) => {
  if (c == null || typeof c !== "object") return false;
  return Object.values(c).some((v) => v != null && String(v).trim() !== "");
};

export const isGenericLeadName = (name) => {
  const trimmed = String(name || "").trim();
  if (!trimmed) return true;
  return GENERIC_LEAD_NAMES.has(trimmed.toLowerCase());
};

export const isStrongCustomerInfo = (info) => {
  if (info == null || typeof info !== "object") return false;
  const telefono = String(info.telefono || "").trim();
  const email = String(info.email || "").trim();
  return Boolean(telefono || email);
};

export const shouldApplyCustomerName = ({ currentName, customerInfo }) => {
  const incoming = String(customerInfo?.nombre || "").trim();
  if (!incoming) return false;
  return isGenericLeadName(currentName) || isStrongCustomerInfo(customerInfo);
};

export const mergeCustomerInfo = (prevInfo, customerInfo) => {
  const prev = prevInfo && typeof prevInfo === "object" ? prevInfo : {};
  if (!hasUsableCustomerInfo(customerInfo)) return { ...prev };
  const merged = { ...prev, ...customerInfo };
  const prevNombre = String(prev.nombre || "").trim();
  if (!isStrongCustomerInfo(customerInfo) && prevNombre) {
    merged.nombre = prevNombre;
  }
  return merged;
};

const isNonEmptyObject = (o) => o && typeof o === "object" && Object.keys(o).length > 0;

/** Resuelve vehicleId + nombre de display actual a partir del payload del bot. */
export const resolveLeadVehicleInterest = async ({
  ownerUserId,
  selectedCar = "",
  selectedVehicleId = "",
}) => {
  const vehicleId = String(selectedVehicleId || "").trim();
  const cleanedLabel = normalizeInterestedInLabel(selectedCar);

  if (vehicleId) {
    const vehicle = await Vehicle.findOne({
      where: { id: vehicleId, ownerUserId },
      attributes: ["id", "brand", "model", "year"],
      raw: true,
    });
    if (vehicle) {
      return {
        interestedVehicleId: vehicle.id,
        interestedIn: formatVehicleDisplayName(vehicle) || cleanedLabel,
      };
    }
  }

  if (cleanedLabel) {
    const vehicles = await Vehicle.findAll({
      where: { ownerUserId },
      attributes: ["id", "brand", "model", "year"],
      raw: true,
    });
    const matched = matchInterestToVehicle(cleanedLabel, buildVehicleMatchIndex(vehicles));
    if (matched) {
      return {
        interestedVehicleId: matched.id,
        interestedIn: formatVehicleDisplayName(matched) || cleanedLabel,
      };
    }
    return { interestedVehicleId: null, interestedIn: cleanedLabel };
  }

  return null;
};

export const ELIMINATED_LEAD_STATUS = "eliminated";

const visibleLeadStatusWhere = () => ({ status: { [Op.ne]: ELIMINATED_LEAD_STATUS } });

/** Decide si crear, reactivar o reutilizar un lead al recibir evento conversacional. */
export const resolveLeadUpsertOutcome = (
  existing,
  { inboundChannel, customerInfo, isInboundClientMessage, normalizedMessage },
) => {
  if (!existing) return { kind: "create" };
  if (existing.status === ELIMINATED_LEAD_STATUS) {
    const nameFromInfo = shouldApplyCustomerName({ currentName: existing.name, customerInfo })
      ? String(customerInfo.nombre).trim()
      : "";
    return {
      kind: "reactivate",
      patch: {
        status: "lead",
        channel: inboundChannel,
        ...(nameFromInfo ? { name: nameFromInfo } : {}),
        ...(isInboundClientMessage
          ? { lastMessage: normalizedMessage, lastMessageAt: new Date() }
          : {}),
      },
    };
  }
  return { kind: "use_existing" };
};

/** Calcula displayPhone para crear/actualizar lead sin sobrescribir con valores vacíos. */
export const buildLeadDisplayPhoneUpdate = ({ displayPhone, channelUserId, customerTelefono, existingDisplayPhone }) => {
  const incoming = resolveDisplayPhone({
    fromPhone: displayPhone,
    channelId: channelUserId,
    customerTelefono,
  });
  if (!incoming) return {};
  return { displayPhone: incoming };
};

export const upsertConversationEvent = async ({
  ownerUserId,
  userId,
  displayPhone = null,
  platform,
  message,
  from = "client",
  selectedCar = "",
  selectedVehicleId = "",
  customerInfo = {},
  financingSelection = {},
  promotionSelection = {},
  purchasePreferences = {},
  contactMethod = null,
  deliveryStatus = null,
}) => {
  // Servicio compartido que centraliza reglas de persistencia y auto-reply por canal.
  if (!ownerUserId) throw new ApiError(500, "owner user is not configured");
  const inboundChannel = normalizeInboundChannel(platform || "web");
  const messageFrom = String(from || "client").trim().toLowerCase();
  const normalizedUserId = String(userId || "").trim();
  const normalizedMessage = String(message || "").trim();
  const normalizedFrom = ["client", "bot", "seller", "user", "assistant", "system"].includes(messageFrom) ? messageFrom : "client";
  const isInboundClientMessage = normalizedFrom === "client" || normalizedFrom === "user";
  const normalizedContactMethod = ["whatsapp", "call", "appointment"].includes(
    String(contactMethod || "").trim().toLowerCase(),
  )
    ? String(contactMethod).trim().toLowerCase()
    : null;

  if (!normalizedUserId) throw new ApiError(400, "user_id is required");
  if (!normalizedMessage) throw new ApiError(400, "message is required");

  const botSettings = await getOrCreateBotSettings(ownerUserId);
  const scheduleOk = isWithinBotSchedule({
    isEnabled: botSettings.isEnabled,
    timezone: botSettings.timezone,
    weeklySchedule: botSettings.weeklySchedule,
  });
  const integrationOk = await channelAllowsAutoReply(ownerUserId, inboundChannel);
  const shouldAutoReply = scheduleOk && integrationOk;

  const contactDigits = customerInfo?.telefono != null && String(customerInfo.telefono).trim() ? String(customerInfo.telefono).trim() : "";
  const leadPhoneKeys = [normalizedUserId];
  if (contactDigits && contactDigits !== normalizedUserId) leadPhoneKeys.push(contactDigits);

  const resolvedDisplayPhone = resolveDisplayPhone({
    fromPhone: displayPhone,
    channelId: normalizedUserId,
    customerTelefono: contactDigits,
  });

  let lead = null;
  const existingContext = await ChannelConversationContext.findOne({
    where: {
      ownerUserId,
      externalUserId: normalizedUserId,
      channel: inboundChannel,
    },
    order: [["updatedAt", "DESC"]],
  });
  if (existingContext?.clientLeadId) {
    lead = await ClientLead.findOne({
      where: { id: existingContext.clientLeadId, ownerUserId, ...visibleLeadStatusWhere() },
    });
  }
  if (!lead) {
    lead = await ClientLead.findOne({
      where: { ownerUserId, phone: { [Op.in]: leadPhoneKeys }, ...visibleLeadStatusWhere() },
    });
  }
  if (!lead) {
    lead = await ClientLead.create({
      ownerUserId,
      name: (customerInfo?.nombre && String(customerInfo.nombre).trim()) || "Cliente",
      phone: normalizedUserId,
      displayPhone: resolvedDisplayPhone,
      channel: inboundChannel,
      contactMethod: normalizedContactMethod,
      interestedIn: selectedCar || "",
      status: "lead",
      lastMessage: isInboundClientMessage ? normalizedMessage : "",
      lastMessageAt: isInboundClientMessage ? new Date() : null,
    });
  } else {
    const leadOutcome = resolveLeadUpsertOutcome(lead, {
      inboundChannel,
      customerInfo,
      isInboundClientMessage,
      normalizedMessage,
    });
    if (leadOutcome.kind === "reactivate") {
      await lead.update(leadOutcome.patch);
      await lead.reload();
    }
  }

  const resolvedInterest = await resolveLeadVehicleInterest({
    ownerUserId,
    selectedCar,
    selectedVehicleId,
  });

  let currentNotes;
  try {
    currentNotes = lead.notes ? JSON.parse(String(lead.notes)) : {};
  } catch {
    currentNotes = {};
  }
  const prevInfo =
    currentNotes && typeof currentNotes === "object" && currentNotes.customer_info && typeof currentNotes.customer_info === "object"
      ? currentNotes.customer_info
      : {};
  let mergedCustomerInfo = mergeCustomerInfo(prevInfo, customerInfo);
  if (String(lead.phone) !== String(normalizedUserId)) {
    const previousPhone = String(lead.phone);
    if (previousPhone && !isWhatsappChannelId(previousPhone) && !String(mergedCustomerInfo.telefono || "").trim()) {
      mergedCustomerInfo = { ...mergedCustomerInfo, telefono: previousPhone };
    }
  }
  const prevFinancing =
    currentNotes && typeof currentNotes === "object" && currentNotes.financing_selection && typeof currentNotes.financing_selection === "object"
      ? currentNotes.financing_selection
      : {};
  const mergedFinancing = isNonEmptyObject(financingSelection) ? { ...prevFinancing, ...financingSelection } : { ...prevFinancing };
  const prevPromotion =
    currentNotes && typeof currentNotes === "object" && currentNotes.promotion_selection && typeof currentNotes.promotion_selection === "object"
      ? currentNotes.promotion_selection
      : {};
  const mergedPromotion = isNonEmptyObject(promotionSelection) ? { ...prevPromotion, ...promotionSelection } : { ...prevPromotion };
  const prevPurchasePreferences =
    currentNotes && typeof currentNotes === "object" && currentNotes.purchase_preferences && typeof currentNotes.purchase_preferences === "object"
      ? currentNotes.purchase_preferences
      : {};
  const mergedPurchasePreferences = isNonEmptyObject(purchasePreferences)
    ? { ...prevPurchasePreferences, ...purchasePreferences }
    : { ...prevPurchasePreferences };
  const mergedNotes = {
    ...currentNotes,
    ...(Object.keys(mergedCustomerInfo).length ? { customer_info: mergedCustomerInfo } : {}),
    ...(Object.keys(mergedFinancing).length ? { financing_selection: mergedFinancing } : {}),
    ...(Object.keys(mergedPromotion).length ? { promotion_selection: mergedPromotion } : {}),
    ...(Object.keys(mergedPurchasePreferences).length ? { purchase_preferences: mergedPurchasePreferences } : {}),
  };
  const leadFieldUpdates = {
    interestedIn: resolvedInterest?.interestedIn || lead.interestedIn,
    lastMessage: isInboundClientMessage ? normalizedMessage : lead.lastMessage,
    lastMessageAt: isInboundClientMessage ? new Date() : lead.lastMessageAt,
    notes: Object.keys(mergedNotes).length ? JSON.stringify(mergedNotes) : lead.notes,
  };
  // Solo actualizar cuando hay ID resuelto; un follow-up con texto sin match
  // no debe borrar un interestedVehicleId capturado antes.
  if (resolvedInterest?.interestedVehicleId) {
    leadFieldUpdates.interestedVehicleId = resolvedInterest.interestedVehicleId;
  }
  if (normalizedContactMethod) leadFieldUpdates.contactMethod = normalizedContactMethod;
  if (String(lead.phone) !== String(normalizedUserId)) leadFieldUpdates.phone = normalizedUserId;
  if (resolvedDisplayPhone) leadFieldUpdates.displayPhone = resolvedDisplayPhone;
  if (shouldApplyCustomerName({ currentName: lead.name, customerInfo })) {
    leadFieldUpdates.name = String(customerInfo.nombre).trim();
  }
  await lead.update(leadFieldUpdates);

  const [conv] = await Conversation.findOrCreate({
    where: { ownerUserId, clientLeadId: lead.id },
    defaults: {
      ownerUserId,
      clientLeadId: lead.id,
      channel: inboundChannel,
      lastMessage: isInboundClientMessage ? normalizedMessage : "",
      lastTime: isInboundClientMessage ? new Date() : null,
      unread: 0,
    },
  });
  const isHumanControlled = Boolean(conv.isHumanControlled);
  const isSystemMessage = normalizedFrom === "system";
  const isAssistantMessage = normalizedFrom === "assistant" || normalizedFrom === "bot";
  const shouldUpdatePreview = isInboundClientMessage || isSystemMessage || isAssistantMessage;
  const outboundDelivery = isAssistantMessage ? deliveryStatus || null : null;
  const previewDelivery = !shouldUpdatePreview
    ? conv.lastDeliveryStatus ?? null
    : isInboundClientMessage || isSystemMessage
      ? null
      : outboundDelivery;
  const inboundAt = new Date();
  const firstClientMessageAt = stampFirstClientMessageAt(conv.firstClientMessageAt, {
    isInboundClientMessage,
    now: inboundAt,
  });
  await conv.update({
    lastMessage: shouldUpdatePreview ? normalizedMessage : conv.lastMessage,
    lastTime: shouldUpdatePreview ? inboundAt : conv.lastTime,
    lastDeliveryStatus: previewDelivery,
    ...(isInboundClientMessage && !conv.firstClientMessageAt ? { firstClientMessageAt } : {}),
  });

  const createdMessage = await Message.create({
    ownerUserId,
    conversationId: conv.id,
    from: normalizedFrom,
    text: normalizedMessage,
    platform: inboundChannel,
    phone: normalizedUserId,
    time: new Date().toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" }),
    deliveryStatus: outboundDelivery,
  });

  if (isInboundClientMessage) {
    try {
      const pushPhone = String(lead.displayPhone || resolvedDisplayPhone || "Cliente").trim() || "Cliente";
      await sendPushToLeadRecipients({
        ownerUserId,
        lead,
        title: `${pushPhone} mandó un mensaje`,
        body: `${lead.name || "Cliente"}: ${normalizedMessage.slice(0, 140)}`,
        data: {
          type: "chat_intent",
          notification_kind: "new_inbound_message",
          conversationId: conv.id,
        },
      });
    } catch {
      // Non-blocking push side effect.
    }
    try {
      await maybeAssignOnInboundMessage({
        isInboundClientMessage,
        settings: botSettings,
        lead,
        ownerUserId,
      });
    } catch (error) {
      console.error(
        `[auto-assign] inbound failed owner=${ownerUserId} lead=${lead?.id}`,
        error?.message || error,
      );
    }
  }

  let suppressedReason;
  if (!shouldAutoReply) {
    if (!scheduleOk) suppressedReason = "schedule_or_disabled";
    else if (!integrationOk) suppressedReason = "integration";
  }

  return {
    conversationId: conv.id,
    clientId: lead.id,
    clientName: lead.name || "",
    clientDisplayPhone: lead.displayPhone || "",
    customerInfo: mergedCustomerInfo,
    shouldAutoReply: shouldAutoReply && !isHumanControlled,
    botSuppressed: !shouldAutoReply || isHumanControlled,
    suppressedReason: isHumanControlled ? "human_control" : suppressedReason,
    ownerUserId,
    message: createdMessage,
  };
};

const formatMessageTime = () => new Date().toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });

const getOwnedConversation = async ({ ownerUserId, conversationId }) => {
  const conv = await Conversation.findOne({
    where: { id: conversationId, ownerUserId },
    include: [{ model: ClientLead, as: "client" }],
  });
  if (!conv) throw new ApiError(404, "Conversation not found");
  return conv;
};

const getConversationContext = async ({ ownerUserId, conversationId }) => {
  return ChannelConversationContext.findOne({
    where: { ownerUserId, conversationId },
    order: [["updatedAt", "DESC"]],
  });
};

const ALLOWED_OUTBOUND_FROM = new Set(["seller", "assistant", "bot", "system"]);

const persistOutboundMessage = async ({
  ownerUserId,
  conversationId,
  channel,
  text,
  phone,
  from = "seller",
  providerMessageId = null,
  deliveryStatus = null,
  deliveryErrorCode = null,
}) => {
  const sender = ALLOWED_OUTBOUND_FROM.has(from) ? from : "seller";
  const msg = await Message.create({
    ownerUserId,
    conversationId,
    from: sender,
    text: String(text || "").trim(),
    platform: channel,
    phone: String(phone || "").trim() || null,
    time: formatMessageTime(),
    providerMessageId,
    deliveryStatus,
    deliveryErrorCode,
  });
  await Conversation.update(
    {
      lastMessage: msg.text,
      lastTime: new Date(),
      lastDeliveryStatus: deliveryStatus,
    },
    { where: { id: conversationId, ownerUserId } }
  );
  return msg;
};

const captureCloudSend = async (send) => {
  try {
    const payload = await send();
    return {
      providerMessageId: readGraphMessageId(payload),
      deliveryStatus: "sent",
      deliveryErrorCode: null,
    };
  } catch (error) {
    return {
      error,
      providerMessageId: null,
      deliveryStatus: "failed",
      deliveryErrorCode: metaErrorCode(error),
    };
  }
};

const persistCloudFailure = async (error, persisted) => {
  await persistOutboundMessage({
    ...persisted,
    providerMessageId: null,
    deliveryStatus: "failed",
    deliveryErrorCode: metaErrorCode(error),
  });
  throw error;
};

export const sendConversationTextMessage = async ({
  ownerUserId,
  conversationId,
  text,
  senderRole = "seller",
  recordCloudFailure = true,
}) => {
  const normalizedText = String(text || "").trim();
  if (!normalizedText) throw new ApiError(400, "text is required");
  const conversation = await getOwnedConversation({ ownerUserId, conversationId });
  const context = await getConversationContext({ ownerUserId, conversationId });
  const channel = String(conversation.channel || "web").toLowerCase();
  const recipient = String(context?.externalUserId || conversation.client?.phone || "").trim();
  if (!recipient) throw new ApiError(400, "Conversation recipient is not available");

  let cloudDelivery = null;
  if (channel === "whatsapp") {
    if (!context?.channelIntegrationId) throw new ApiError(400, "Conversation is missing WhatsApp integration context");
    const integration = await ChannelIntegration.findByPk(context.channelIntegrationId);
    if (integration?.provider === "meta") {
      const { credentials } = await resolveMetaWhatsappIntegrationById({
        ownerUserId,
        integrationId: integration.id,
      });
      cloudDelivery = await captureCloudSend(() =>
        sendWhatsappText({
          phoneNumberId: credentials.phoneNumberId,
          accessToken: credentials.accessToken,
          to: recipient,
          text: normalizedText,
        }),
      );
    } else {
      const { credentials } = await resolveWhatsappConnectIntegrationById({
        ownerUserId,
        integrationId: context.channelIntegrationId,
      });
      await runWithWcToken(() =>
        wcClient.sendMessageWithRetry({
          deviceId: context.deviceId || credentials.deviceId,
          to: recipient,
          type: "text",
          text: normalizedText,
          tenantId: context.tenantId || credentials.tenantId,
        })
      );
    }
  } else if (channel === "instagram") {
    if (!context?.channelIntegrationId) throw new ApiError(400, "Conversation is missing Instagram integration context");
    const { credentials } = await resolveInstagramMetaIntegrationById({
      ownerUserId,
      integrationId: context.channelIntegrationId,
    });
    await sendInstagramTextMessage({
      pageId: credentials.pageId,
      pageAccessToken: credentials.pageAccessToken,
      recipientIgsid: recipient,
      text: normalizedText,
    });
  } else {
    throw new ApiError(400, `Outbound send is not supported for channel: ${channel}`);
  }

  const persisted = {
    ownerUserId,
    conversationId,
    channel,
    text: normalizedText,
    phone: recipient,
    from: senderRole,
  };
  if (cloudDelivery?.error) {
    if (!recordCloudFailure) throw cloudDelivery.error;
    return persistCloudFailure(cloudDelivery.error, persisted);
  }
  return persistOutboundMessage({
    ...persisted,
    providerMessageId: cloudDelivery?.providerMessageId ?? null,
    deliveryStatus: cloudDelivery?.deliveryStatus ?? null,
    deliveryErrorCode: cloudDelivery?.deliveryErrorCode ?? null,
  });
};

export const sendConversationTemplateMessage = async ({
  ownerUserId,
  conversationId,
  templateName,
  language,
  persistText,
  from = "assistant",
}) => {
  const conversation = await getOwnedConversation({ ownerUserId, conversationId });
  const context = await getConversationContext({ ownerUserId, conversationId });
  const channel = String(conversation.channel || "web").toLowerCase();
  const recipient = String(context?.externalUserId || conversation.client?.phone || "").trim();
  if (!recipient) throw new ApiError(400, "Conversation recipient is not available");

  if (channel !== "whatsapp") {
    throw new ApiError(400, "Las plantillas HSM solo aplican a WhatsApp Cloud API.");
  }
  if (!context?.channelIntegrationId) {
    throw new ApiError(400, "Conversation is missing WhatsApp integration context");
  }
  const integration = await ChannelIntegration.findByPk(context.channelIntegrationId);
  if (integration?.provider !== "meta") {
    throw new ApiError(400, "Las plantillas HSM solo aplican a WhatsApp Cloud API.");
  }

  const { credentials } = await resolveMetaWhatsappIntegrationById({
    ownerUserId,
    integrationId: integration.id,
  });
  const cloudDelivery = await captureCloudSend(() =>
    sendWhatsappTemplate({
      phoneNumberId: credentials.phoneNumberId,
      accessToken: credentials.accessToken,
      to: recipient,
      name: templateName,
      language,
    }),
  );

  const persisted = {
    ownerUserId,
    conversationId,
    channel,
    text: persistText,
    phone: recipient,
    from,
  };
  if (cloudDelivery.error) return persistCloudFailure(cloudDelivery.error, persisted);
  return persistOutboundMessage({
    ...persisted,
    providerMessageId: cloudDelivery.providerMessageId,
    deliveryStatus: cloudDelivery.deliveryStatus,
    deliveryErrorCode: cloudDelivery.deliveryErrorCode,
  });
};

export const sendConversationAttachmentMessage = async ({
  ownerUserId,
  conversationId,
  imageUrl,
  caption,
}) => {
  const url = String(imageUrl || "").trim();
  if (!url) throw new ApiError(400, "imageUrl is required");
  const conversation = await getOwnedConversation({ ownerUserId, conversationId });
  const context = await getConversationContext({ ownerUserId, conversationId });
  const channel = String(conversation.channel || "web").toLowerCase();
  const recipient = String(context?.externalUserId || conversation.client?.phone || "").trim();
  if (!recipient) throw new ApiError(400, "Conversation recipient is not available");
  const normalizedCaption = String(caption || "").trim();
  let cloudDelivery = null;

  if (channel === "whatsapp") {
    if (!context?.channelIntegrationId) throw new ApiError(400, "Conversation is missing WhatsApp integration context");
    const integration = await ChannelIntegration.findByPk(context.channelIntegrationId);
    if (integration?.provider === "meta") {
      const { credentials } = await resolveMetaWhatsappIntegrationById({
        ownerUserId,
        integrationId: integration.id,
      });
      cloudDelivery = await captureCloudSend(() =>
        sendWhatsappImage({
          phoneNumberId: credentials.phoneNumberId,
          accessToken: credentials.accessToken,
          to: recipient,
          imageUrl: url,
          ...(normalizedCaption ? { caption: normalizedCaption } : {}),
        }),
      );
    } else {
      const { credentials } = await resolveWhatsappConnectIntegrationById({
        ownerUserId,
        integrationId: context.channelIntegrationId,
      });
      await runWithWcToken(() =>
        wcClient.sendMessageWithRetry({
          deviceId: context.deviceId || credentials.deviceId,
          to: recipient,
          type: "image",
          imageUrl: url,
          ...(normalizedCaption ? { caption: normalizedCaption } : {}),
          tenantId: context.tenantId || credentials.tenantId,
        })
      );
    }
  } else if (channel === "instagram") {
    if (!context?.channelIntegrationId) throw new ApiError(400, "Conversation is missing Instagram integration context");
    const { credentials } = await resolveInstagramMetaIntegrationById({
      ownerUserId,
      integrationId: context.channelIntegrationId,
    });
    await sendInstagramImageMessage({
      pageId: credentials.pageId,
      pageAccessToken: credentials.pageAccessToken,
      recipientIgsid: recipient,
      imageUrl: url,
      caption: normalizedCaption,
    });
    if (normalizedCaption) {
      await sendInstagramTextMessage({
        pageId: credentials.pageId,
        pageAccessToken: credentials.pageAccessToken,
        recipientIgsid: recipient,
        text: normalizedCaption,
      });
    }
  } else {
    throw new ApiError(400, `Outbound attachment is not supported for channel: ${channel}`);
  }

  const storedText = normalizedCaption ? `[Imagen] ${url}\n${normalizedCaption}` : `[Imagen] ${url}`;
  const persisted = {
    ownerUserId,
    conversationId,
    channel,
    text: storedText,
    phone: recipient,
  };
  if (cloudDelivery?.error) return persistCloudFailure(cloudDelivery.error, persisted);
  return persistOutboundMessage({
    ...persisted,
    providerMessageId: cloudDelivery?.providerMessageId ?? null,
    deliveryStatus: cloudDelivery?.deliveryStatus ?? null,
    deliveryErrorCode: cloudDelivery?.deliveryErrorCode ?? null,
  });
};

/** Elimina financing_selection, promotion_selection y purchase_preferences de notes; conserva customer_info. */
export const buildNotesWithoutCommercialSelections = (notes) => {
  const emptyResult = { notes: null, hadFinancing: false, hadPromotion: false, hadPurchasePreferences: false };
  if (!notes) return emptyResult;
  let parsed;
  try {
    parsed = JSON.parse(String(notes));
  } catch {
    return emptyResult;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return emptyResult;

  const hadFinancing = Boolean(isNonEmptyObject(parsed.financing_selection));
  const hadPromotion = Boolean(isNonEmptyObject(parsed.promotion_selection));
  const hadPurchasePreferences = Boolean(isNonEmptyObject(parsed.purchase_preferences));
  const nextNotes = { ...parsed };
  delete nextNotes.financing_selection;
  delete nextNotes.promotion_selection;
  delete nextNotes.purchase_preferences;

  const keys = Object.keys(nextNotes);
  return {
    notes: keys.length > 0 ? JSON.stringify(nextNotes) : null,
    hadFinancing,
    hadPromotion,
    hadPurchasePreferences,
  };
};

const findConversationForExternalUser = async ({ ownerUserId, userId, platform }) => {
  const inboundChannel = normalizeInboundChannel(platform || "web");
  const normalizedUserId = String(userId || "").trim();
  if (!normalizedUserId) return null;

  const context = await ChannelConversationContext.findOne({
    where: {
      ownerUserId,
      externalUserId: normalizedUserId,
      channel: inboundChannel,
    },
    order: [["updatedAt", "DESC"]],
  });
  if (context?.conversationId) {
    const conv = await Conversation.findOne({
      where: { id: context.conversationId, ownerUserId },
    });
    if (conv) return conv;
  }

  const lead = await ClientLead.findOne({
    where: { ownerUserId, phone: normalizedUserId },
  });
  if (!lead) return null;

  const convByChannel = await Conversation.findOne({
    where: { ownerUserId, clientLeadId: lead.id, channel: inboundChannel },
    order: [["updatedAt", "DESC"]],
  });
  if (convByChannel) return convByChannel;

  return Conversation.findOne({
    where: { ownerUserId, clientLeadId: lead.id },
    order: [["updatedAt", "DESC"]],
  });
};

const findLeadForExternalUser = async ({ ownerUserId, userId, platform }) => {
  const conv = await findConversationForExternalUser({ ownerUserId, userId, platform });
  if (conv?.clientLeadId) {
    const lead = await ClientLead.findOne({
      where: { id: conv.clientLeadId, ownerUserId, ...visibleLeadStatusWhere() },
    });
    if (lead) return lead;
  }

  const normalizedUserId = String(userId || "").trim();
  if (!normalizedUserId) return null;

  return ClientLead.findOne({
    where: { ownerUserId, phone: normalizedUserId, ...visibleLeadStatusWhere() },
  });
};

/** Reactiva el bot en CRM tras reset de sesion (revierte handoff de lead_capture). */
export const releaseBotControlForExternalUser = async ({ ownerUserId, userId, platform }) => {
  if (!ownerUserId) throw new ApiError(500, "owner user is not configured");
  const inboundChannel = normalizeInboundChannel(platform || "web");
  const normalizedUserId = String(userId || "").trim();
  if (!normalizedUserId) {
    return { released: false, conversationId: null };
  }

  const conv = await findConversationForExternalUser({
    ownerUserId,
    userId: normalizedUserId,
    platform: inboundChannel,
  });
  if (!conv) {
    return { released: false, conversationId: null };
  }
  if (!conv.isHumanControlled) {
    return { released: false, conversationId: conv.id };
  }

  await conv.update({
    isHumanControlled: false,
    handoffAt: null,
    handoffByUserId: null,
  });
  await setBotSessionDisabled({
    userId: normalizedUserId,
    platform: inboundChannel,
    botDisabled: false,
  });

  return { released: true, conversationId: conv.id };
};

/** Limpia vehiculo de interes, financiamiento, promocion y preferencias de compra del lead CRM. */
export const clearLeadCommercialAssociationsForExternalUser = async ({ ownerUserId, userId, platform }) => {
  const defaultDetails = { vehicle: false, financing: false, promotion: false, purchasePreferences: false };
  const emptyResult = { cleared: false, clientLeadId: null, details: defaultDetails };

  if (!ownerUserId) throw new ApiError(500, "owner user is not configured");
  const inboundChannel = normalizeInboundChannel(platform || "web");
  const normalizedUserId = String(userId || "").trim();
  if (!normalizedUserId) return emptyResult;

  const lead = await findLeadForExternalUser({
    ownerUserId,
    userId: normalizedUserId,
    platform: inboundChannel,
  });
  if (!lead) return emptyResult;

  const hadVehicle =
    Boolean(String(lead.interestedIn || "").trim()) || Boolean(String(lead.interestedVehicleId || "").trim());
  const { notes: newNotes, hadFinancing, hadPromotion, hadPurchasePreferences } =
    buildNotesWithoutCommercialSelections(lead.notes);
  const hadAnything = hadVehicle || hadFinancing || hadPromotion || hadPurchasePreferences;
  if (!hadAnything) {
    return { cleared: false, clientLeadId: lead.id, details: defaultDetails };
  }

  await lead.update({
    interestedIn: "",
    interestedVehicleId: null,
    notes: newNotes,
  });

  return {
    cleared: true,
    clientLeadId: lead.id,
    details: {
      vehicle: hadVehicle,
      financing: hadFinancing,
      promotion: hadPromotion,
      purchasePreferences: hadPurchasePreferences,
    },
  };
};
