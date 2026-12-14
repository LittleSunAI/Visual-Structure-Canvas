"use strict";

const {invariant} = require("./errors");

const PRECEDENCE = ["waiting-user", "error", "unconfirmed", "ready-unread", "pausing", "running", "queued-resource", "queued-capacity", "paused", "stopped", "completed", "idle"];

const RULES = Object.freeze({
  "ordinary-chat": [
    [/approval|waiting.user/i, "waiting-user"], [/thread.fifo|queued.resource/i, "queued-resource"],
    [/queued|capacity/i, "queued-capacity"], [/active|running|stream/i, "running"], [/pausing/i, "pausing"],
    [/paused|interrupt.confirmed/i, "paused"], [/ready.unread/i, "ready-unread"], [/completed|success/i, "completed"],
    [/failed|error/i, "error"], [/stopped/i, "stopped"], [/not.confirmed|indeterminate|recovery/i, "unconfirmed"], [/idle/i, "idle"]
  ],
  "smart-memory": [
    [/waiting.overlap/i, "queued-resource"], [/waiting.capacity/i, "queued-capacity"], [/human|attention|waiting.user/i, "waiting-user"],
    [/pausing/i, "pausing"], [/paused/i, "paused"], [/completed.unread/i, "ready-unread"], [/completed/i, "completed"],
    [/failed|error/i, "error"], [/recovery|unknown/i, "unconfirmed"], [/running|active|preparing|implementing|checking/i, "running"], [/idle/i, "idle"]
  ],
  "project-workflow": [
    [/waiting.*capacity/i, "queued-capacity"], [/waiting.*baseline|waiting.*resource/i, "queued-resource"], [/waiting.*user/i, "waiting-user"],
    [/pausing/i, "pausing"], [/paused/i, "paused"], [/stopped/i, "stopped"], [/completed.unread/i, "ready-unread"], [/completed/i, "completed"],
    [/failed|error/i, "error"], [/incident|recovery|unknown/i, "unconfirmed"], [/running|active/i, "running"], [/idle/i, "idle"]
  ],
  "idea-architect": [
    [/waiting.user|attention/i, "waiting-user"], [/pausing/i, "pausing"], [/paused/i, "paused"], [/committed.unread/i, "ready-unread"],
    [/committed|completed/i, "completed"], [/failed|error/i, "error"], [/ambiguous|recovery|unknown/i, "unconfirmed"],
    [/preparing|running|committing/i, "running"], [/idle/i, "idle"]
  ],
  "project-check": [
    [/waiting.permission|waiting.attention|waiting.user/i, "waiting-user"], [/pausing/i, "pausing"], [/paused/i, "paused"],
    [/stopped/i, "stopped"], [/complete.unread/i, "ready-unread"], [/complete/i, "completed"], [/failed|error/i, "error"],
    [/recovery|unknown/i, "unconfirmed"], [/\.(?:attention|deep-fix-analysis|reviewing-check-brief|reviewing-scope|reviewing-plan|reviewing-audit|reviewing-findings|reviewing-fix-plan)\./i,"waiting-user"],
    [/(?:^|\.)(?:preparing-check|mapping-scope|analyzing-parts|preparing-plan|auditing|grouping-fixes|preparing-fix-specifications|preparing-campaign|fixing|integration-verify|reauditing)(?=\.)/i,"running"],
    [/active|running|pending.run/i, "running"], [/(?:^|\.)draft(?=\.)|idle/i, "idle"]
  ],
  "experimental-testing": [
    [/^(RESULTS_READY|NEEDS_ATTENTION)(?=\.|$)/i, "waiting-user"], [/^DISCUSSION(?=\.|$)/i, "idle"],
    [/waiting.permission|waiting.attention|waiting.user|reviewing/i, "waiting-user"], [/queued.resource/i, "queued-resource"], [/queued.capacity/i, "queued-capacity"],
    [/pausing/i, "pausing"], [/paused/i, "paused"], [/stopped|cancelled/i, "stopped"], [/completed.unread/i, "ready-unread"],
    [/completed|passed|success/i, "completed"], [/failed|error/i, "error"], [/recovery|unknown|unconfirmed/i, "unconfirmed"], [/active|running|analyzing|executing|verifying/i, "running"], [/idle/i, "idle"]
  ],
  "project-cleanup": [
    [/waiting.user|reviewing/i, "waiting-user"], [/queued.resource/i, "queued-resource"], [/queued.capacity/i, "queued-capacity"],
    [/pause.requested|pausing/i, "pausing"], [/paused/i, "paused"], [/stopping/i, "pausing"], [/stopped/i, "stopped"],
    [/completed.unread/i, "ready-unread"], [/completed/i, "completed"], [/failed|error/i, "error"], [/recovery|unknown|unconfirmed/i, "unconfirmed"],
    [/analyzing|planning|preparing|executing|verifying|applying|running/i, "running"], [/idle/i, "idle"]
  ],
  "project-logging": [
    [/waiting.user|reviewing/i, "waiting-user"], [/queued.resource/i, "queued-resource"], [/queued.capacity/i, "queued-capacity"],
    [/pause.requested|pausing/i, "pausing"], [/paused/i, "paused"], [/stopping/i, "pausing"], [/stopped/i, "stopped"],
    [/completed.unread/i, "ready-unread"], [/completed|installed/i, "completed"], [/failed|error/i, "error"], [/recovery|unknown|unconfirmed|unverified/i, "unconfirmed"],
    [/analyzing|planned|applying|verifying|running/i, "running"], [/idle/i, "idle"]
  ],
  "project-autotests": [
    [/waiting.user|selection.pending|reviewing/i, "waiting-user"], [/queued.resource/i, "queued-resource"], [/queued.capacity/i, "queued-capacity"],
    [/pausing/i, "pausing"], [/paused/i, "paused"], [/cancelled|canceled|stopped/i, "stopped"], [/completed.unread/i, "ready-unread"],
    [/completed|passed|success/i, "completed"], [/failed|error/i, "error"], [/recovery|unknown|unconfirmed/i, "unconfirmed"], [/running|executing|verifying|preparing/i, "running"], [/idle/i, "idle"]
  ],
  auxiliary: [
    [/waiting.user/i, "waiting-user"], [/queued.resource/i, "queued-resource"], [/queued.capacity/i, "queued-capacity"],
    [/pausing/i, "pausing"], [/paused/i, "paused"], [/interrupted|stopped/i, "stopped"], [/completed.unread/i, "ready-unread"],
    [/completed/i, "completed"], [/failed|error/i, "error"], [/unknown|unconfirmed|recovery/i, "unconfirmed"], [/running/i, "running"], [/idle/i, "idle"]
  ]
});

function canonicalStatus(ownerType, record = {}) {
  const rawStatus = String(record.rawStatus ?? record.status ?? "");
  const rawPhase = String(record.rawPhase ?? record.phase ?? "");
  const reasonCode = String(record.reasonCode ?? record.waitReason ?? "");
  if (record.lifecycleRequestPending) return projection("pausing", ownerType, rawStatus, rawPhase, reasonCode, record);
  const searchable = `${rawStatus}.${rawPhase}.${reasonCode}`;
  const rules = RULES[ownerType];
  if (!rules) return projection("unconfirmed", ownerType, rawStatus, rawPhase, reasonCode || "UNKNOWN_OWNER_TYPE", record);
  const match = rules.find(([pattern]) => pattern.test(searchable));
  return projection(match?.[1] || "unconfirmed", ownerType, rawStatus, rawPhase, reasonCode || (match ? "" : "UNKNOWN_RAW_STATUS"), record);
}

function projection(status, ownerType, rawStatus, rawPhase, reasonCode, record) {
  return {
    status, ownerType, ownerId: String(record.ownerId || ""), projectId: String(record.projectId || ""),
    rawStatus, rawPhase, reasonCode, sourceRevision: record.sourceRevision ?? record.revision ?? null,
    allowedActions: Array.isArray(record.allowedActions) ? [...record.allowedActions] : []
  };
}

function aggregate(records) {
  const breakdown = records.map(record => record.status && PRECEDENCE.includes(record.status) ? {...record} : canonicalStatus(record.ownerType, record));
  const counts = Object.fromEntries(PRECEDENCE.map(status => [status, 0]));
  for (const record of breakdown) counts[record.status] = (counts[record.status] || 0) + 1;
  const status = PRECEDENCE.find(candidate => counts[candidate] > 0) || "idle";
  return {status, counts, breakdown};
}

module.exports = {PRECEDENCE, RULES, canonicalStatus, aggregate};
