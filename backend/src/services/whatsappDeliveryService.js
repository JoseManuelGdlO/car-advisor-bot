import { Conversation, Message } from "../models/index.js";

const quietTest = process.env.NODE_ENV === "test";

const DELIVERY_RANK = {
  pending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

const KNOWN_STATUSES = new Set(["pending", "sent", "delivered", "read", "failed"]);

const logDelivery = (message, meta = {}) => {
  if (quietTest) return;
  const tail = Object.entries(meta)
    .filter(([, value]) => value != null && value !== "")
    .map(([key, value]) => `${key}=${value}`)
    .join(" ");
  console.log(tail ? `[wa-cloud] ${message} ${tail}` : `[wa-cloud] ${message}`);
};

/** El acuse no retrocede. `failed` sustituye cualquier estado menos `read`. */
export const nextDeliveryStatus = (current, incoming) => {
  const next = String(incoming || "").trim().toLowerCase();
  const previous = String(current || "").trim().toLowerCase();
  if (!KNOWN_STATUSES.has(next)) return previous || null;
  if (next === "failed") {
    if (previous === "read") return "read";
    return "failed";
  }
  if (previous === "failed" || previous === "read") return previous;
  if (!DELIVERY_RANK.hasOwnProperty(previous)) return next;
  if (DELIVERY_RANK[next] < DELIVERY_RANK[previous]) return previous;
  return next;
};

export const readGraphMessageId = (payload) => {
  const id = payload?.messages?.[0]?.id;
  const text = String(id || "").trim();
  return text || null;
};

export const metaErrorCode = (error) => {
  const code = Number(error?.meta?.code);
  return Number.isFinite(code) ? code : null;
};

const patchMessage = async (message, patch) => {
  if (!message?.id) return;
  if (typeof message.update === "function") {
    await message.update(patch);
    return;
  }
  await Message.update(patch, { where: { id: message.id } });
};

const syncPreviewStatus = async (message, deliveryStatus) => {
  const conversationId = message?.conversationId;
  const text = String(message?.text || "");
  if (!conversationId || !text) return;
  await Conversation.update(
    { lastDeliveryStatus: deliveryStatus },
    { where: { id: conversationId, lastMessage: text } },
  );
};

export const stampCloudDelivery = async (message, payload) => {
  if (!message?.id) return message;
  const providerMessageId = readGraphMessageId(payload);
  const patch = { deliveryStatus: "sent" };
  if (providerMessageId) patch.providerMessageId = providerMessageId;
  await patchMessage(message, patch);
  await syncPreviewStatus(message, "sent");
  return message;
};

export const markCloudDeliveryFailed = async (message, error) => {
  if (!message?.id) return message;
  const deliveryErrorCode = metaErrorCode(error);
  await patchMessage(message, {
    deliveryStatus: "failed",
    deliveryErrorCode,
  });
  await syncPreviewStatus(message, "failed");
  return message;
};

export const applyWhatsappDeliveryStatus = async ({ providerMessageId, status, errorCode } = {}) => {
  const id = String(providerMessageId || "").trim();
  const incoming = String(status || "").trim().toLowerCase();
  if (!id || !KNOWN_STATUSES.has(incoming) || incoming === "pending") {
    return { ok: true, ignored: true };
  }

  const message = await Message.findOne({ where: { providerMessageId: id } });
  if (!message) {
    logDelivery("status miss", { providerMessageId: id, status: incoming });
    return { ok: true, missing: true };
  }

  const resolved = nextDeliveryStatus(message.deliveryStatus, incoming);
  const patch = {};
  if (resolved && resolved !== message.deliveryStatus) patch.deliveryStatus = resolved;
  if (incoming === "failed" && resolved === "failed" && errorCode != null && Number.isFinite(Number(errorCode))) {
    patch.deliveryErrorCode = Number(errorCode);
  }
  if (Object.keys(patch).length === 0) return { ok: true, unchanged: true };

  await patchMessage(message, patch);
  if (patch.deliveryStatus) await syncPreviewStatus(message, patch.deliveryStatus);
  return { ok: true, updated: true, deliveryStatus: patch.deliveryStatus || message.deliveryStatus };
};
