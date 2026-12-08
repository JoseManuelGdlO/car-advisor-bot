import fs from "node:fs";
import path from "node:path";
import { env } from "../config/env.js";
import { ApiError } from "../utils/errors.js";
import { normalizePublicImageUrl } from "../utils/publicUrl.js";

const MAX_BYTES = 5 * 1024 * 1024;
const MEDIA_DOWNLOAD_TIMEOUT_MS = 20_000;

const MIME_EXT = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

const asTrimmed = (value) => String(value ?? "").trim();

const graphMediaUrl = (mediaId) => {
  const version = String(env.meta.graphApiVersion || "v21.0").replace(/^\/+|\/+$/g, "");
  return `https://graph.facebook.com/${version}/${encodeURIComponent(mediaId)}`;
};

const isAllowedMediaHost = (hostname) => {
  const host = String(hostname || "").toLowerCase();
  return host === "lookaside.fbsbx.com" || host.endsWith(".fbsbx.com") || host.endsWith(".fbcdn.net");
};

const fetchWithTimeout = async (fetchImpl, url, options) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MEDIA_DOWNLOAD_TIMEOUT_MS);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error?.name === "AbortError") {
      throw new ApiError(504, "La descarga de la imagen de WhatsApp tardó demasiado.");
    }
    throw new ApiError(502, "No se pudo descargar la imagen de WhatsApp.");
  } finally {
    clearTimeout(timeout);
  }
};

const readJson = async (response) => {
  const raw = await response.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
};

const assertSameHost = (requested, response) => {
  if (!response?.url) return;
  let finalUrl;
  try {
    finalUrl = new URL(response.url);
  } catch {
    throw new ApiError(502, "La URL de la imagen de WhatsApp no es de Meta.");
  }
  if (finalUrl.host !== requested.host) {
    throw new ApiError(502, "La URL de la imagen de WhatsApp redirige a otro host.");
  }
};

const readCappedBytes = async (response) => {
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BYTES) {
    throw new ApiError(413, "La imagen de WhatsApp supera 5 MB.");
  }

  if (typeof response.body?.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > MAX_BYTES) {
        await reader.cancel().catch(() => {});
        throw new ApiError(413, "La imagen de WhatsApp supera 5 MB.");
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_BYTES) {
    throw new ApiError(413, "La imagen de WhatsApp supera 5 MB.");
  }
  return bytes;
};

/**
 * Pide a Graph la URL temporal de un media id, descarga los bytes con el token
 * y los guarda en autobot/. La URL pública tiene que ser https absoluta.
 * @returns {Promise<{ publicUrl: string, filename: string }>}
 */
export async function storeInboundWhatsappImage({
  mediaId,
  mimeType,
  accessToken,
  fetchImpl = globalThis.fetch,
  uploadDir = path.resolve(process.cwd(), "autobot"),
}) {
  const id = asTrimmed(mediaId);
  const token = asTrimmed(accessToken);
  if (!id) throw new ApiError(400, "El id de la imagen de WhatsApp es obligatorio.");
  if (!token) throw new ApiError(400, "Faltan credenciales de WhatsApp (Meta).");

  const metaResponse = await fetchWithTimeout(fetchImpl, graphMediaUrl(id), {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  const meta = await readJson(metaResponse);
  if (!metaResponse.ok) {
    const status = metaResponse.status >= 400 && metaResponse.status < 600 ? metaResponse.status : 502;
    throw new ApiError(status, "No se pudo obtener la imagen de WhatsApp.");
  }

  const declaredSize = Number(meta.file_size);
  if (Number.isFinite(declaredSize) && declaredSize > MAX_BYTES) {
    throw new ApiError(413, "La imagen de WhatsApp supera 5 MB.");
  }

  let mediaUrl;
  try {
    mediaUrl = new URL(String(meta.url || ""));
  } catch {
    throw new ApiError(502, "WhatsApp no devolvió una URL de imagen válida.");
  }
  if (mediaUrl.protocol !== "https:" || !isAllowedMediaHost(mediaUrl.hostname)) {
    throw new ApiError(502, "La URL de la imagen de WhatsApp no es de Meta.");
  }

  const mime = asTrimmed(meta.mime_type || mimeType).toLowerCase();
  const ext = MIME_EXT[mime];
  if (!ext) throw new ApiError(415, "El archivo de WhatsApp no es una imagen soportada.");

  const fileResponse = await fetchWithTimeout(fetchImpl, mediaUrl.toString(), {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  });
  assertSameHost(mediaUrl, fileResponse);
  if (!fileResponse.ok) {
    throw new ApiError(502, "No se pudo descargar la imagen de WhatsApp.");
  }
  const bytes = await readCappedBytes(fileResponse);

  const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}${ext}`;
  const publicUrl = normalizePublicImageUrl(`/uploads/autobot/${filename}`);
  if (!/^https:\/\//i.test(publicUrl)) {
    throw new ApiError(500, "Falta BACKEND_PUBLIC_URL para publicar la imagen.");
  }

  fs.mkdirSync(uploadDir, { recursive: true });
  fs.writeFileSync(path.join(uploadDir, filename), bytes);
  return { publicUrl, filename };
}
