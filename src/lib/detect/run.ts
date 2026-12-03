import "server-only";
import { isNewConstruction } from "./newConstruction";
import { detections, documents, listings, loanOfficers } from "../store";
import { createListing } from "../listings";
import { formatNumber, slugify } from "../format";
import type { Listing, ListingStatus, LoanOfficer } from "../types";
import { AUTO_CONFIDENCE, buildMatcher, nameParts, type Match } from "./match";
import { detectionInputs } from "./roster";
import { listingProvider, lookupPhotos, photoSource } from "./providers";
import { applyPhotos, processPhotoQueue, queuePhotos } from "./photo-queue";
import type { Detection, DetectionRun, SourceListing } from "./types";
import { refreshMarketRates } from "../rates";
import { savedHeadshot } from "../agentHeadshots";
import { indexListings } from "./mls";
import { findSameHome, sameHome } from "./dedupe";
import { logKitsToSheet, type SheetEntry } from "../sheet";

/** Loan officer record for a roster/metro name, matched on first + last name. */
function loFinder(los: LoanOfficer[]) {
  const byName = new Map<string, LoanOfficer>();
  for (const lo of los) {
    const p = nameParts(lo.name);
    if (p) byName.set(`${p.first} ${p.last}`, lo);
  }
  return (name: string) => {
    const p = nameParts(name);
    return p ? byName.get(`${p.first} ${p.last}`) : undefined;
  };
}

function lotSizeLabel(sqft?: number): string | undefined {
  if (!sqft) return undefined;
  return sqft >= 21_780 ? `${(sqft / 43_560).toFixed(2)} acres` : `${formatNumber(Math.round(sqft))} sq ft`;
}

function highlightsFor(l: SourceListing): string[] {
  const h: string[] = [];
  if (isNewConstruction(l)) h.push(l.community ? `New construction in ${l.community}` : "New construction");
  if (l.yearBuilt) h.push(`Built in ${l.yearBuilt}`);
  const lot = lotSizeLabel(l.lotSizeSqft);
  if (lot && l.lotSizeSqft! >= 10_000) h.push(`${lot} lot`);
  return h;
}

/** Creates the listing kit for a detection and records where it came from. */
export async function createKitFromDetection(
  det: Detection,
  lo: LoanOfficer,
  status: ListingStatus = det.kitStatus ?? "just-listed",
): Promise<Listing> {
  const s = det.listing;
  const created = await createListing({
    loanOfficerSlug: lo.slug,
    status,
    address: s.address,
    unit: s.unit,
    city: s.city,
    state: s.state,
    zip: s.zip,
    price: s.price,
    beds: s.beds,
    baths: s.baths,
    sqft: s.sqft,
    lotSize: lotSizeLabel(s.lotSizeSqft),
    yearBuilt: s.yearBuilt,
    description: s.description,
    highlights: highlightsFor(s),
    photos: s.photos,
    agent: {
      name: s.agent.name,
      phone: s.agent.phone ?? det.rosterAgent.phone,
      email: s.agent.email ?? det.rosterAgent.email,
      brokerage: s.office?.name ?? det.rosterAgent.brokerage,
      // A headshot the agent uploaded on an earlier kit beats the roster's.
      headshotUrl: s.builder ? undefined : ((await savedHeadshot(s.agent.name)) ?? det.rosterAgent.headshotUrl),
    },
    listingUrl: s.listingUrl,
  });
  const listing: Listing = {
    ...created,
    source: {
      provider: s.provider,
      id: s.id,
      mlsNumber: s.mlsNumber,
      mlsName: s.mlsName,
      ...(s.pull ? { pull: s.pull } : {}),
      detectedAt: det.createdAt,
    },
    ...(s.builder ? { builder: s.builder } : {}),
  };
  await listings.save(listing);
  return listing;
}

/**
 * Optional notification so a Zap/Make scenario can text or email the loan
 * officer (or the agent) the moment a kit exists.
 */
async function notify(origin: string, listing: Listing, lo: LoanOfficer, det: Detection) {
  const url = process.env.DETECTION_WEBHOOK_URL;
  if (!url) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event: "kit.created",
        kitUrl: `${origin}/l/${listing.slug}`,
        downloadUrl: `${origin}/l/${listing.slug}/download`,
        needsPhotos: listing.photos.length === 0,
        listing: {
          slug: listing.slug,
          address: listing.address,
          city: listing.city,
          state: listing.state,
          zip: listing.zip,
          price: listing.price,
          mlsNumber: det.listing.mlsNumber,
        },
        agent: listing.agent,
        loanOfficer: { slug: lo.slug, name: lo.name, email: lo.email, phone: lo.phone },
        match: { confidence: det.confidence, reason: det.reason },
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    console.error("Detection webhook failed", err);
  }
}

export interface RunOptions {
  /** Look back this many days (overlap protects against a missed run). */
  days?: number;
  /** Match and report, but don't save anything or create kits. */
  dryRun?: boolean;
  origin: string;
  /**
   * Admin "Run pull" on one loan officer's page: only that loan officer's
   * areas are searched and only their roster agents' listings become kits.
   * The scheduled run's stats on the New listings page are left alone.
   */
  loSlug?: string;
}

/**
 * The function is killed at 300s. After the feed and kit creation, the run
 * works the photo queue until this point; whatever is left continues in
 * /api/cron/photos every 5 minutes.
 */
const RUN_BUDGET_MS = 250_000;

/** Metros fetched from the listings feed at once. */
const FEED_CONCURRENCY = 4;

/** A listing counts as new for this many days after it first appears. */
export const DEFAULT_DAYS = 7;

/**
 * The same runs also pull homes that just passed 90 days on market, listed
 * 90 to 97 days ago. Runs are 3 or 4 days apart, so a home is usually in two
 * runs' windows; its kit slug (`...-90d`) means it only gets one kit. The
 * 8-day window leaves room for a missed run and for the feed running late.
 */
export const AGED_DAYS = { min: 90, max: 97 } as const;
const AGED_SUFFIX = "-90d";

/**
 * What a 90-day kit says: "Price Improved" when we made a kit for this home
 * before at a higher price, otherwise "Featured Listing" (never "Just Listed").
 */
function agedKitStatus(l: SourceListing, known: Detection[]): ListingStatus {
  const earlier = known.find((d) => !d.listing.pull && sameHome(d.listing, { ...l, pull: undefined, price: d.listing.price }));
  return earlier && l.price < earlier.listing.price ? "price-improved" : "featured";
}

/** Photos from an earlier kit for the same home, so a 90-day kit needn't wait for (or pay for) a Zillow lookup. */
async function earlierPhotos(l: SourceListing, known: Detection[]) {
  for (const d of known) {
    if (d.listing.pull || !d.listingSlug || !sameHome(d.listing, { ...l, pull: undefined, price: d.listing.price })) continue;
    const kit = await listings.get(d.listingSlug);
    if (kit?.photos.length) return { photos: kit.photos, description: kit.description, listingUrl: kit.listingUrl };
  }
  return null;
}

export async function runDetection({ days = DEFAULT_DAYS, dryRun = false, origin, loSlug }: RunOptions) {
  const startMs = Date.now();
  const startedAt = new Date(startMs).toISOString();
  const provider = listingProvider();
  if (!provider) throw new Error("No listings feed configured. Set RENTCAST_API_KEY.");
  const [los, known] = await Promise.all([loanOfficers.list(), detections.list()]);
  const { roster, metros: allMetros } = await detectionInputs();
  if (!roster.length || !allMetros.length) throw new Error("Upload the agent roster and metros first (Admin → Roster).");

  const match = buildMatcher(roster, allMetros);
  const findLo = loFinder(los);
  let metros = allMetros;
  if (loSlug) {
    const only = los.find((x) => x.slug === loSlug);
    if (!only) throw new Error("That loan officer wasn't found.");
    metros = allMetros.filter((m) => m.loanOfficers.some((n) => findLo(n)?.slug === loSlug));
    if (!metros.length) throw new Error(`${only.name} has no areas in metros.csv, so there's nothing to pull.`);
  }
  /** On a one-LO pull, matches for other loan officers wait for their own run. */
  const forThisRun = (m: Match) => !loSlug || findLo(m.agent.loanOfficer)?.slug === loSlug;
  const errors: string[] = [];
  // Payment estimates use national average rates; refresh them with every run.
  if (!dryRun) {
    try {
      await refreshMarketRates();
    } catch (err) {
      errors.push(`Rate refresh failed, keeping the previous rates: ${(err as Error).message}`);
    }
  }
  const seen = new Set<string>();
  const scannedListings: SourceListing[] = [];
  const found: { listing: SourceListing; match: Match; slug: string }[] = [];
  let requests = 0;
  let scanned = 0;
  let repeats = 0;
  const knownSlugs = new Set(known.map((d) => d.slug));

  // A few metros at a time: one at a time takes minutes once there are many
  // metros, and RentCast is fine with a handful of requests in parallel.
  async function pull(maxDays: number, minDays?: number) {
    const feeds: { listings: SourceListing[]; requests: number }[] = new Array(metros.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(FEED_CONCURRENCY, metros.length) }, async () => {
        while (next < metros.length) {
          const i = next++;
          try {
            feeds[i] = await provider!.fetchNewListings(metros[i], maxDays, minDays);
          } catch (err) {
            errors.push(`${minDays ? `${minDays}-day pull: ` : ""}${(err as Error).message}`);
          }
        }
      }),
    );
    return feeds;
  }
  const newFeeds = await pull(days);
  const agedFeeds = await pull(AGED_DAYS.max, AGED_DAYS.min);
  const agedSeen = new Set<string>();
  let agedMatches = 0;

  for (const res of agedFeeds) {
    if (!res) continue;
    requests += res.requests;
    for (const src of res.listings) {
      if (agedSeen.has(src.id)) continue;
      agedSeen.add(src.id);
      scannedListings.push(src);
      // Trust the feed's own count when it gives one, in case the range filter is loose.
      if (src.daysOnMarket != null && (src.daysOnMarket < AGED_DAYS.min || src.daysOnMarket > AGED_DAYS.max)) continue;
      scanned++;
      const l: SourceListing = { ...src, pull: "90-days" };
      const m = match(l);
      if (!m || !forThisRun(m)) continue;
      const slug = slugify(`${l.provider}-${l.id}`) + AGED_SUFFIX;
      if (knownSlugs.has(slug)) continue;
      if (findSameHome(l, known) || found.some((f) => sameHome(f.listing, l))) {
        repeats++;
        continue;
      }
      found.push({ listing: l, match: m, slug });
      agedMatches++;
    }
  }

  for (const res of newFeeds) {
    if (!res) continue;
    requests += res.requests;
    for (const l of res.listings) {
      // Metros overlap (e.g. Frisco and Carrollton), so the same listing can come back twice.
      if (seen.has(l.id)) continue;
      seen.add(l.id);
      scanned++;
      scannedListings.push(l);
      const m = match(l);
      if (!m || !forThisRun(m)) continue;
      const slug = slugify(`${l.provider}-${l.id}`);
      if (knownSlugs.has(slug)) continue;
      // The feed sometimes lists one home twice under different ids (with and
      // without a unit, say). Only the first one gets a kit and an email.
      if (findSameHome(l, known) || found.some((f) => sameHome(f.listing, l))) {
        repeats++;
        continue;
      }
      found.push({ listing: l, match: m, slug });
    }
  }

  // Remember everything we saw so loan officers can build a kit from any MLS # (src/app/build).
  try {
    await indexListings(scannedListings);
  } catch (err) {
    errors.push(`MLS index update failed: ${(err as Error).message}`);
  }

  const now = new Date().toISOString();
  const results: Detection[] = [];
  let created = 0;
  let photosAdded = 0;
  /** New kits for the Google Sheet (src/lib/sheet.ts), written in one go after the loop. */
  const forSheet: SheetEntry[] = [];
  for (const f of found) {
    const loName = f.match.agent.loanOfficer;
    const lo = findLo(loName);
    let listing = f.listing;
    if (listing.pull && !listing.photos.length && !dryRun) {
      const p = await earlierPhotos(listing, known).catch(() => null);
      if (p) listing = { ...listing, ...p, description: listing.description ?? p.description, listingUrl: listing.listingUrl ?? p.listingUrl };
    }
    const det: Detection = {
      slug: f.slug,
      status: f.match.confidence >= AUTO_CONFIDENCE ? (lo ? "created" : "waiting-lo") : "review",
      confidence: f.match.confidence,
      reason: f.match.reason,
      rosterAgent: f.match.agent,
      loanOfficerName: loName,
      loanOfficerSlug: lo?.slug,
      listing,
      ...(listing.pull ? { kitStatus: agedKitStatus(listing, known) } : {}),
      createdAt: now,
      updatedAt: now,
    };
    if (!dryRun) {
      if (det.status === "created" && lo) {
        try {
          const kit = await createKitFromDetection(det, lo);
          det.listingSlug = kit.slug;
          created++;
          forSheet.push({ kit, det, lo, foundBy: loSlug ? "One-LO pull" : listing.pull ? "90 days on market" : "New listing" });
          await notify(origin, kit, lo, det);
        } catch (err) {
          det.status = "review";
          det.reason += `; kit creation failed: ${(err as Error).message}`;
          errors.push(`${det.listing.address}: ${(err as Error).message}`);
        }
      }
      await detections.save(det);
      // Queue the photo lookup right away, so a run cut off part way still gets its photos.
      if (photoSource() && !listing.photos.length) await queuePhotos([det.slug]);
    }
    results.push(det);
  }

  if (!dryRun && !loSlug) {
    const open = await detections.list();

    // Confident matches that were waiting for their loan officer to be added.
    for (const det of open) {
      if (det.status !== "waiting-lo") continue;
      const lo = findLo(det.loanOfficerName);
      if (!lo) continue;
      try {
        const kit = await createKitFromDetection(det, lo);
        await detections.save({
          ...det,
          status: "created",
          loanOfficerSlug: lo.slug,
          listingSlug: kit.slug,
          updatedAt: new Date().toISOString(),
        });
        created++;
        forSheet.push({ kit, det, lo, foundBy: "LO added later" });
        await notify(origin, kit, lo, det);
      } catch (err) {
        errors.push(`${det.listing.address}: ${(err as Error).message}`);
      }
    }
  }

  if (!dryRun) {
    const sheet = await logKitsToSheet(forSheet, origin);
    if (sheet.error) errors.push(sheet.error);
  }

  // Photos load in the background (photo-queue.ts): queue every new match, plus
  // recent kits still without photos, then work the queue while there's time.
  let queued = 0;
  if (!dryRun && photoSource()) {
    try {
      const gaps = loSlug ? [] : await kitsMissingPhotos(7);
      await queuePhotos([...results.map((d) => d.slug), ...gaps.map((g) => g.det.slug)]);
      const q = await processPhotoQueue({ deadline: startMs + RUN_BUDGET_MS });
      photosAdded = q.added;
      queued = q.queued;
      errors.push(...q.errors);
    } catch (err) {
      errors.push(`Photo queue failed: ${(err as Error).message}`);
    }
  }

  const run: DetectionRun = {
    startedAt,
    finishedAt: new Date().toISOString(),
    provider: provider.name,
    dryRun,
    metros: metros.length,
    requests,
    listingsScanned: scanned,
    matches: results.length,
    agedMatches,
    created,
    photosAdded,
    photosQueued: queued,
    emailsSent: 0,
    repeatsSkipped: repeats,
    review: results.filter((d) => d.status === "review").length,
    waitingLo: results.filter((d) => d.status === "waiting-lo").length,
    errors,
  };
  // A test run saves nothing else, so keep what it found for the admin page to show.
  // A one-LO pull keeps the scheduled run's numbers on the New listings page.
  if (!loSlug) await documents.set(dryRun ? "detection-test" : "detection-run", dryRun ? { run, detections: results } : run);
  return { run, detections: results };
}

export interface PhotoGap {
  det: Detection;
  kit: Listing;
}

/** Auto-created kits that still have no photos, newest first. */
export async function kitsMissingPhotos(maxAgeDays?: number, open?: Detection[]): Promise<PhotoGap[]> {
  const since = maxAgeDays ? Date.now() - maxAgeDays * 86_400_000 : 0;
  const out: PhotoGap[] = [];
  const wanted = (open ?? (await detections.list())).filter(
    (det) => det.status === "created" && det.listingSlug && Date.parse(det.createdAt) >= since,
  );
  if (!wanted.length) return out;
  // One chunked read of every kit, not one request per detection: with
  // thousands of kits the one-by-one reads timed out the admin page (Dec 3, 2026).
  const kits = new Map((await listings.list()).map((k) => [k.slug, k]));
  for (const det of wanted) {
    const kit = kits.get(det.listingSlug!);
    if (kit && !kit.photos.length) out.push({ det, kit });
  }
  return out.sort((a, b) => b.det.createdAt.localeCompare(a.det.createdAt));
}

/**
 * "Fetch missing photos" in admin: queues every kit without photos for a
 * lookup right now and works the queue for up to ~4 minutes. Anything not
 * done by then keeps loading in the background (/api/cron/photos).
 * Uses no listings feed (RentCast) requests.
 */
export async function backfillPhotos() {
  const startMs = Date.now();
  const gaps = await kitsMissingPhotos();
  const result = { missing: gaps.length, added: 0, queued: 0, errors: [] as string[] };
  if (!gaps.length || !photoSource()) return result;
  await queuePhotos(gaps.map((g) => g.det.slug), Date.now(), true);
  const q = await processPhotoQueue({ deadline: startMs + RUN_BUDGET_MS });
  return { ...result, added: q.added, queued: q.queued + q.inFlight, errors: q.errors, busy: q.busy };
}

/** Approve a detection from the review queue (or one waiting on its loan officer). */
export async function approveDetection(slug: string, origin: string, loSlug?: string) {
  const det = await detections.get(slug);
  if (!det) throw new Error("Detection not found");
  if (det.status === "created" && det.listingSlug) return det;
  const los = await loanOfficers.list();
  const lo = loSlug ? los.find((x) => x.slug === loSlug) : loFinder(los)(det.loanOfficerName);
  if (!lo) throw new Error(`Add loan officer "${det.loanOfficerName}" first, or pick one.`);
  let listing = det.listing;
  if (!listing.photos.length && photoSource()) {
    const p = (await lookupPhotos([listing]).catch(() => null))?.get(listing.id);
    listing = applyPhotos(listing, p);
  }
  const ready = { ...det, listing };
  const kit = await createKitFromDetection(ready, lo);
  const saved: Detection = {
    ...ready,
    status: "created",
    loanOfficerSlug: lo.slug,
    listingSlug: kit.slug,
    updatedAt: new Date().toISOString(),
  };
  await detections.save(saved);
  // Zillow didn't have photos this time: keep looking in the background.
  if (!listing.photos.length && photoSource()) await queuePhotos([saved.slug]);
  await logKitsToSheet([{ kit, det: saved, lo, foundBy: "Approved in admin" }], origin);
  await notify(origin, kit, lo, saved);
  return saved;
}

export async function dismissDetection(slug: string) {
  const det = await detections.get(slug);
  if (!det) return;
  await detections.save({ ...det, status: "dismissed", updatedAt: new Date().toISOString() });
}

export async function lastRun() {
  return documents.get<DetectionRun>("detection-run");
}

export async function lastTestRun() {
  return documents.get<{ run: DetectionRun; detections: Detection[] }>("detection-test");
}
