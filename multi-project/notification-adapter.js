"use strict";

const crypto = require("crypto");
const {AtomicJsonStore} = require("./atomic-json-store");
const {invariant} = require("./errors");

const BODY = {"waiting-user": "Требуется действие", error: "Произошла ошибка", "ready-unread": "Результат готов"};

class NotificationAdapter {
  constructor({filePath, Notification, appName = "Visual Structure Canvas", clock = Date.now, maxAgeMs = 30 * 86400000, maxEntries = 10000, validateActivation = async () => true, onNavigate = async () => {}} = {}) {
    this.store = new AtomicJsonStore({filePath}); this.Notification = Notification; this.appName = appName; this.clock = clock;
    this.maxAgeMs = maxAgeMs; this.maxEntries = maxEntries; this.validateActivation = validateActivation; this.onNavigate = onNavigate;
    this.state = {schemaVersion: 1, records: []}; this.serial = Promise.resolve();
  }

  async initialize() { const raw = await this.store.read(this.state); if (raw?.schemaVersion === 1 && Array.isArray(raw.records)) this.state = raw; await this.#compact(); return this.snapshot(); }

  async notify(record) {
    return this.#serialize(async () => {
      invariant(BODY[record?.status], "INVALID_NOTIFICATION", "Only waiting-user, error and ready-unread create notifications.");
      const duplicate = this.state.records.find(item => item.eventId === String(record.eventId));
      if (duplicate) return {...duplicate, duplicate: true};
      const item = {
        notificationId: crypto.randomBytes(16).toString("hex"), eventId: String(record.eventId), projectId: String(record.projectId),
        ownerType: String(record.ownerType), ownerId: String(record.ownerId), status: record.status,
        accountGeneration: Number(record.accountGeneration) || 0,
        target: {...record.target}, createdAt: this.clock(), expiresAt: this.clock() + this.maxAgeMs,
        delivery: "requested"
      };
      this.state.records.push(item);
      await this.#compact();
      if (!this.Notification?.isSupported?.()) item.delivery = "unsupported";
      else {
        try {
          const notification = new this.Notification({title: this.appName, body: BODY[item.status], silent: false});
          notification.once?.("show", () => this.#delivery(item.notificationId, "delivered"));
          notification.once?.("failed", () => this.#delivery(item.notificationId, "failed"));
          notification.once?.("click", () => this.activate(item.notificationId));
          notification.once?.("close", () => this.#delivery(item.notificationId, "closed"));
          notification.show();
        } catch (_) { item.delivery = "failed"; }
      }
      await this.store.write(this.state);
      return {...item};
    });
  }

  async activate(notificationId) {
    return this.#serialize(async () => {
      await this.#compact();
      const record = this.state.records.find(item => item.notificationId === String(notificationId));
      if (!record) return {activated: false, reason: "stale/not-found"};
      const valid = await this.validateActivation({...record});
      if (!valid) return {activated: false, reason: "stale/not-found"};
      await this.onNavigate({...record.target, projectId: record.projectId, ownerType: record.ownerType, ownerId: record.ownerId});
      record.activatedAt = this.clock();
      await this.store.write(this.state);
      return {activated: true, target: {...record.target}};
    });
  }

  async #delivery(notificationId, delivery) { return this.#serialize(async () => { const item = this.state.records.find(record => record.notificationId === notificationId); if (item) { item.delivery = delivery; await this.store.write(this.state); } }); }
  async #compact() { const threshold = this.clock() - this.maxAgeMs; this.state.records = this.state.records.filter(item => item.createdAt >= threshold).slice(-this.maxEntries); await this.store.write(this.state); }
  snapshot() { return JSON.parse(JSON.stringify(this.state)); }
  #serialize(operation) { const result = this.serial.catch(() => {}).then(operation); this.serial = result; return result; }
}

module.exports = {NotificationAdapter, BODY};
