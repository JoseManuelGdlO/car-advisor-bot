export type ParsedAttachmentText = {
  imageUrl: string;
  caption: string;
};

const IMAGE_MARKER = /^\[Imagen\]\s+(https?:\/\/\S+)(?:\n([\s\S]*))?$/i;
const LEGACY_CAPTION_URL = /^(.*)\n(https?:\/\/\S+)$/s;
const IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i;

function isLikelyImageUrl(url: string): boolean {
  try {
    return IMAGE_EXTENSION.test(new URL(url).pathname);
  } catch {
    return IMAGE_EXTENSION.test(url.split(/[?#]/, 1)[0]);
  }
}

export function parseAttachmentText(text: string): ParsedAttachmentText | null {
  const raw = String(text || "").trim();
  if (!raw) return null;

  const marked = raw.match(IMAGE_MARKER);
  if (marked) {
    return { imageUrl: marked[1], caption: (marked[2] || "").trim() };
  }

  const legacy = raw.match(LEGACY_CAPTION_URL);
  if (!legacy) return null;

  const caption = legacy[1].trim();
  const imageUrl = legacy[2].trim();
  if (!caption || !imageUrl || !isLikelyImageUrl(imageUrl)) return null;
  return { imageUrl, caption };
}
