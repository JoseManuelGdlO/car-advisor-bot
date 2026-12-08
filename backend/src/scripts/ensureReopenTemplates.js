import { sequelize } from "../config/database.js";
import { ChannelIntegration } from "../models/index.js";
import {
  META_WHATSAPP_PROVIDER,
  WHATSAPP_CHANNEL,
  resolveMetaWhatsappIntegrationById,
} from "../services/integrationResolverService.js";
import { ensureReopenDefaultTemplate } from "../services/whatsappReopenTemplateService.js";

const rows = await ChannelIntegration.findAll({
  where: {
    channel: WHATSAPP_CHANNEL,
    provider: META_WHATSAPP_PROVIDER,
    status: "active",
  },
  order: [["updatedAt", "ASC"]],
});

let failed = 0;
for (const row of rows) {
  const wabaId = String(row.wabaId || "").trim();
  try {
    const resolved = await resolveMetaWhatsappIntegrationById({
      ownerUserId: row.ownerUserId,
      integrationId: row.id,
    });
    const accessToken = String(resolved?.credentials?.accessToken || "").trim();
    const resolvedWabaId = String(resolved?.credentials?.wabaId || wabaId).trim();
    if (!accessToken || !resolvedWabaId) {
      throw new Error("Faltan wabaId o accessToken");
    }
    const result = await ensureReopenDefaultTemplate({
      ownerUserId: row.ownerUserId,
      wabaId: resolvedWabaId,
      accessToken,
    });
    const mode = result.created ? "created" : "reused";
    console.log(`[reopen-template] ${mode} waba=${resolvedWabaId} name=${result.template?.name || ""}`);
  } catch (error) {
    failed += 1;
    console.error(`[reopen-template] error integration=${row.id} waba=${wabaId || "-"} ${error?.message || error}`);
  }
}

await sequelize.close();
if (rows.length === 0) {
  console.log("[reopen-template] no hay integraciones Meta activas");
}
process.exit(failed > 0 ? 1 : 0);
