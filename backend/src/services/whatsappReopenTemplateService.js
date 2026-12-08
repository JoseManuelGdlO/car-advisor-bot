import { ChannelIntegration, WhatsappMessageTemplate } from "../models/index.js";
import { ApiError } from "../utils/errors.js";
import {
  META_REOPEN_DEFAULT_BODY,
  META_REOPEN_DISPLAY_NAME,
  TEMPLATE_CATEGORY_UTILITY,
  TEMPLATE_PURPOSE_REOPEN,
  bodyTextFromComponents,
  buildTextOnlyBodyComponents,
  generateReopenTemplateName,
  isReopenTemplateName,
  resolveTemplateLanguage,
} from "../utils/whatsappTemplateBody.js";
import {
  META_WHATSAPP_PROVIDER,
  WHATSAPP_CHANNEL,
  resolveMetaWhatsappIntegrationById,
} from "./integrationResolverService.js";
import { createMessageTemplate, getMessageTemplate, listMessageTemplates } from "./metaGraphClient.js";
import { isDuplicateNameError, mapTemplateStatusEvent } from "./whatsappFollowupTemplateService.js";

const quietTest = process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT);

function logWarn(message, fields) {
  if (quietTest) return;
  console.warn(`[wa-reopen-template] ${message}`, fields ?? "");
}

export function isReopenTemplateApproved(row) {
  return String(row?.status || "").toUpperCase() === "APPROVED";
}

export function reopenTemplateBlockMessage(template) {
  const status = String(template?.status || "").toUpperCase();
  if (!template || !status) {
    return "No hay plantilla de reapertura para este WhatsApp. Tu mensaje no se envió.";
  }
  if (status === "PENDING") {
    return "La plantilla de reapertura sigue en revisión de Meta. Tu mensaje no se envió.";
  }
  if (status === "REJECTED") {
    const reason = String(template.rejectedReason || "").trim();
    const base = "Meta rechazó la plantilla de reapertura. Tu mensaje no se envió.";
    return reason ? `${base} ${reason}` : base;
  }
  return "La plantilla de reapertura no está disponible. Tu mensaje no se envió.";
}

export function serializeReopenTemplate(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    displayName: row.displayName,
    body: bodyTextFromComponents(row.components),
    status: row.status,
    rejectedReason: row.rejectedReason ?? null,
    language: row.language,
    category: row.category,
    lastStatusAt: row.lastStatusAt ?? null,
  };
}

function isRejected(row) {
  return String(row?.status || "").toUpperCase() === "REJECTED";
}

const REMOTE_STATUS_RANK = { APPROVED: 0, PENDING: 1, PAUSED: 2, DISABLED: 3 };

function componentsFromRemote(remote) {
  const list = Array.isArray(remote?.components) ? remote.components : [];
  const text = bodyTextFromComponents(list);
  if (!text) return buildTextOnlyBodyComponents(META_REOPEN_DEFAULT_BODY);
  try {
    return buildTextOnlyBodyComponents(text);
  } catch {
    return list;
  }
}

function pickRemoteReopen(templates) {
  const language = resolveTemplateLanguage();
  const matches = (Array.isArray(templates) ? templates : []).filter((row) => {
    if (!isReopenTemplateName(row?.name)) return false;
    const status = mapTemplateStatusEvent(row?.status);
    if (!status || status === "REJECTED") return false;
    const lang = String(row?.language || "").trim();
    return !lang || lang === language;
  });
  matches.sort(
    (a, b) =>
      (REMOTE_STATUS_RANK[mapTemplateStatusEvent(a.status)] ?? 9) -
      (REMOTE_STATUS_RANK[mapTemplateStatusEvent(b.status)] ?? 9),
  );
  return matches[0] || null;
}

async function findReopenRows({ ownerUserId, wabaId }) {
  return WhatsappMessageTemplate.findAll({
    where: { ownerUserId, wabaId, purpose: TEMPLATE_PURPOSE_REOPEN },
    order: [["createdAt", "DESC"]],
  });
}

function pickReopenRow(rows) {
  return rows.find((row) => !isRejected(row)) || rows[0] || null;
}

async function defaultFindActiveIntegration(ownerUserId) {
  return ChannelIntegration.findOne({
    where: {
      ownerUserId,
      channel: WHATSAPP_CHANNEL,
      provider: META_WHATSAPP_PROVIDER,
      status: "active",
    },
    order: [["updatedAt", "DESC"]],
  });
}

async function createTemplateOnMeta({ wabaId, token, createOnMeta }) {
  const language = resolveTemplateLanguage();
  const category = TEMPLATE_CATEGORY_UTILITY;
  const components = buildTextOnlyBodyComponents(META_REOPEN_DEFAULT_BODY);
  let name = generateReopenTemplateName();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const payload = { name, language, category, allow_category_change: false, components };
    try {
      const result = await createOnMeta({ wabaId, token, payload });
      return { metaTemplateId: result?.id, name, language, category, components };
    } catch (error) {
      if (attempt === 1 || !isDuplicateNameError(error)) throw error;
      name = generateReopenTemplateName();
    }
  }
  throw new Error("No se pudo crear la plantilla.");
}

async function upsertReopenFromRemote({ ownerUserId, wabaId, remote, localRows }) {
  const status = mapTemplateStatusEvent(remote.status) || "PENDING";
  const patch = {
    ownerUserId,
    metaTemplateId: String(remote.id || "").trim() || null,
    name: String(remote.name || "").trim(),
    displayName: META_REOPEN_DISPLAY_NAME,
    language: String(remote.language || resolveTemplateLanguage()).trim() || resolveTemplateLanguage(),
    category: String(remote.category || TEMPLATE_CATEGORY_UTILITY).trim() || TEMPLATE_CATEGORY_UTILITY,
    components: componentsFromRemote(remote),
    status,
    rejectedReason: status === "REJECTED" ? remote.rejected_reason || null : null,
    lastStatusAt: new Date(),
    purpose: TEMPLATE_PURPOSE_REOPEN,
    isWabaDefault: true,
  };
  const existing =
    localRows.find((row) => row.name === patch.name) ||
    (await WhatsappMessageTemplate.findOne({ where: { wabaId, name: patch.name } }));
  if (existing) {
    await existing.update(patch);
    return existing;
  }
  return WhatsappMessageTemplate.create({ wabaId, ...patch });
}

async function syncPendingTemplateFromGraph(row, { accessToken, getTemplateOnMeta }) {
  if (String(row?.status || "").toUpperCase() !== "PENDING") return row;
  const templateId = String(row?.metaTemplateId || "").trim();
  if (!templateId || !accessToken) return row;
  try {
    const remote = await getTemplateOnMeta({ templateId, token: accessToken });
    const status = mapTemplateStatusEvent(remote?.status);
    if (!status || status === "PENDING") return row;
    await row.update({
      status,
      rejectedReason: status === "REJECTED" ? remote.rejected_reason || null : null,
      lastStatusAt: new Date(),
    });
  } catch (error) {
    logWarn("No se pudo consultar el estado de la plantilla de reapertura", {
      templateId,
      message: error.message,
    });
  }
  return row;
}

export async function getReopenTemplate({
  ownerUserId,
  findActiveIntegration = defaultFindActiveIntegration,
  resolveIntegration = resolveMetaWhatsappIntegrationById,
  getTemplateOnMeta = getMessageTemplate,
} = {}) {
  const integration = await findActiveIntegration(ownerUserId);
  if (!integration) return { metaConnected: false, template: null };
  const wabaId = String(integration.wabaId || "").trim();
  const rows = await findReopenRows({ ownerUserId, wabaId });
  const row = pickReopenRow(rows);
  if (row && String(row.status || "").toUpperCase() === "PENDING" && row.metaTemplateId) {
    try {
      const resolved = await resolveIntegration({ ownerUserId, integrationId: integration.id });
      const accessToken = String(resolved?.credentials?.accessToken || "").trim();
      await syncPendingTemplateFromGraph(row, { accessToken, getTemplateOnMeta });
    } catch (error) {
      logWarn("No se pudo leer el token para consultar la plantilla de reapertura", {
        message: error.message,
      });
    }
  }
  return { metaConnected: true, template: serializeReopenTemplate(row) };
}

export async function ensureReopenDefaultTemplate({
  ownerUserId,
  wabaId,
  accessToken,
  createOnMeta = createMessageTemplate,
  listOnMeta = listMessageTemplates,
} = {}) {
  const localRows = await findReopenRows({ ownerUserId, wabaId });
  let remoteTemplates;
  try {
    remoteTemplates = await listOnMeta({ wabaId, token: accessToken });
  } catch (error) {
    const local = localRows.find((row) => !isRejected(row) && row.metaTemplateId);
    if (local) return { created: false, template: local };
    throw error;
  }

  const remote = pickRemoteReopen(remoteTemplates);
  if (remote) {
    const template = await upsertReopenFromRemote({ ownerUserId, wabaId, remote, localRows });
    return { created: false, reused: true, template };
  }

  const local = localRows.find((row) => !isRejected(row) && row.metaTemplateId);
  if (local) {
    const match = remoteTemplates.find((row) => String(row.id) === String(local.metaTemplateId));
    const matchStatus = match ? mapTemplateStatusEvent(match.status) : null;
    if (match && matchStatus && matchStatus !== "REJECTED") {
      const template = await upsertReopenFromRemote({
        ownerUserId,
        wabaId,
        remote: match,
        localRows,
      });
      return { created: false, reused: true, template };
    }
    if (!match) return { created: false, template: local };
  }

  const meta = await createTemplateOnMeta({ wabaId, token: accessToken, createOnMeta });
  const template = await WhatsappMessageTemplate.create({
    ownerUserId,
    wabaId,
    metaTemplateId: meta.metaTemplateId,
    name: meta.name,
    displayName: META_REOPEN_DISPLAY_NAME,
    language: meta.language,
    category: meta.category,
    components: meta.components,
    status: "PENDING",
    rejectedReason: null,
    lastStatusAt: new Date(),
    purpose: TEMPLATE_PURPOSE_REOPEN,
    isWabaDefault: true,
  });
  return { created: true, template };
}

export function assertReopenTemplateUsable(template) {
  if (!isReopenTemplateApproved(template)) {
    throw new ApiError(409, reopenTemplateBlockMessage(template));
  }
}
