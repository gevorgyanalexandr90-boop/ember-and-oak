/* =========================================================
   Storage. Two interchangeable backends with the same API:

     await store.read()        → a copy of all data
     await store.update(fn)    → fn(data) changes it; saved atomically

   1. FILE  (default, for running on your own computer)
      Everything lives in data/db.json. Writes go to a temp file
      and are renamed over the real one, so a crash never corrupts it.

   2. REDIS (used automatically on Vercel)
      Vercel's disk is wiped on every deploy, so there the data is
      kept in an Upstash Redis database. Add one in Vercel →
      Storage → Upstash (Redis); it sets KV_REST_API_URL and
      KV_REST_API_TOKEN for you. No npm packages needed: it talks
      to Upstash's REST API with fetch().
   ========================================================= */

const fs = require("fs");
const path = require("path");
const seed = require("./seed");

const withDefaults = (data) => {
  data.settings = { ...seed().settings, ...data.settings }; // settings added in newer versions
  return data;
};

/* ---------------------------------------------------------
   FILE STORE
   --------------------------------------------------------- */
class FileStore {
  constructor(dir) {
    this.kind = "file";
    this.file = path.join(dir, "db.json");
    this.queue = Promise.resolve();
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(this.file)) {
      this.data = withDefaults(JSON.parse(fs.readFileSync(this.file, "utf8")));
    } else {
      this.data = seed();
      const tmp = this.file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    }
  }

  async read() {
    return structuredClone(this.data);
  }

  // Writes are queued, so two requests never overwrite each other.
  // If fn throws, nothing is saved.
  update(fn) {
    const run = async () => {
      const draft = structuredClone(this.data);
      const result = fn(draft);
      const tmp = this.file + ".tmp";
      await fs.promises.writeFile(tmp, JSON.stringify(draft, null, 2));
      await fs.promises.rename(tmp, this.file);
      this.data = draft;
      return result;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
}

/* ---------------------------------------------------------
   REDIS STORE (Upstash REST)
   The whole database is one JSON value. Updates take a short
   lock, so two bookings arriving together can't overwrite each
   other or take the same last seats.
   --------------------------------------------------------- */
class RedisStore {
  constructor(url, token, prefix = "ember-oak") {
    this.kind = "redis";
    this.url = url.replace(/\/$/, "");
    this.token = token;
    this.key = `${prefix}:db`;
    this.lockKey = `${prefix}:lock`;
  }

  async cmd(...args) {
    const res = await fetch(this.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.error) throw new Error(`Redis ${args[0]} failed: ${body.error || res.status}`);
    return body.result;
  }

  async read() {
    const raw = await this.cmd("GET", this.key);
    if (raw) return withDefaults(JSON.parse(raw));
    const fresh = seed(); // first run: save the starting menu and settings
    await this.cmd("SET", this.key, JSON.stringify(fresh), "NX");
    return withDefaults(JSON.parse(await this.cmd("GET", this.key)));
  }

  async update(fn) {
    const token = Math.random().toString(36).slice(2);
    const deadline = Date.now() + 8000;
    while (!(await this.cmd("SET", this.lockKey, token, "NX", "PX", "10000"))) {
      if (Date.now() > deadline) throw new Error("The database is busy — please try again.");
      await new Promise((r) => setTimeout(r, 60 + Math.random() * 90));
    }
    try {
      const draft = await this.read();
      const result = fn(draft);
      await this.cmd("SET", this.key, JSON.stringify(draft));
      return result;
    } finally {
      // Release only our own lock
      const holder = await this.cmd("GET", this.lockKey).catch(() => null);
      if (holder === token) await this.cmd("DEL", this.lockKey).catch(() => {});
    }
  }
}

function createStore(dataDir) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) return new RedisStore(url, token);
  if (process.env.VERCEL) {
    throw new Error(
      "No database connected. In Vercel open this project → Storage → add Upstash (Redis), connect it, then redeploy."
    );
  }
  return new FileStore(dataDir);
}

module.exports = { createStore, FileStore, RedisStore };
