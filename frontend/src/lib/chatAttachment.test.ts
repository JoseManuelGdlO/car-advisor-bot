import { describe, expect, it } from "vitest";
import { parseAttachmentText } from "./chatAttachment";

describe("parseAttachmentText", () => {
  it("lee el marcador sin caption", () => {
    expect(parseAttachmentText("[Imagen] https://cdn.example.com/auto.jpg")).toEqual({
      imageUrl: "https://cdn.example.com/auto.jpg",
      caption: "",
    });
  });

  it("lee el marcador con caption de varias líneas", () => {
    expect(parseAttachmentText("[Imagen] https://cdn.example.com/auto.jpg\nMira este auto\nHoy")).toEqual({
      imageUrl: "https://cdn.example.com/auto.jpg",
      caption: "Mira este auto\nHoy",
    });
  });

  it("sigue mostrando imágenes viejas guardadas como caption y URL", () => {
    expect(parseAttachmentText("Mira este auto\nhttps://cdn.example.com/auto.png?token=1")).toEqual({
      imageUrl: "https://cdn.example.com/auto.png?token=1",
      caption: "Mira este auto",
    });
  });

  it("no trata un enlace normal al final del mensaje como imagen", () => {
    const text = "Las cosas buenas se renuevan!\nVen a visitarnos\nhttps://agencia.example.com/promo";
    expect(parseAttachmentText(text)).toBeNull();
  });
});
