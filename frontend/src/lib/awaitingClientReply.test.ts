import { describe, expect, it } from "vitest";
import {
  AWAITING_CLIENT_TITLE,
  AWAITING_CLIENT_TOAST,
  AWAITING_FLUSH_ERROR_TITLE,
  SENT_MESSAGE_TOAST,
  awaitingClientBanner,
  isComposerLocked,
  outboundSendToast,
} from "./awaitingClientReply";

describe("isComposerLocked", () => {
  it("bloquea solo cuando el servidor marca la espera", () => {
    expect(isComposerLocked({ awaitingClientReply: true })).toBe(true);
    expect(isComposerLocked({ awaitingClientReply: false })).toBe(false);
    expect(isComposerLocked(null)).toBe(false);
  });
});

describe("outboundSendToast", () => {
  it("distingue el aviso de espera de un envío de sesión", () => {
    expect(outboundSendToast({ outcome: "awaiting_client" })).toBe(AWAITING_CLIENT_TOAST);
    expect(outboundSendToast({ id: "msg-1", text: "Hola" })).toBe(SENT_MESSAGE_TOAST);
  });
});

describe("awaitingClientBanner", () => {
  it("muestra el texto pendiente junto al aviso y no como mensaje enviado", () => {
    expect(
      awaitingClientBanner({
        awaitingClientReply: true,
        pendingOutboundText: "Te escribo por el Swift",
      }),
    ).toEqual({
      title: AWAITING_CLIENT_TITLE,
      pendingText: "Te escribo por el Swift",
    });
  });

  it("cambia el aviso si el reenvío falló", () => {
    expect(
      awaitingClientBanner({
        awaitingClientReply: true,
        pendingOutboundText: "Te escribo por el Swift",
        pendingOutboundError: "WhatsApp no pudo enviar el mensaje.",
      })?.title,
    ).toBe(AWAITING_FLUSH_ERROR_TITLE);
  });

  it("no muestra aviso si no hay espera", () => {
    expect(awaitingClientBanner({ awaitingClientReply: false, pendingOutboundText: "oculto" })).toBeNull();
  });
});
