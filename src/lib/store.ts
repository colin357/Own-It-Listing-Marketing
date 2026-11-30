import "server-only";
import { promises as fs } from "node:fs";
import path from "node:path";
import { Redis } from "@upstash/redis";
import type { Listing, LoanOfficer } from "./types";
import type { Detection, SourceListing } from "./detect/types";

/**
 * Persistence layer.
 *
 * - Production (Vercel): Upstash Redis, added from the Vercel Marketplace.
 *   The integration injects KV_REST_API_URL / KV_REST_API_TOKEN (or the
 *   UPSTASH_REDIS_REST_* equivalents) automatically.
 * - Local dev / demo: JSON files under ./data. Read-only once deployed.
 */

interface Collection<T extends { slug: string; createdAt: string }> {
  get(slug: string): Promise<T | null>;
  list(): Promise<T[]>;
  save(item: T): Promise<void>;
  remove(slug: string): Promise<void>;
}

const redisUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const redisToken = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const redis = redisUrl && redisToken ? new Redis({ url: redisUrl, token: redisToken }) : null;

export const storageMode = redis ? "redis" : "files";

/** Keys per MGET when listing a collection (~a few KB each, so well under Upstash's 10 MB request cap). */
const LIST_CHUNK = 200;

function redisCollection<T extends { slug: string; createdAt: string }>(prefix: string): Collection<T> {
  const r = redis!;
  const key = (slug: string) => `${prefix}:${slug}`;
  const index = `${prefix}:index`;
  return {
    async get(slug) {
      return (await r.get<T>(key(slug))) ?? null;
    },
    async list() {
      const slugs = await r.zrange<string[]>(index, 0, -1, { rev: true });
      if (!slugs.length) return [];
      // Upstash caps one request at 10 MB, and a single MGET of every
      // detection passed that on Nov 12, 2026 (admin pages 500'd). Read in
      // chunks, one after another: the client auto-pipelines concurrent
      // commands into one request, so running chunks in parallel would
      // put them back into a single oversized call.
      const items: (T | null)[] = [];
      for (let i = 0; i < slugs.length; i += LIST_CHUNK) {
        items.push(...(await r.mget<(T | null)[]>(...slugs.slice(i, i + LIST_CHUNK).map(key))));
      }
      return items.filter((x): x is T => !!x);
    },
    async save(item) {
      await r
        .multi()
        .set(key(item.slug), item)
        .zadd(index, { score: Date.parse(item.createdAt) || Date.now(), member: item.slug })
        .exec();
    },
    async remove(slug) {
      await r.multi().del(key(slug)).zrem(index, slug).exec();
    },
  };
}

function fileCollection<T extends { slug: string; createdAt: string }>(dir: string): Collection<T> {
  const root = path.join(process.cwd(), "data", dir);
  const file = (slug: string) => path.join(root, `${slug.replace(/[^a-z0-9-]/g, "")}.json`);
  const assertWritable = () => {
    if (process.env.VERCEL)
      throw new Error(
        "No database configured. Add Upstash Redis to this project from the Vercel Marketplace (Storage tab), then redeploy.",
      );
  };
  return {
    async get(slug) {
      try {
        return JSON.parse(await fs.readFile(file(slug), "utf8")) as T;
      } catch {
        return null;
      }
    },
    async list() {
      let names: string[] = [];
      try {
        names = (await fs.readdir(root)).filter((n) => n.endsWith(".json"));
      } catch {
        return [];
      }
      const items = await Promise.all(
        names.map(async (n) => JSON.parse(await fs.readFile(path.join(root, n), "utf8")) as T),
      );
      return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async save(item) {
      assertWritable();
      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(file(item.slug), JSON.stringify(item, null, 2) + "\n");
    },
    async remove(slug) {
      assertWritable();
      await fs.rm(file(slug), { force: true });
    },
  };
}

export const listings: Collection<Listing> = redis
  ? redisCollection<Listing>("listing")
  : fileCollection<Listing>("listings");

export const loanOfficers: Collection<LoanOfficer> = redis
  ? redisCollection<LoanOfficer>("lo")
  : fileCollection<LoanOfficer>("loan-officers");

export const detections: Collection<Detection> = redis
  ? redisCollection<Detection>("detection")
  : fileCollection<Detection>("detections");

/**
 * Single JSON documents (the agent roster, metros, last detection run).
 * Stored as one Redis key each, or data/<name>.json locally.
 */
export const documents = {
  async get<T>(name: string): Promise<T | null> {
    if (redis) return (await redis.get<T>(`doc:${name}`)) ?? null;
    try {
      return JSON.parse(await fs.readFile(path.join(process.cwd(), "data", `${name}.json`), "utf8")) as T;
    } catch {
      return null;
    }
  },
  async set<T>(name: string, value: T): Promise<void> {
    if (redis) {
      await redis.set(`doc:${name}`, value);
      return;
    }
    if (process.env.VERCEL)
      throw new Error("No database configured. Add Upstash Redis to this project, then redeploy.");
    await fs.mkdir(path.join(process.cwd(), "data"), { recursive: true });
    await fs.writeFile(path.join(process.cwd(), "data", `${name}.json`), JSON.stringify(value, null, 2) + "\n");
  },
};

/** Returns `base`, or `base-2`, `base-3`… if taken by a different record. */
export async function uniqueSlug<T extends { slug: string; createdAt: string }>(
  collection: Collection<T>,
  base: string,
): Promise<string> {
  let slug = base;
  for (let i = 2; await collection.get(slug); i++) slug = `${base}-${i}`;
  return slug;
}

/**
 * Every listing a detection run sees, keyed by MLS number, so a loan officer
 * can build a kit from an MLS # without another feed request. Entries expire
 * after MLS_INDEX_DAYS. Locally it's one JSON file.
 */
const MLS_INDEX_DAYS = 60;
const MLS_INDEX_FILE = path.join(process.cwd(), "data", "mls-index.json");

async function readMlsFile(): Promise<Record<string, SourceListing>> {
  try {
    return JSON.parse(await fs.readFile(MLS_INDEX_FILE, "utf8"));
  } catch {
    return {};
  }
}

/*
 * In Redis the index is a set of hashes, one per (month, shard), so a run
 * writes each hash with one HSET of many fields. Upstash bills (and caps the
 * free plan at 500k a month) per command, and a pipeline still counts every
 * command in it: the old one-SET-per-listing index cost ~40k commands per
 * run and used up the whole month's allowance by Nov 19, 2026.
 *
 * A hash lives MLS_INDEX_DAYS after its last write, and lookups check this
 * month and last month, so a listing stays findable for 30 to 60 days.
 */
const MLS_SHARDS = 64;
/** Fields per HSET, ~3 KB each, well under Upstash's 10 MB request cap. */
const MLS_HSET_CHUNK = 500;
/** Extra keys (MLS # without its board prefix) point at the main key instead of repeating the listing. */
const MLS_ALIAS = "=";

function mlsShard(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h % MLS_SHARDS;
}
const mlsMonth = (d: Date) => d.toISOString().slice(0, 7);
const mlsHash = (month: string, key: string) => `mlsidx:${month}:${mlsShard(key)}`;

async function mlsLookup(r: Redis, key: string): Promise<SourceListing | string | null> {
  const now = new Date();
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
  for (const month of [mlsMonth(now), mlsMonth(lastMonth)]) {
    const hit = await r.hget<SourceListing | string>(mlsHash(month, key), key);
    if (hit) return hit;
  }
  // Entries from before the hash index (one key each) until they expire, by mid-January 2027.
  return (await r.get<SourceListing>(`mls:${key}`)) ?? null;
}

export const mlsIndex = {
  async get(key: string): Promise<SourceListing | null> {
    if (redis) {
      const hit = await mlsLookup(redis, key);
      if (typeof hit !== "string") return hit;
      if (!hit.startsWith(MLS_ALIAS)) return null;
      const main = await mlsLookup(redis, hit.slice(MLS_ALIAS.length));
      return typeof main === "string" ? null : main;
    }
    return (await readMlsFile())[key] ?? null;
  },
  async putMany(entries: [key: string, listing: SourceListing][]): Promise<void> {
    if (!entries.length) return;
    if (redis) {
      const month = mlsMonth(new Date());
      const byHash = new Map<string, Record<string, SourceListing | string>>();
      const mainKey = new Map<SourceListing, string>();
      for (const [key, l] of entries) {
        const first = mainKey.get(l);
        if (first === undefined) mainKey.set(l, key);
        const hash = mlsHash(month, key);
        const fields = byHash.get(hash) ?? {};
        fields[key] = first === undefined || first === key ? l : `${MLS_ALIAS}${first}`;
        byHash.set(hash, fields);
      }
      // One after another: concurrent commands get auto-pipelined into one
      // request, which could pass the 10 MB cap (see list() above).
      for (const [hash, fields] of byHash) {
        const keys = Object.keys(fields);
        for (let i = 0; i < keys.length; i += MLS_HSET_CHUNK) {
          await redis.hset(hash, Object.fromEntries(keys.slice(i, i + MLS_HSET_CHUNK).map((k) => [k, fields[k]])));
        }
        await redis.expire(hash, MLS_INDEX_DAYS * 86_400);
      }
      return;
    }
    if (process.env.VERCEL) return;
    const all = await readMlsFile();
    for (const [key, l] of entries) all[key] = l;
    await fs.mkdir(path.dirname(MLS_INDEX_FILE), { recursive: true });
    await fs.writeFile(MLS_INDEX_FILE, JSON.stringify(all));
  },
};

/** Adds one to today's (UTC) counter for `name` and returns the new count. */
const todayKey = (name: string) => `count:${name}:${new Date().toISOString().slice(0, 10)}`;

/** Gives back one use counted by countToday (e.g. a lookup RentCast rejected). */
export async function uncountToday(name: string): Promise<void> {
  if (redis) await redis.decr(todayKey(name));
}

export async function countToday(name: string): Promise<number> {
  const key = todayKey(name);
  if (redis) {
    const n = await redis.incr(key);
    if (n === 1) await redis.expire(key, 2 * 86_400);
    return n;
  }
  return 1;
}

/**
 * Detections waiting for listing photos, scored by when to try next (ms).
 * Locally it's one JSON document.
 */
const PHOTO_QUEUE = "photo-queue";

async function readQueueDoc(): Promise<Record<string, number>> {
  return (await documents.get<Record<string, number>>(PHOTO_QUEUE)) ?? {};
}

export const photoQueue = {
  /** Queue slugs to try at `dueAt`. Slugs already queued keep their time unless `replace`. */
  async add(slugs: string[], dueAt: number, replace = false): Promise<void> {
    if (!slugs.length) return;
    if (redis) {
      const members = slugs.map((member) => ({ score: dueAt, member }));
      const [first, ...rest] = members;
      if (replace) await redis.zadd(PHOTO_QUEUE, first, ...rest);
      else await redis.zadd(PHOTO_QUEUE, { nx: true }, first, ...rest);
      return;
    }
    const q = await readQueueDoc();
    for (const s of slugs) if (replace || q[s] === undefined) q[s] = dueAt;
    await documents.set(PHOTO_QUEUE, q);
  },
  /** Slugs due at or before `at`, oldest first. */
  async due(at: number, limit: number): Promise<string[]> {
    if (redis) return redis.zrange<string[]>(PHOTO_QUEUE, 0, at, { byScore: true, offset: 0, count: limit });
    const q = await readQueueDoc();
    return Object.entries(q)
      .filter(([, t]) => t <= at)
      .sort((a, b) => a[1] - b[1])
      .slice(0, limit)
      .map(([s]) => s);
  },
  async count(until = Infinity): Promise<number> {
    if (redis) return redis.zcount(PHOTO_QUEUE, "-inf", Number.isFinite(until) ? until : "+inf");
    return Object.values(await readQueueDoc()).filter((t) => t <= until).length;
  },
  async remove(slugs: string[]): Promise<void> {
    if (!slugs.length) return;
    if (redis) {
      await redis.zrem(PHOTO_QUEUE, ...slugs);
      return;
    }
    const q = await readQueueDoc();
    for (const s of slugs) delete q[s];
    await documents.set(PHOTO_QUEUE, q);
  },
};

/**
 * A short-lived lock so two invocations (the 3 AM run and the photo cron)
 * don't work the same queue at once. Always granted without Redis.
 */
export const locks = {
  async acquire(name: string, ttlSec: number): Promise<string | null> {
    const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    if (!redis) return token;
    const ok = await redis.set(`lock:${name}`, token, { nx: true, ex: ttlSec });
    return ok ? token : null;
  },
  async release(name: string, token: string): Promise<void> {
    if (!redis) return;
    if ((await redis.get<string>(`lock:${name}`)) === token) await redis.del(`lock:${name}`);
  },
};

/**
 * Kit slugs already written to the Google Sheet (src/lib/sheet.ts), so a
 * listing is never added twice. One Redis hash: a check is one HMGET and
 * marking a batch is one HSET, whatever the batch size.
 */
const SHEET_LOGGED = "sheet-logged";

export const sheetLog = {
  /** The slugs not written to the sheet yet. */
  async unlogged(slugs: string[]): Promise<string[]> {
    if (!slugs.length) return [];
    if (redis) {
      const out: string[] = [];
      for (let i = 0; i < slugs.length; i += 500) {
        const part = slugs.slice(i, i + 500);
        const hits = await redis.hmget<Record<string, string | null>>(SHEET_LOGGED, ...part);
        out.push(...part.filter((s) => !hits?.[s]));
      }
      return out;
    }
    const done = (await documents.get<Record<string, string>>(SHEET_LOGGED)) ?? {};
    return slugs.filter((s) => !done[s]);
  },
  async mark(slugs: string[]): Promise<void> {
    if (!slugs.length) return;
    const at = new Date().toISOString();
    if (redis) {
      for (let i = 0; i < slugs.length; i += 500) {
        await redis.hset(SHEET_LOGGED, Object.fromEntries(slugs.slice(i, i + 500).map((s) => [s, at])));
      }
      return;
    }
    const done = (await documents.get<Record<string, string>>(SHEET_LOGGED)) ?? {};
    for (const s of slugs) done[s] = at;
    await documents.set(SHEET_LOGGED, done);
  },
};
