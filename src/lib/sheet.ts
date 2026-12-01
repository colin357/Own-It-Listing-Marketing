import "server-only";
import { createSign } from "node:crypto";
import { detections, listings, loanOfficers, sheetLog } from "./store";
import { buyerPagePath, configuredOrigin } from "./site";
import { LISTING_STATUSES, type Listing, type LoanOfficer } from "./types";
import type { Detection } from "./detect/types";

/**
 * Every kit the app builds from a pulled listing (Mon/Thu runs, 90-day pulls,
 * one-LO pulls, admin approvals, LO-built kits) gets one row in a Google
 * Sheet. Writes use a Google Cloud service account that has edit access to
 * the sheet:
 *
 *   GOOGLE_SHEET_ID              the id in the sheet's URL (/spreadsheets/d/<id>/edit)
 *   GOOGLE_SERVICE_ACCOUNT_JSON  the service account's JSON key, pasted whole
 *   GOOGLE_SHEET_TAB             optional, defaults to "Listings"
 *
 * Without them nothing is written. A row is never added twice for the same
 * kit (sheetLog in store.ts). Sheet errors never stop a run or a kit.
 */

/** Column order. Keep in sync with the header row in the sheet. */
export const SHEET_COLUMNS = [
  "Added",
  "Listing date",
  "Address",
  "City",
  "State",
  "ZIP",
  "Price",
  "Beds",
  "Baths",
  "Sq ft",
  "Year built",
  "Property type",
  "MLS #",
  "Days on market",
  "Found by",
  "Kit label",
  "Agent",
  "Agent phone",
  "Agent email",
  "Brokerage",
  "Loan officer",
  "Photos",
  "Kit",
  "Buyer page",
  "Zillow",
  "Kit ID",
] as const;

export type FoundBy = "New listing" | "90 days on market" | "One-LO pull" | "Approved in admin" | "Built by LO" | "LO added later";

export interface SheetEntry {
  kit: Listing;
  det: Detection;
  lo: LoanOfficer;
  foundBy: FoundBy;
}

interface ServiceAccount {
  client_email: string;
  private_key: string;
}

function config(): { sheetId: string; tab: string; account: ServiceAccount } | null {
  const sheetId = process.env.GOOGLE_SHEET_ID?.trim();
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (!sheetId || !raw) return null;
  let account: ServiceAccount;
  try {
    account = JSON.parse(raw) as ServiceAccount;
  } catch {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON isn't valid JSON. Paste the whole key file.");
  }
  if (!account.client_email || !account.private_key) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is missing client_email or private_key.");
  // Some dashboards turn the key's newlines into literal "\n".
  account.private_key = account.private_key.replace(/\\n/g, "\n");
  return { sheetId, tab: process.env.GOOGLE_SHEET_TAB?.trim() || "Listings", account };
}

export function sheetConfigured(): boolean {
  return !!process.env.GOOGLE_SHEET_ID?.trim() && !!process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
}

export function sheetUrl(): string | null {
  const id = process.env.GOOGLE_SHEET_ID?.trim();
  return id ? `https://docs.google.com/spreadsheets/d/${id}/edit` : null;
}

let cachedToken: { token: string; email: string; expires: number } | null = null;

const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");

/** OAuth access token for the service account (signed JWT exchange, no SDK needed). */
async function accessToken(account: ServiceAccount): Promise<string> {
  if (cachedToken && cachedToken.email === account.client_email && cachedToken.expires > Date.now() + 60_000) return cachedToken.token;
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/spreadsheets",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${claims}`);
  const jwt = `${head}.${claims}.${b64url(signer.sign(account.private_key))}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
  if (!res.ok || !body.access_token) throw new Error(`Google sign-in failed: ${body.error_description ?? res.status}`);
  cachedToken = { token: body.access_token, email: account.client_email, expires: Date.now() + (body.expires_in ?? 3600) * 1000 };
  return body.access_token;
}

/** Text that Sheets would read as a formula (=, +, -, @) is kept as text. */
function text(v: string | undefined | null): string {
  if (!v) return "";
  return /^[=+\-@]/.test(v) ? `'${v}` : v;
}

const num = (v: number | undefined | null): number | string => (typeof v === "number" && Number.isFinite(v) ? v : "");

/** YYYY-MM-DD in Eastern time, which Sheets reads as a date. */
function day(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

function rowFor({ kit, det, lo, foundBy }: SheetEntry, origin: string): (string | number)[] {
  const s = det.listing;
  const kitUrl = `${origin}/l/${kit.slug}`;
  const row: Record<(typeof SHEET_COLUMNS)[number], string | number> = {
    Added: new Date().toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "short", timeStyle: "short" }),
    "Listing date": day(s.listedDate),
    Address: text([kit.address, kit.unit].filter(Boolean).join(" ")),
    City: text(kit.city),
    State: text(kit.state),
    ZIP: text(kit.zip ? `'${kit.zip}` : ""),
    Price: num(kit.price),
    Beds: num(kit.beds),
    Baths: num(kit.baths),
    "Sq ft": num(kit.sqft),
    "Year built": num(kit.yearBuilt),
    "Property type": text(s.propertyType),
    "MLS #": s.mlsNumber ? `'${s.mlsNumber}` : "",
    "Days on market": num(s.daysOnMarket),
    "Found by": foundBy,
    "Kit label": LISTING_STATUSES[kit.status] ?? kit.status,
    Agent: text(kit.builder ? `${kit.builder} (builder)` : kit.agent.name),
    "Agent phone": text(kit.agent.phone),
    "Agent email": text(kit.agent.email),
    Brokerage: text(kit.agent.brokerage),
    "Loan officer": text(lo.name),
    Photos: `${kitUrl}/photos`,
    Kit: kitUrl,
    "Buyer page": origin + buyerPagePath(kit.slug),
    Zillow: text(kit.listingUrl ?? s.listingUrl),
    "Kit ID": kit.slug,
  };
  return SHEET_COLUMNS.map((c) => row[c]);
}

async function append(rows: (string | number)[][]): Promise<void> {
  const cfg = config();
  if (!cfg) return;
  const token = await accessToken(cfg.account);
  const range = encodeURIComponent(`'${cfg.tab.replace(/'/g, "''")}'!A1`);
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${cfg.sheetId}/values/${range}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ values: rows }),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    const why = body.error?.message ?? `HTTP ${res.status}`;
    throw new Error(
      res.status === 403 || res.status === 404
        ? `Google Sheet refused the write (${why}). Share the sheet with ${cfg.account.client_email} as an Editor.`
        : `Google Sheet write failed: ${why}`,
    );
  }
}

/** Rows written per request; a few hundred rows is one small request. */
const APPEND_CHUNK = 500;

/**
 * Adds a row for each kit not in the sheet yet. Never throws: returns how
 * many rows were added and, if the write failed, why.
 */
export async function logKitsToSheet(entries: SheetEntry[], fallbackOrigin?: string): Promise<{ added: number; error?: string }> {
  if (!entries.length || !sheetConfigured()) return { added: 0 };
  try {
    const origin = configuredOrigin() ?? fallbackOrigin ?? "https://kits.ownitsocial.com";
    const unique = [...new Map(entries.map((e) => [e.kit.slug, e])).values()];
    const todo = new Set(await sheetLog.unlogged(unique.map((e) => e.kit.slug)));
    const fresh = unique.filter((e) => todo.has(e.kit.slug));
    let added = 0;
    for (let i = 0; i < fresh.length; i += APPEND_CHUNK) {
      const part = fresh.slice(i, i + APPEND_CHUNK);
      await append(part.map((e) => rowFor(e, origin)));
      await sheetLog.mark(part.map((e) => e.kit.slug));
      added += part.length;
    }
    return { added };
  } catch (err) {
    console.error("Google Sheet logging failed", err);
    return { added: 0, error: `Google Sheet: ${(err as Error).message}` };
  }
}

function foundByFor(det: Detection): FoundBy {
  if (det.reason.startsWith("Built by ")) return "Built by LO";
  return det.listing.pull ? "90 days on market" : "New listing";
}

/**
 * Admin "Add all kits to the sheet": every kit made from a pulled listing so
 * far, oldest first. Kits already in the sheet are skipped.
 */
export async function backfillSheet(origin: string) {
  if (!sheetConfigured()) return { added: 0, total: 0, error: "Google Sheet isn't set up (add GOOGLE_SHEET_ID and GOOGLE_SERVICE_ACCOUNT_JSON)." };
  const [dets, kits, los] = await Promise.all([detections.list(), listings.list(), loanOfficers.list()]);
  const kitBySlug = new Map(kits.map((k) => [k.slug, k]));
  const loBySlug = new Map(los.map((l) => [l.slug, l]));
  const entries: SheetEntry[] = [];
  for (const det of [...dets].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (det.status !== "created" || !det.listingSlug) continue;
    const kit = kitBySlug.get(det.listingSlug);
    const lo = kit && loBySlug.get(kit.loanOfficerSlug);
    if (kit && lo) entries.push({ kit, det, lo, foundBy: foundByFor(det) });
  }
  const r = await logKitsToSheet(entries, origin);
  return { ...r, total: entries.length };
}
