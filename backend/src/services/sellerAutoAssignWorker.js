import { Op } from "sequelize";
import { BotSetting, ClientLead, Conversation } from "../models/index.js";
import { toBotSettingsDto } from "../utils/botSettings.js";
import { maybeAutoAssignLead } from "./sellerLeadAssignment.js";

export const DELAYED_AUTO_ASSIGN_POLL_MS = 30_000;

let intervalTimer = null;
let bootTimer = null;
let running = false;

const defaultLoadSettings = () => BotSetting.findAll({ where: { autoAssignAfterDelay: true } });

const defaultLoadConversations = ({ ownerUserId, cutoff }) =>
  Conversation.findAll({
    where: {
      ownerUserId,
      firstClientMessageAt: { [Op.ne]: null, [Op.lte]: cutoff },
    },
    include: [
      {
        model: ClientLead,
        as: "client",
        required: true,
        where: { assignedSellerUserId: null },
      },
    ],
    limit: 100,
  });

/** Asigna leads que siguen libres después del plazo. No cede el control del bot. */
export const processDelayedAutoAssign = async ({
  now = new Date(),
  loadSettings = defaultLoadSettings,
  loadConversations = defaultLoadConversations,
  assignLead = maybeAutoAssignLead,
} = {}) => {
  const settingsRows = await loadSettings();
  for (const row of settingsRows) {
    const settings = toBotSettingsDto(row);
    if (!settings.autoAssignAfterDelay) continue;
    const cutoff = new Date(now.getTime() - settings.autoAssignDelayMinutes * 60_000);
    const conversations = await loadConversations({ ownerUserId: row.ownerUserId, cutoff, now });
    for (const conversation of conversations) {
      const lead = conversation.client;
      const started = new Date(conversation.firstClientMessageAt).getTime();
      if (!lead || lead.assignedSellerUserId) continue;
      if (!Number.isFinite(started) || started > cutoff.getTime()) continue;
      try {
        await assignLead(lead, { ownerUserId: row.ownerUserId, now });
      } catch (error) {
        console.error(
          `[auto-assign] delayed failed lead=${lead?.id} owner=${row.ownerUserId}`,
          error?.message || error,
        );
      }
    }
  }
};

const tick = async () => {
  if (running) return;
  running = true;
  try {
    await processDelayedAutoAssign();
  } catch (error) {
    console.error("[auto-assign] Poller tick failed", error?.message || error);
  } finally {
    running = false;
  }
};

export const startSellerAutoAssignWorker = () => {
  if (intervalTimer || bootTimer) return;
  const pollMs = DELAYED_AUTO_ASSIGN_POLL_MS;
  console.log(`[auto-assign] Starting worker (poll every ${pollMs}ms)`);
  bootTimer = setTimeout(() => {
    bootTimer = null;
    tick();
    intervalTimer = setInterval(tick, pollMs);
    if (typeof intervalTimer.unref === "function") intervalTimer.unref();
  }, Math.min(pollMs, 30_000));
  if (typeof bootTimer.unref === "function") bootTimer.unref();
};

export const stopSellerAutoAssignWorker = () => {
  if (bootTimer) {
    clearTimeout(bootTimer);
    bootTimer = null;
  }
  if (intervalTimer) {
    clearInterval(intervalTimer);
    intervalTimer = null;
  }
};
