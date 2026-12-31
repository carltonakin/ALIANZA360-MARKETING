import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import {
  SOCIAL_CHANNELS,
  SocialListener,
  createAdaptersFromEnv,
  extractMetaWebhookEvents,
  verifyMetaSignature,
  verifyMetaWebhookChallenge,
} from "./core.mjs";
import {
  channelConfigurationsToEnv,
  encryptChannelSecrets,
  exchangeAuthorizationCode,
  normalizeChannelConfiguration,
  normalizeChannelName,
  publicChannelConfiguration,
} from "./channel-config.mjs";
import { generateAiDraft, generateLeadReplySuggestion } from "./ai.mjs";
import { CampaignAutomationEngine } from "./campaign-automation.mjs";
import {
  DEFAULT_SCORING_RULES,
  DEFAULT_TEMPERATURE_THRESHOLDS,
  evaluateSocialEvent,
  INTENT_CATEGORIES,
} from "./intelligence.mjs";
import { SqlServerRepository } from "./sql-server.mjs";
import { createBufferAdapterFromEnv } from "./buffer-adapter.mjs";
import { BufferCampaignService } from "./buffer-campaigns.mjs";
import {
  AI_PROVIDER_DEFINITIONS,
  AIProviderService,
  providerCapabilities,
  safeAiMessage,
} from "./ai-providers.mjs";
import {
  AICampaignAutomationEngine,
  normalizeAiCampaignInput,
} from "./ai-campaign-automation.mjs";
import { AIImageService, campaignMediaLibrary } from "./ai-campaign-media.mjs";
import { AuthService } from "./auth.mjs";
import { ProspectGroups } from "./prospect-groups.mjs";
import { LeadWorkflow, calendlyEvent } from "./lead-workflow.mjs";
import { emailValid } from "../lib/email-marketing.mjs";
import { leadProfile } from "../lib/lead-profile.mjs";
import { EmailMarketingService } from "./email-marketing.mjs";
import { dashboardSummary } from "./dashboard.mjs";
import { AcquisitionSearchService, ACQUISITION_SEARCH_PROVIDERS } from "./acquisition-search.mjs";
import {
  AcquisitionService,
  COMMUNICATION_CHANNELS,
  SEARCH_SOURCE_DEFINITIONS,
} from "./acquisition.mjs";
import {
  AcquisitionEmailWorker,
} from "./acquisition-email.mjs";
import {
  campaignMediaMaximumBytes,
  storeCampaignMediaBuffer,
} from "../lib/campaign-media.mjs";
import {
  LANDING_PAGE_SUBMIT_TEXT,
  normalizeLandingPageCta,
  normalizeLandingPageMedia,
} from "../lib/landing-page-video.mjs";
import { normalizePostUrl } from "../lib/post-url.mjs";
import {
  landingPageMediaReferences,
  normalizeLandingPageBlocks,
  projectLegacyLandingPageFields,
} from "../lib/landing-page-studio.mjs";

/*
|--------------------------------------------------------------------------
| EXPRESS SERVER
|--------------------------------------------------------------------------
|
| server.mjs is an ES module. createRequire allows us to use the requested:
|
| const express = require("express");
|
*/

const require = createRequire(import.meta.url);
const express = require("express");
const multer = require("multer");

const app = express();

const requestedPort =
  process.env.PORT ||
  process.env.SOCIAL_LISTENER_PORT ||
  "3000";

const PORT = Number(requestedPort);

const REPORT_PATHS = new Map([
  ["/reports/leads/scoring", "lead-scoring"],
  ["/reports/leads/temperature", "lead-temperature"],
  ["/reports/leads/intents", "lead-intents"],
  ["/reports/leads/sources", "lead-sources"],
  ["/reports/campaigns/lead-performance", "campaign-lead-performance"],
  ["/reports/leads/engagement", "lead-engagement"],
  ["/reports/leads/hot", "hot-leads"],
]);

const REPORT_DEFAULT_SORTS = Object.freeze({
  "lead-scoring": "score_desc",
  "lead-temperature": "temperature_asc",
  "lead-intents": "lead_count_desc",
  "lead-sources": "lead_count_desc",
  "campaign-lead-performance": "total_leads_desc",
  "lead-engagement": "last_interaction_desc",
  "hot-leads": "score_desc",
});

const REPORT_SORTS = new Set([
  "score_desc", "score_asc", "name_asc", "name_desc", "last_interaction_asc",
  "last_interaction_desc", "intent_asc", "temperature_asc", "lead_count_desc",
  "average_score_desc", "recent_desc", "source_asc", "campaign_asc",
  "total_leads_desc", "inbound_desc", "outbound_desc",
]);

if (
  !Number.isInteger(PORT) ||
  PORT < 1 ||
  PORT > 65_535
) {
  throw new Error(
    "PORT must be an integer between 1 and 65535."
  );
}

/*
|--------------------------------------------------------------------------
| ROOT ROUTE
|--------------------------------------------------------------------------
*/

app.get("/", (req, res) => {
  res.send("Server is running");
});

/*
|--------------------------------------------------------------------------
| RESPONSE HELPERS
|--------------------------------------------------------------------------
*/

function json(payload, status = 200) {
  return Response.json(payload, {
    status,
    headers: {
      "cache-control": "no-store",
    },
  });
}

function safeMessage(error) {
  return error instanceof Error
    ? error.message
        .replace(
          /(access[_ -]?token|bearer|api[_ -]?key|secret|password)\s*[:=]\s*[^\s,;]+/gi,
          "$1=[redacted]"
        )
        .replace(
          /Bearer\s+[A-Za-z0-9._~+/-]+/gi,
          "Bearer [redacted]"
        )
        .slice(0, 300)
    : "Unexpected listener error.";
}

function acquisitionSaveDiagnosticCode(error) {
  const number = error?.number ?? error?.originalError?.number;
  if (Number.isSafeInteger(number) && number > 0 && number < 100_000) return `SQL_${number}`;
  const code = String(error?.code || "").toUpperCase();
  return /^[A-Z][A-Z0-9_]{0,31}$/.test(code) ? code : "UNCLASSIFIED";
}

function publicAiProvider(configuration) {
  return {
    id: configuration.id,
    providerCode: configuration.providerCode,
    providerName: configuration.providerName,
    model: configuration.model,
    enabled: configuration.enabled,
    isDefault: configuration.isDefault,
    capabilities: configuration.capabilities || providerCapabilities(configuration.providerCode),
    hasSecret: Boolean(configuration.hasSecret || configuration.secrets?.apiKey),
    maskedSecret: configuration.hasSecret || configuration.secrets?.apiKey ? "********" : "",
    connectionStatus: configuration.connectionStatus || "NOT_TESTED",
    lastTestedAt: configuration.lastTestedAt || null,
    lastSuccessAt: configuration.lastSuccessAt || null,
    lastErrorAt: configuration.lastErrorAt || null,
    lastError: configuration.lastError ? safeMessage(new Error(configuration.lastError)) : null,
    updatedAt: configuration.updatedAt || null,
  };
}

function textField(value, maximum) {
  return String(value ?? "").trim().slice(0, maximum);
}

function companyProfileInput(body = {}) {
  const profile = {
    companyName: textField(body.companyName, 255),
    companyDescription: textField(body.companyDescription, 16_000),
    productsServices: textField(body.productsServices, 16_000),
    targetAudience: textField(body.targetAudience, 16_000),
    brandVoice: textField(body.brandVoice, 2000),
    offers: textField(body.offers, 16_000),
    website: textField(body.website, 2048),
    preferredCTA: textField(body.preferredCTA, 500),
    industry: textField(body.industry, 255),
    businessGoals: textField(body.businessGoals, 16_000),
    otherProfileContext: textField(body.otherProfileContext, 16_000),
  };
  if (!profile.companyName) throw Object.assign(new Error("Company name is required."), { statusCode: 400 });
  if (profile.website) {
    try {
      const url = new URL(profile.website);
      if (!new Set(["http:", "https:"]).has(url.protocol)) throw new Error("invalid protocol");
      profile.website = url.toString();
    } catch {
      throw Object.assign(new Error("Company website must be a valid HTTP or HTTPS URL."), { statusCode: 400 });
    }
  }
  return profile;
}

function equalToken(left, right) {
  if (!left || !right || left.length !== right.length) {
    return false;
  }

  let mismatch = 0;

  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }

  return mismatch === 0;
}

function authorized(request, env) {
  const expected = env.SERVICE_AUTH_TOKEN;

  const provided =
    request.headers
      .get("authorization")
      ?.replace(/^Bearer\s+/i, "") || "";

  return equalToken(provided, expected);
}

function authorizedExpressRequest(request, env) {
  const provided = String(request.headers.authorization || "").replace(/^Bearer\s+/i, "");
  return equalToken(provided, env.SERVICE_AUTH_TOKEN);
}

function uploadErrorStatus(error) {
  if (error?.code === "LIMIT_FILE_SIZE") return 413;
  if (error instanceof multer.MulterError) return 400;
  return Number.isInteger(error?.statusCode) ? error.statusCode : 500;
}

export function registerCampaignMediaExpressRoutes(expressApp, {
  env = process.env,
  logger = console,
  storeMedia = storeCampaignMediaBuffer,
} = {}) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: campaignMediaMaximumBytes(env),
      files: 1,
      fields: 30,
      parts: 31,
      fieldSize: 4096,
    },
  }).single("media");

  expressApp.post(
    "/api/media",
    (request, response) => {
      if (!authorizedExpressRequest(request, env)) {
        response.status(401).json({ ok: false, error: "Unauthorized." });
        return;
      }

      upload(request, response, async (uploadError) => {
        try {
          if (uploadError) throw uploadError;
          if (!request.file) {
            const error = new Error("Choose an image or video file to upload.");
            error.statusCode = 400;
            throw error;
          }
          const purpose = String(request.body.purpose || "").toLowerCase();
          if (
            purpose === "landing_page_video" &&
            !new Set(["video/mp4", "video/quicktime"]).has(String(request.file.mimetype || "").toLowerCase())
          ) {
            const error = new Error("Landing-page videos must be MP4 or MOV files.");
            error.statusCode = 400;
            throw error;
          }
          if (
            purpose === "landing_page_picture" &&
            !new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]).has(String(request.file.mimetype || "").toLowerCase())
          ) {
            const error = new Error("Landing-page pictures must be JPEG, PNG, WebP, or GIF files.");
            error.statusCode = 400;
            throw error;
          }
          const requestedServices = Array.isArray(request.body.targetServices)
            ? request.body.targetServices
            : [request.body.targetServices];
          const media = await storeMedia({
            filename: request.file.originalname,
            mimeType: request.file.mimetype,
            size: request.file.size,
            bytes: request.file.buffer,
          }, {
            env,
            postType: String(request.body.postType || "POST"),
            targetServices: requestedServices.map((value) => String(value || "").trim().toLowerCase()).filter(Boolean),
          });
          logger.info?.(JSON.stringify({
            component: "campaign_media",
            operation: "express_upload",
            status: "uploaded",
            provider: "cloudinary",
            originalFileName: media.originalFileName,
            mimeType: media.mimeType,
            size: media.size,
            assetId: media.assetId,
            publicId: media.publicId,
            resourceType: media.resourceType,
            format: media.format,
            mediaUrl: media.mediaUrl,
          }));
          response.status(201).json({
            ok: true,
            assetId: media.assetId,
            publicId: media.publicId,
            resourceType: media.resourceType,
            format: media.format,
            size: media.size,
            mediaUrl: media.mediaUrl,
            media,
          });
        } catch (error) {
          const status = uploadErrorStatus(error);
          logger.error?.(JSON.stringify({
            component: "campaign_media",
            operation: "express_upload",
            status: "failed",
            statusCode: status,
            error: safeMessage(error),
          }));
          response.status(status).json({
            ok: false,
            error: status < 500 ? safeMessage(error) : "The campaign media could not be stored.",
          });
        }
      });
    },
  );
}

async function readJson(request) {
  const raw = await request.text();

  if (raw.length > 1_000_000) {
    const error = new Error(
      "Request payload is too large."
    );

    error.statusCode = 413;

    throw error;
  }

  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    const error = new Error(
      "Malformed JSON payload."
    );

    error.statusCode = 400;

    throw error;
  }
}

/*
|--------------------------------------------------------------------------
| SOCIAL CHANNEL HELPERS
|--------------------------------------------------------------------------
*/

function normalizeRequestedChannels(value) {
  if (!Array.isArray(value)) {
    return SOCIAL_CHANNELS;
  }

  return value
    .map((channel) => {
      const name =
        typeof channel === "string"
          ? channel
          : channel?.name || channel?.channel;

      const normalized = String(
        name || ""
      ).toLowerCase();

      if (normalized.startsWith("instagram")) {
        return "instagram";
      }

      if (normalized.startsWith("facebook")) {
        return "facebook";
      }

      if (
        normalized === "x" ||
        normalized.includes("twitter")
      ) {
        return "x";
      }

      return normalized;
    })
    .filter((channel) =>
      SOCIAL_CHANNELS.includes(channel)
    );
}

/*
|--------------------------------------------------------------------------
| LEADS
|--------------------------------------------------------------------------
*/

const LEAD_STATUSES = new Set([
  "New",
  "Engaged",
  "Hot",
  "Registered",
  "Customer",
]);

function cleanLeadValue(value, maxLength) {
  if (
    value === null ||
    value === undefined
  ) {
    return null;
  }

  const cleaned = String(value).trim();

  if (!cleaned) {
    return null;
  }

  if (cleaned.length > maxLength) {
    const error = new Error(
      `A lead field exceeds its ${maxLength}-character limit.`
    );

    error.statusCode = 400;

    throw error;
  }

  return cleaned;
}

function socialHandle(value) {
  const normalized = cleanLeadValue(value, 255)?.replace(/^@+/, "") || null;
  if (normalized && /\s|\//.test(normalized)) {
    const error = new Error("Social handles cannot contain spaces or slashes.");
    error.statusCode = 400;
    throw error;
  }
  return normalized;
}

function normalizeLeadInput(body) {
  const lastIntentProvided = Object.prototype.hasOwnProperty.call(body, "lastIntent") ||
    Object.prototype.hasOwnProperty.call(body, "intent");
  const crmNotesProvided = Object.prototype.hasOwnProperty.call(body, "crmnotes") ||
    Object.prototype.hasOwnProperty.call(body, "crmNotes");
  const email=cleanLeadValue(body.email,254)?.toLowerCase()||null;
  if(email&&!emailValid(email))throw Object.assign(new Error("Enter a valid primary email address."),{statusCode:400});
  const legacyName=cleanLeadValue(body.name,255);
  const company=cleanLeadValue(body.company,255);
  const firstName=cleanLeadValue(body.firstName,120),lastName=cleanLeadValue(body.lastName,120);
  const source=cleanLeadValue(body.source,100)||"Manual";
  const phone=cleanLeadValue(body.phone,80);
  const profile=leadProfile({firstName,lastName,company,email,phone,source,
    name:legacyName,instagram:cleanLeadValue(body.instagram,500),facebook:cleanLeadValue(body.facebook,500),
    x:cleanLeadValue(body.x,500),socialUsername:cleanLeadValue(body.social,500)});
  if(!profile.name)throw Object.assign(new Error("Enter a lead name, company, email, phone or social profile."),{statusCode:400});
  const provided=Object.keys(body);
  if(legacyName)provided.push("firstName","lastName");
  for(const field of ["instagram","facebook","x"])if(profile[field]&&!provided.includes(field))provided.push(field);

  const value = Number(
    body.value || 0
  );

  if (
    !Number.isFinite(value) ||
    value < 0
  ) {
    const error = new Error(
      "Estimated value must be a non-negative number."
    );

    error.statusCode = 400;

    throw error;
  }

  return {
    name:profile.name.slice(0,255),firstName:cleanLeadValue(profile.firstName,120),lastName:cleanLeadValue(profile.lastName,120),
    company,email,phone,source,provided,instagram:profile.instagram||null,facebook:profile.facebook||null,x:profile.x||null,

    lastIntent: cleanLeadValue(
      body.lastIntent ?? body.intent,
      64
    ),

    crmNotes: cleanLeadValue(
      body.crmnotes ?? body.crmNotes,
      10000
    ),

    lastIntentProvided,
    crmNotesProvided,

    value,
  };
}

const LEAD_INTERACTION_TYPES = new Set(["COMMENT", "DM"]);
const LEAD_INTERACTION_DIRECTIONS = new Set(["INBOUND", "OUTBOUND"]);
const INTENT_ALIASES = Object.freeze({
  BOOKING: "APPOINTMENT_REQUEST",
  PRICING: "PRICE_REQUEST",
  PURCHASE: "PURCHASE_INTENT",
  QUOTE: "QUOTE_REQUEST",
  DEMO: "DEMO_REQUEST",
  INFORMATION: "INFORMATION_REQUEST",
});
const CRM_OWNED_SCORING_FIELDS = new Set([
  "score", "leadscore", "scoreband", "intentscore", "engagementscore",
  "fitscore", "recencyscore", "sourcescore", "scorereason", "lastscoredat",
]);

function rejectClientScoringFields(body) {
  const supplied = Object.keys(body || {}).find((name) =>
    CRM_OWNED_SCORING_FIELDS.has(String(name).replaceAll("_", "").toLowerCase()));
  if (!supplied) return;
  const error = new Error(`${supplied} is CRM-owned and cannot be supplied by an integration.`);
  error.statusCode = 400;
  throw error;
}

function optionalPositiveId(value, name) {
  if (value === null || value === undefined || value === "") return null;
  const id = Number(String(value).replace(/^[^:]+:/, ""));
  if (!Number.isInteger(id) || id < 1) {
    const error = new Error(`${name} must be a positive integer.`);
    error.statusCode = 400;
    throw error;
  }
  return id;
}

function publicNumericId(value) {
  if (value === null || value === undefined || value === "") return null;
  const id = Number(String(value).replace(/^[^:]+:/, ""));
  return Number.isInteger(id) && id > 0 ? id : value;
}

function interactionApiResult(result) {
  return {
    ...result,
    leadId: publicNumericId(result.leadId),
    interactionId: publicNumericId(result.interactionId),
    duplicateInteraction: Boolean(result.duplicate),
    scoreReason: result.scoreReason || result.reason || "",
  };
}

function normalizeLeadInteractionInput(body) {
  rejectClientScoringFields(body);
  const leadId = optionalPositiveId(body.leadId, "LeadId");
  const platformValue = cleanLeadValue(body.platform ?? body.channel, 32)?.toLowerCase();
  const platform = platformValue === "twitter" ? "x" : platformValue;
  if (!platform || !SOCIAL_CHANNELS.includes(platform)) {
    const error = new Error("Platform must be facebook, instagram, or x.");
    error.statusCode = 400;
    throw error;
  }

  const externalInteractionId = cleanLeadValue(
    body.externalInteractionId ?? body.externalEventId ?? body.interactionId,
    255,
  );
  if (!externalInteractionId) {
    const error = new Error("ExternalInteractionId is required.");
    error.statusCode = 400;
    throw error;
  }

  const externalUserId = cleanLeadValue(body.externalUserId ?? body.platformUserId, 255);
  const username = cleanLeadValue(body.username, 255);
  if (!leadId && !externalUserId && !username) {
    const error = new Error("LeadId, ExternalUserId, or Username is required.");
    error.statusCode = 400;
    throw error;
  }

  const rawType = String(body.interactionType || "").trim().toUpperCase().replaceAll("-", "_");
  const interactionType = rawType === "DIRECT_MESSAGE" ? "DM" : rawType;
  if (!LEAD_INTERACTION_TYPES.has(interactionType)) {
    const error = new Error("InteractionType must be COMMENT or DM.");
    error.statusCode = 400;
    throw error;
  }

  const direction = String(body.direction || "INBOUND").trim().toUpperCase();
  if (!LEAD_INTERACTION_DIRECTIONS.has(direction)) {
    const error = new Error("Direction must be INBOUND or OUTBOUND.");
    error.statusCode = 400;
    throw error;
  }
  if (direction === "OUTBOUND" && body.deliveryConfirmed !== true) {
    const error = new Error("Outbound interactions require successful delivery confirmation.");
    error.statusCode = 409;
    throw error;
  }

  const message = cleanLeadValue(body.messageText ?? body.message, 100_000);
  if (!message) {
    const error = new Error("MessageText is required.");
    error.statusCode = 400;
    throw error;
  }

  const occurred = body.createdAt ?? body.occurredAt;
  const occurredAt = occurred ? new Date(occurred) : new Date();
  if (Number.isNaN(occurredAt.getTime())) {
    const error = new Error("CreatedAt must be a valid date and time.");
    error.statusCode = 400;
    throw error;
  }

  const classification = body.classification && typeof body.classification === "object"
    ? body.classification
    : {};
  const rawIntent = String(body.intent ?? classification.intent ?? "").trim().toUpperCase().replaceAll(" ", "_");
  const intent = INTENT_ALIASES[rawIntent] || rawIntent;
  if (intent && !INTENT_CATEGORIES.includes(intent)) {
    const error = new Error("Intent is not a supported CRM intent category.");
    error.statusCode = 400;
    throw error;
  }
  const confidenceValue = body.intentConfidence ?? classification.confidence;
  const intentConfidence = confidenceValue === null || confidenceValue === undefined || confidenceValue === ""
    ? null
    : Number(confidenceValue);
  if (intentConfidence !== null && (!Number.isFinite(intentConfidence) || intentConfidence < 0 || intentConfidence > 1)) {
    const error = new Error("IntentConfidence must be between 0 and 1.");
    error.statusCode = 400;
    throw error;
  }

  const sourceTypeValue = String(body.sourceType || (body.advertisementId || body.adId || body.leadFormId ? "PAID" : "ORGANIC")).toUpperCase();
  const sourceType = sourceTypeValue === "PAID" ? "PAID" : "ORGANIC";
  const campaignPostValue = body.campaignPostId;
  const campaignPostId = campaignPostValue === null || campaignPostValue === undefined || campaignPostValue === ""
    ? null
    : Number(campaignPostValue);
  if (campaignPostId !== null && (!Number.isInteger(campaignPostId) || campaignPostId < 1)) {
    const error = new Error("CampaignPostId must be a positive integer.");
    error.statusCode = 400;
    throw error;
  }
  return {
    leadId,
    channel: platform,
    externalEventId: externalInteractionId,
    externalInteractionId,
    eventType: interactionType === "DM" ? "dm" : "comment",
    externalUserId,
    username,
    displayName: cleanLeadValue(body.displayName, 255),
    email: cleanLeadValue(body.email, 320),
    phone: cleanLeadValue(body.phone, 80),
    message,
    postId: cleanLeadValue(body.externalPostId ?? body.postId, 255),
    campaignId: cleanLeadValue(body.campaignId, 255),
    campaignPostId,
    adId: cleanLeadValue(body.advertisementId ?? body.adId, 255),
    leadFormId: cleanLeadValue(body.leadFormId, 255),
    campaignName: cleanLeadValue(body.campaignName, 255),
    conversationId: cleanLeadValue(body.conversationId, 255),
    direction,
    sourceUrl: cleanLeadValue(body.sourceUrl, 2048),
    occurredAt: occurredAt.toISOString(),
    intent: intent || null,
    intentConfidence,
    sourceType,
    rawPayload: body.rawPayload && typeof body.rawPayload === "object" ? body.rawPayload : body,
  };
}

function normalizeLeadIntentInput(body) {
  rejectClientScoringFields(body);
  const interactionId = optionalPositiveId(body.interactionId, "InteractionId");
  if (!interactionId) {
    const error = new Error("InteractionId is required.");
    error.statusCode = 400;
    throw error;
  }

  const rawIntent = String(body.intent || "").trim().toUpperCase().replaceAll(" ", "_");
  const intent = INTENT_ALIASES[rawIntent] || rawIntent;
  if (!intent || !INTENT_CATEGORIES.includes(intent)) {
    const error = new Error("Intent is not a supported CRM intent category.");
    error.statusCode = 400;
    throw error;
  }

  const confidenceValue = body.intentConfidence;
  const intentConfidence = confidenceValue === null || confidenceValue === undefined || confidenceValue === ""
    ? null
    : Number(confidenceValue);
  if (intentConfidence !== null && (!Number.isFinite(intentConfidence) || intentConfidence < 0 || intentConfidence > 1)) {
    const error = new Error("IntentConfidence must be between 0 and 1.");
    error.statusCode = 400;
    throw error;
  }

  for (const field of ["pricingIntent", "purchaseIntent"]) {
    if (body[field] !== undefined && typeof body[field] !== "boolean") {
      const error = new Error(`${field} must be true or false.`);
      error.statusCode = 400;
      throw error;
    }
  }

  return {
    interactionId,
    intent,
    intentConfidence,
    pricingIntent: body.pricingIntent ?? null,
    purchaseIntent: body.purchaseIntent ?? null,
  };
}

const REPLY_MODES = new Set(["AI_AUTOMATIC", "AI_ASSISTED", "MANUAL"]);

function normalizeLeadReplyInput(body, { automatic = false, user = null } = {}) {
  rejectClientScoringFields(body);
  const inReplyToInteractionId = optionalPositiveId(
    body.inReplyToInteractionId ?? body.interactionId,
    "InReplyToInteractionId",
  );
  if (!inReplyToInteractionId) {
    const error = new Error("InReplyToInteractionId is required.");
    error.statusCode = 400;
    throw error;
  }
  const messageText = cleanLeadValue(body.messageText ?? body.message, 100_000);
  if (!messageText) {
    const error = new Error("Reply text is required.");
    error.statusCode = 400;
    throw error;
  }
  const responseMode = automatic
    ? "AI_AUTOMATIC"
    : String(body.responseMode || "MANUAL").trim().toUpperCase();
  if (!REPLY_MODES.has(responseMode) || (!automatic && responseMode === "AI_AUTOMATIC")) {
    const error = new Error("CRM users may send MANUAL or AI_ASSISTED replies.");
    error.statusCode = 400;
    throw error;
  }
  const suppliedIdempotencyKey = cleanLeadValue(body.idempotencyKey, 240);
  if (!suppliedIdempotencyKey) {
    const error = new Error("An idempotency key is required.");
    error.statusCode = 400;
    throw error;
  }
  const idempotencyKey = `crm-reply:${suppliedIdempotencyKey}`;
  const maxAttempts = body.maxAttempts === undefined ? 4 : Number(body.maxAttempts);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
    const error = new Error("MaxAttempts must be an integer between 1 and 10.");
    error.statusCode = 400;
    throw error;
  }
  return {
    inReplyToInteractionId,
    messageText,
    responseMode,
    sentByUserId: automatic ? null : user?.id || null,
    sentByUsername: automatic ? null : user?.username || null,
    idempotencyKey,
    maxAttempts,
  };
}

function normalizeLeadReplyCompletion(body) {
  const lockToken = cleanLeadValue(body.lockToken, 64);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(lockToken || "")) {
    const error = new Error("A valid reply lock token is required.");
    error.statusCode = 400;
    throw error;
  }
  if (typeof body.succeeded !== "boolean") {
    const error = new Error("Succeeded must be true or false.");
    error.statusCode = 400;
    throw error;
  }
  const sentAt = body.sentAt ? new Date(body.sentAt) : new Date();
  if (Number.isNaN(sentAt.getTime())) {
    const error = new Error("SentAt must be a valid date and time.");
    error.statusCode = 400;
    throw error;
  }
  const nextAttemptAt = body.nextAttemptAt ? new Date(body.nextAttemptAt) : null;
  if (nextAttemptAt && Number.isNaN(nextAttemptAt.getTime())) {
    const error = new Error("NextAttemptAt must be a valid date and time.");
    error.statusCode = 400;
    throw error;
  }
  const externalReplyId = cleanLeadValue(body.externalReplyId, 255);
  if (body.succeeded && !externalReplyId) {
    const error = new Error("A successful Instagram delivery requires the external reply ID.");
    error.statusCode = 400;
    throw error;
  }
  return {
    lockToken,
    succeeded: body.succeeded,
    externalReplyId,
    externalStatus: cleanLeadValue(body.externalStatus, 100),
    providerResponse: body.providerResponse && typeof body.providerResponse === "object"
      ? body.providerResponse
      : null,
    error: cleanLeadValue(body.error, 1000),
    retryable: body.retryable === true,
    nextAttemptAt: nextAttemptAt?.toISOString() || null,
    sentAt: sentAt.toISOString(),
  };
}

function throwMappedReplyError(error) {
  if (Number.isInteger(error?.statusCode)) throw error;
  const number = Number(error?.number || error?.originalError?.info?.number);
  if (number === 51213 || number === 51205) error.statusCode = 404;
  else if ([51207, 51208, 51209, 51210, 51214].includes(number)) error.statusCode = 409;
  else if (number >= 51200 && number <= 51212) error.statusCode = 400;
  throw error;
}

/*
|--------------------------------------------------------------------------
| CAMPAIGN / CONTENT SETTINGS
|--------------------------------------------------------------------------
*/

const CAMPAIGN_MODES = new Set([
  "draft",
  "test",
  "production",
  "paused",
  "archived",
]);

const CONTENT_STATUSES = new Set([
  "draft",
  "published",
  "paused",
  "archived",
]);

const ROUTINES = new Set([
  "facebook_listener",
  "instagram_listener",
  "x_listener",
  "landing_page_registration",
  "webinar_registration",
  "campaign_conversion",
  "ai_social_listener",
]);

function requiredValue(
  value,
  name,
  maxLength = 2000
) {
  const result = cleanLeadValue(
    value,
    maxLength
  );

  if (!result) {
    const error = new Error(
      `${name} is required.`
    );

    error.statusCode = 400;

    throw error;
  }

  return result;
}

function contentStatus(value) {
  const status = String(
    value || "draft"
  ).toLowerCase();

  if (!CONTENT_STATUSES.has(status)) {
    const error = new Error(
      "Content status must be draft, published, paused, or archived."
    );

    error.statusCode = 400;

    throw error;
  }

  return status;
}

function optionalUrl(value, name) {
  const result = cleanLeadValue(
    value,
    2048
  );

  if (!result) {
    return null;
  }

  try {
    const parsed = new URL(result);

    if (
      parsed.protocol !== "http:" &&
      parsed.protocol !== "https:"
    ) {
      throw new Error(
        "Unsupported protocol"
      );
    }
  } catch {
    const error = new Error(
      `${name} must be a valid HTTP or HTTPS URL.`
    );

    error.statusCode = 400;

    throw error;
  }

  return result;
}

function optionalId(value) {
  if (
    value === null ||
    value === undefined ||
    value === ""
  ) {
    return null;
  }

  const id = String(value);

  if (
    !/^(campaign|page|webinar):[1-9]\d*$/.test(
      id
    ) &&
    !/^[1-9]\d*$/.test(id)
  ) {
    const error = new Error(
      "A related record ID is invalid."
    );

    error.statusCode = 400;

    throw error;
  }

  return id;
}

function optionalCrmEntityId(
  value,
  name
) {
  if (
    value === null ||
    value === undefined ||
    value === ""
  ) {
    return null;
  }

  const id = String(value);

  if (
    !/^(campaign|social):[1-9]\d*$/.test(
      id
    ) &&
    !/^[1-9]\d*$/.test(id)
  ) {
    const error = new Error(
      `${name} is invalid.`
    );

    error.statusCode = 400;

    throw error;
  }

  return id;
}

function booleanValue(
  value,
  fallback = false
) {
  if (
    value === undefined ||
    value === null ||
    value === ""
  ) {
    return fallback;
  }

  if (typeof value === "boolean") {
    return value;
  }

  return [
    "1",
    "true",
    "yes",
    "on",
  ].includes(
    String(value).toLowerCase()
  );
}

function boundedInteger(
  value,
  name,
  {
    min,
    max,
    fallback,
  }
) {
  const number =
    value === undefined ||
    value === null ||
    value === ""
      ? fallback
      : Number(value);

  if (
    !Number.isInteger(number) ||
    number < min ||
    number > max
  ) {
    const error = new Error(
      `${name} must be an integer between ${min} and ${max}.`
    );

    error.statusCode = 400;

    throw error;
  }

  return number;
}

function optionalBoundedInteger(value, name, limits) {
  if (value === undefined || value === null || value === "") return null;
  return boundedInteger(value, name, { ...limits, fallback: limits.min });
}

function optionalDate(
  value,
  name
) {
  const result = cleanLeadValue(
    value,
    64
  );

  if (!result) {
    return null;
  }

  const date = new Date(result);

  if (
    Number.isNaN(
      date.getTime()
    )
  ) {
    const error = new Error(
      `${name} is invalid.`
    );

    error.statusCode = 400;

    throw error;
  }

  return date.toISOString();
}

/*
|--------------------------------------------------------------------------
| LEAD SCORING
|--------------------------------------------------------------------------
*/

function normalizeScoringConfiguration(
  body
) {
  const allowedRules = new Set(
    Object.keys(
      DEFAULT_SCORING_RULES
    )
  );

  const allowedThresholds =
    Object.keys(
      DEFAULT_TEMPERATURE_THRESHOLDS
    );

  const rules = {};

  for (
    const [key, value]
    of Object.entries(
      body?.rules || {}
    )
  ) {
    if (!allowedRules.has(key)) {
      continue;
    }

    rules[key] = boundedInteger(
      value,
      `Scoring rule ${key}`,
      {
        min: 0,
        max: 1000,
        fallback: 0,
      }
    );
  }

  const thresholds = {
    ...DEFAULT_TEMPERATURE_THRESHOLDS,
  };

  for (
    const key
    of allowedThresholds
  ) {
    if (
      body?.thresholds?.[key] !==
      undefined
    ) {
      thresholds[key] =
        boundedInteger(
          body.thresholds[key],
          `${key} threshold`,
          {
            min: 0,
            max: 10000,
            fallback:
              thresholds[key],
          }
        );
    }
  }

  if (
    !allowedThresholds.every(
      (key, index) =>
        index === 0 ||
        thresholds[key] >=
          thresholds[
            allowedThresholds[
              index - 1
            ]
          ]
    )
  ) {
    const error = new Error(
      "Lead temperature thresholds must increase from COLD through VERY_HOT."
    );

    error.statusCode = 400;

    throw error;
  }

  return {
    rules,
    thresholds,
  };
}

/*
|--------------------------------------------------------------------------
| CONTENT NORMALIZATION
|--------------------------------------------------------------------------
*/

function normalizeContentInput(
  body
) {
  const entity = String(
    body.entity || ""
  ).toLowerCase();

  if (entity === "campaign") {
    const status = String(
      body.status || "draft"
    ).toLowerCase();

    if (
      !CAMPAIGN_MODES.has(status)
    ) {
      const error = new Error(
        "A supported campaign mode is required."
      );

      error.statusCode = 400;

      throw error;
    }

    const budget = Number(
      body.budget || 0
    );

    if (
      !Number.isFinite(budget) ||
      budget < 0
    ) {
      const error = new Error(
        "Campaign budget must be a non-negative number."
      );

      error.statusCode = 400;

      throw error;
    }

    return {
      entity,

      id: optionalId(
        body.id
      ),

      name: requiredValue(
        body.name,
        "Campaign name",
        255
      ),

      platform: requiredValue(
        body.platform,
        "Campaign platform",
        100
      ),

      audience: requiredValue(
        body.audience,
        "Campaign audience",
        16_000
      ),

      message: requiredValue(
        body.message,
        "Campaign message",
        16_000
      ),

      budget,

      status,

      createdByAi:
        Boolean(
          body.createdByAi
        ),

      sourceType:
        String(
          body.sourceType ||
            "ORGANIC"
        ).toUpperCase() ===
        "PAID"
          ? "PAID"
          : "ORGANIC",

      externalCampaignId:
        cleanLeadValue(
          body.externalCampaignId,
          255
        ),

      advertisementId:
        cleanLeadValue(
          body.advertisementId,
          255
        ),

      leadFormId:
        cleanLeadValue(
          body.leadFormId,
          255
        ),

      contentReference:
        optionalUrl(
          body.contentReference,
          "Campaign content reference"
        ),

      schedule:
        cleanLeadValue(
          body.schedule,
          255
        ) || "continuous",

      cadenceMinutes:
        boundedInteger(
          body.cadenceMinutes,
          "Campaign cadence",
          {
            min: 1,
            max: 10_080,
            fallback: 60,
          }
        ),

      automationEnabled:
        booleanValue(
          body.automationEnabled
        ),

      maxRetries:
        boundedInteger(
          body.maxRetries,
          "Maximum retries",
          {
            min: 0,
            max: 10,
            fallback: 3,
          }
        ),

      nextRunAt:
        optionalDate(
          body.nextRunAt,
          "Next campaign run"
        ),
    };
  }

  if (
    entity === "landing_page"
  ) {
    const blocks = Object.prototype.hasOwnProperty.call(body, "blocks")
      ? normalizeLandingPageBlocks(body.blocks)
      : null;
    if (blocks) body = { ...body, ...projectLegacyLandingPageFields(blocks, body) };
    const media = normalizeLandingPageMedia({
      mediaMode: body.mediaMode,
      mediaOrder: body.mediaOrder,
      videoSourceType: body.videoSourceType,
      videoUrl: body.videoUrl,
      videoProvider: body.videoProvider,
      cloudinaryAssetId: body.cloudinaryAssetId,
      cloudinaryPublicId: body.cloudinaryPublicId,
      cloudinaryResourceType: body.cloudinaryResourceType,
      videoAutoplay: booleanValue(body.videoAutoplay, true),
      videoMuted: booleanValue(body.videoMuted, true),
      videoShowControls: booleanValue(body.videoShowControls, true),
      pictureUrl: body.pictureUrl,
      pictureCloudinaryAssetId: body.pictureCloudinaryAssetId,
      pictureCloudinaryPublicId: body.pictureCloudinaryPublicId,
      pictureCloudinaryResourceType: body.pictureCloudinaryResourceType,
    });
    const defaultCtaEnabled = Boolean(cleanLeadValue(body.preVideoCtaText, 255) && cleanLeadValue(body.preVideoCtaUrl, 2048));
    const cta = normalizeLandingPageCta(
      booleanValue(body.preVideoCtaEnabled, defaultCtaEnabled),
      body.preVideoCtaText,
      body.preVideoCtaUrl,
    );
    return {
      entity,

      id: optionalId(
        body.id
      ),

      campaignId:
        optionalId(
          body.campaignId
        ),

      title: requiredValue(
        body.title,
        "Landing page title",
        255
      ),

      slug: requiredValue(
        body.slug,
        "Landing page slug",
        255
      )
        .toLowerCase()
        .replace(
          /[^a-z0-9-]/g,
          "-"
        ),

      headline:
        requiredValue(
          body.headline,
          "Landing page headline",
          500
        ),

      teaser:
        cleanLeadValue(
          body.teaser,
          16_000
        ),

      webinarUrl:
        normalizePostUrl(
          body.webinarUrl
        ),

      paymentUrl:
        optionalUrl(
          body.paymentUrl,
          "Payment URL"
        ),

      ...media,

      ...cta,

      submitButtonText:
        cleanLeadValue(
          body.submitButtonText,
          255
        ) || LANDING_PAGE_SUBMIT_TEXT,

      status:
        contentStatus(
          body.status
        ),

      createdByAi:
        Boolean(
          body.createdByAi
        ),

      ...(blocks ? { blocks } : {}),
    };
  }

  if (entity === "webinar") {
    const scheduledAt =
      cleanLeadValue(
        body.scheduledAt,
        64
      );

    if (
      scheduledAt &&
      Number.isNaN(
        new Date(
          scheduledAt
        ).getTime()
      )
    ) {
      const error = new Error(
        "Webinar schedule is invalid."
      );

      error.statusCode = 400;

      throw error;
    }

    return {
      entity,

      id:
        optionalId(
          body.id
        ),

      campaignId:
        optionalId(
          body.campaignId
        ),

      landingPageId:
        optionalId(
          body.landingPageId
        ),

      title:
        requiredValue(
          body.title,
          "Webinar title",
          255
        ),

      description:
        cleanLeadValue(
          body.description,
          16_000
        ),

      scheduledAt,

      webinarUrl:
        optionalUrl(
          body.webinarUrl,
          "Webinar URL"
        ),

      status:
        contentStatus(
          body.status
        ),

      createdByAi:
        Boolean(
          body.createdByAi
        ),
    };
  }

  const error = new Error(
    "Entity must be campaign, landing_page, or webinar."
  );

  error.statusCode = 400;

  throw error;
}

const LANDING_PAGE_CONFIGURATION_FIELDS = Object.freeze([
  "videoSourceType",
  "videoUrl",
  "videoProvider",
  "cloudinaryAssetId",
  "cloudinaryPublicId",
  "cloudinaryResourceType",
  "videoAutoplay",
  "videoMuted",
  "videoShowControls",
  "mediaMode",
  "mediaOrder",
  "pictureUrl",
  "pictureCloudinaryAssetId",
  "pictureCloudinaryPublicId",
  "pictureCloudinaryResourceType",
  "preVideoCtaEnabled",
  "preVideoCtaText",
  "preVideoCtaUrl",
  "submitButtonText",
  "blocks",
]);

function preserveLandingPageConfiguration(body, persistedPage) {
  if (!persistedPage) return body;
  const merged = { ...body };
  for (const field of LANDING_PAGE_CONFIGURATION_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(body, field) && persistedPage[field] !== undefined) merged[field] = persistedPage[field];
  }

  const hasOwn = (field) => Object.prototype.hasOwnProperty.call(body, field);
  const touchesVideo = [
    "videoSourceType",
    "videoUrl",
    "videoProvider",
    "cloudinaryAssetId",
    "cloudinaryPublicId",
    "cloudinaryResourceType",
  ].some(hasOwn);
  const touchesPicture = [
    "pictureUrl",
    "pictureCloudinaryAssetId",
    "pictureCloudinaryPublicId",
    "pictureCloudinaryResourceType",
  ].some(hasOwn);

  // Older clients predate the explicit media mode. When they change one of the
  // media values, derive the mode from the merged record instead of restoring
  // the saved mode and accidentally rejecting a valid removal.
  if (!hasOwn("mediaMode") && (touchesVideo || touchesPicture)) {
    const hasVideo = String(merged.videoSourceType || "NONE").toUpperCase() !== "NONE" &&
      Boolean(String(merged.videoUrl || "").trim());
    const hasPicture = Boolean(String(merged.pictureUrl || "").trim());
    merged.mediaMode = hasVideo && hasPicture
      ? "VIDEO_AND_PICTURE"
      : hasVideo
        ? "VIDEO_ONLY"
        : hasPicture
          ? "PICTURE_ONLY"
          : "NONE";
  }

  // The same compatibility rule applies to the formerly implicit CTA state.
  if (!hasOwn("preVideoCtaEnabled") && (hasOwn("preVideoCtaText") || hasOwn("preVideoCtaUrl"))) {
    merged.preVideoCtaEnabled = Boolean(
      String(merged.preVideoCtaText || "").trim() && String(merged.preVideoCtaUrl || "").trim()
    );
  }
  return merged;
}

/*
|--------------------------------------------------------------------------
| ROUTINE LEADS
|--------------------------------------------------------------------------
*/

function normalizeRoutineLead(
  body
) {
  const routine = String(
    body.routine || ""
  ).toLowerCase();

  if (
    !ROUTINES.has(routine)
  ) {
    const error = new Error(
      "A supported lead routine is required."
    );

    error.statusCode = 400;

    throw error;
  }

  const suppliedOccurredAt = body.occurredAt;
  const parsedOccurredAt = suppliedOccurredAt ? new Date(suppliedOccurredAt) : new Date();
  if (routine !== "landing_page_registration" && Number.isNaN(parsedOccurredAt.getTime())) {
    const error = new Error("OccurredAt must be a valid date and time.");
    error.statusCode = 400;
    throw error;
  }

  return {
    routine,

    externalEventId:
      requiredValue(
        body.externalEventId,
        "External event ID",
        255
      ),

    name:
      requiredValue(
        body.name,
        "Lead name",
        255
      ),

    email:
      cleanLeadValue(
        body.email,
        320
      ),

    phone:
      cleanLeadValue(
        body.phone,
        80
      ),

    facebook:
      socialHandle(
        body.facebook
      ),

    instagram:
      socialHandle(
        body.instagram
      ),

    x:
      socialHandle(
        body.x
      ),

    source:
      cleanLeadValue(
        body.source,
        100
      ) || routine,

    campaignId:
      optionalId(
        body.campaignId
      ),

    landingPageId:
      optionalId(
        body.landingPageId
      ),

    webinarId:
      optionalId(
        body.webinarId
      ),

    sourceDetail:
      cleanLeadValue(
        body.sourceDetail,
        1000
      ),

    message:
      cleanLeadValue(
        body.message ?? body.purpose,
        16_000
      ),

    // MSSQL assigns the authoritative UTC timestamp for landing-page
    // registrations. Other trusted server integrations may preserve their
    // provider event timestamp after it has been normalized to UTC here.
    occurredAt: routine === "landing_page_registration"
      ? null
      : parsedOccurredAt.toISOString(),
  };
}

/*
|--------------------------------------------------------------------------
| CONFIG VALIDATION
|--------------------------------------------------------------------------
*/

export function validateServiceConfiguration(
  env,
  {
    requireDatabase = true,
  } = {}
) {
  const missing = [];

  if (
    !env.SERVICE_AUTH_TOKEN
  ) {
    missing.push(
      "SERVICE_AUTH_TOKEN"
    );
  }

  const individualSql =
    (env.DB_SERVER ||
      env.SQL_SERVER_HOST) &&
    (env.DB_NAME ||
      env.SQL_SERVER_DATABASE) &&
    (env.DB_USER ||
      env.SQL_SERVER_USER) &&
    (env.DB_PASSWORD ||
      env.SQL_SERVER_PASSWORD);

  if (
    requireDatabase &&
    !env.SQL_SERVER_CONNECTION_STRING &&
    !individualSql
  ) {
    missing.push(
      "DB_SERVER/DB_NAME/DB_USER/DB_PASSWORD"
    );
  }

  if (missing.length) {
    throw new Error(
      `Missing required listener configuration: ${missing.join(
        ", "
      )}.`
    );
  }

  return {
    valid: true,
  };
}

/*
|--------------------------------------------------------------------------
| CRM SOCIAL LISTENER APPLICATION
|--------------------------------------------------------------------------
*/

export async function createSocialListenerApp({
  env = process.env,
  repository,
  adapters,
  bufferAdapter,
  bufferCampaignService,
  aiProviderService: providedAiProviderService,
  aiCampaignAutomationEngine: providedAiCampaignAutomationEngine,
  acquisitionService: providedAcquisitionService,
  acquisitionEmailWorker: providedAcquisitionEmailWorker,
  resendEmailAdapter: providedResendEmailAdapter,
  authService: providedAuthService,
  fetchImpl,
  logger = console,
} = {}) {
  const ownsRepository =
    !repository;

  validateServiceConfiguration(
    env,
    {
      requireDatabase:
        ownsRepository,
    }
  );

  const activeRepository =
    repository ||
    (await SqlServerRepository.connectFromEnv(
      env
    ));

  const authRepositoryMethods = [
    "getAuthUserByUsername",
    "listAuthUsers",
    "createAuthUser",
    "updateAuthUser",
    "setAuthUserPassword",
    "recordAuthLogin",
    "createAuthSession",
    "getAuthSession",
    "revokeAuthSession",
  ];
  const activeAuthService = providedAuthService || (
    authRepositoryMethods.every((method) => typeof activeRepository[method] === "function")
      ? new AuthService(activeRepository)
      : null
  );
  if (activeAuthService) await activeAuthService.bootstrapDefaultAdmin();

  let runtimeEnv = {
    ...env,
  };

  if (
    !adapters &&
    typeof activeRepository.getChannelConfigurations ===
      "function"
  ) {
    const configurations =
      await activeRepository.getChannelConfigurations(
        env.CHANNEL_CONFIG_ENCRYPTION_KEY
      );

    runtimeEnv =
      channelConfigurationsToEnv(
        configurations,
        runtimeEnv
      );
  }

  const activeAdapters =
    adapters ||
    createAdaptersFromEnv(
      runtimeEnv,
      {
        fetchImpl,
        logger,
      }
    );

  const listener =
    new SocialListener({
      adapters:
        activeAdapters,
      repository:
        activeRepository,
      logger,
    });

  const automationEngine =
    new CampaignAutomationEngine({
      repository:
        activeRepository,

      listener,

      logger,

      batchSize:
        env.CAMPAIGN_AUTOMATION_BATCH_SIZE,
    });

  const activeBufferAdapter =
    bufferAdapter ||
    createBufferAdapterFromEnv(
      env,
      {
        fetchImpl,
      }
    );

  const activeBufferCampaignService =
    bufferCampaignService ||
    new BufferCampaignService({
      repository:
        activeRepository,

      bufferAdapter:
        activeBufferAdapter,

      logger,

      env,

      fetchImpl,
    });

  const aiEncryptionKey =
    env.AI_PROVIDER_ENCRYPTION_KEY ||
    env.CHANNEL_CONFIG_ENCRYPTION_KEY;

  const activeAiProviderService =
    providedAiProviderService ||
    new AIProviderService({
      repository: activeRepository,
      encryptionKey: aiEncryptionKey,
      fetchImpl,
    });

  const activeAiCampaignAutomationEngine =
    providedAiCampaignAutomationEngine ||
    new AICampaignAutomationEngine({
      repository: activeRepository,
      providerService: activeAiProviderService,
      bufferCampaignService: activeBufferCampaignService,
      imageService: new AIImageService({ providerService: activeAiProviderService, fetchImpl, env }),
      logger,
    });

  const activeAcquisitionService =
    providedAcquisitionService ||
    new AcquisitionService({
      repository: activeRepository,
      aiProviderService: activeAiProviderService,
      env,
      fetchImpl,
    });

  const activeAcquisitionEmailWorker =
    providedAcquisitionEmailWorker ||
    new AcquisitionEmailWorker({
      acquisitionService: activeAcquisitionService,
      repository: activeRepository,
      adapter: providedResendEmailAdapter,
      env,
      logger,
    });

  const prospectGroups = new ProspectGroups(activeRepository, activeAcquisitionService);
  const marketing = new EmailMarketingService(activeRepository, env);
  const workflow = new LeadWorkflow(marketing,env,activeAiProviderService);
  const acquisitionSearch = new AcquisitionSearchService({ repository: activeRepository, encryptionKey: aiEncryptionKey, env, fetchImpl });

  async function refreshConfiguredAdapters() {
    if (
      typeof activeRepository.getChannelConfigurations !==
      "function"
    ) {
      return [];
    }

    const configurations =
      await activeRepository.getChannelConfigurations(
        env.CHANNEL_CONFIG_ENCRYPTION_KEY
      );

    runtimeEnv =
      channelConfigurationsToEnv(
        configurations,
        {
          ...env,
        }
      );

    listener.adapters =
      createAdaptersFromEnv(
        runtimeEnv,
        {
          fetchImpl,
          logger,
        }
      );

    return configurations;
  }

  async function publicConfigurations() {
    const saved =
      typeof activeRepository.getChannelConfigurations ===
      "function"
        ? await activeRepository.getChannelConfigurations()
        : [];

    return SOCIAL_CHANNELS.map(
      (channel) => {
        const configuration =
          saved.find(
            (item) =>
              item.channel ===
              channel
          ) || {
            channel,
            enabled: false,
            environment:
              "production",
            status:
              "missing_configuration",
            secretFields: [],
          };

        return publicChannelConfiguration(
          configuration
        );
      }
    );
  }

  /*
  |--------------------------------------------------------------------------
  | MAIN REQUEST HANDLER
  |--------------------------------------------------------------------------
  */

  async function handle(
    request
  ) {
    const url = new URL(
      request.url
    );

    /*
    |--------------------------------------------------------------------------
    | HEALTH
    |--------------------------------------------------------------------------
    */

    if (
      request.method === "GET" &&
      url.pathname === "/health"
    ) {
      try {
        const databaseConnected =
          typeof activeRepository.healthCheck ===
          "function"
            ? await activeRepository.healthCheck()
            : true;

        return json(
          {
            ok:
              databaseConnected,

            service:
              "crm360-social-listener",

            database:
              "sql_server",

            databaseConnected,
          },

          databaseConnected
            ? 200
            : 503
        );
      } catch {
        return json(
          {
            ok: false,

            service:
              "crm360-social-listener",

            database:
              "sql_server",

            databaseConnected:
              false,
          },

          503
        );
      }
    }

    /*
    |--------------------------------------------------------------------------
    | META WEBHOOK VERIFICATION
    |--------------------------------------------------------------------------
    */

    if (
      url.pathname ===
        "/webhooks/meta" &&
      request.method === "GET"
    ) {
      const challenge =
        verifyMetaWebhookChallenge(
          url,
          runtimeEnv.META_VERIFY_TOKEN
        );

      return challenge
        ? new Response(
            challenge,
            {
              status: 200,

              headers: {
                "content-type":
                  "text/plain",
              },
            }
          )
        : json(
            {
              error:
                "Webhook verification failed.",
            },

            403
          );
    }

    /*
    |--------------------------------------------------------------------------
    | META WEBHOOK EVENTS
    |--------------------------------------------------------------------------
    */

    if (
      url.pathname ===
        "/webhooks/meta" &&
      request.method === "POST"
    ) {
      if (
        !runtimeEnv.META_APP_SECRET
      ) {
        return json(
          {
            error:
              "Meta webhook signature validation is not configured.",
          },

          503
        );
      }

      const rawBody =
        await request.text();

      const signature =
        request.headers.get(
          "x-hub-signature-256"
        );

      if (
        !(await verifyMetaSignature(
          rawBody,
          signature,
          runtimeEnv.META_APP_SECRET
        ))
      ) {
        return json(
          {
            error:
              "Invalid Meta webhook signature.",
          },

          401
        );
      }

      let payload;

      try {
        payload =
          JSON.parse(
            rawBody
          );
      } catch {
        return json(
          {
            error:
              "Malformed JSON payload.",
          },

          400
        );
      }

      try {
        const events =
          extractMetaWebhookEvents(
            payload
          );

        if (
          typeof activeRepository.markWebhookReceived ===
          "function"
        ) {
          const receivedAt =
            new Date();

          await Promise.all(
            [
              ...new Set(
                events.map(
                  (event) =>
                    event.channel
                )
              ),
            ].map(
              (channel) =>
                activeRepository.markWebhookReceived(
                  channel,
                  receivedAt
                )
            )
          );
        }

        let processed = 0;
        let duplicates = 0;
        let errors = 0;

        for (
          const event
          of events
        ) {
          try {
            const result =
              await listener.processEvent(
                event.channel,
                event.payload
              );

            if (
              result.duplicate
            ) {
              duplicates += 1;
            } else {
              processed += 1;
            }
          } catch (error) {
            errors += 1;

            await activeRepository.recordError(
              {
                channel:
                  event.channel,

                operation:
                  "meta_webhook",

                message:
                  safeMessage(
                    error
                  ),
              }
            );
          }
        }

        return json(
          {
            ok:
              errors === 0,

            received:
              events.length,

            processed,

            duplicates,

            errors,
          },

          errors
            ? 207
            : 200
        );
      } catch (error) {
        return json(
          {
            error:
              safeMessage(
                error
              ),
          },

          400
        );
      }
    }

    /*
    |--------------------------------------------------------------------------
    | AUTHORIZATION
    |--------------------------------------------------------------------------
    */

    if (request.method === "POST" && url.pathname === "/acquisition/webhooks/resend") {
      try {
        const result = await activeAcquisitionEmailWorker.handleWebhook(await request.text(), {
          id: request.headers.get("svix-id"),
          timestamp: request.headers.get("svix-timestamp"),
          signature: request.headers.get("svix-signature"),
        }, (event,acquisition) => workflow.emailEvent(event,request.headers.get("svix-id"),acquisition));
        return json({ ok: true, ...result });
      } catch (error) {
        return json({ ok: false, error: safeMessage(error) }, Number.isInteger(error?.statusCode) ? error.statusCode : 400);
      }
    }

    if (
      !authorized(
        request,
        env
      )
    ) {
      return json(
        {
          error:
            "Unauthorized.",
        },

        401
      );
    }

    try {
      const sessionToken = request.headers.get("x-crm-session-token") || "";

      if (request.method === "POST" && url.pathname === "/auth/login") {
        if (!activeAuthService) return json({ error: "Authentication storage is unavailable." }, 503);
        const result = await activeAuthService.login(await readJson(request));
        return json({ ok: true, ...result });
      }

      if (request.method === "GET" && url.pathname === "/auth/me") {
        if (!activeAuthService) return json({ error: "Authentication storage is unavailable." }, 503);
        return json({ ok: true, user: await activeAuthService.authenticate(sessionToken) });
      }

      if (request.method === "POST" && url.pathname === "/auth/logout") {
        if (!activeAuthService) return json({ error: "Authentication storage is unavailable." }, 503);
        await activeAuthService.logout(sessionToken);
        return json({ ok: true });
      }

      if (request.method === "GET" && url.pathname === "/auth/users") {
        if (!activeAuthService) return json({ error: "Authentication storage is unavailable." }, 503);
        return json({ ok: true, users: await activeAuthService.listUsers(sessionToken) });
      }

      if (request.method === "POST" && url.pathname === "/auth/users") {
        if (!activeAuthService) return json({ error: "Authentication storage is unavailable." }, 503);
        const user = await activeAuthService.createUser(sessionToken, await readJson(request));
        return json({ ok: true, user }, 201);
      }

      const authUserMatch = url.pathname.match(/^\/auth\/users\/(\d+)$/);
      if (request.method === "PATCH" && authUserMatch) {
        if (!activeAuthService) return json({ error: "Authentication storage is unavailable." }, 503);
        const user = await activeAuthService.updateUser(sessionToken, authUserMatch[1], await readJson(request));
        return json({ ok: true, user });
      }

      const authPasswordMatch = url.pathname.match(/^\/auth\/users\/(\d+)\/password$/);
      if (request.method === "POST" && authPasswordMatch) {
        if (!activeAuthService) return json({ error: "Authentication storage is unavailable." }, 503);
        const body = await readJson(request);
        const user = await activeAuthService.changePassword(sessionToken, authPasswordMatch[1], body.password);
        return json({ ok: true, user });
      }

      const mediaDeleteMatch = request.method === "DELETE"
        ? url.pathname.match(/^\/api\/media\/([^/]+)$/)
        : null;
      if (mediaDeleteMatch) {
        const body = await readJson(request);
        const result = await activeBufferCampaignService.deleteMediaIfUnreferenced(
          {
            assetId: decodeURIComponent(mediaDeleteMatch[1]),
            publicId: body.publicId,
            resourceType: body.resourceType,
          },
        );
        return json({ ok: true, ...result });
      }

      /*
      |--------------------------------------------------------------------------
      | CHANNEL CONFIGURATIONS
      |--------------------------------------------------------------------------
      */

      if (
        request.method ===
          "GET" &&
        url.pathname ===
          "/channel-configurations"
      ) {
        return json({
          ok: true,

          channels:
            await publicConfigurations(),
        });
      }

      const channelPath =
        url.pathname.match(
          /^\/channel-configurations\/(instagram|facebook|x)(\/test)?$/
        );

      if (
        channelPath &&
        request.method ===
          "PUT" &&
        !channelPath[2]
      ) {
        const body =
          await readJson(
            request
          );

        const configuration =
          normalizeChannelConfiguration(
            channelPath[1],
            body
          );

        const exchange =
          await exchangeAuthorizationCode(
            channelPath[1],
            configuration,
            body,
            fetchImpl ||
              globalThis.fetch
          );

        configuration.secrets =
          {
            ...configuration.secrets,
            ...exchange.secrets,
          };

        Object.assign(
          configuration,
          exchange.metadata
        );

        const envelope =
          encryptChannelSecrets(
            configuration.secrets,
            env.CHANNEL_CONFIG_ENCRYPTION_KEY
          );

        await activeRepository.upsertChannelConfiguration(
          configuration,
          envelope
        );

        await refreshConfiguredAdapters();

        const saved =
          (
            await publicConfigurations()
          ).find(
            (item) =>
              item.channel ===
              configuration.channel
          );

        return json({
          ok: true,

          channel:
            saved,

          message:
            "Channel configuration was saved. Run the provider identity test before treating it as connected.",
        });
      }

      if (
        channelPath &&
        request.method ===
          "DELETE" &&
        !channelPath[2]
      ) {
        const channel =
          normalizeChannelName(
            channelPath[1]
          );

        await activeRepository.deleteChannelConfiguration(
          channel
        );

        await refreshConfiguredAdapters();

        return json({
          ok: true,

          channel,

          status:
            "missing_configuration",
        });
      }

      if (
        channelPath &&
        request.method ===
          "POST" &&
        channelPath[2] ===
          "/test"
      ) {
        const channel =
          normalizeChannelName(
            channelPath[1]
          );

        await refreshConfiguredAdapters();

        const [result] =
          await listener.validateChannels(
            [channel]
          );

        const saved =
          (
            await publicConfigurations()
          ).find(
            (item) =>
              item.channel ===
              channel
          );

        const ok =
          result.status ===
            "connected" &&
          result.credentialValidation ===
            "pass";

        return json(
          {
            ok,

            message: ok
              ? "Provider identity validation succeeded."
              : result.reason,

            result,

            channel:
              saved,
          },

          ok
            ? 200
            : 424
        );
      }

      /*
      |--------------------------------------------------------------------------
      | STATUS
      |--------------------------------------------------------------------------
      */

      if (
        request.method ===
          "GET" &&
        url.pathname ===
          "/status"
      ) {
        return json({
          ok: true,

          channels:
            await listener.getStatuses(),
        });
      }

      /*
      |--------------------------------------------------------------------------
      | COMPANY PROFILE + MULTI-PROVIDER AI CAMPAIGNS
      |--------------------------------------------------------------------------
      */

      if (request.method === "GET" && url.pathname === "/company-profile") {
        return json({ ok: true, profile: await activeRepository.getCompanyProfile() });
      }

      if (request.method === "PUT" && url.pathname === "/company-profile") {
        return json({
          ok: true,
          profile: await activeRepository.saveCompanyProfile(companyProfileInput(await readJson(request))),
        });
      }

      if (request.method === "GET" && url.pathname === "/ai/providers") {
        const providers = await activeRepository.getAiProviderConfigurations();
        return json({ ok: true, providers: providers.map(publicAiProvider) });
      }

      if (request.method === "PUT" && url.pathname === "/ai/providers") {
        const body = await readJson(request);
        const providerId = optionalPositiveId(body.id || body.providerId, "AI provider ID");
        if (!providerId) return json({ error: "An AI provider ID is required." }, 400);
        const existing = (await activeRepository.getAiProviderConfigurations({ providerId }))[0];
        if (!existing) return json({ error: "AI provider configuration was not found." }, 404);
        if (!AI_PROVIDER_DEFINITIONS[existing.providerCode]) {
          return json({ error: "This AI provider has no installed server adapter." }, 409);
        }
        const apiKey = textField(body.apiKey, 10_000);
        const enabled = Boolean(body.enabled);
        if (existing.isDefault && existing.enabled && !enabled) {
          return json({ error: "Select and save another default provider before disabling this one." }, 409);
        }
        if (enabled && !apiKey && !existing.hasSecret) {
          return json({ error: "Store an API key before enabling this AI provider." }, 400);
        }
        const envelope = apiKey
          ? encryptChannelSecrets({ apiKey }, aiEncryptionKey)
          : null;
        const saved = await activeRepository.saveAiProviderConfiguration({
          id: providerId,
          providerName: textField(body.providerName, 255) || existing.providerName,
          model: textField(body.model, 255) || existing.model,
          enabled,
          // The current default can only be replaced by selecting another provider.
          isDefault: Boolean(body.isDefault) || existing.isDefault,
          capabilities: providerCapabilities(existing.providerCode),
        }, envelope);
        return json({ ok: true, provider: publicAiProvider(saved) });
      }

      if (request.method === "POST" && url.pathname === "/ai/providers/test") {
        const body = await readJson(request);
        const providerId = optionalPositiveId(body.id || body.providerId, "AI provider ID");
        if (!providerId) return json({ error: "An AI provider ID is required." }, 400);
        try {
          await activeAiProviderService.testConnection(providerId);
          const provider = await activeRepository.setAiProviderTestResult(providerId, { succeeded: true });
          return json({ ok: true, provider: publicAiProvider(provider), message: "AI provider connection succeeded." });
        } catch (error) {
          const message = safeAiMessage(error);
          const provider = await activeRepository.setAiProviderTestResult(providerId, { succeeded: false, error: message });
          return json(
            { ok: false, provider: publicAiProvider(provider), error: message },
            Number.isInteger(error?.statusCode) ? error.statusCode : 502,
          );
        }
      }

      if (request.method === "GET" && url.pathname === "/ai/campaigns") {
        const configurationId = optionalId(url.searchParams.get("configurationId"));
        const configurations = await activeRepository.getAiCampaignConfigurations(configurationId);
        const history = await activeRepository.getAiGenerationHistory({ configurationId, limit: 200 });
        return json({ ok: true, configurations, history });
      }

      if (request.method === "GET" && url.pathname === "/ai/campaigns/media-library") {
        const content = await activeRepository.getContent();
        return json({ ok: true, assets: campaignMediaLibrary(content.campaigns) });
      }

      if (request.method === "POST" && url.pathname === "/ai/campaigns") {
        const body = await readJson(request);
        const existingId = optionalId(body.id || body.aiCampaignConfigurationId);
        const existing = existingId
          ? (await activeRepository.getAiCampaignConfigurations(existingId))[0]
          : null;
        const input = normalizeAiCampaignInput({
          ...body,
          status: existing?.status || "DRAFT",
        });
        const configuration = await activeAiCampaignAutomationEngine.saveConfiguration(input);
        return json({ ok: true, configuration }, existing ? 200 : 201);
      }

      if (request.method === "POST" && url.pathname === "/ai/campaigns/start") {
        const body = await readJson(request);
        const result = await activeAiCampaignAutomationEngine.start(body.id || body.configurationId);
        return json({ ok: true, ...result });
      }

      if (request.method === "POST" && url.pathname === "/ai/campaigns/action") {
        const body = await readJson(request);
        const action = textField(body.action, 32).toUpperCase();
        if (action === "GENERATE_NOW") {
          const generated = await activeAiCampaignAutomationEngine.generateNow(body.id || body.configurationId);
          return json({ ok: true, generated });
        }
        const configuration = await activeAiCampaignAutomationEngine.setStatus(body.id || body.configurationId, action);
        return json({ ok: true, configuration });
      }

      if (request.method === "POST" && url.pathname === "/ai/campaigns/regenerate") {
        const body = await readJson(request);
        const result = await activeAiCampaignAutomationEngine.regenerate(body.runId, body.providerId || null);
        return json({ ok: true, ...result });
      }

      /*
      |--------------------------------------------------------------------------
      | INDEPENDENT AI ACQUISITION
      |--------------------------------------------------------------------------
      */

      if(url.pathname==="/webhooks/calendly" && request.method==="POST"){
        const event=calendlyEvent(await request.text(),request.headers.get("calendly-webhook-signature"),env.CALENDLY_WEBHOOK_SIGNING_KEY);
        if(event)await workflow.record(event);
        return json({ok:true});
      }
      if(url.pathname==="/lead-workflow"){
        const user=await activeAuthService.authenticate(sessionToken);
        if(!user?.isActive)return json({error:"Sign in required."},401);
        if(request.method==="POST")return json(await workflow.edit(await readJson(request),user));
        if(url.searchParams.has("notices"))return json(await workflow.notices(user));
        const lead=url.searchParams.get("id");
        if(lead)return json(await workflow.history(lead,user));
        await workflow.sync();
        return json(await workflow.directory(url.searchParams,user));
      }
      if (url.pathname === "/email-marketing/unsubscribe" && request.method === "POST") {
        await marketing.unsubscribe((await readJson(request))?.token);
        return json({ok:true});
      }
      if (url.pathname === "/email-marketing" && ["GET","POST"].includes(request.method)) {
        try {
          if(request.method==="GET")return json(await marketing.list());
          const body=await readJson(request);
          const user=["previewOptIns","recordOptIns"].includes(body?.action)
            ? await activeAuthService?.authenticate(sessionToken) : null;
          return json(await marketing.action(body,user));
        } catch(error) {
          if(error?.number===208)return json({error:"Email marketing needs SQL migration 032. Contact your administrator."},503);
          throw error;
        }
      }
      if (request.method === "GET" && url.pathname === "/dashboard/summary") {
        return json(await dashboardSummary(activeRepository, url.searchParams));
      }

      if (request.method === "GET" && url.pathname === "/acquisition/overview") {
        return json({
          ok: true,
          overview: await activeAcquisitionService.overview(optionalId(url.searchParams.get("configurationId"))),
        });
      }

      if (request.method === "GET" && url.pathname === "/acquisition/email-worker/health") {
        return json({ ok: true, health: await activeAcquisitionEmailWorker.health() });
      }

      if (request.method === "GET" && url.pathname === "/acquisition/ai-search/providers") {
        return json({ providers: ACQUISITION_SEARCH_PROVIDERS.map(({ id, label }) => ({ id, label })) });
      }

      if (request.method === "POST" && url.pathname === "/acquisition/ai-search") {
        try {
          return json({ ok: true, result: await acquisitionSearch.search(await readJson(request)) });
        } catch (error) {
          return json({ error: error.statusCode ? error.message : "AI Search could not be completed. Try again later." }, error.statusCode || 502);
        }
      }

      if (request.method === "GET" && url.pathname === "/acquisition/analytics") {
        return json({
          ok: true,
          analytics: await activeAcquisitionService.analytics(optionalId(url.searchParams.get("configurationId"))),
        });
      }

      if (request.method === "GET" && url.pathname === "/acquisition/configurations") {
        return json({
          ok: true,
          configurations: await activeAcquisitionService.configurations(optionalId(url.searchParams.get("configurationId"))),
        });
      }

      if (request.method === "POST" && url.pathname === "/acquisition/configurations") {
        const body = await readJson(request);
        const configuration = await activeAcquisitionService.saveConfiguration(body);
        return json({ ok: true, configuration }, body.id ? 200 : 201);
      }

      if (request.method === "POST" && url.pathname === "/acquisition/configurations/action") {
        const body = await readJson(request);
        const configuration = await activeAcquisitionService.setStatus(body.id || body.configurationId, body.action);
        return json({ ok: true, configuration });
      }

      if (request.method === "GET" && url.pathname === "/acquisition/search-sources") {
        const configurationId = optionalId(url.searchParams.get("configurationId"));
        const configuration = configurationId ? (await activeAcquisitionService.configurations(configurationId))[0] : null;
        return json({ ok: true, definitions: SEARCH_SOURCE_DEFINITIONS, sources: configuration?.searchSources || [] });
      }

      if (request.method === "GET" && url.pathname === "/acquisition/providers/apollo/status") {
        return json({ ok: true, status: await activeAcquisitionService.apolloStatus(
          optionalId(url.searchParams.get("configurationId")),
        ) });
      }

      if (request.method === "POST" && url.pathname === "/acquisition/providers/apollo/test") {
        const body = await readJson(request);
        return json({ ok: true, status: await activeAcquisitionService.apolloStatus(
          body.configurationId || body.id, { test: true },
        ) });
      }

      if (request.method === "GET" && url.pathname === "/acquisition/providers/apollo/usage") {
        return json({ ok: true, usage: await activeAcquisitionService.apolloUsage(
          optionalId(url.searchParams.get("configurationId")),
        ) });
      }

      if (request.method === "POST" && url.pathname === "/acquisition/providers/apollo/enrich") {
        const body = await readJson(request);
        return json({ ok: true, enrichment: await activeAcquisitionService.enrichApollo(body.configurationId || body.id) });
      }

      if (request.method === "GET" && url.pathname === "/acquisition/communication-settings") {
        const configurationId = optionalId(url.searchParams.get("configurationId"));
        const configuration = configurationId ? (await activeAcquisitionService.configurations(configurationId))[0] : null;
        return json({ ok: true, channels: COMMUNICATION_CHANNELS, methods: configuration?.communicationMethods || [] });
      }

      if (request.method === "POST" && url.pathname === "/acquisition/discover") {
        const body = await readJson(request);
        const discovery = await activeAcquisitionService.discover(body.configurationId || body.id, {
          sourceCode: body.sourceCode,
          rows: Array.isArray(body.rows) ? body.rows : [],
        });
        return json({ ok: true, discovery });
      }

      if (request.method === "GET" && url.pathname === "/acquisition/prospects") {
        return json({
          ok: true,
          prospects: await activeAcquisitionService.prospects({
            prospectId: optionalId(url.searchParams.get("prospectId")),
            configurationId: optionalId(url.searchParams.get("configurationId")),
            status: textField(url.searchParams.get("status"), 32) || null,
            limit: Number(url.searchParams.get("limit")) || 250,
          }),
        });
      }

      if (url.pathname === "/acquisition/prospects/groups") {
        if (request.method === "GET") {await workflow.sync();return json(await prospectGroups.list(url.searchParams))}
        if (request.method === "POST") return json(await prospectGroups.manage(await readJson(request)));
      }
      if (request.method === "POST" && url.pathname === "/acquisition/prospects/file") {
        return json(await prospectGroups.importFile(await readJson(request)));
      }
      if (request.method === "POST" && url.pathname === "/acquisition/prospects/import") {
        const body = await readJson(request);
        if (!Array.isArray(body.rows)) return json({ error: "CSV import rows must be supplied as an array." }, 400);
        const discovery = await activeAcquisitionService.discover(body.configurationId || body.id, {
          sourceCode: "CSV_IMPORT",
          rows: body.rows,
        });
        return json({ ok: true, discovery }, 201);
      }

      if (request.method === "POST" && url.pathname === "/acquisition/prospects/contact") {
        const body = await readJson(request);
        const result = await activeAcquisitionService.queueContact(body.prospectId || body.id, body);
        return json({ ok: true, ...result }, 201);
      }

      if (request.method === "GET" && url.pathname === "/acquisition/manual-tasks") {
        return json({ ok: true, tasks: await activeAcquisitionService.manualTasks(optionalId(url.searchParams.get("configurationId"))) });
      }

      const acquisitionManualTaskCompletion = url.pathname.match(/^\/acquisition\/manual-tasks\/(\d+)\/complete$/);
      if (request.method === "POST" && acquisitionManualTaskCompletion) {
        const task = await activeAcquisitionService.completeManualTask(Number(acquisitionManualTaskCompletion[1]));
        return json({ ok: true, task });
      }

      if (request.method === "POST" && url.pathname === "/acquisition/outreach/claim") {
        const body = await readJson(request);
        const result = await activeAcquisitionService.claimOutreach({
          limit: Number(body.limit) || 10,
          lockToken: textField(body.lockToken, 64) || undefined,
          channel: textField(body.channel, 64) || undefined,
        });
        return json({ ok: true, ...result });
      }

      const acquisitionOutreachCompletion = url.pathname.match(/^\/acquisition\/outreach\/(\d+)\/complete$/);
      if (request.method === "POST" && acquisitionOutreachCompletion) {
        const body = await readJson(request);
        const attempt = await activeAcquisitionService.completeOutreach(Number(acquisitionOutreachCompletion[1]), body);
        return json({ ok: true, attempt });
      }

      if (request.method === "POST" && url.pathname === "/acquisition/prospects/convert") {
        const body = await readJson(request);
        const conversion = await activeAcquisitionService.convert(body.prospectId || body.id);
        return json({ ok: true, conversion });
      }

      if (request.method === "GET" && url.pathname === "/acquisition/conversations") {
        return json({
          ok: true,
          conversations: await activeAcquisitionService.conversations({
            prospectId: optionalId(url.searchParams.get("prospectId")),
            configurationId: optionalId(url.searchParams.get("configurationId")),
            limit: Number(url.searchParams.get("limit")) || 250,
          }),
        });
      }

      if (request.method === "POST" && url.pathname === "/acquisition/conversations/incoming") {
        const body = await readJson(request);
        const result = await activeAcquisitionService.receiveMessage(body.prospectId || body.id, body);
        return json({ ok: true, ...result }, 201);
      }

      /*
      |--------------------------------------------------------------------------
      | BUFFER CAMPAIGNS
      |--------------------------------------------------------------------------
      */

      if (
        request.method ===
          "GET" &&
        url.pathname ===
          "/buffer/channels"
      ) {
        try {
          return json({
            ok: true,

            ...(await activeBufferCampaignService.getChannels()),
          });
        } catch (error) {
          return json(
            {
              ok: false,

              connection:
                activeBufferCampaignService.configurationStatus(),

              channels: [],

              error:
                safeMessage(error),
            },

            Number.isInteger(error?.statusCode)
              ? error.statusCode
              : 502
          );
        }
      }

      if (
        request.method ===
          "GET" &&
        url.pathname ===
          "/buffer/campaigns"
      ) {
        return json({
          ok: true,

          campaigns:
            await activeBufferCampaignService.getCampaigns(),
        });
      }

      if (
        request.method ===
          "POST" &&
        url.pathname ===
          "/buffer/campaigns"
      ) {
        try {
          const result =
            await activeBufferCampaignService.scheduleCampaign(
              await readJson(
                request
              )
            );

          return json(
            result,

            result.statusCode
          );
        } catch (error) {
          return json(
            {
              ok: false,

              error:
                safeMessage(error),
            },

            Number.isInteger(error?.statusCode)
              ? error.statusCode
              : 500
          );
        }
      }

      if (
        request.method ===
          "PUT" &&
        url.pathname ===
          "/buffer/campaigns"
      ) {
        try {
          const body =
            await readJson(
              request
            );

          const result =
            await activeBufferCampaignService.updateCampaign(
              body.campaignId,
              body
            );

          return json(
            result,

            result.statusCode
          );
        } catch (error) {
          return json(
            {
              ok: false,

              error:
                safeMessage(error),
            },

            Number.isInteger(error?.statusCode)
              ? error.statusCode
              : 500
          );
        }
      }

      if (
        request.method ===
          "GET" &&
        url.pathname ===
          "/buffer/posts/status"
      ) {
        return json({
          ok: true,

          posts:
            await activeRepository.getCampaignPosts({
              campaignId:
                url.searchParams.get(
                  "campaignId"
                ) || null,
            }),
        });
      }

      if (
        request.method ===
          "POST" &&
        url.pathname ===
          "/buffer/posts/sync"
      ) {
        try {
          const body =
            await readJson(
              request
            );

          const result =
            await activeBufferCampaignService.syncPosts({
              campaignId:
                body.campaignId ||
                null,
            });

          return json(
            result,

            result.ok
              ? 200
              : 207
          );
        } catch (error) {
          return json(
            {
              ok: false,

              error:
                safeMessage(error),
            },

            Number.isInteger(error?.statusCode)
              ? error.statusCode
              : 502
          );
        }
      }

      /*
      |--------------------------------------------------------------------------
      | CRM REPORTS
      |--------------------------------------------------------------------------
      */

      const reportName =
        REPORT_PATHS.get(
          url.pathname
        );

      if (
        request.method ===
          "GET" &&
        reportName
      ) {
        if (
          typeof activeRepository.getReport !==
            "function"
        ) {
          return json(
            {
              error:
                "CRM reporting storage is unavailable.",
            },
            503
          );
        }

        const scoreBand =
          cleanLeadValue(
            url.searchParams.get(
              "scoreBand"
            ),
            20
          )?.toUpperCase() || null;

        if (
          scoreBand &&
          ![
            "COLD",
            "WARM",
            "HOT",
            "VERY_HOT",
          ].includes(
            scoreBand
          )
        ) {
          return json(
            {
              error:
                "Score band must be COLD, WARM, HOT, or VERY_HOT.",
            },
            400
          );
        }

        const platform =
          cleanLeadValue(
            url.searchParams.get(
              "platform"
            ),
            32
          )?.toLowerCase() || null;

        if (
          platform &&
          !SOCIAL_CHANNELS.includes(
            platform
          )
        ) {
          return json(
            {
              error:
                "Platform must be instagram, facebook, or x.",
            },
            400
          );
        }

        const minScore =
          optionalBoundedInteger(
            url.searchParams.get(
              "minScore"
            ),
            "Minimum score",
            {
              min: 0,
              max: 100,
            }
          );

        const maxScore =
          optionalBoundedInteger(
            url.searchParams.get(
              "maxScore"
            ),
            "Maximum score",
            {
              min: 0,
              max: 100,
            }
          );

        if (
          minScore !== null &&
          maxScore !== null &&
          minScore > maxScore
        ) {
          return json(
            {
              error:
                "Minimum score cannot exceed maximum score.",
            },
            400
          );
        }

        const startDate =
          optionalDate(
            url.searchParams.get(
              "startDate"
            ),
            "Report start date"
          );

        const endDate =
          optionalDate(
            url.searchParams.get(
              "endDate"
            ),
            "Report end date"
          );

        if (
          startDate &&
          endDate &&
          new Date(startDate) >
            new Date(endDate)
        ) {
          return json(
            {
              error:
                "Report start date cannot be after the end date.",
            },
            400
          );
        }

        const requestedSort =
          cleanLeadValue(
            url.searchParams.get(
              "sort"
            ),
            40
          );

        if (
          requestedSort &&
          !REPORT_SORTS.has(
            requestedSort
          )
        ) {
          return json(
            {
              error:
                "The requested report sort is invalid.",
            },
            400
          );
        }

        const filters = {
          scoreBand,
          minScore,
          maxScore,
          intent:
            cleanLeadValue(
              url.searchParams.get(
                "intent"
              ),
              64
            ),
          platform,
          source:
            cleanLeadValue(
              url.searchParams.get(
                "source"
              ),
              100
            ),
          campaignId:
            url.searchParams.has(
              "campaignId"
            )
              ? optionalCrmEntityId(
                  url.searchParams.get(
                    "campaignId"
                  ),
                  "Campaign ID"
                )
              : null,
          startDate,
          endDate,
          search:
            cleanLeadValue(
              url.searchParams.get(
                "search"
              ),
              255
            ),
          sort:
            requestedSort ||
            REPORT_DEFAULT_SORTS[
              reportName
            ],
          page:
            boundedInteger(
              url.searchParams.get(
                "page"
              ),
              "Report page",
              {
                min: 1,
                max: 1_000_000,
                fallback: 1,
              }
            ),
          pageSize:
            boundedInteger(
              url.searchParams.get(
                "pageSize"
              ),
              "Report page size",
              {
                min: 1,
                max: 500,
                fallback: 25,
              }
            ),
        };

        return json({
          ok: true,
          report:
            reportName,
          ...await activeRepository.getReport(
            reportName,
            filters
          ),
        });
      }

      /*
      |--------------------------------------------------------------------------
      | CAMPAIGN AUTOMATION
      |--------------------------------------------------------------------------
      */

      if (
        request.method ===
          "GET" &&
        url.pathname ===
          "/campaign-automation"
      ) {
        return json({
          ok: true,

          campaigns:
            await activeRepository.getCampaignAutomation(),
        });
      }

      if (
        request.method ===
          "PUT" &&
        url.pathname ===
          "/campaign-automation"
      ) {
        const body =
          await readJson(
            request
          );

        const campaignId =
          optionalId(
            body.id ||
              body.campaignId
          );

        if (!campaignId) {
          return json(
            {
              error:
                "A campaign ID is required.",
            },

            400
          );
        }

        const input =
          normalizeContentInput({
            entity:
              "campaign",

            name:
              body.name ||
              "Campaign automation",

            platform:
              body.platform,

            audience:
              body.audience ||
              "Configured campaign audience",

            message:
              body.message ||
              "Configured campaign message",

            budget:
              body.budget || 0,

            status:
              body.status ||
              "draft",

            ...body,

            id:
              campaignId,
          });

        const record =
          await activeRepository.saveCampaignAutomation(
            input
          );

        return record
          ? json({
              ok: true,
              record,
            })
          : json(
              {
                error:
                  "Campaign not found.",
              },

              404
            );
      }

      if (
        request.method ===
          "POST" &&
        url.pathname ===
          "/campaign-automation/action"
      ) {
        const body =
          await readJson(
            request
          );

        const action =
          String(
            body.action || ""
          ).toLowerCase();

        if (
          !new Set([
            "start",
            "pause",
            "resume",
            "stop",
          ]).has(action)
        ) {
          return json(
            {
              error:
                "Action must be start, pause, resume, or stop.",
            },

            400
          );
        }

        const record =
          await activeRepository.setCampaignAutomationStatus(
            requiredValue(
              body.id ||
                body.campaignId,

              "Campaign ID",

              100
            ),

            action
          );

        return record
          ? json({
              ok: true,
              record,
            })
          : json(
              {
                error:
                  "Campaign automation was not found.",
              },

              404
            );
      }

      if (
        request.method ===
          "POST" &&
        url.pathname ===
          "/campaign-automation/run-due"
      ) {
        return json({
          ok: true,

          result:
            await automationEngine.tick(),
        });
      }

      /*
      |--------------------------------------------------------------------------
      | SCORING
      |--------------------------------------------------------------------------
      */

      if (
        request.method ===
          "GET" &&
        url.pathname ===
          "/scoring"
      ) {
        return json({
          ok: true,

          ...(await activeRepository.getScoringConfiguration()),
        });
      }

      if (
        request.method ===
          "PUT" &&
        url.pathname ===
          "/scoring"
      ) {
        const configuration =
          normalizeScoringConfiguration(
            await readJson(
              request
            )
          );

        return json({
          ok: true,

          ...(await activeRepository.saveScoringConfiguration(
            configuration
          )),
        });
      }

      /*
      |--------------------------------------------------------------------------
      | CONTENT
      |--------------------------------------------------------------------------
      */

      if (
        request.method ===
          "GET" &&
        url.pathname ===
          "/content"
      ) {
        return json({
          ok: true,

          ...(await activeRepository.getContent()),
        });
      }

      if (request.method === "GET" && url.pathname === "/landing-pages/analytics") {
        return json({
          ok: true,
          analytics: typeof activeRepository.getLandingPageAnalytics === "function"
            ? await activeRepository.getLandingPageAnalytics()
            : [],
        });
      }

      if (request.method === "POST" && url.pathname === "/landing-pages/duplicate") {
        const body = await readJson(request);
        const pageId = optionalId(body.id || body.pageId);
        if (!pageId) return json({ error: "A landing-page ID is required." }, 400);
        const record = typeof activeRepository.duplicateLandingPage === "function"
          ? await activeRepository.duplicateLandingPage(pageId)
          : null;
        return record
          ? json({ ok: true, record }, 201)
          : json({ error: "Landing page not found." }, 404);
      }

      if (request.method === "POST" && url.pathname === "/landing-page-views") {
        const body = await readJson(request);
        const pageId = optionalId(body.pageId);
        const visitorKey = requiredValue(body.visitorKey, "Visitor key", 200);
        if (!pageId) return json({ error: "A landing-page ID is required." }, 400);
        const result = await activeRepository.recordLandingPageView({
          pageId,
          visitorHash: createHash("sha256").update(visitorKey).digest(),
          viewedAt: new Date().toISOString(),
          source: cleanLeadValue(body.source, 255),
          medium: cleanLeadValue(body.medium, 255),
          campaign: cleanLeadValue(body.campaign, 255),
          content: cleanLeadValue(body.content, 255),
          term: cleanLeadValue(body.term, 255),
        });
        return json({ ok: true, ...result }, result.inserted ? 201 : 200);
      }

      if (
        (
          request.method ===
            "POST" ||
          request.method ===
            "PUT"
        ) &&
        url.pathname ===
          "/content"
      ) {
        let requestBody =
          await readJson(
            request
          );

        let previousLandingPage = null;
        if (
          request.method === "PUT" &&
          String(requestBody.entity || "").toLowerCase() === "landing_page" &&
          requestBody.id
        ) {
          const content = await activeRepository.getContent();
          previousLandingPage = (content.pages || []).find((page) => String(page.id) === String(requestBody.id)) || null;
          requestBody = preserveLandingPageConfiguration(requestBody, previousLandingPage);
        }

        const input =
          normalizeContentInput(
            requestBody
          );

        const cleanupLandingPageMedia = async (landingPage) => {
          if (!landingPage || typeof activeBufferCampaignService.cleanupUnreferencedMedia !== "function") return;
          const references = [
            {
              assetId: landingPage.cloudinaryAssetId,
              publicId: landingPage.cloudinaryPublicId,
              resourceType: landingPage.cloudinaryResourceType,
            },
            {
              assetId: landingPage.pictureCloudinaryAssetId,
              publicId: landingPage.pictureCloudinaryPublicId,
              resourceType: landingPage.pictureCloudinaryResourceType,
            },
            ...landingPageMediaReferences(landingPage),
          ];
          for (const reference of references) {
            if (reference.assetId) await activeBufferCampaignService.cleanupUnreferencedMedia(reference);
          }
        };

        if (
          request.method ===
            "PUT" &&
          !input.id
        ) {
          return json(
            {
              error:
                "A record ID is required when updating content.",
            },

            400
          );
        }

        if (
          request.method ===
            "POST" &&
          input.id
        ) {
          return json(
            {
              error:
                "New content must not include an existing record ID.",
            },

            400
          );
        }

        if (
          request.method ===
            "POST" &&
          input.entity ===
            "campaign" &&
          input.status ===
            "production"
        ) {
          return json(
            {
              error:
                "Campaigns must be created outside production, then promoted through the readiness gate.",
            },

            400
          );
        }

        let record;
        try {
          record =
            input.entity ===
            "campaign"
              ? await activeRepository.saveCampaign(
                  input
                )
              : input.entity ===
                "landing_page"
              ? await activeRepository.saveLandingPage(
                  input
                )
              : await activeRepository.saveWebinar(
                  input
                );
        } catch (error) {
          if (input.entity === "landing_page") await cleanupLandingPageMedia(input);
          throw error;
        }

        if (!record) {
          if (input.entity === "landing_page") await cleanupLandingPageMedia(input);
          return json(
            {
              error:
                "Content record not found.",
            },

            404
          );
        }

        if (input.entity === "landing_page" && previousLandingPage &&
            typeof activeBufferCampaignService.cleanupUnreferencedMedia === "function") {
          const currentIds = new Set(landingPageMediaReferences(input).map((item) => item.assetId));
          for (const reference of landingPageMediaReferences(previousLandingPage)) {
            if (!currentIds.has(reference.assetId)) {
              await activeBufferCampaignService.cleanupUnreferencedMedia(reference);
            }
          }
        }

        if (
          input.entity ===
            "campaign" &&
          typeof activeRepository.saveCampaignAutomation ===
            "function"
        ) {
          const automation =
            await activeRepository.saveCampaignAutomation(
              {
                ...input,
                id: record.id,
              }
            );

          record =
            automation
              ? {
                  ...record,
                  ...automation,
                  id: record.id,
                }
              : record;
        }

        return json(
          {
            ok: true,
            record,
          },

          request.method ===
            "POST"
            ? 201
            : 200
        );
      }

      if (
        request.method ===
          "DELETE" &&
        url.pathname ===
          "/content"
      ) {
        const body =
          await readJson(
            request
          );

        const entity =
          requiredValue(
            body.entity,
            "Entity",
            64
          ).toLowerCase();

        const deleted =
          await activeRepository.deleteContent(
            entity,

            requiredValue(
              body.id,
              "Record ID",
              100
            )
          );

        return deleted
          ? json({
              ok: true,
              deleted: true,
            })
          : json(
              {
                error:
                  "Content record not found.",
              },

              404
            );
      }

      if (
        request.method ===
          "POST" &&
        url.pathname ===
          "/content/campaign-mode"
      ) {
        const body =
          await readJson(
            request
          );

        const mode =
          String(
            body.mode || ""
          ).toLowerCase();

        if (
          !CAMPAIGN_MODES.has(
            mode
          )
        ) {
          return json(
            {
              error:
                "A supported campaign mode is required.",
            },

            400
          );
        }

        const record =
          await activeRepository.setCampaignMode(
            requiredValue(
              body.id,
              "Campaign ID",
              100
            ),

            mode
          );

        return record
          ? json({
              ok: true,
              record,
            })
          : json(
              {
                error:
                  "Campaign not found.",
              },

              404
            );
      }

      /*
      |--------------------------------------------------------------------------
      | ROUTINE LEADS
      |--------------------------------------------------------------------------
      */

      if (
        request.method ===
          "POST" &&
        url.pathname ===
          "/routine-leads"
      ) {
        const lead =
          normalizeRoutineLead(
            await readJson(
              request
            )
          );

        const result =
          await activeRepository.upsertRoutineLead(
            lead
          );

        let scoringResult = null;
        if (
          lead.routine ===
            "landing_page_registration"
        ) {
          const occurredAt = result.occurredAt || new Date().toISOString();
          const event = {
            channel: "multi",
            eventType: "lead_form_submission",
            externalEventId: lead.externalEventId,
            externalInteractionId: lead.externalEventId,
            externalUserId: null,
            username: null,
            displayName: lead.name,
            email: lead.email,
            phone: lead.phone,
            message: lead.message || "Landing page registration",
            postId: null,
            campaignId: lead.campaignId ? String(lead.campaignId) : null,
            adId: null,
            leadFormId: `landing_page:${lead.landingPageId || "unknown"}`,
            campaignName: null,
            conversationId: null,
            direction: "INBOUND",
            sourceUrl: null,
            occurredAt,
            rawPayload: {
              routine: lead.routine,
              landingPageId: lead.landingPageId,
              sourceDetail: lead.sourceDetail,
            },
            leadId: result.leadId,
          };
          const intelligence = evaluateSocialEvent(event);
          scoringResult = await activeRepository.processEvent(
            event,
            {
              name: lead.name,
              email: lead.email,
              phone: lead.phone,
              facebook: lead.facebook,
              instagram: lead.instagram,
              x: lead.x,
              source: lead.source,
              firstTouchAt: occurredAt,
            },
            {
              ...intelligence,
              sourceType: "ORGANIC",
            }
          );
        }

        return json(
          {
            ok: true,

            ...result,

            ...(scoringResult
              ? {
                  interactionId: scoringResult.interactionId,
                  interactionInserted: scoringResult.interactionInserted,
                  score: scoringResult.score,
                  scoreBand: scoringResult.band,
                  scoreReason: scoringResult.scoreReason,
                  qualified: scoringResult.qualified,
                }
              : {}),
          },

          result?.duplicate
            ? 200
            : 201
        );
      }

      /*
      |--------------------------------------------------------------------------
      | AI DRAFTS
      |--------------------------------------------------------------------------
      */

      if (
        request.method ===
          "POST" &&
        url.pathname ===
          "/ai/drafts"
      ) {
        const body =
          await readJson(
            request
          );

        const entity =
          String(
            body.entity || ""
          ).toLowerCase();

        const brief =
          requiredValue(
            body.brief,
            "AI brief",
            12_000
          );

        const generated =
          await generateAiDraft(
            {
              entity,
              brief,
            },

            {
              env,
              fetchImpl,
            }
          );

        const input =
          normalizeContentInput({
            entity,

            ...generated.draft,

            status:
              "draft",

            createdByAi:
              true,
          });

        let record =
          entity ===
          "campaign"
            ? await activeRepository.saveCampaign(
                input
              )
            : entity ===
              "landing_page"
            ? await activeRepository.saveLandingPage(
                input
              )
            : await activeRepository.saveWebinar(
                input
              );

        if (
          entity ===
            "campaign" &&
          typeof activeRepository.saveCampaignAutomation ===
            "function"
        ) {
          const automation =
            await activeRepository.saveCampaignAutomation(
              {
                ...input,
                id: record.id,
              }
            );

          record =
            automation
              ? {
                  ...record,
                  ...automation,
                  id: record.id,
                }
              : record;
        }

        return json(
          {
            ok: true,

            record,

            generated: {
              model:
                generated.model,

              responseId:
                generated.responseId,
            },

            message:
              "The validated AI draft was saved to SQL and is ready for human review.",
          },

          201
        );
      }

      /*
      |--------------------------------------------------------------------------
      | LEADS
      |--------------------------------------------------------------------------
      */

      const leadReplySuggestionPath = url.pathname.match(/^\/leads\/(\d+)\/replies\/ai-suggestion$/);
      if (request.method === "POST" && leadReplySuggestionPath) {
        if (!activeAuthService) return json({ error: "Authentication storage is unavailable." }, 503);
        const user = await activeAuthService.authenticate(sessionToken);
        const body = await readJson(request);
        const targetId = optionalPositiveId(body.inReplyToInteractionId ?? body.interactionId, "InReplyToInteractionId");
        if (!targetId) return json({ error: "InReplyToInteractionId is required." }, 400);
        const unified = await activeRepository.getUnifiedLead(Number(leadReplySuggestionPath[1]));
        if (!unified) return json({ error: "Social lead not found." }, 404);
        const target = (unified.interactions || []).find((item) =>
          Number(String(item.id).replace(/^[^:]+:/, "")) === targetId);
        if (!target || target.platform !== "instagram" || String(target.direction).toUpperCase() !== "INBOUND" ||
            !["COMMENT", "DM", "DIRECT_MESSAGE", "STORY_REPLY"].includes(target.interactionType)) {
          return json({ error: "The AI reply target must be an inbound Instagram comment or DM for this lead." }, 404);
        }
        const generated = await generateLeadReplySuggestion(
          { target, interactions: unified.interactions || [] },
          { env, fetchImpl },
        );
        return json({
          ok: true,
          suggestion: generated.suggestion,
          responseMode: "AI_ASSISTED",
          targetInteractionId: targetId,
          generated: { model: generated.model, responseId: generated.responseId },
          reviewedBy: user.username,
        });
      }

      const automaticLeadReplyPath = url.pathname.match(/^\/leads\/(\d+)\/replies\/automatic$/);
      if (request.method === "POST" && automaticLeadReplyPath) {
        if (typeof activeRepository.createLeadReply !== "function") {
          return json({ error: "Instagram reply delivery is unavailable." }, 503);
        }
        try {
          const input = normalizeLeadReplyInput(await readJson(request), { automatic: true });
          const reply = await activeRepository.createLeadReply({
            ...input,
            leadId: Number(automaticLeadReplyPath[1]),
          });
          return json({
            ok: true,
            replyId: Number(String(reply?.id || "").replace(/^[^:]+:/, "")),
            reply,
          }, reply?.duplicate ? 200 : 202);
        } catch (error) {
          throwMappedReplyError(error);
        }
      }

      const leadReplyPath = url.pathname.match(/^\/leads\/(\d+)\/replies$/);
      if (request.method === "POST" && leadReplyPath) {
        if (!activeAuthService) return json({ error: "Authentication storage is unavailable." }, 503);
        if (typeof activeRepository.createLeadReply !== "function") {
          return json({ error: "Instagram reply delivery is unavailable." }, 503);
        }
        const user = await activeAuthService.authenticate(sessionToken);
        try {
          const input = normalizeLeadReplyInput(await readJson(request), { user });
          const reply = await activeRepository.createLeadReply({
            ...input,
            leadId: Number(leadReplyPath[1]),
          });
          return json({
            ok: true,
            replyId: Number(String(reply?.id || "").replace(/^[^:]+:/, "")),
            reply,
          }, reply?.duplicate ? 200 : 202);
        } catch (error) {
          throwMappedReplyError(error);
        }
      }

      if (request.method === "POST" && url.pathname === "/reply-requests/claim") {
        if (typeof activeRepository.claimLeadReplies !== "function") {
          return json({ error: "Instagram reply delivery is unavailable." }, 503);
        }
        const body = await readJson(request);
        const replyId = optionalPositiveId(body.replyId, "ReplyId");
        const limit = body.limit === undefined ? 10 : Number(body.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
          return json({ error: "Limit must be an integer between 1 and 50." }, 400);
        }
        const lockToken = randomUUID();
        const replies = await activeRepository.claimLeadReplies({
          now: new Date().toISOString(),
          limit,
          lockToken,
          replyId,
        });
        return json({ ok: true, lockToken, replies });
      }

      const replyCompletionPath = url.pathname.match(/^\/reply-requests\/(\d+)\/complete$/);
      if (request.method === "POST" && replyCompletionPath) {
        if (typeof activeRepository.completeLeadReply !== "function") {
          return json({ error: "Instagram reply delivery is unavailable." }, 503);
        }
        try {
          const reply = await activeRepository.completeLeadReply(
            Number(replyCompletionPath[1]),
            normalizeLeadReplyCompletion(await readJson(request)),
          );
          return reply
            ? json({ ok: true, reply })
            : json({ error: "Reply request not found." }, 404);
        } catch (error) {
          throwMappedReplyError(error);
        }
      }

      if (
        request.method === "POST" &&
        url.pathname === "/lead-interactions"
      ) {
        const event = normalizeLeadInteractionInput(await readJson(request));
        const result = await listener.processNormalizedEvent(event, { ensureLead: true });
        return json({ ok: true, ...interactionApiResult(result) }, result.interactionInserted ? 201 : 200);
      }

      const leadIntentPath = url.pathname.match(/^\/leads\/(\d+)\/intent$/);
      if (request.method === "POST" && leadIntentPath) {
        if (typeof activeRepository.updateLeadInteractionIntent !== "function") {
          return json({ error: "Lead intent updates are unavailable." }, 503);
        }
        const classification = normalizeLeadIntentInput(await readJson(request));
        const updated = await activeRepository.updateLeadInteractionIntent(
          Number(leadIntentPath[1]),
          classification.interactionId,
          classification,
        );
        return updated
          ? json({
              ok: true,
              ...updated,
              leadId: publicNumericId(updated.leadId),
              interactionId: publicNumericId(updated.interactionId),
              scoreReason: updated.scoreReason || updated.reason || "",
            })
          : json({ error: "Lead interaction not found for the supplied lead." }, 404);
      }

      const leadInteractionsPath = url.pathname.match(/^\/leads\/(\d+)\/interactions$/);
      if (request.method === "GET" && leadInteractionsPath) {
        const leadId = Number(leadInteractionsPath[1]);
        const unified = await activeRepository.getUnifiedLead(leadId);
        return unified
          ? json({ ok: true, leadId, interactions: unified.interactions || [] })
          : json({ error: "Social lead not found." }, 404);
      }

      const leadDetailPath = url.pathname.match(/^\/leads\/(\d+)$/);
      if (request.method === "GET" && leadDetailPath) {
        const lead = await activeRepository.getUnifiedLead(Number(leadDetailPath[1]));
        return lead
          ? json({ ok: true, ...lead })
          : json({ error: "Social lead not found." }, 404);
      }

      const leadScorePath = url.pathname.match(/^\/leads\/(\d+)\/score$/);
      if (request.method === "POST" && leadScorePath) {
        if (typeof activeRepository.rescoreLead !== "function") {
          return json({ error: "Lead scoring is unavailable." }, 503);
        }
        const scoring = await activeRepository.rescoreLead(Number(leadScorePath[1]));
        return scoring
          ? json({ ok: true, ...scoring })
          : json({ error: "Social lead not found." }, 404);
      }

      if (request.method === "GET" && url.pathname === "/leads/changes") {
        const rawAfter = url.searchParams.get("after");
        const afterId = rawAfter === null ? null : Number(rawAfter);
        if (afterId !== null && (!Number.isSafeInteger(afterId) || afterId < 0)) {
          return json({ error: "Invalid lead cursor." }, 400);
        }
        return json({ ok: true, ...(await activeRepository.getLeadChanges(afterId)) });
      }

      if (
        request.method ===
          "GET" &&
        url.pathname ===
          "/leads"
      ) {
        const limit =
          Number(
            url.searchParams.get(
              "limit"
            ) || 100
          );

        return json({
          ok: true,

          leads:
            await activeRepository.getLeads(
              limit
            ),
        });
      }

      const unifiedLeadPath =
        url.pathname.match(
          /^\/leads\/(\d+)\/unified$/
        );

      if (
        request.method ===
          "GET" &&
        unifiedLeadPath
      ) {
        const lead =
          await activeRepository.getUnifiedLead(
            Number(
              unifiedLeadPath[1]
            )
          );

        return lead
          ? json({
              ok: true,
              ...lead,
            })
          : json(
              {
                error:
                  "Social lead not found.",
              },

              404
            );
      }

      if (
        request.method ===
          "POST" &&
        url.pathname ===
          "/leads"
      ) {
        const body =
          await readJson(
            request
          );

        const lead =
          await activeRepository.createLead(
            normalizeLeadInput(
              body
            )
          );

        return json(
          {
            ok: true,
            lead,
          },

          201
        );
      }

      if (
        request.method ===
          "PUT" &&
        url.pathname ===
          "/leads"
      ) {
        const body =
          await readJson(
            request
          );

        const leadId =
          Number(
            body.leadId
          );

        if (
          !Number.isInteger(
            leadId
          ) ||
          leadId < 1
        ) {
          return json(
            {
              error:
                "A valid social lead is required.",
            },

            400
          );
        }

        const lead =
          await activeRepository.updateLead(
            leadId,

            normalizeLeadInput(
              body
            )
          );

        return lead
          ? json({
              ok: true,
              lead,
            })
          : json(
              {
                error:
                  "Social lead not found.",
              },

              404
            );
      }

      if (
        request.method ===
          "POST" &&
        url.pathname ===
          "/leads/status"
      ) {
        const body =
          await readJson(
            request
          );

        const leadId =
          Number(
            body.leadId
          );

        const status =
          typeof body.status ===
          "string"
            ? body.status.trim()
            : "";

        if (
          !Number.isInteger(
            leadId
          ) ||
          leadId < 1 ||
          !LEAD_STATUSES.has(
            status
          )
        ) {
          return json(
            {
              error:
                "A valid social lead and status are required.",
            },

            400
          );
        }

        const lead =
          await activeRepository.updateLeadStatus(
            leadId,
            status
          );

        return lead
          ? json({
              ok: true,
              lead,
            })
          : json(
              {
                error:
                  "Social lead not found.",
              },

              404
            );
      }

      if (
        request.method ===
          "DELETE" &&
        url.pathname ===
          "/leads"
      ) {
        const body =
          await readJson(
            request
          );

        const leadId =
          Number(
            String(
              body.id ||
                body.leadId ||
                ""
            ).replace(
              /^social:/,
              ""
            )
          );

        if (
          !Number.isInteger(
            leadId
          ) ||
          leadId < 1
        ) {
          return json(
            {
              error:
                "A valid social lead is required.",
            },

            400
          );
        }

        const deleted =
          await activeRepository.deleteLead(
            leadId
          );

        return deleted
          ? json({
              ok: true,
              deleted: true,
            })
          : json(
              {
                error:
                  "Social lead not found.",
              },

              404
            );
      }

      /*
      |--------------------------------------------------------------------------
      | CONNECTION VALIDATION
      |--------------------------------------------------------------------------
      */

      if (
        request.method ===
          "POST" &&
        url.pathname ===
          "/connections/validate"
      ) {
        const body =
          await readJson(
            request
          );

        const channels =
          normalizeRequestedChannels(
            body.channels
          );

        if (
          !channels.length
        ) {
          return json(
            {
              error:
                "No supported social channels were requested.",
            },

            400
          );
        }

        const results =
          await listener.validateChannels(
            channels
          );

        const verification =
          results.map(
            (result) => ({
              ...result,

              listenerTest:
                "skipped",

              metricsTest:
                "skipped",
            })
          );

        const ok =
          verification.every(
            (result) =>
              result.status ===
              "connected"
          );

        return json(
          {
            ok,

            message: ok
              ? "Every requested provider identity check succeeded."
              : "One or more provider identity checks did not succeed.",

            channels:
              verification,
          },

          ok
            ? 200
            : 424
        );
      }

      /*
      |--------------------------------------------------------------------------
      | SOCIAL SYNC
      |--------------------------------------------------------------------------
      */

      if (
        request.method ===
          "POST" &&
        url.pathname ===
          "/sync"
      ) {
        const body =
          await readJson(
            request
          );

        const channels =
          normalizeRequestedChannels(
            body.channels
          );

        const results =
          await listener.poll(
            channels,
            body.options || {}
          );

        return json({
          ok:
            results.every(
              (result) =>
                result.errors === 0
            ),

          channels:
            results,
        });
      }

      /*
      |--------------------------------------------------------------------------
      | SOCIAL METRICS
      |--------------------------------------------------------------------------
      */

      if (
        request.method ===
          "POST" &&
        url.pathname ===
          "/metrics"
      ) {
        const body =
          await readJson(
            request
          );

        const channels =
          normalizeRequestedChannels(
            body.channels
          );

        const results =
          await listener.collectMetrics(
            channels
          );

        return json({
          ok:
            results.every(
              (result) =>
                result.metricsTest ===
                "pass"
            ),

          channels:
            results,
        });
      }

      return json(
        {
          error:
            "Not found.",
        },

        404
      );
    } catch (error) {
      logger.error(
        JSON.stringify({
          component:
            "social_listener",

          operation:
            `${request.method} ${url.pathname}`,

          status:
            "error",

          error:
            safeMessage(
              error
            ),
        })
      );

      // SQL Server can wrap a trigger error in a second request error.
      const conflict=[error,...(error?.precedingErrors||[])].find(e=>e?.number===53801);
      if(conflict)return json({error:safeMessage(conflict)},409);
      const status = error?.number===53703 ? 409 :
        Number.isInteger(error?.statusCode) ? error.statusCode : 500;

      if (status >= 500 && request.method === "POST" && url.pathname === "/acquisition/configurations") {
        return json({
          error: "Acquisition configuration could not be saved.",
          diagnosticCode: acquisitionSaveDiagnosticCode(error),
        }, status);
      }

      return json(
        {
          error:
            status < 500
              ? safeMessage(
                  error
                )
              : "The Social Listener request could not be completed.",
        },

        status
      );
    }
  }

  return {
    handle,

    listener,

    automationEngine,

    aiCampaignAutomationEngine:
      activeAiCampaignAutomationEngine,

    acquisitionService:
      activeAcquisitionService,

    acquisitionEmailWorker:
      activeAcquisitionEmailWorker,

    bufferCampaignService:
      activeBufferCampaignService,

    authService:
      activeAuthService,

    marketing,workflow,
    close: async () => {
      workflow.stop();
      marketing.stop();
      activeAcquisitionEmailWorker.stop?.();
      if (ownsRepository) await activeRepository.close();
    },
  };
}

/*
|--------------------------------------------------------------------------
| CONVERT EXPRESS/NODE REQUEST TO WEB REQUEST
|--------------------------------------------------------------------------
*/

async function toRequest(
  request
) {
  const chunks = [];

  for await (
    const chunk
    of request
  ) {
    chunks.push(chunk);
  }

  const body =
    chunks.length
      ? Buffer.concat(
          chunks
        )
      : undefined;

  return new Request(
    `http://${
      request.headers.host ||
      "localhost"
    }${
      request.url || "/"
    }`,
    {
      method:
        request.method,

      headers:
        request.headers,

      body:
        [
          "GET",
          "HEAD",
        ].includes(
          request.method ||
            "GET"
        )
          ? undefined
          : body,
    }
  );
}

/*
|--------------------------------------------------------------------------
| START EXPRESS SERVER
|--------------------------------------------------------------------------
*/

async function start() {
  /*
  |--------------------------------------------------------------------------
  | CREATE EXISTING CRM/SOCIAL LISTENER
  |--------------------------------------------------------------------------
  */

  const socialListenerApp =
    await createSocialListenerApp();

  socialListenerApp.acquisitionEmailWorker.start();
  socialListenerApp.marketing.start();
  socialListenerApp.workflow.start();

  registerCampaignMediaExpressRoutes(app, {
    env: process.env,
  });

  const automationIntervalMs =
    Math.max(
      5_000,

      Number(
        process.env
          .CAMPAIGN_AUTOMATION_INTERVAL_MS
      ) || 60_000
    );

  const aiCampaignAutomationIntervalMs =
    Math.max(
      60_000,
      Number(process.env.AI_CAMPAIGN_AUTOMATION_INTERVAL_MS) || 300_000
    );

  const aiAcquisitionIntervalMs =
    Math.max(
      60_000,
      Number(process.env.AI_ACQUISITION_INTERVAL_MS) || 900_000
    );

  /*
  |--------------------------------------------------------------------------
  | SEND ALL OTHER REQUESTS TO EXISTING CRM HANDLER
  |--------------------------------------------------------------------------
  |
  | GET / is handled by Express above.
  |
  | Everything else such as:
  |
  | /health
  | /leads
  | /content
  | /campaign-automation
  | /webhooks/meta
  | /reports/leads/scoring
  | etc.
  |
  | continues through the existing social listener.
  |
  */

  app.use(
    async (
      request,
      response
    ) => {
      try {
        const result =
          await socialListenerApp.handle(
            await toRequest(
              request
            )
          );

        response.status(
          result.status
        );

        for (
          const [
            name,
            value,
          ]
          of result.headers
        ) {
          response.setHeader(
            name,
            value
          );
        }

        response.send(
          Buffer.from(
            await result.arrayBuffer()
          )
        );
      } catch (error) {
        console.error(
          JSON.stringify({
            component:
              "social_listener",

            operation:
              `${request.method} ${request.url}`,

            status:
              "error",

            error:
              safeMessage(
                error
              ),
          })
        );

        if (
          !response.headersSent
        ) {
          response
            .status(500)
            .json({
              error:
                "The Social Listener request could not be completed.",
            });
        }
      }
    }
  );

  /*
  |--------------------------------------------------------------------------
  | START LISTENING
  |--------------------------------------------------------------------------
  */

  const server =
    app.listen(
      PORT,
      "0.0.0.0",
      () => {
        console.log(
          `Server running on port ${PORT}`
        );
      }
    );

  /*
  |--------------------------------------------------------------------------
  | CAMPAIGN AUTOMATION TIMER
  |--------------------------------------------------------------------------
  */

  const automationTimer =
    setInterval(
      () => {
        socialListenerApp.automationEngine
          .tick()
          .catch(
            (error) => {
              console.error(
                JSON.stringify({
                  component:
                    "social_listener",

                  operation:
                    "campaign_automation_tick",

                  status:
                    "error",

                  error:
                    safeMessage(
                      error
                    ),
                })
              );
            }
          );
      },

      automationIntervalMs
    );

  automationTimer.unref();

  const aiCampaignAutomationTick = () => {
    socialListenerApp.aiCampaignAutomationEngine
      .tick()
      .catch((error) => {
        console.error(JSON.stringify({
          component: "ai_campaign_automation",
          operation: "daily_tick",
          status: "error",
          error: safeMessage(error),
        }));
      });
  };

  // Run once after startup, then rely on the idempotent SQL run identity.
  aiCampaignAutomationTick();
  const aiCampaignAutomationTimer = setInterval(aiCampaignAutomationTick, aiCampaignAutomationIntervalMs);
  aiCampaignAutomationTimer.unref();

  const aiAcquisitionTick = () => {
    socialListenerApp.acquisitionService
      .tick()
      .catch((error) => {
        console.error(JSON.stringify({
          component: "ai_acquisition",
          operation: "discovery_tick",
          status: "error",
          error: safeMessage(error),
        }));
      });
  };

  // The daily-limit and prospect identity indexes make startup and timer retries idempotent.
  aiAcquisitionTick();
  const aiAcquisitionTimer = setInterval(aiAcquisitionTick, aiAcquisitionIntervalMs);
  aiAcquisitionTimer.unref();

  /*
  |--------------------------------------------------------------------------
  | SERVER CLOSE CLEANUP
  |--------------------------------------------------------------------------
  */

  server.on(
    "close",
    () => {
      clearInterval(
        automationTimer
      );

      clearInterval(aiCampaignAutomationTimer);

      clearInterval(aiAcquisitionTimer);

      socialListenerApp
        .close()
        .catch(() => {});
    }
  );
}

/*
|--------------------------------------------------------------------------
| RUN SERVER WHEN THIS FILE IS EXECUTED DIRECTLY
|--------------------------------------------------------------------------
*/

if (
  process.argv[1] &&
  import.meta.url ===
    pathToFileURL(
      process.argv[1]
    ).href
) {
  start().catch(
    (error) => {
      console.error(
        JSON.stringify({
          component:
            "social_listener",

          operation:
            "startup",

          status:
            "error",

          error:
            safeMessage(
              error
            ),
        })
      );

      process.exitCode = 1;
    }
  );
}
