export const AWAITING_CLIENT_TITLE = "Esperando a que el cliente responda.";
export const AWAITING_FLUSH_ERROR_TITLE =
  "No se pudo reenviar el mensaje. Se reintentará cuando el cliente escriba.";
export const AWAITING_CLIENT_TOAST =
  "Se envió un aviso al cliente. Tu mensaje se entregará cuando responda.";
export const SENT_MESSAGE_TOAST = "Mensaje enviado.";
export const CANCEL_AWAITING_TOAST = "Espera cancelada. El mensaje no se envió.";

type AwaitingConversation = {
  awaitingClientReply?: boolean;
  pendingOutboundText?: string | null;
  pendingOutboundError?: string | null;
} | null | undefined;

export function isComposerLocked(conversation: AwaitingConversation) {
  return conversation?.awaitingClientReply === true;
}

export function outboundSendToast(result: { outcome?: string } | null | undefined) {
  if (result?.outcome === "awaiting_client") return AWAITING_CLIENT_TOAST;
  return SENT_MESSAGE_TOAST;
}

export function awaitingClientBanner(conversation: AwaitingConversation) {
  if (!isComposerLocked(conversation)) return null;
  const error = String(conversation?.pendingOutboundError || "").trim();
  return {
    title: error ? AWAITING_FLUSH_ERROR_TITLE : AWAITING_CLIENT_TITLE,
    pendingText: String(conversation?.pendingOutboundText || ""),
  };
}
