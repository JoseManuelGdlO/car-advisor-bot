import test from "node:test";
import assert from "node:assert/strict";
import { BotSetting, WhatsappMessageTemplate } from "../models/index.js";
import { ApiError } from "../utils/errors.js";
import {
  META_REOPEN_DEFAULT_BODY,
  META_REOPEN_DISPLAY_NAME,
  TEMPLATE_CATEGORY_UTILITY,
  TEMPLATE_LANGUAGE,
  TEMPLATE_PURPOSE_REOPEN,
} from "../utils/whatsappTemplateBody.js";
import { applyTemplateStatusUpdate } from "./whatsappFollowupTemplateService.js";
import { ensureReopenDefaultTemplate, getReopenTemplate } from "./whatsappReopenTemplateService.js";

const OWNER_ID = "owner-1";
const WABA_ID = "waba-1";
const DEALER_TOKEN = "dealer-access-token";

function makeRow(overrides = {}) {
  const row = {
    id: "tpl-reopen",
    ownerUserId: OWNER_ID,
    wabaId: WABA_ID,
    metaTemplateId: "meta-reopen-1",
    name: "cab_re_abcd1234",
    displayName: META_REOPEN_DISPLAY_NAME,
    language: TEMPLATE_LANGUAGE,
    category: TEMPLATE_CATEGORY_UTILITY,
    components: [{ type: "BODY", text: META_REOPEN_DEFAULT_BODY }],
    status: "APPROVED",
    rejectedReason: null,
    lastStatusAt: new Date("2026-01-01T00:00:00.000Z"),
    purpose: TEMPLATE_PURPOSE_REOPEN,
    isWabaDefault: true,
    update: async (fields) => {
      Object.assign(row, fields);
      return row;
    },
    ...overrides,
  };
  if (overrides.update) row.update = overrides.update;
  return row;
}

function stubMethod(target, method, impl) {
  const original = target[method];
  target[method] = impl;
  return () => {
    target[method] = original;
  };
}

test("ensureReopenDefaultTemplate reutiliza la plantilla cab_re_ que ya está en el WABA", async () => {
  const restores = [
    stubMethod(WhatsappMessageTemplate, "findAll", async () => []),
    stubMethod(WhatsappMessageTemplate, "findOne", async () => null),
  ];
  let created = null;
  restores.push(
    stubMethod(WhatsappMessageTemplate, "create", async (payload) => {
      created = makeRow(payload);
      return created;
    }),
  );
  let createCalls = 0;
  let botCalls = 0;
  restores.push(
    stubMethod(BotSetting, "findOne", async () => {
      botCalls += 1;
      return null;
    }),
  );

  try {
    const result = await ensureReopenDefaultTemplate({
      ownerUserId: OWNER_ID,
      wabaId: WABA_ID,
      accessToken: DEALER_TOKEN,
      listOnMeta: async () => [
        {
          id: "meta-existing",
          name: "cab_re_deadbeef",
          status: "APPROVED",
          language: TEMPLATE_LANGUAGE,
          category: "UTILITY",
          components: [{ type: "BODY", text: META_REOPEN_DEFAULT_BODY }],
        },
        {
          id: "meta-followup",
          name: "cab_sg_deadbeef",
          status: "APPROVED",
          language: TEMPLATE_LANGUAGE,
          category: "MARKETING",
          components: [{ type: "BODY", text: "Seguimiento" }],
        },
      ],
      createOnMeta: async () => {
        createCalls += 1;
        return { id: "should-not-run" };
      },
    });
    assert.equal(createCalls, 0);
    assert.equal(botCalls, 0);
    assert.equal(result.created, false);
    assert.equal(result.reused, true);
    assert.equal(created.name, "cab_re_deadbeef");
    assert.equal(created.purpose, TEMPLATE_PURPOSE_REOPEN);
    assert.equal(created.metaTemplateId, "meta-existing");
  } finally {
    restores.forEach((restore) => restore());
  }
});

test("ensureReopenDefaultTemplate no crea si la fila local ya tiene id y el WABA no lista otra", async () => {
  const existing = makeRow({ status: "PENDING" });
  const restore = stubMethod(WhatsappMessageTemplate, "findAll", async () => [existing]);
  let createCalls = 0;

  try {
    const result = await ensureReopenDefaultTemplate({
      ownerUserId: OWNER_ID,
      wabaId: WABA_ID,
      accessToken: DEALER_TOKEN,
      listOnMeta: async () => [],
      createOnMeta: async () => {
        createCalls += 1;
        return { id: "should-not-run" };
      },
    });
    assert.equal(result.created, false);
    assert.equal(result.template, existing);
    assert.equal(createCalls, 0);
  } finally {
    restore();
  }
});

test("ensureReopenDefaultTemplate crea PENDING purpose=reopen categoría UTILITY sin variables", async () => {
  const restores = [stubMethod(WhatsappMessageTemplate, "findAll", async () => [])];
  let created = null;
  restores.push(
    stubMethod(WhatsappMessageTemplate, "create", async (payload) => {
      created = makeRow(payload);
      return created;
    }),
  );
  let graphPayload = null;

  try {
    const result = await ensureReopenDefaultTemplate({
      ownerUserId: OWNER_ID,
      wabaId: WABA_ID,
      accessToken: DEALER_TOKEN,
      listOnMeta: async () => [],
      createOnMeta: async ({ payload }) => {
        graphPayload = payload;
        return { id: "meta-new" };
      },
    });
    assert.equal(result.created, true);
    assert.match(graphPayload.name, /^cab_re_[0-9a-f]{8}$/);
    assert.equal(graphPayload.language, TEMPLATE_LANGUAGE);
    assert.equal(graphPayload.category, "UTILITY");
    assert.equal(graphPayload.allow_category_change, false);
    assert.deepEqual(graphPayload.components, [{ type: "BODY", text: META_REOPEN_DEFAULT_BODY }]);
    assert.equal(JSON.stringify(graphPayload).includes("{{"), false);
    assert.equal(created.status, "PENDING");
    assert.equal(created.purpose, TEMPLATE_PURPOSE_REOPEN);
    assert.equal(created.displayName, META_REOPEN_DISPLAY_NAME);
    assert.equal(created.category, TEMPLATE_CATEGORY_UTILITY);
    assert.equal(created.isWabaDefault, true);
  } finally {
    restores.forEach((restore) => restore());
  }
});

test("getReopenTemplate refresca PENDING contra Graph", async () => {
  const row = makeRow({ status: "PENDING" });
  const restore = stubMethod(WhatsappMessageTemplate, "findAll", async () => [row]);

  try {
    const result = await getReopenTemplate({
      ownerUserId: OWNER_ID,
      findActiveIntegration: async () => ({ id: "int-1", wabaId: WABA_ID }),
      resolveIntegration: async () => ({ credentials: { accessToken: DEALER_TOKEN } }),
      getTemplateOnMeta: async () => ({ id: "meta-reopen-1", status: "APPROVED" }),
    });
    assert.equal(row.status, "APPROVED");
    assert.equal(result.template.status, "APPROVED");
  } finally {
    restore();
  }
});

test("applyTemplateStatusUpdate aprueba y rechaza una fila purpose=reopen", async () => {
  const approved = makeRow({ status: "PENDING", purpose: TEMPLATE_PURPOSE_REOPEN });
  const rejected = makeRow({ status: "PENDING", purpose: TEMPLATE_PURPOSE_REOPEN, metaTemplateId: "meta-reopen-2" });
  const restore = stubMethod(WhatsappMessageTemplate, "findOne", async ({ where }) => {
    if (where.metaTemplateId === "meta-reopen-2") return rejected;
    return approved;
  });

  try {
    const ok = await applyTemplateStatusUpdate({ event: "APPROVED", metaTemplateId: "meta-reopen-1" });
    assert.equal(ok.status, "APPROVED");
    assert.equal(approved.status, "APPROVED");
    assert.equal(approved.rejectedReason, null);

    await applyTemplateStatusUpdate({
      event: "REJECTED",
      metaTemplateId: "meta-reopen-2",
      reason: "categoria incorrecta",
    });
    assert.equal(rejected.status, "REJECTED");
    assert.equal(rejected.rejectedReason, "categoria incorrecta");
  } finally {
    restore();
  }
});

test("ensureReopenDefaultTemplate lanza si no hay fila local y listar el WABA falla", async () => {
  const restore = stubMethod(WhatsappMessageTemplate, "findAll", async () => []);
  try {
    await assert.rejects(
      () =>
        ensureReopenDefaultTemplate({
          ownerUserId: OWNER_ID,
          wabaId: WABA_ID,
          accessToken: DEALER_TOKEN,
          listOnMeta: async () => {
            throw new ApiError(502, "No se pudo contactar la API de Meta.");
          },
        }),
      (err) => err instanceof ApiError && err.status === 502,
    );
  } finally {
    restore();
  }
});
