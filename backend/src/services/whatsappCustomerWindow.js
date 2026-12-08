import { Message } from "../models/index.js";

const CUSTOMER_WINDOW_MS = 24 * 60 * 60 * 1000;

/** La ventana de WhatsApp se infiere del último mensaje del cliente. Un mensaje nuestro no la abre. */
export function isWhatsappCustomerWindowOpen(lastClientAt, now = Date.now()) {
  if (!lastClientAt) return false;
  return now - new Date(lastClientAt).getTime() < CUSTOMER_WINDOW_MS;
}

export const findLastClientMessageAt = async (conversationId) => {
  const row = await Message.findOne({
    where: { conversationId, from: "client" },
    order: [["createdAt", "DESC"]],
  });
  return row?.createdAt ?? null;
};
