import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { env } from "../config/env.js";
import { ApiError } from "../utils/errors.js";
import { storeInboundWhatsappImage } from "./whatsappInboundImageStore.js";

const originalPublicUrl = process.env.BACKEND_PUBLIC_URL;
const originalGraphVersion = env.meta.graphApiVersion;

const jsonResponse = (body, { status = 200, url = "" } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  url,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
  arrayBuffer: async () => new ArrayBuffer(0),
});

const bytesResponse = (bytes, url) => ({
  ok: true,
  status: 200,
  url,
  headers: { get: (name) => (String(name).toLowerCase() === "content-length" ? String(bytes.length) : null) },
  arrayBuffer: async () => Uint8Array.from(bytes).buffer,
  text: async () => "",
});

test.beforeEach(() => {
  env.meta.graphApiVersion = "v21.0";
  process.env.BACKEND_PUBLIC_URL = "https://api.example.com";
});

test.afterEach(() => {
  env.meta.graphApiVersion = originalGraphVersion;
  if (originalPublicUrl == null) delete process.env.BACKEND_PUBLIC_URL;
  else process.env.BACKEND_PUBLIC_URL = originalPublicUrl;
});

test("descarga el media id y lo guarda con URL pública https", async () => {
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-img-"));
  const payload = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const calls = [];
  const mediaUrl = "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1";

  try {
    const stored = await storeInboundWhatsappImage({
      mediaId: "media-1",
      mimeType: "image/png",
      accessToken: "tok",
      uploadDir,
      fetchImpl: async (url, options) => {
        calls.push({ url: String(url), authorization: options?.headers?.Authorization });
        if (String(url).includes("graph.facebook.com")) {
          return jsonResponse(
            { url: mediaUrl, mime_type: "image/jpeg", file_size: payload.length, id: "media-1" },
            { url: String(url) }
          );
        }
        return bytesResponse(payload, mediaUrl);
      },
    });

    assert.equal(calls[0].url, "https://graph.facebook.com/v21.0/media-1");
    assert.equal(calls[0].authorization, "Bearer tok");
    assert.equal(calls[1].url, mediaUrl);
    assert.equal(calls[1].authorization, "Bearer tok");
    assert.match(stored.publicUrl, /^https:\/\/api\.example\.com\/uploads\/autobot\/\d+-[a-z0-9]+\.jpg$/);
    assert.equal(stored.publicUrl.endsWith(stored.filename), true);
    assert.deepEqual(fs.readFileSync(path.join(uploadDir, stored.filename)), payload);
  } finally {
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }
});

test("rechaza una URL cuyo host no es de Meta", async () => {
  let downloads = 0;
  await assert.rejects(
    () =>
      storeInboundWhatsappImage({
        mediaId: "media-1",
        accessToken: "tok",
        fetchImpl: async (url) => {
          if (String(url).includes("graph.facebook.com")) {
            return jsonResponse({
              url: "https://evil.example.com/a.jpg",
              mime_type: "image/jpeg",
              file_size: 4,
            });
          }
          downloads += 1;
          throw new Error("no debía descargar");
        },
      }),
    (error) => error instanceof ApiError && error.status === 502
  );
  assert.equal(downloads, 0);
});

test("rechaza un mime que no es imagen", async () => {
  let downloads = 0;
  await assert.rejects(
    () =>
      storeInboundWhatsappImage({
        mediaId: "media-1",
        mimeType: "image/jpeg",
        accessToken: "tok",
        fetchImpl: async (url) => {
          if (String(url).includes("graph.facebook.com")) {
            return jsonResponse({
              url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1",
              mime_type: "application/pdf",
              file_size: 4,
            });
          }
          downloads += 1;
          throw new Error("no debía descargar");
        },
      }),
    (error) => error instanceof ApiError && error.status === 415
  );
  assert.equal(downloads, 0);
});

test("rechaza un body mayor a 5 MB", async () => {
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-img-"));
  const mediaUrl = "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1";
  const big = Buffer.alloc(5 * 1024 * 1024 + 1, 1);

  try {
    await assert.rejects(
      () =>
        storeInboundWhatsappImage({
          mediaId: "media-1",
          accessToken: "tok",
          uploadDir,
          fetchImpl: async (url) => {
            if (String(url).includes("graph.facebook.com")) {
              return jsonResponse({ url: mediaUrl, mime_type: "image/jpeg", file_size: 4 });
            }
            return bytesResponse(big, mediaUrl);
          },
        }),
      (error) => error instanceof ApiError && error.status === 413
    );
    assert.equal(fs.readdirSync(uploadDir).length, 0);
  } finally {
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }
});

test("sin token no llama a Graph", async () => {
  let called = 0;
  await assert.rejects(
    () =>
      storeInboundWhatsappImage({
        mediaId: "media-1",
        accessToken: "  ",
        fetchImpl: async () => {
          called += 1;
          throw new Error("no debía llamar");
        },
      }),
    (error) => error instanceof ApiError && error.status === 400
  );
  assert.equal(called, 0);
});
