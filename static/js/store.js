// Offline-first store: IndexedDB cache + outbox, synced to /api with last-write-wins.

import { eventKey, overlay } from "./scripture.js";

const DB_NAME = "lifeos";
const KV = "kv";

function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(KV);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function kvGet(key) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const r = db.transaction(KV).objectStore(KV).get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function kvSet(key, val) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(KV, "readwrite");
    tx.objectStore(KV).put(val, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

const k = (habitId, day) => `${habitId}|${day}`;

export class Store extends EventTarget {
  constructor() {
    super();
    this.habits = [];
    this.plan = null;
    this.entries = new Map(); // "habit|day" -> {habit_id, day, state, value, updated_at}
    this.outbox = [];
    this.workouts = new Map(); // id -> session doc
    this.woutbox = [];
    this.soutbox = [];
    this.scripture = [];
    this.manual = [];
    this.books = null;
    this.status = "idle"; // idle | syncing | offline | auth | error
    this._flushing = null;
  }

  async load() {
    const cached = await kvGet("state").catch(() => null);
    this.outbox = (await kvGet("outbox").catch(() => null)) || [];
    this.woutbox = (await kvGet("woutbox").catch(() => null)) || [];
    this.soutbox = await kvGet("soutbox") || [];
    if (cached) this._ingest(cached);
    this._emit();
    await this.sync();
  }

  // Map of day -> entry for one habit (what score.js wants).
  byHabit(habitId) {
    const m = new Map();
    for (const e of this.entries.values()) if (e.habit_id === habitId) m.set(e.day, e);
    return m;
  }
  get(habitId, day) {
    return this.entries.get(k(habitId, day));
  }

  async set(habitId, day, state, value = null) {
    const op = { habit_id: habitId, day, state, value, updated_at: Date.now() };
    this.entries.set(k(habitId, day), op);
    if (habitId.startsWith("bible-")) this.manual.push(op);
    this.outbox = this.outbox.filter((o) => !(o.habit_id === habitId && o.day === day));
    this.outbox.push(op);
    this._emit();
    await Promise.all([kvSet("outbox", this.outbox), this._persist()]);
    this.sync();
  }

  workoutList() {
    return [...this.workouts.values()].filter((w) => !w.deleted);
  }

  // Save a whole session (offline-first). Rapid set taps are coalesced into one sync.
  async saveWorkout(doc) {
    const copy = JSON.parse(JSON.stringify({ ...doc, updated_at: Math.max(Date.now(), (doc.updated_at || 0) + 1) }));
    this.workouts.set(copy.id, copy);
    this.woutbox = this.woutbox.filter((w) => w.id !== copy.id);
    this.woutbox.push(copy);
    this.dispatchEvent(new Event("workouts"));
    await Promise.all([kvSet("woutbox", this.woutbox), this._persist()]);
    clearTimeout(this._wTimer);
    this._wTimer = setTimeout(() => this.sync(), 800);
    return copy;
  }

  async saveReading(event) {
    this.soutbox = this.soutbox.filter(e => eventKey(e) !== eventKey(event));
    this.soutbox.push(event);
    this._readings(this.scripture);
    this._emit();
    await Promise.all([kvSet("soutbox", this.soutbox), this._persist()]);
    this.sync();
  }

  _readings(events) {
    const map = new Map(events.map(e => [eventKey(e), e]));
    for (const e of this.soutbox) {
      const key = eventKey(e);
      if (!map.has(key) || map.get(key).updated_at <= e.updated_at) map.set(key, e);
    }
    this.scripture = [...map.values()];
    overlay(this.entries, this.manual, this.scripture);
  }

  async sync() {
    if (this._flushing) return this._flushing;
    this._flushing = this._doSync().finally(() => (this._flushing = null));
    return this._flushing;
  }

  async _doSync() {
    this._setStatus("syncing");
    const sending = this.outbox.slice();
    const readings = this.soutbox.slice();
    const wsending = this.woutbox.slice();
    try {
      const res = await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ops: sending, workouts: wsending, scripture: readings.length ? readings : undefined }),
        redirect: "manual",
        credentials: "same-origin",
      });
      // Authentik forward-auth answers an expired session with a redirect.
      if (res.type === "opaqueredirect" || res.status === 401 || res.status === 403) return this._setStatus("auth");
      if (!res.ok) throw new Error(`sync ${res.status}`);
      const data = await res.json();
      if (readings.length && !Array.isArray(data.scripture)) throw new Error("Old server");
      this.soutbox = this.soutbox.filter(e => !readings.includes(e));
      const sent = new Set(sending.map((o) => `${o.habit_id}|${o.day}|${o.updated_at}`));
      this.outbox = this.outbox.filter((o) => !sent.has(`${o.habit_id}|${o.day}|${o.updated_at}`));
      const wsent = new Set(wsending.map((w) => `${w.id}|${w.updated_at}`));
      this.woutbox = this.woutbox.filter((w) => !wsent.has(`${w.id}|${w.updated_at}`));
      this._ingest(data);
      await Promise.all([kvSet("outbox", this.outbox), kvSet("woutbox", this.woutbox),
        kvSet("soutbox", this.soutbox), this._persist()]);
      const pending = this.outbox.length + this.woutbox.length + this.soutbox.length;
      this._setStatus(pending ? "idle" : "synced");
      this._emit();
      if (pending) setTimeout(() => this.sync(), 0);
    } catch (err) {
      this._setStatus(navigator.onLine ? "error" : "offline");
    }
  }

  _ingest(data) {
    // Habit fields are interpolated into templates: pin id/color to safe shapes here,
    // free text (name, description, labels) is escaped at render time.
    if (data.habits) {
      this.habits = data.habits.filter((h) => /^[a-z0-9-]{1,64}$/.test(h.id)).map((h) => ({
        ...h, color: /^#[0-9a-fA-F]{6}$/.test(h.color) ? h.color : "#8a90a2",
      }));
    }
    if (data.plan && Array.isArray(data.plan.weeks)) this.plan = data.plan;
    const next = new Map();
    for (const e of data.entries || []) next.set(k(e.habit_id, e.day), e);
    for (const o of this.outbox) {
      const cur = next.get(k(o.habit_id, o.day));
      if (!cur || o.updated_at >= cur.updated_at) next.set(k(o.habit_id, o.day), o);
    }
    this.entries = next;
    if (Array.isArray(data.scripture)) {
      this.books = data.books_nt;
      this.manual = [...data.manual_bible, ...this.outbox.filter(e => e.habit_id.startsWith("bible-"))];
      this._readings(data.scripture);
    }
    if (Array.isArray(data.workouts)) {
      const wnext = new Map();
      for (const w of data.workouts) wnext.set(w.id, w);
      for (const w of this.woutbox) {
        const cur = wnext.get(w.id);
        if (!cur || w.updated_at >= cur.updated_at) wnext.set(w.id, w);
      }
      this.workouts = wnext;
    }
  }

  _persist() {
    return kvSet("state", { habits: this.habits, plan: this.plan, entries: [...this.entries.values()],
      scripture:this.scripture, books_nt:this.books, manual_bible:this.manual,
      workouts: [...this.workouts.values()] });
  }
  _setStatus(s) {
    this.status = s;
    this.dispatchEvent(new Event("status"));
  }
  _emit() {
    this.dispatchEvent(new Event("change"));
  }
}
