import assert from "node:assert/strict";
import test from "node:test";
import {
  FacebookAdapter,
  InMemorySocialRepository,
  InstagramAdapter,
  XAdapter,
} from "../social/core.mjs";
import { createSocialListenerApp, validateServiceConfiguration } from "../social/server.mjs";
import { decryptChannelSecrets, encryptChannelSecrets } from "../social/channel-config.mjs";

const silentLogger = { info() {}, error() {}, log() {} };
const serviceEnv = {
  SERVICE_AUTH_TOKEN: "service-token",
  META_VERIFY_TOKEN: "verify-token",
  META_APP_SECRET: "app-secret",
};

function providerResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function adapters(fetchImpl) {
  const options = { fetchImpl, logger: silentLogger, sleep: async () => {} };
  return {
    instagram: new InstagramAdapter({ accessToken: "meta-token", accountId: "ig-1" }, options),
    facebook: new FacebookAdapter({ accessToken: "meta-token", pageId: "page-1" }, options),
    x: new XAdapter({ bearerToken: "x-token" }, options),
  };
}

async function createApp(fetchImpl = async (url) =>
  String(url).includes("api.x.com")
    ? providerResponse({ data: { id: "x-1", username: "x-account", name: "X Account" } })
    : providerResponse({ id: "meta-1", username: "meta-account", name: "Meta Account" })) {
  const repository = new InMemorySocialRepository();
  const app = await createSocialListenerApp({
    env: serviceEnv,
    repository,
    adapters: adapters(fetchImpl),
    logger: silentLogger,
  });
  return { app, repository };
}

function serviceRequest(path, init = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", "Bearer service-token");
  return new Request(`http://listener.test${path}`, { ...init, headers });
}

async function sign(body) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode("app-secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return `sha256=${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

test("listener startup validates only required server configuration", () => {
  assert.deepEqual(validateServiceConfiguration({
    SERVICE_AUTH_TOKEN: "service-token",
    DB_SERVER: "sql.example", DB_NAME: "crm", DB_USER: "crm_app", DB_PASSWORD: "password",
  }), { valid: true });
  assert.throws(
    () => validateServiceConfiguration({}),
    /SERVICE_AUTH_TOKEN, DB_SERVER\/DB_NAME\/DB_USER\/DB_PASSWORD/,
  );
  assert.deepEqual(validateServiceConfiguration({
    SERVICE_AUTH_TOKEN: "service-token",
    DB_SERVER: "sql.example", DB_NAME: "crm", DB_USER: "crm_app", DB_PASSWORD: "password",
    ACQUISITION_EMAIL_WORKER_ENABLED: "true",
  }), { valid: true });
});

test("invalid Resend settings isolate the email worker and leave CRM health available", async () => {
  const app = await createSocialListenerApp({
    env: {
      ...serviceEnv,
      ACQUISITION_EMAIL_WORKER_ENABLED: "true",
      RESEND_FROM_EMAIL: "contact.example.test",
    },
    repository: new InMemorySocialRepository(),
    adapters: {},
    logger: silentLogger,
  });
  try {
    assert.equal(app.acquisitionEmailWorker.start(), false);
    const response = await app.handle(new Request("http://listener.test/health"));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).databaseConnected, true);

    const workerResponse = await app.handle(serviceRequest("/acquisition/email-worker/health"));
    assert.equal(workerResponse.status, 200);
    const { health } = await workerResponse.json();
    assert.equal(health.status, "MISCONFIGURED");
    assert.match(health.lastError, /RESEND_API_KEY.*RESEND_FROM_EMAIL.*RESEND_WEBHOOK_SECRET/);
    assert.doesNotMatch(health.lastError, /contact\.example\.test/);
  } finally {
    await app.close();
  }
});

test("status endpoint requires service authentication and never returns secrets", async () => {
  const { app } = await createApp();
  const unauthorized = await app.handle(new Request("http://listener.test/status"));
  assert.equal(unauthorized.status, 401);

  const response = await app.handle(serviceRequest("/status"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.channels.length, 3);
  const serialized = JSON.stringify(body);
  assert.doesNotMatch(serialized, /meta-token|x-token|service-token|app-secret/);
  assert.ok(body.channels.every((channel) => channel.status === "disconnected"));
});

test("health endpoint reports a database failure without leaking credentials",async()=>{const repository=new InMemorySocialRepository();repository.healthCheck=async()=>false;const app=await createSocialListenerApp({env:serviceEnv,repository,adapters:adapters(async()=>providerResponse({id:"provider"})),logger:silentLogger});const response=await app.handle(new Request("http://listener.test/health"));assert.equal(response.status,503);const body=await response.json();assert.deepEqual(body,{ok:false,service:"crm360-social-listener",database:"sql_server",databaseConnected:false});assert.doesNotMatch(JSON.stringify(body),/token|password|secret/i)});

test("health endpoint safely handles a thrown SQL connection error",async()=>{const repository=new InMemorySocialRepository();repository.healthCheck=async()=>{throw new Error("password=must-not-leak")};const app=await createSocialListenerApp({env:serviceEnv,repository,adapters:adapters(async()=>providerResponse({id:"provider"})),logger:silentLogger});const response=await app.handle(new Request("http://listener.test/health"));assert.equal(response.status,503);assert.doesNotMatch(await response.text(),/must-not-leak|password/i)});

test("connection endpoint reports connected only after real mocked identity responses", async () => {
  const { app } = await createApp();
  const response = await app.handle(serviceRequest("/connections/validate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ channels: ["instagram", "facebook", "x"] }),
  }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.deepEqual(body.channels.map((channel) => channel.status), ["connected", "connected", "connected"]);
});

test("authentication failures cannot produce connected status", async () => {
  const { app } = await createApp(async () =>
    providerResponse({ error: { message: "expired access token" } }, 401));
  const response = await app.handle(serviceRequest("/connections/validate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ channels: ["instagram"] }),
  }));
  const body = await response.json();
  assert.equal(response.status, 424);
  assert.equal(body.ok, false);
  assert.equal(body.channels[0].status, "invalid_credentials");
  assert.notEqual(body.channels[0].status, "connected");
});

test("connection endpoint rejects malformed and unsupported requests", async () => {
  const { app } = await createApp();
  const malformed = await app.handle(serviceRequest("/connections/validate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{",
  }));
  assert.equal(malformed.status, 400);

  const unsupported = await app.handle(serviceRequest("/connections/validate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ channels: ["unsupported"] }),
  }));
  assert.equal(unsupported.status, 400);
});

test("Meta webhook verification validates the configured token", async () => {
  const { app } = await createApp();
  const ok = await app.handle(new Request(
    "http://listener.test/webhooks/meta?hub.mode=subscribe&hub.verify_token=verify-token&hub.challenge=challenge-value",
  ));
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), "challenge-value");

  const rejected = await app.handle(new Request(
    "http://listener.test/webhooks/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=challenge-value",
  ));
  assert.equal(rejected.status, 403);
});

test("valid signed webhooks create a lead once and duplicate delivery is idempotent", async () => {
  const { app, repository } = await createApp();
  const payload = {
    object: "instagram",
    entry: [{
      time: 1_787_000_000,
      changes: [{
        field: "comments",
        value: {
          id: "webhook-comment-1",
          text: "Please send webinar pricing",
          username: "webhook-buyer",
          from: { id: "webhook-person-1", name: "Webhook Buyer" },
          media: { id: "post-1" },
        },
      }],
    }],
  };
  const rawBody = JSON.stringify(payload);
  const signature = await sign(rawBody);
  const deliver = () => app.handle(new Request("http://listener.test/webhooks/meta", {
    method: "POST",
    headers: { "x-hub-signature-256": signature },
    body: rawBody,
  }));

  const first = await deliver();
  const firstBody = await first.json();
  const duplicate = await deliver();
  const duplicateBody = await duplicate.json();
  assert.equal(first.status, 200);
  assert.deepEqual(firstBody, { ok: true, received: 1, processed: 1, duplicates: 0, errors: 0 });
  assert.deepEqual(duplicateBody, { ok: true, received: 1, processed: 0, duplicates: 1, errors: 0 });
  assert.equal(repository.events.size, 1);
  assert.equal(repository.leads.size, 1);

  const leadsResponse = await app.handle(serviceRequest("/leads"));
  const leadsBody = await leadsResponse.json();
  assert.equal(leadsBody.leads.length, 1);
  assert.equal(leadsBody.leads[0].id, "social:1");
  assert.equal(leadsBody.leads[0].source, "Instagram");

  const statusResponse = await app.handle(serviceRequest("/leads/status", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ leadId: 1, status: "Hot" }),
  }));
  assert.equal(statusResponse.status, 200);
  const updatedLeads = await repository.getLeads();
  assert.equal(updatedLeads[0].status, "Hot");
});

test("normalized interaction API reuses leads, deduplicates history, scores it, and confirms outbound delivery", async () => {
  const { app, repository } = await createApp();
  const baseTime = Date.now();
  const send = (body) => app.handle(serviceRequest("/lead-interactions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
  const identity = {
    platform: "instagram",
    externalUserId: "history-user-1",
    username: "history_buyer",
    displayName: "History Buyer",
    email: "history@example.test",
    phone: "+1 305 555 0199",
  };

  const firstResponse = await send({
    ...identity,
    externalInteractionId: "history-comment-1",
    interactionType: "COMMENT",
    direction: "INBOUND",
    messageText: "I am ready to buy. What does it cost?",
    intent: "PURCHASE_INTENT",
    intentConfidence: 1,
    advertisementId: "ad-history-1",
    createdAt: new Date(baseTime - 2_000).toISOString(),
  });
  const first = await firstResponse.json();
  assert.equal(firstResponse.status, 201);
  assert.equal(first.leadCreated, true);
  assert.equal(first.interactionInserted, true);
  assert.equal(first.band, "HOT");

  const secondPayload = {
    ...identity,
    externalInteractionId: "history-dm-2",
    interactionType: "DM",
    direction: "INBOUND",
    messageText: "Please send a quote today.",
    classification: { intent: "QUOTE_REQUEST", confidence: 1 },
    advertisementId: "ad-history-1",
    campaignPostId: 7,
    createdAt: new Date(baseTime - 1_000).toISOString(),
  };
  const secondResponse = await send(secondPayload);
  const second = await secondResponse.json();
  assert.equal(secondResponse.status, 201);
  assert.equal(second.leadCreated, false);
  assert.equal(second.leadUpdated, true);
  assert.equal(second.interactionInserted, true);
  assert.equal(second.qualified, true);
  assert.equal(second.band, "HOT");
  assert.ok(second.score > first.score);
  assert.equal(repository.leads.size, 1);

  const duplicateResponse = await send(secondPayload);
  const duplicate = await duplicateResponse.json();
  assert.equal(duplicateResponse.status, 200);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.duplicateInteraction, true);
  assert.equal(duplicate.interactionInserted, false);
  assert.equal(repository.interactions.size, 2);

  const unconfirmed = await send({
    ...identity,
    externalInteractionId: "history-outbound-3",
    interactionType: "DM",
    direction: "OUTBOUND",
    messageText: "Here is your quote.",
    createdAt: new Date(baseTime).toISOString(),
  });
  assert.equal(unconfirmed.status, 409);
  assert.equal(repository.interactions.size, 2);

  const confirmed = await send({
    ...identity,
    externalInteractionId: "history-outbound-3",
    interactionType: "DM",
    direction: "OUTBOUND",
    messageText: "Here is your quote.",
    deliveryConfirmed: true,
    createdAt: new Date(baseTime).toISOString(),
  });
  assert.equal(confirmed.status, 201);
  assert.equal((await confirmed.json()).interactionInserted, true);

  const unifiedResponse = await app.handle(serviceRequest("/leads/1/unified"));
  const unified = await unifiedResponse.json();
  assert.equal(unified.interactions.length, 3);
  assert.equal(unified.interactions[0].direction, "OUTBOUND");
  assert.equal(unified.interactions[0].interactionType, "DM");
  assert.equal(unified.interactions[1].campaignPostId, 7);
  assert.equal(unified.lead.lastResponseText, "Here is your quote.");
  assert.equal(unified.lead.lastInteractionText, "Please send a quote today.");

  const rescoreResponse = await app.handle(serviceRequest("/leads/1/score", { method: "POST" }));
  const rescored = await rescoreResponse.json();
  assert.equal(rescoreResponse.status, 200);
  assert.equal(rescored.score, second.score);
  assert.equal(rescored.band, "HOT");
});

test("authenticated CRM replies stay pending until n8n confirms Instagram delivery", async () => {
  const repository = new InMemorySocialRepository();
  const authService = {
    async bootstrapDefaultAdmin() {},
    async authenticate(token) {
      assert.equal(token, "crm-session-token");
      return { id: 7, username: "sales.agent", role: "BASIC", isActive: true };
    },
  };
  const app = await createSocialListenerApp({
    env: serviceEnv,
    repository,
    adapters: adapters(async () => providerResponse({ id: "provider" })),
    authService,
    logger: silentLogger,
  });
  const inboundResponse = await app.handle(serviceRequest("/lead-interactions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      platform: "instagram",
      externalUserId: "reply-user-1",
      username: "reply_buyer",
      externalInteractionId: "reply-comment-1",
      interactionType: "COMMENT",
      direction: "INBOUND",
      messageText: "Can I book a consultation?",
      intent: "APPOINTMENT_REQUEST",
      intentConfidence: 1,
      occurredAt: "2026-09-03T15:00:00.000Z",
    }),
  }));
  const inbound = await inboundResponse.json();
  const scoreBeforeReply = inbound.score;

  const queuedResponse = await app.handle(serviceRequest("/leads/1/replies", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-crm-session-token": "crm-session-token",
    },
    body: JSON.stringify({
      inReplyToInteractionId: inbound.interactionId,
      messageText: "Absolutely — I can help you choose a consultation time.",
      responseMode: "MANUAL",
      idempotencyKey: "crm-manual-reply-1",
    }),
  }));
  const queued = await queuedResponse.json();
  assert.equal(queuedResponse.status, 202);
  assert.equal(queued.reply.direction, "OUTBOUND");
  assert.equal(queued.reply.responseMode, "MANUAL");
  assert.equal(queued.reply.responseStatus, "PENDING");
  assert.equal(queued.reply.sentByUserId, 7);
  assert.equal(queued.reply.sentByUsername, "sales.agent");
  assert.equal(queued.reply.sentAt, null);

  const duplicateResponse = await app.handle(serviceRequest("/leads/1/replies", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-crm-session-token": "crm-session-token",
    },
    body: JSON.stringify({
      inReplyToInteractionId: inbound.interactionId,
      messageText: "Absolutely — I can help you choose a consultation time.",
      responseMode: "MANUAL",
      idempotencyKey: "crm-manual-reply-1",
    }),
  }));
  assert.equal(duplicateResponse.status, 200);
  assert.equal((await duplicateResponse.json()).reply.duplicate, true);

  const claimResponse = await app.handle(serviceRequest("/reply-requests/claim", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ limit: 10 }),
  }));
  const claim = await claimResponse.json();
  assert.equal(claimResponse.status, 200);
  assert.equal(claim.replies.length, 1);
  assert.equal(claim.replies[0].interactionType, "COMMENT");
  assert.equal(claim.replies[0].inReplyToExternalInteractionId, "reply-comment-1");

  const completionResponse = await app.handle(serviceRequest(`/reply-requests/${claim.replies[0].replyId}/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      lockToken: claim.lockToken,
      succeeded: true,
      externalReplyId: "instagram-reply-501",
      externalStatus: "sent",
      sentAt: "2026-09-03T15:01:00.000Z",
      providerResponse: { id: "instagram-reply-501" },
    }),
  }));
  const completion = await completionResponse.json();
  assert.equal(completionResponse.status, 200);
  assert.equal(completion.reply.responseStatus, "SENT");
  assert.equal(completion.reply.externalReplyId, "instagram-reply-501");
  assert.equal(completion.reply.sentAt, "2026-09-03T15:01:00.000Z");

  const unified = await (await app.handle(serviceRequest("/leads/1/unified"))).json();
  assert.equal(unified.interactions.length, 2);
  assert.deepEqual(unified.interactions.map((item) => item.direction), ["OUTBOUND", "INBOUND"]);
  assert.equal(unified.lead.leadScore, scoreBeforeReply);
  assert.equal(unified.lead.lastResponseText, "Absolutely — I can help you choose a consultation time.");

  const conflictingAutomatic = await app.handle(serviceRequest("/leads/1/replies/automatic", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      inReplyToInteractionId: inbound.interactionId,
      messageText: "Automatic duplicate",
      idempotencyKey: "automatic-after-success-1",
    }),
  }));
  assert.equal(conflictingAutomatic.status, 409);
});

test("a human reply suppresses an automatic reply that has not started delivery", async () => {
  const repository = new InMemorySocialRepository();
  const authService = {
    async bootstrapDefaultAdmin() {},
    async authenticate() {
      return { id: 9, username: "reviewer", role: "ADMIN", isActive: true };
    },
  };
  const app = await createSocialListenerApp({
    env: serviceEnv,
    repository,
    adapters: adapters(async () => providerResponse({ id: "provider" })),
    authService,
    logger: silentLogger,
  });
  const inbound = await (await app.handle(serviceRequest("/lead-interactions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      platform: "instagram",
      externalUserId: "reply-user-2",
      externalInteractionId: "reply-dm-2",
      interactionType: "DM",
      direction: "INBOUND",
      messageText: "Please tell me more.",
      occurredAt: "2026-09-03T16:00:00.000Z",
    }),
  }))).json();

  const automatic = await app.handle(serviceRequest("/leads/1/replies/automatic", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      inReplyToInteractionId: inbound.interactionId,
      messageText: "Automated answer",
      idempotencyKey: "automatic-pending-2",
    }),
  }));
  assert.equal(automatic.status, 202);

  const human = await app.handle(serviceRequest("/leads/1/replies", {
    method: "POST",
    headers: { "content-type": "application/json", "x-crm-session-token": "crm-session-token" },
    body: JSON.stringify({
      inReplyToInteractionId: inbound.interactionId,
      messageText: "Human-reviewed answer",
      responseMode: "AI_ASSISTED",
      idempotencyKey: "human-assisted-2",
    }),
  }));
  assert.equal(human.status, 202);

  const claim = await (await app.handle(serviceRequest("/reply-requests/claim", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ limit: 10 }),
  }))).json();
  assert.equal(claim.replies.length, 1);
  assert.equal(claim.replies[0].responseMode, "AI_ASSISTED");
  assert.equal(claim.replies[0].messageText, "Human-reviewed answer");

  const unified = await (await app.handle(serviceRequest("/leads/1/unified"))).json();
  const cancelled = unified.interactions.find((item) => item.responseMode === "AI_AUTOMATIC");
  assert.equal(cancelled.responseStatus, "FAILED");
  assert.match(cancelled.deliveryError, /Superseded by a human reply/i);
});

test("AI-assisted replies generate a draft without sending it", async () => {
  const repository = new InMemorySocialRepository();
  const authService = {
    async bootstrapDefaultAdmin() {},
    async authenticate() {
      return { id: 12, username: "draft.reviewer", role: "BASIC", isActive: true };
    },
  };
  const fetchImpl = async (url) => String(url).includes("api.openai.com")
    ? providerResponse({ id: "resp_reply_draft", output_text: JSON.stringify({ suggestion: "Thanks for reaching out — what time works best for you?" }) })
    : providerResponse({ id: "provider" });
  const app = await createSocialListenerApp({
    env: { ...serviceEnv, OPENAI_API_KEY: "test-openai-key", OPENAI_MODEL: "test-model" },
    repository,
    adapters: adapters(fetchImpl),
    authService,
    fetchImpl,
    logger: silentLogger,
  });
  const inbound = await (await app.handle(serviceRequest("/lead-interactions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      platform: "instagram",
      externalUserId: "reply-user-3",
      externalInteractionId: "reply-dm-3",
      interactionType: "DM",
      direction: "INBOUND",
      messageText: "When can we talk?",
      occurredAt: "2026-09-03T17:00:00.000Z",
    }),
  }))).json();

  const response = await app.handle(serviceRequest("/leads/1/replies/ai-suggestion", {
    method: "POST",
    headers: { "content-type": "application/json", "x-crm-session-token": "crm-session-token" },
    body: JSON.stringify({ inReplyToInteractionId: inbound.interactionId }),
  }));
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.responseMode, "AI_ASSISTED");
  assert.equal(result.reviewedBy, "draft.reviewer");
  assert.match(result.suggestion, /what time works best/i);
  assert.equal(repository.interactions.size, 1);
  assert.equal(repository.integrationEvents.size, 0);
});

test("CRM lead interaction API owns intent scoring, history, and lead-targeted outbound replies", async () => {
  const { app, repository } = await createApp();
  const inboundResponse = await app.handle(serviceRequest("/lead-interactions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      platform: "instagram",
      externalUserId: "crm-api-user-1",
      username: "crm_api_user",
      externalInteractionId: "crm-api-comment-1",
      interactionType: "COMMENT",
      direction: "INBOUND",
      messageText: "Can someone help me?",
      occurredAt: new Date().toISOString(),
    }),
  }));
  const inbound = await inboundResponse.json();
  assert.equal(inboundResponse.status, 201);
  assert.equal(inbound.leadId, 1);
  assert.equal(inbound.interactionId, 1);
  assert.equal(inbound.duplicateInteraction, false);
  assert.equal(typeof inbound.scoreReason, "string");

  const intentResponse = await app.handle(serviceRequest("/leads/1/intent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      interactionId: inbound.interactionId,
      intent: "booking",
      intentConfidence: 0.96,
      pricingIntent: true,
      purchaseIntent: true,
    }),
  }));
  const intent = await intentResponse.json();
  assert.equal(intentResponse.status, 200);
  assert.equal(intent.leadId, 1);
  assert.equal(intent.interactionId, 1);
  assert.equal(intent.intent, "APPOINTMENT_REQUEST");
  assert.equal(intent.intentConfidence, 0.96);
  assert.deepEqual(intent.aiClassification, {
    intent: "APPOINTMENT_REQUEST",
    intentConfidence: 0.96,
    pricingIntent: true,
    purchaseIntent: true,
  });
  assert.ok(intent.score > inbound.score);
  assert.equal(typeof intent.scoreReason, "string");

  const historyResponse = await app.handle(serviceRequest("/leads/1/interactions"));
  const history = await historyResponse.json();
  assert.equal(historyResponse.status, 200);
  assert.equal(history.leadId, 1);
  assert.equal(history.interactions.length, 1);
  assert.equal(history.interactions[0].intent, "APPOINTMENT_REQUEST");

  const outboundPayload = {
    leadId: 1,
    platform: "instagram",
    externalInteractionId: "crm-api-reply-1",
    interactionType: "DM",
    direction: "OUTBOUND",
    messageText: "Friday is available. I can help you book it.",
    deliveryConfirmed: true,
    occurredAt: new Date(Date.now() + 1_000).toISOString(),
  };
  const outboundResponse = await app.handle(serviceRequest("/lead-interactions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(outboundPayload),
  }));
  const outbound = await outboundResponse.json();
  assert.equal(outboundResponse.status, 201);
  assert.equal(outbound.leadId, 1);
  assert.equal(outbound.interactionInserted, true);
  assert.equal(outbound.score, intent.score);

  const duplicateResponse = await app.handle(serviceRequest("/lead-interactions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(outboundPayload),
  }));
  const duplicate = await duplicateResponse.json();
  assert.equal(duplicateResponse.status, 200);
  assert.equal(duplicate.duplicateInteraction, true);
  assert.equal(duplicate.interactionInserted, false);

  const detailResponse = await app.handle(serviceRequest("/leads/1"));
  const detail = await detailResponse.json();
  assert.equal(detailResponse.status, 200);
  assert.equal(detail.lead.lastResponseText, outboundPayload.messageText);
  assert.equal(detail.interactions.length, 2);
  assert.equal(repository.leads.size, 1);

  const wrongOwner = await app.handle(serviceRequest("/leads/999/intent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ interactionId: 1, intent: "booking", intentConfidence: 1 }),
  }));
  assert.equal(wrongOwner.status, 404);

  const clientScore = await app.handle(serviceRequest("/lead-interactions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...outboundPayload, externalInteractionId: "crm-api-reply-2", leadScore: 100 }),
  }));
  assert.equal(clientScore.status, 400);
  assert.match((await clientScore.json()).error, /CRM-owned/i);
});

test("social lead status endpoint rejects malformed updates", async () => {
  const { app } = await createApp();
  const malformedResponse = await app.handle(serviceRequest("/leads/status", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ leadId: "not-a-number", status: "Hot" }),
  }));
  assert.equal(malformedResponse.status, 400);

  const invalidStatusResponse = await app.handle(serviceRequest("/leads/status", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ leadId: 1, status: "Anything" }),
  }));
  assert.equal(invalidStatusResponse.status, 400);
});

test("manual lead create, update, and reload persist social and AI response fields", async () => {
  const { app } = await createApp();
  const createResponse = await app.handle(serviceRequest("/leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Editable Lead",
      email: "editable@example.com",
      phone: "305-555-0199",
      facebook: "facebook.com/editable",
      instagram: "@editable",
      x: "@editable_x",
      source: "Manual",
      value: 1750,
      lastIntent: "PURCHASE_INTENT",
      crmnotes: "Share the pricing guide and offer a discovery call.",
    }),
  }));
  assert.equal(createResponse.status, 201);
  const created = (await createResponse.json()).lead;
  assert.equal(created.facebook, "facebook.com/editable");
  assert.equal(created.instagram, "@editable");
  assert.equal(created.x, "@editable_x");
  assert.equal(created.intent, "PURCHASE_INTENT");
  assert.equal(created.crmNotes, "Share the pricing guide and offer a discovery call.");

  const compatibleUpdateResponse = await app.handle(serviceRequest("/leads", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      leadId: 1,
      name: "Editable Lead",
      email: "editable@example.com",
      phone: "305-555-0199",
      facebook: "facebook.com/editable",
      instagram: "@editable",
      x: "@editable_x",
      source: "Manual",
      value: 1800,
    }),
  }));
  assert.equal(compatibleUpdateResponse.status, 200);
  const compatibleReload = await app.handle(serviceRequest("/leads"));
  const preserved = (await compatibleReload.json()).leads[0];
  assert.equal(preserved.intent, "PURCHASE_INTENT");
  assert.equal(preserved.crmNotes, "Share the pricing guide and offer a discovery call.");

  const updateResponse = await app.handle(serviceRequest("/leads", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      leadId: 1,
      name: "Editable Lead",
      email: "editable@example.com",
      phone: "",
      facebook: "",
      instagram: "@updated",
      x: "",
      source: "Instagram",
      value: 2000,
      lastIntent: "READY_TO_BUY",
      crmnotes: "Confirm the preferred meeting time.",
    }),
  }));
  assert.equal(updateResponse.status, 200);

  const reloadResponse = await app.handle(serviceRequest("/leads"));
  const reloaded = (await reloadResponse.json()).leads[0];
  assert.equal(reloaded.facebook, "");
  assert.equal(reloaded.instagram, "@updated");
  assert.equal(reloaded.x, "");
  assert.equal(reloaded.phone, "");
  assert.equal(reloaded.value, 2000);
  assert.equal(reloaded.intent, "READY_TO_BUY");
  assert.equal(reloaded.crmNotes, "Confirm the preferred meeting time.");
});

test("lead and content delete operations complete through authenticated server endpoints",async()=>{
 const {app}=await createApp();
 await app.handle(serviceRequest("/leads",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"Delete Me",email:"delete@example.com",source:"Manual",value:0})}));
 const deletedLead=await app.handle(serviceRequest("/leads",{method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({id:"social:1"})}));
 assert.equal(deletedLead.status,200);assert.equal((await deletedLead.json()).deleted,true);
 const campaignResponse=await app.handle(serviceRequest("/content",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({entity:"campaign",name:"Delete Campaign",platform:"Instagram",audience:"Founders",message:"Join",budget:10})}));
 const campaign=(await campaignResponse.json()).record;
 const deletedContent=await app.handle(serviceRequest("/content",{method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({entity:"campaign",id:campaign.id})}));
 assert.equal(deletedContent.status,200);assert.equal((await deletedContent.json()).deleted,true);
});

test("webhooks reject invalid signatures, malformed JSON, and malformed payloads", async () => {
  const { app } = await createApp();
  const invalidSignature = await app.handle(new Request("http://listener.test/webhooks/meta", {
    method: "POST",
    headers: { "x-hub-signature-256": "sha256=invalid" },
    body: "{}",
  }));
  assert.equal(invalidSignature.status, 401);

  const malformedJson = "{";
  const malformedJsonResponse = await app.handle(new Request("http://listener.test/webhooks/meta", {
    method: "POST",
    headers: { "x-hub-signature-256": await sign(malformedJson) },
    body: malformedJson,
  }));
  assert.equal(malformedJsonResponse.status, 400);

  const malformedPayload = "{}";
  const malformedPayloadResponse = await app.handle(new Request("http://listener.test/webhooks/meta", {
    method: "POST",
    headers: { "x-hub-signature-256": await sign(malformedPayload) },
    body: malformedPayload,
  }));
  assert.equal(malformedPayloadResponse.status, 400);
});

test("unsupported Meta events are acknowledged without creating records", async () => {
  const { app, repository } = await createApp();
  const rawBody = JSON.stringify({
    object: "page",
    entry: [{ changes: [{ field: "unsupported", value: {} }] }],
  });
  const response = await app.handle(new Request("http://listener.test/webhooks/meta", {
    method: "POST",
    headers: { "x-hub-signature-256": await sign(rawBody) },
    body: rawBody,
  }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.received, 0);
  assert.equal(repository.events.size, 0);
});

test("channel secrets encrypt at rest and are never returned by configuration APIs", async () => {
  const encryptionKey = Buffer.alloc(32, 7).toString("base64");
  const envelope = encryptChannelSecrets({ accessToken: "provider-secret" }, encryptionKey);
  assert.notEqual(envelope.ciphertext, "provider-secret");
  assert.deepEqual(decryptChannelSecrets(envelope, encryptionKey), { accessToken: "provider-secret" });

  const repository = new InMemorySocialRepository();
  const app = await createSocialListenerApp({
    env: { ...serviceEnv, CHANNEL_CONFIG_ENCRYPTION_KEY: encryptionKey },
    repository,
    fetchImpl: async () => providerResponse({ id: "page-42", name: "Saved Page" }),
    logger: silentLogger,
  });
  const save = await app.handle(serviceRequest("/channel-configurations/facebook", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      enabled: true,
      environment: "production",
      pageId: "page-42",
      adAccountId: "act_42",
      appId: "app-42",
      loginMode: "facebook_login",
      tokenType: "page",
      callbackUrl: "https://crm.example.com/oauth/meta",
      requiredScopes: "pages_read_engagement pages_messaging ads_management",
      grantedScopes: "pages_read_engagement pages_messaging ads_management",
      permissionsValidatedAt: "2026-08-17T12:00:00Z",
      appMode: "live",
      advancedAccessStatus: "approved",
      businessVerificationStatus: "verified",
      webhookUrl: "https://listener.example.com/webhooks/meta",
      webhookSubscribedFields: "messages feed",
      webhookSubscribedAt: "2026-08-17T12:00:00Z",
      secrets: { accessToken: "provider-secret", appSecret: "app-secret-42" },
    }),
  }));
  assert.equal(save.status, 200);

  const list = await app.handle(serviceRequest("/channel-configurations"));
  const listed = await list.json();
  const serialized = JSON.stringify(listed);
  assert.doesNotMatch(serialized, /provider-secret|app-secret-42/);
  assert.match(serialized, /\*\*\*\*\*\*\*\*/);
  const facebook = listed.channels.find((item) => item.channel === "facebook");
  assert.equal(facebook.adAccountId, "act_42");
  assert.equal(facebook.productionReadiness.ready, false);

  const verify = await app.handle(serviceRequest("/channel-configurations/facebook/test", { method: "POST" }));
  assert.equal(verify.status, 200);
  const verified = await verify.json();
  assert.equal(verified.result.status, "connected");
  assert.equal(verified.channel.status, "connected");
  assert.equal(verified.channel.productionReadiness.ready, true);
});

test("content persists with relationships and production mode is gated by provider readiness", async () => {
  const encryptionKey = Buffer.alloc(32, 8).toString("base64");
  const repository = new InMemorySocialRepository();
  const app = await createSocialListenerApp({
    env: { ...serviceEnv, CHANNEL_CONFIG_ENCRYPTION_KEY: encryptionKey },
    repository,
    fetchImpl: async () => providerResponse({ id: "ig-42", username: "saved-account" }),
    logger: silentLogger,
  });
  await app.handle(serviceRequest("/channel-configurations/instagram", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: true, accountId: "ig-42", pageId: "page-42", secrets: { accessToken: "ig-secret" } }),
  }));
  await app.handle(serviceRequest("/channel-configurations/instagram/test", { method: "POST" }));

  const campaignResponse = await app.handle(serviceRequest("/content", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ entity: "campaign", name: "SQL Campaign", platform: "Instagram", audience: "Founders", message: "Register now", budget: 25 }),
  }));
  const campaign = (await campaignResponse.json()).record;
  assert.equal(campaign.status, "draft");

  const blocked = await app.handle(serviceRequest("/content/campaign-mode", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: campaign.id, mode: "production" }),
  }));
  assert.equal(blocked.status, 409);

  const pageResponse = await app.handle(serviceRequest("/content", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ entity: "landing_page", campaignId: campaign.id, title: "SQL Page", slug: "sql-page", headline: "Join us" }),
  }));
  assert.equal(pageResponse.status, 201);
  const production = await app.handle(serviceRequest("/content/campaign-mode", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: campaign.id, mode: "production" }),
  }));
  assert.equal(production.status, 200);
  assert.equal((await production.json()).record.status, "production");

  const productionEdit = await app.handle(serviceRequest("/content", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      entity: "campaign", id: campaign.id, name: "SQL Campaign Updated",
      platform: "Instagram", audience: "Founders", message: "Updated while live",
      budget: 30, status: "production",
    }),
  }));
  assert.equal(productionEdit.status, 200);
  assert.equal((await productionEdit.json()).record.status, "production");

  const reload = await app.handle(serviceRequest("/content"));
  const content = await reload.json();
  assert.equal(content.campaigns.length, 1);
  assert.equal(content.campaigns[0].message, "Updated while live");
  assert.equal(content.pages[0].campaignId, campaign.id);
});

test("campaign, landing page, and webinar edits update existing records without duplicates", async () => {
  const { app } = await createApp();
  const save = async (method, payload) => {
    const response = await app.handle(serviceRequest("/content", {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }));
    return { response, body: await response.json() };
  };

  const createdCampaign = await save("POST", {
    entity: "campaign", name: "Original campaign", platform: "Instagram",
    audience: "Founders", message: "Original message", budget: 20, status: "draft",
  });
  assert.equal(createdCampaign.response.status, 201);
  const campaignId = createdCampaign.body.record.id;

  const createdPage = await save("POST", {
    entity: "landing_page", campaignId, title: "Original page", slug: "original-page",
    headline: "Original headline", webinarUrl: "https://example.com/original",
    paymentUrl: "https://example.com/pay", status: "published",
  });
  assert.equal(createdPage.response.status, 201);
  const pageId = createdPage.body.record.id;

  const createdWebinar = await save("POST", {
    entity: "webinar", campaignId, landingPageId: pageId, title: "Original webinar",
    description: "Original description", webinarUrl: "https://example.com/webinar", status: "draft",
  });
  assert.equal(createdWebinar.response.status, 201);
  const webinarId = createdWebinar.body.record.id;

  const campaignUpdate = await save("PUT", {
    entity: "campaign", id: campaignId, name: "Edited campaign", platform: "Multi-channel",
    audience: "Growth teams", message: "Edited message", budget: 75, status: "draft",
  });
  assert.equal(campaignUpdate.response.status, 200);
  assert.equal(campaignUpdate.body.record.name, "Edited campaign");

  const pageUpdate = await save("PUT", {
    entity: "landing_page", id: pageId, campaignId, title: "Edited page", slug: "edited-page",
    headline: "Edited headline", teaser: "Edited teaser", webinarUrl: "https://example.com/edited",
    paymentUrl: "https://example.com/checkout", status: "published",
  });
  assert.equal(pageUpdate.response.status, 200);
  assert.equal(pageUpdate.body.record.slug, "edited-page");

  const webinarUpdate = await save("PUT", {
    entity: "webinar", id: webinarId, campaignId, landingPageId: pageId,
    title: "Edited webinar", description: "Edited description",
    scheduledAt: "2026-09-01T14:30:00.000Z", webinarUrl: "https://example.com/live",
    status: "published",
  });
  assert.equal(webinarUpdate.response.status, 200);
  assert.equal(webinarUpdate.body.record.title, "Edited webinar");

  const reload = await app.handle(serviceRequest("/content"));
  const content = await reload.json();
  assert.equal(content.campaigns.length, 1);
  assert.equal(content.pages.length, 1);
  assert.equal(content.webinars.length, 1);
  assert.equal(content.campaigns[0].message, "Edited message");
  assert.equal(content.pages[0].headline, "Edited headline");
  assert.equal(content.webinars[0].description, "Edited description");
  assert.equal(content.webinars[0].landingPageId, pageId);

  const missing = await save("PUT", {
    entity: "campaign", id: "campaign:999", name: "Missing", platform: "Instagram",
    audience: "Founders", message: "No insert", budget: 0, status: "draft",
  });
  assert.equal(missing.response.status, 404);
  assert.equal((await (await app.handle(serviceRequest("/content"))).json()).campaigns.length, 1);

  const missingId = await save("PUT", {
    entity: "webinar", title: "No ID", status: "draft",
  });
  assert.equal(missingId.response.status, 400);

  const invalidUrl = await save("PUT", {
    entity: "landing_page", id: pageId, campaignId, title: "Edited page", slug: "edited-page",
    headline: "Edited headline", webinarUrl: "not-a-url", status: "published",
  });
  assert.equal(invalidUrl.response.status, 400);
});

test("every routine lead path is idempotent and persists attribution", async () => {
  const { app, repository } = await createApp();
  for (const routine of [
    "facebook_listener", "instagram_listener", "x_listener", "landing_page_registration",
    "webinar_registration", "campaign_conversion", "ai_social_listener",
  ]) {
    const request = () => app.handle(serviceRequest("/routine-leads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ routine, externalEventId: `${routine}-1`, name: "Routine Lead", email: "routine@example.com" }),
    }));
    assert.equal((await request()).status, 201);
    const duplicate = await request();
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).duplicate, true);
  }
  assert.equal(repository.routineEvents.size, 7);
  assert.equal(repository.leads.size, 1);
});

test("landing registration timestamps are server-authored UTC and project once in device-local timelines", async () => {
  const { app } = await createApp();
  const request = () => app.handle(serviceRequest("/routine-leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      routine: "landing_page_registration",
      externalEventId: "registration-time-1",
      name: "Timestamp Lead",
      email: "timestamp@example.test",
      occurredAt: "1900-01-01T00:00:00-05:00",
    }),
  }));

  const before = Date.now();
  const firstResponse = await request();
  const after = Date.now();
  const first = await firstResponse.json();
  assert.equal(firstResponse.status, 201);
  assert.match(first.registeredAtUtc, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.match(first.registeredAtBogota, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}-05:00$/);
  assert.ok(Date.parse(first.registeredAtUtc) >= before && Date.parse(first.registeredAtUtc) <= after);
  assert.equal(Date.parse(first.registeredAtUtc), Date.parse(first.registeredAtBogota));

  const duplicateResponse = await request();
  const duplicate = await duplicateResponse.json();
  assert.equal(duplicateResponse.status, 200);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.registeredAtUtc, first.registeredAtUtc);
  assert.equal(duplicate.registeredAtBogota, first.registeredAtBogota);

  const unifiedResponse = await app.handle(serviceRequest(`/leads/${first.leadId}/unified`));
  const unified = await unifiedResponse.json();
  assert.equal(unifiedResponse.status, 200);
  assert.deepEqual(unified.timeZone, { authoritative: "UTC", display: "DEVICE_LOCAL" });
  assert.equal(unified.timeline.filter((item) => item.interactionType === "LEAD_FORM_SUBMISSION").length, 1);
});

test("AI uses a structured Responses API result and saves a reviewable SQL draft", async () => {
  const repository = new InMemorySocialRepository();
  const app = await createSocialListenerApp({
    env: { ...serviceEnv, OPENAI_API_KEY: "test-openai-key", OPENAI_MODEL: "gpt-5.6" },
    repository,
    adapters: adapters(async () => providerResponse({ id: "provider-1" })),
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://api.openai.com/v1/responses");
      const requestBody = JSON.parse(init.body);
      assert.equal(requestBody.text.format.type, "json_schema");
      assert.equal(requestBody.text.format.strict, true);
      return providerResponse({
        id: "resp_test",
        output_text: JSON.stringify({ name: "AI Campaign", platform: "Instagram", audience: "Founders", message: "Join the webinar", budget: 50 }),
      });
    },
    logger: silentLogger,
  });
  const response = await app.handle(serviceRequest("/ai/drafts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ entity: "campaign", brief: "Create a founder webinar campaign." }),
  }));
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(result.record.createdByAi, true);
  assert.equal(result.record.status, "draft");
  assert.match(result.record.id, /^campaign:/);
});

test("automation, scoring, and unified lead endpoints are independently operable", async () => {
  const { app } = await createApp();
  const createdResponse = await app.handle(serviceRequest("/content", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      entity: "campaign",
      name: "Paid webinar leads",
      platform: "Facebook",
      audience: "Business owners",
      message: "Request pricing and watch the webinar.",
      budget: 80,
      status: "draft",
      sourceType: "PAID",
      externalCampaignId: "meta-campaign-1",
      leadFormId: "meta-form-1",
      cadenceMinutes: 15,
      maxRetries: 4,
    }),
  }));
  assert.equal(createdResponse.status, 201);
  const campaign = (await createdResponse.json()).record;
  assert.equal(campaign.sourceType, "PAID");
  assert.equal(campaign.cadenceMinutes, 15);

  const started = await app.handle(serviceRequest("/campaign-automation/action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: campaign.id, action: "start" }),
  }));
  assert.equal(started.status, 200);
  assert.equal((await started.json()).record.automationStatus, "RUNNING");
  const automation = await (await app.handle(serviceRequest("/campaign-automation"))).json();
  assert.equal(automation.campaigns.length, 1);
  assert.equal(automation.campaigns[0].leadFormId, "meta-form-1");

  const scoringResponse = await app.handle(serviceRequest("/scoring", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      rules: { PRICE_REQUEST: 35 },
      thresholds: { COLD: 0, WARM: 25, HOT: 60, VERY_HOT: 90 },
    }),
  }));
  assert.equal(scoringResponse.status, 200);
  const scoring = await scoringResponse.json();
  assert.equal(scoring.rules.PRICE_REQUEST, 35);
  assert.equal(scoring.thresholds.VERY_HOT, 90);

  const leadResponse = await app.handle(serviceRequest("/leads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Unified Person", email: "unified@example.test", source: "Manual", value: 0 }),
  }));
  const lead = (await leadResponse.json()).lead;
  const leadId = String(lead.id).replace("social:", "");
  const unifiedResponse = await app.handle(serviceRequest(`/leads/${leadId}/unified`));
  assert.equal(unifiedResponse.status, 200);
  assert.equal((await unifiedResponse.json()).lead.email, "unified@example.test");
});

test("CRM report endpoints validate filters and pass normalized pagination to the repository", async () => {
  const repository = new InMemorySocialRepository();
  let request;
  repository.getReport = async (reportName, filters) => {
    request = { reportName, filters };
    return {
      rows: [{ leadId: 7, leadName: "Priority Lead", leadScore: 91, temperature: "HOT" }],
      pagination: { page: filters.page, pageSize: filters.pageSize, total: 1, totalPages: 1 },
    };
  };
  const app = await createSocialListenerApp({
    env: serviceEnv,
    repository,
    adapters: adapters(async () => providerResponse({ id: "provider-1" })),
    logger: silentLogger,
  });

  const response = await app.handle(serviceRequest(
    "/reports/leads/scoring?scoreBand=hot&minScore=80&platform=instagram&campaignId=campaign%3A7&page=2&pageSize=50&sort=score_desc",
  ));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.report, "lead-scoring");
  assert.equal(body.rows[0].leadScore, 91);
  assert.deepEqual(request, {
    reportName: "lead-scoring",
    filters: {
      scoreBand: "HOT",
      minScore: 80,
      maxScore: null,
      intent: null,
      platform: "instagram",
      source: null,
      campaignId: "campaign:7",
      startDate: null,
      endDate: null,
      search: null,
      sort: "score_desc",
      page: 2,
      pageSize: 50,
    },
  });

  const invalidRange = await app.handle(serviceRequest("/reports/leads/scoring?minScore=90&maxScore=20"));
  assert.equal(invalidRange.status, 400);
  assert.match((await invalidRange.json()).error, /Minimum score/i);

  const veryHot = await app.handle(serviceRequest("/reports/leads/temperature?scoreBand=VERY_HOT"));
  assert.equal(veryHot.status,200);
  const invalidBand = await app.handle(serviceRequest("/reports/leads/temperature?scoreBand=UNKNOWN"));
  assert.equal(invalidBand.status, 400);
  assert.match((await invalidBand.json()).error, /COLD, WARM, HOT, or VERY_HOT/i);
});

test("split names, company and individual social profiles round-trip through the lead API", async()=>{
  const {app}=await createApp();
  async function send(method,body){
    return app.handle(serviceRequest("/leads",{method,headers:{"content-type":"application/json"},body:JSON.stringify(body)}));
  }
  const created=await send("POST",{firstName:"Ana",lastName:"de la Cruz",company:"Cruz Co",source:"Instagram",
    instagram:"@anac",facebook:"fb-profile",x:"@cruzx",email:"ANA@example.com"});
  assert.equal(created.status,201);
  const {lead}=await created.json();
  assert.equal(lead.firstName,"Ana");assert.equal(lead.lastName,"de la Cruz");assert.equal(lead.name,"Ana de la Cruz");
  assert.equal(lead.displayCompany,"Cruz Co");assert.equal(lead.email,"ana@example.com");
  const updated=await send("PUT",{leadId:1,firstName:"Anne",company:"",x:"@newx"});
  assert.equal(updated.status,200);
  const result=(await (await app.handle(serviceRequest("/leads"))).json()).leads[0];
  assert.equal(result.name,"Anne de la Cruz");assert.equal(result.email,"ana@example.com");
  assert.equal(result.displayCompany,"@anac");assert.equal(result.company,"");
  assert.equal(result.instagram,"@anac");assert.equal(result.facebook,"fb-profile");assert.equal(result.x,"@newx");
  const handle=await send("POST",{instagram:"@shop2",source:"Instagram"});
  assert.equal(handle.status,201);assert.equal((await handle.json()).lead.name,"@shop2");
  assert.equal((await send("POST",{email:"bad address"})).status,400);
});

test("manual lead creation and editing reject duplicate email and social handles without changing either lead",async()=>{
 const {app}=await createApp();
 const send=(method,body)=>app.handle(serviceRequest("/leads",{method,headers:{"content-type":"application/json"},body:JSON.stringify(body)}));
 const original={firstName:"Lead",lastName:"One",email:"one@example.org",instagram:"@Store",facebook:"my-page",x:"@shop"};
 assert.equal((await send("POST",original)).status,201);
 assert.equal((await send("POST",{firstName:"Other",email:"other@example.org",x:"@Store"})).status,201);
 for(const field of [{email:" ONE@example.org "},{instagram:"https://www.instagram.com/store/?igsh=foo"},
   {facebook:"https://fb.com/MY-PAGE"},{x:"https://twitter.com/SHOP/"}]){
  for(const method of ["POST","PUT"]){
   const response=await send(method,{...(method==="PUT"?{leadId:2}:{}),firstName:"Overwrite",...field});
   assert.equal(response.status,409);
   assert.match((await response.json()).error,/Duplicate/);
  }
 }
 const leads=(await (await app.handle(serviceRequest("/leads"))).json()).leads;
 assert.equal(leads.length,2);
 assert.equal(leads.find(l=>l.id==="social:1").firstName,"Lead");
 assert.equal(leads.find(l=>l.id==="social:2").email,"other@example.org");
 assert.equal((await send("PUT",{leadId:1,...original,firstName:"Updated"})).status,200);
});
