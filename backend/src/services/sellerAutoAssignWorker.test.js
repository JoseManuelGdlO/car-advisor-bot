import test from "node:test";
import assert from "node:assert/strict";
import { processDelayedAutoAssign } from "./sellerAutoAssignWorker.js";

const now = new Date("2026-04-20T15:10:00.000Z");
const minutesAgo = (minutes) => new Date(now.getTime() - minutes * 60_000);

test("processDelayedAutoAssign asigna si el primer mensaje ya cumplió el plazo y el lead sigue libre", async () => {
  const calls = [];
  await processDelayedAutoAssign({
    now,
    loadSettings: async () => [
      {
        ownerUserId: "owner",
        autoAssignAfterDelay: true,
        autoAssignDelayMinutes: 5,
        timezone: "America/Mexico_City",
      },
    ],
    loadConversations: async () => [
      {
        firstClientMessageAt: minutesAgo(6),
        client: { id: "lead-due", assignedSellerUserId: null },
      },
      {
        firstClientMessageAt: minutesAgo(6),
        client: { id: "lead-taken", assignedSellerUserId: "seller-1" },
      },
      {
        firstClientMessageAt: minutesAgo(2),
        client: { id: "lead-early", assignedSellerUserId: null },
      },
    ],
    assignLead: async (lead, options) => {
      calls.push({ id: lead.id, ownerUserId: options.ownerUserId });
      return lead;
    },
  });
  assert.deepEqual(calls, [{ id: "lead-due", ownerUserId: "owner" }]);
});

test("processDelayedAutoAssign ignora cuentas con el plazo apagado", async () => {
  await processDelayedAutoAssign({
    now,
    loadSettings: async () => [{ ownerUserId: "owner", autoAssignAfterDelay: false, autoAssignDelayMinutes: 5 }],
    loadConversations: async () => {
      throw new Error("no debe buscar conversaciones");
    },
    assignLead: async () => {
      throw new Error("no debe asignar");
    },
  });
});
