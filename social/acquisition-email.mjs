import {actionIssue,helpDefaults} from "../lib/lead-workflow.mjs";
import {emailBody,emailValid} from "../lib/email-marketing.mjs";
import { Resend } from "resend";

const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);
const ACQUISITION_TAG_NAME = "crm_source";
const ACQUISITION_TAG_VALUE = "ai_acquisition";
const RESEND_IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000;
const RESEND_RETRYABLE_ERRORS = new Set([
  "application_error",
  "concurrent_idempotent_requests",
  "internal_server_error",
  "rate_limit_exceeded",
]);
const RESEND_FAILURE_EVENTS = new Set([
  "email.bounced",
  "email.complained",
  "email.failed",
  "email.suppressed",
]);
const RESEND_EMAIL_EVENTS = new Set([
  "email.bounced",
  "email.clicked",
  "email.complained",
  "email.delivered",
  "email.delivery_delayed",
  "email.failed",
  "email.opened",
  "email.sent",
  "email.suppressed",
]);

function clean(value, maximum = 10_000) {
  return typeof value === "string" ? value.trim().slice(0, maximum) : "";
}

function enabled(value) {
  return TRUE_VALUES.has(clean(value, 16).toLowerCase());
}

function boundedInteger(value, fallback, minimum, maximum) {
  const number = Number(value);
  return Number.isInteger(number) ? Math.max(minimum, Math.min(maximum, number)) : fallback;
}

function safeErrorMessage(error) {
  return clean(error?.message || error || "Unexpected Resend delivery error.", 1000)
    .replace(/\b(re_[A-Za-z0-9_-]+|whsec_[A-Za-z0-9_+/=-]+)\b/g, "[redacted]")
    .replace(/(api[_ -]?key|authorization|secret)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
    .replace(/[^\s<>"(),;]+@[a-z0-9.-]+\.[a-z]{2,}/gi, "[email redacted]");
}

function validFrom(value) {
  if (!value || Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  })) return false;
  const named = /^[^<>]+\s*<([^<>]+)>$/.exec(value);
  const mailbox = (named?.[1] || value).trim();
  const [local, domain, ...extra] = mailbox.split("@");
  if (!local || !domain || extra.length || local.length > 64 || mailbox.length > 254) return false;

  const localPart = /^[a-z0-9!#$%&'*+/=?^_\x60{|}~-]+$/i;
  const domainLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
  const labels = domain.split(".");
  return local.split(".").every((part) => localPart.test(part)) &&
    labels.length > 1 && labels.every((label) => domainLabel.test(label));
}

const INVALID_SENDER = "RESEND_FROM_EMAIL must be a mailbox or a display name followed by a mailbox in angle brackets.";

function htmlEscape(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function htmlFromText(value) {
  return clean(value, 100_000)
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${htmlEscape(paragraph).replaceAll("\n", "<br>")}</p>`)
    .join("");
}

function interpolateSubject(template, context) {
  return clean(template, 500)
    .replaceAll("{companyName}", clean(context.companyName, 255))
    .replaceAll("{productOrService}", clean(context.productOrService, 255))
    .replaceAll("{acquisitionName}", clean(context.acquisitionName, 255))
    .trim()
    .slice(0, 500);
}

function stringArray(value) {
  return Array.isArray(value) ? value.map((item) => clean(item, 500)).filter(Boolean) : [clean(value, 500)].filter(Boolean);
}

function normalizePayload(value, expectedRecipient = "") {
  const payload = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const recipients = stringArray(payload.to);
  const recipient = clean(expectedRecipient, 320);
  if (recipient && (recipients.length !== 1 || recipients[0].toLowerCase() !== recipient.toLowerCase())) {
    throw Object.assign(new Error("The frozen email recipient does not match the acquisition attempt."), {
      code: "EMAIL_PAYLOAD_RECIPIENT_MISMATCH",
      retryable: false,
    });
  }
  const normalized = {
    from: clean(payload.from, 500),
    to: recipients[0] || recipient,
    subject: clean(payload.subject, 500),
    text: clean(payload.text, 100_000),
    html: clean(payload.html, 200_000),
  };
  const replyTo = stringArray(payload.replyTo);
  if (replyTo.length) normalized.replyTo = replyTo.length === 1 ? replyTo[0] : replyTo;
  if (payload.headers && typeof payload.headers === "object" && !Array.isArray(payload.headers)) {
    normalized.headers = Object.fromEntries(Object.entries(payload.headers)
      .map(([name, headerValue]) => [clean(name, 100), clean(headerValue, 1000)])
      .filter(([name, headerValue]) => name && headerValue));
  }
  const tags = Array.isArray(payload.tags) ? payload.tags
    .map((tag) => ({ name: clean(tag?.name, 256), value: clean(tag?.value, 256) }))
    .filter((tag) => tag.name && tag.value && tag.name !== ACQUISITION_TAG_NAME) : [];
  normalized.tags = [...tags, { name: ACQUISITION_TAG_NAME, value: ACQUISITION_TAG_VALUE }];
  if (!normalized.from || !normalized.to || !normalized.subject || (!normalized.text && !normalized.html)) {
    throw Object.assign(new Error("The frozen acquisition email payload is incomplete."), {
      code: "EMAIL_PAYLOAD_INCOMPLETE",
      retryable: false,
    });
  }
  if (!validFrom(normalized.from)) {
    throw Object.assign(new Error("The frozen acquisition sender is malformed. Review the attempt with a verified sender."), {
      code: "EMAIL_PAYLOAD_SENDER_INVALID",
      retryable: false,
    });
  }
  return normalized;
}

function eventFailureReason(event) {
  const data = event?.data && typeof event.data === "object" ? event.data : {};
  return clean(
    data.bounce?.message || data.failed?.reason || data.failed?.message || data.suppressed?.message ||
      data.complaint?.message || data.reason || "",
    1000,
  );
}

function eventTime(event) {
  const candidate = clean(event?.created_at || event?.data?.created_at, 64);
  const parsed = new Date(candidate);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

function retryAt(attempt, error, now = new Date()) {
  const schedule = [60, 300, 900, 3600, 7200];
  const fallback = schedule[Math.min(Math.max(0, Number(attempt.attemptCount || 1) - 1), schedule.length - 1)];
  const retryAfter = Number(error?.retryAfterSeconds);
  const seconds = retryAfter > 0 ? boundedInteger(retryAfter, fallback, 1, 21_600) : fallback;
  return new Date(now.getTime() + seconds * 1000).toISOString();
}

export function acquisitionEmailConfiguration(env = process.env) {
  const workerEnabled = enabled(env.ACQUISITION_EMAIL_WORKER_ENABLED);
  const apiKey = clean(env.RESEND_API_KEY, 10_000);
  const from = clean(env.RESEND_FROM_EMAIL, 500);
  const replyTo = clean(env.RESEND_REPLY_TO, 500);
  const webhookSecret = clean(env.RESEND_WEBHOOK_SECRET, 10_000);
  const sendIssues = [];
  if (!apiKey) sendIssues.push("RESEND_API_KEY is required.");
  if (!from) sendIssues.push("RESEND_FROM_EMAIL is required.");
  else if (!validFrom(from)) sendIssues.push(INVALID_SENDER);
  const issues = webhookSecret ? sendIssues : [...sendIssues, "RESEND_WEBHOOK_SECRET is required."];
  return {
    enabled: workerEnabled,
    apiKey,
    from,
    replyTo,
    webhookSecret,
    subjectTemplate: clean(env.RESEND_ACQUISITION_SUBJECT, 500),
    intervalMs: boundedInteger(env.ACQUISITION_EMAIL_WORKER_INTERVAL_MS, 10_000, 1_000, 300_000),
    batchSize: boundedInteger(env.ACQUISITION_EMAIL_WORKER_BATCH_SIZE, 10, 1, 100),
    requestTimeoutMs: boundedInteger(env.RESEND_REQUEST_TIMEOUT_MS, 15_000, 1_000, 60_000),
    sendConfigured: sendIssues.length === 0,
    webhookConfigured: Boolean(webhookSecret),
    configured: issues.length === 0,
    configurationError: issues.join(" "),
  };
}

export function buildAcquisitionEmailPayload({ prospect, configuration, contactValue, message, subject, env = process.env } = {}) {
  const settings = acquisitionEmailConfiguration(env);
  if (!validFrom(settings.from)) return null;
  const context = {
    companyName: prospect?.companyName,
    productOrService: configuration?.productOrService,
    acquisitionName: configuration?.acquisitionName,
  };
  const fallbackSubject = context.companyName ? `A quick question for ${context.companyName}` : "A quick question";
  const resolvedSubject = clean(subject, 500) ||
    interpolateSubject(settings.subjectTemplate || fallbackSubject, context) || fallbackSubject;
  const text = clean(message, 100_000);
  const payload=normalizePayload({
    from: settings.from,
    to: clean(contactValue, 320),
    subject: resolvedSubject,
    text,
    html: htmlFromText(text),
    ...(settings.replyTo ? { replyTo: settings.replyTo } : {}),
    headers: { "X-CRM-Template-Version": "acquisition-v1" },
  }, contactValue);
  if(enabled(env.ACQUISITION_HELP_LINKS_ENABLED)){
    const sender=settings.from.split("<")[0].trim()||"Our team";
    const workflow={...helpDefaults,automate:true,name:"AI acquisition",subject:payload.subject,body:text,
      calendlyUrl:clean(env.CRM_CALENDLY_URL,2000),androidUrl:clean(env.CRM_ANDROID_URL,2000),appleUrl:clean(env.CRM_APPLE_URL,2000),
      sender,address:clean(env.CRM_MAILING_ADDRESS,350),reply:settings.replyTo,color:"#6338d5",headline:"",cta:"",url:""};
    const problem=actionIssue(workflow);
    if(problem||!workflow.address||!emailValid(workflow.reply)||!/^https:\/\//.test(env.MARKETING_PUBLIC_URL||"")){
      throw Object.assign(new Error(problem||"Configure the acquisition reply address, mailing address and public URL."),{statusCode:400});
    }
    const rendered=emailBody(workflow,prospect?.contactName?.split(/\s+/)[0]||"there");
    payload.workflow=workflow;
    payload.html=rendered.html.replace(" · Unsubscribe (preview)"," · Reply STOP to opt out.");
    payload.text=rendered.text+"\n\nReply STOP to opt out.";
  }
  return payload;
}

export class ResendEmailAdapter {
  constructor({ env = process.env, client } = {}) {
    this.configuration = acquisitionEmailConfiguration(env);
    this.client = client || null;
  }

  getClient({ webhookOnly = false } = {}) {
    if (this.client) return this.client;
    if (!webhookOnly && !this.configuration.apiKey) {
      throw Object.assign(new Error("Resend email delivery is not configured."), {
        code: "EMAIL_PROVIDER_NOT_CONFIGURED",
        statusCode: 503,
        retryable: false,
      });
    }
    this.client = new Resend(this.configuration.apiKey || "re_webhook_verification_only");
    return this.client;
  }

  async send(payload, { idempotencyKey } = {}) {
    const normalized = normalizePayload(payload);
    const key = clean(idempotencyKey, 256);
    if (!key) {
      throw Object.assign(new Error("A stable Resend idempotency key is required."), {
        code: "EMAIL_IDEMPOTENCY_KEY_REQUIRED",
        retryable: false,
      });
    }
    try {
      const response = await this.getClient().emails.send(normalized, {
        idempotencyKey: key,
        signal: AbortSignal.timeout(this.configuration.requestTimeoutMs),
      });
      if (response.error) {
        const error = Object.assign(new Error(safeErrorMessage(response.error)), {
          code: response.error.name || "RESEND_ERROR",
          statusCode: Number(response.error.statusCode) || 502,
          retryable: RESEND_RETRYABLE_ERRORS.has(response.error.name) || Number(response.error.statusCode) >= 500,
          retryAfterSeconds: Number(response.headers?.["retry-after"]) || null,
        });
        throw error;
      }
      const id = clean(response.data?.id, 255);
      if (!id) throw Object.assign(new Error("Resend accepted the request without returning an email ID."), {
        code: "RESEND_EMAIL_ID_MISSING",
        retryable: true,
      });
      return { id };
    } catch (error) {
      if (typeof error?.retryable === "boolean") throw error;
      throw Object.assign(new Error(safeErrorMessage(error)), {
        code: clean(error?.code, 64) || "RESEND_NETWORK_ERROR",
        statusCode: Number(error?.statusCode) || 502,
        retryable: true,
      });
    }
  }

  verifyWebhook(rawBody, headers) {
    if (!this.configuration.webhookSecret) {
      throw Object.assign(new Error("Resend webhook verification is not configured."), { statusCode: 503 });
    }
    const id = clean(headers?.id, 255);
    const timestamp = clean(headers?.timestamp, 255);
    const signature = clean(headers?.signature, 2000);
    if (!id || !timestamp || !signature) {
      throw Object.assign(new Error("Required Resend webhook signature headers are missing."), { statusCode: 401 });
    }
    try {
      return this.getClient({ webhookOnly: true }).webhooks.verify({
        payload: String(rawBody || ""),
        headers: { id, timestamp, signature },
        webhookSecret: this.configuration.webhookSecret,
      });
    } catch {
      throw Object.assign(new Error("Invalid Resend webhook signature."), { statusCode: 401 });
    }
  }
}

export class AcquisitionEmailWorker {
  constructor({ acquisitionService, repository, adapter, env = process.env, logger = console } = {}) {
    this.acquisitionService = acquisitionService;
    this.repository = repository;
    this.adapter = adapter || new ResendEmailAdapter({ env });
    this.configuration = acquisitionEmailConfiguration(env);
    this.env = env;
    this.logger = logger;
    this.running = false;
    this.stopped = true;
    this.timer = null;
    this.lastHeartbeatAt = null;
    this.lastStartedAt = null;
    this.lastCompletedAt = null;
    this.lastSuccessAt = null;
    this.lastError = "";
    this.lastBatch = { claimed: 0, accepted: 0, retrying: 0, failed: 0 };
  }

  start() {
    if (!this.configuration.enabled || !this.stopped) return false;
    if (!this.configuration.configured) {
      this.logger.error?.(JSON.stringify({
        component: "acquisition_email_worker",
        operation: "startup",
        status: "misconfigured",
        error: this.configuration.configurationError,
      }));
      return false;
    }
    this.stopped = false;
    const schedule = (delay) => {
      if (this.stopped) return;
      this.timer = setTimeout(async () => {
        try {
          await this.tick();
        } catch (error) {
          this.logger.error?.(JSON.stringify({
            component: "acquisition_email_worker",
            operation: "tick",
            status: "error",
            error: safeErrorMessage(error),
          }));
        } finally {
          schedule(this.configuration.intervalMs);
        }
      }, delay);
      this.timer.unref?.();
    };
    schedule(0);
    return true;
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  async prepareAttempt(attempt, lockToken) {
    let payload = attempt.emailPayload;
    if (!payload) {
      payload = buildAcquisitionEmailPayload({
        contactValue: attempt.contactValue,
        message: attempt.message,
        subject: this.configuration.subjectTemplate || "A quick question",
        env: this.env,
      });
      if (!payload) {
        throw Object.assign(new Error("RESEND_FROM_EMAIL is required to prepare acquisition email delivery."), {
          code: "RESEND_FROM_EMAIL_MISSING",
          retryable: false,
        });
      }
      if (typeof this.repository?.freezeAcquisitionEmailPayload === "function") {
        const frozen = await this.repository.freezeAcquisitionEmailPayload(attempt.id, lockToken, payload);
        payload = frozen?.emailPayload || payload;
      }
    }
    if (this.repository?.isPrimaryAcquisitionEmail &&
        !await this.repository.isPrimaryAcquisitionEmail(attempt.prospectId,attempt.contactValue)) {
      throw Object.assign(new Error("The queued email no longer matches a contactable primary address. Review the lead before sending."), {
        code:"PRIMARY_EMAIL_CHANGED",retryable:false,
      });
    }
    return normalizePayload(payload, attempt.contactValue);
  }

  async processAttempt(attempt, lockToken) {
    let delivery;
    try {
      if (Number(attempt.attemptCount) > 1) {
        // Creation predates the first submission, so it safely bounds the age of the provider key.
        const createdAt = Date.parse(attempt.createdAt);
        const ageAtDeadline = Date.now() - createdAt + this.configuration.requestTimeoutMs;
        if (!Number.isFinite(ageAtDeadline) || ageAtDeadline >= RESEND_IDEMPOTENCY_WINDOW_MS) {
          throw Object.assign(new Error("Review the previous Resend submission before attempting delivery again."), {
            code: "RESEND_RECONCILIATION_REQUIRED",
            retryable: false,
          });
        }
      }
      const payload = await this.prepareAttempt(attempt, lockToken);
      delivery = await this.adapter.send(payload, { idempotencyKey: attempt.idempotencyKey });
    } catch (error) {
      const retryable = error?.retryable === true;
      const completion = await this.acquisitionService.completeOutreach(attempt.id, {
        lockToken,
        succeeded: false,
        retryable,
        nextAttemptAt: retryable ? retryAt(attempt, error) : null,
        error: safeErrorMessage(error),
        ...(error?.code === "RESEND_RECONCILIATION_REQUIRED" ? { providerStatus: "RECONCILIATION_REQUIRED" } : {}),
      });
      const retryScheduled = completion ? completion.status === "RETRY" : retryable;
      this.logger.error?.(JSON.stringify({
        component: "acquisition_email_worker",
        operation: "send",
        status: retryScheduled ? "retry_scheduled" : "failed",
        attemptId: attempt.id,
        acquisitionConfigurationId: attempt.acquisitionConfigurationId,
        errorCode: clean(error?.code, 64) || "RESEND_ERROR",
        error: safeErrorMessage(error),
      }));
      return retryScheduled ? "retrying" : "failed";
    }
    await this.acquisitionService.completeOutreach(attempt.id, {
      lockToken,
      succeeded: true,
      externalMessageId: delivery.id,
      providerStatus: "ACCEPTED",
    });
    this.lastSuccessAt = new Date().toISOString();
    return "accepted";
  }

  async tick() {
    this.lastHeartbeatAt = new Date().toISOString();
    if (!this.configuration.enabled) return { skipped: "disabled", ...this.lastBatch };
    if (!this.configuration.configured) {
      this.lastError = this.configuration.configurationError;
      throw Object.assign(new Error(this.lastError), { code: "RESEND_CONFIGURATION_INCOMPLETE" });
    }
    if (this.running) return { skipped: "already_running", ...this.lastBatch };
    this.running = true;
    this.lastStartedAt = new Date().toISOString();
    const batch = { claimed: 0, accepted: 0, retrying: 0, failed: 0 };
    try {
      const claim = await this.acquisitionService.claimOutreach({
        limit: this.configuration.batchSize,
        channel: "EMAIL",
      });
      const attempts = Array.isArray(claim.attempts) ? claim.attempts : [];
      batch.claimed = attempts.length;
      for (const attempt of attempts) {
        const outcome = await this.processAttempt(attempt, claim.lockToken);
        batch[outcome] += 1;
      }
      this.lastBatch = batch;
      this.lastError = "";
      return batch;
    } catch (error) {
      this.lastError = safeErrorMessage(error);
      throw error;
    } finally {
      this.running = false;
      this.lastCompletedAt = new Date().toISOString();
    }
  }

  async handleWebhook(rawBody, headers, onMarketingEvent) {
    const event = this.adapter.verifyWebhook(rawBody, headers);
    const eventType = clean(event?.type, 64).toLowerCase();
    if(eventType==="email.received"&&onMarketingEvent)return onMarketingEvent(event);
    if (!RESEND_EMAIL_EVENTS.has(eventType)) return { ignored: true, eventType };
    const tags = event?.data?.tags && typeof event.data.tags === "object" ? event.data.tags : {};
    if (["email_marketing", "email_test"].includes(tags[ACQUISITION_TAG_NAME]) && onMarketingEvent) return onMarketingEvent(event);
    if (clean(tags[ACQUISITION_TAG_NAME], 256) !== ACQUISITION_TAG_VALUE) {
      return { ignored: true, eventType, reason: "foreign_application" };
    }
    const externalMessageId = clean(event?.data?.email_id, 255);
    if (!externalMessageId) {
      throw Object.assign(new Error("Resend webhook did not include an email ID."), { statusCode: 400 });
    }
    if (typeof this.repository?.applyAcquisitionEmailEvent !== "function") {
      throw Object.assign(new Error("Acquisition email event storage is unavailable."), { statusCode: 503 });
    }
    const result = await this.repository.applyAcquisitionEmailEvent({
      webhookEventId: clean(headers?.id, 255),
      externalMessageId,
      eventType,
      eventAt: eventTime(event),
      failureReason: RESEND_FAILURE_EVENTS.has(eventType) ? eventFailureReason(event) : "",
      payload: event,
    });
    if (result?.matched === false) {
      throw Object.assign(new Error("The Resend email has not been linked to its acquisition attempt yet."), {
        statusCode: 503,
        code: "RESEND_ATTEMPT_NOT_LINKED",
      });
    }
    if(onMarketingEvent)await onMarketingEvent(event,true);
    return { ignored: false, eventType, duplicate: Boolean(result?.duplicate), attemptId: result?.attemptId || null };
  }

  async health() {
    const queue = typeof this.repository?.getAcquisitionEmailQueueHealth === "function"
      ? await this.repository.getAcquisitionEmailQueueHealth()
      : { queued: 0, due: 0, processing: 0, failedLast24Hours: 0, oldestPendingAt: null, lastAcceptedAt: null, lastDeliveredAt: null };
    const status = !this.configuration.enabled ? "DISABLED"
      : !this.configuration.configured ? "MISCONFIGURED"
        : this.running ? "RUNNING"
          : this.lastError ? "DEGRADED" : "READY";
    return {
      status,
      enabled: this.configuration.enabled,
      configured: this.configuration.configured,
      sendConfigured: this.configuration.sendConfigured,
      webhookConfigured: this.configuration.webhookConfigured,
      running: this.running,
      intervalMs: this.configuration.intervalMs,
      batchSize: this.configuration.batchSize,
      lastHeartbeatAt: this.lastHeartbeatAt,
      lastStartedAt: this.lastStartedAt,
      lastCompletedAt: this.lastCompletedAt,
      lastSuccessAt: this.lastSuccessAt,
      lastError: this.lastError || (this.configuration.enabled ? this.configuration.configurationError : "") || null,
      lastBatch: { ...this.lastBatch },
      queue,
    };
  }
}
