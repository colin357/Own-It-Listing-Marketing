import type { Agent, BuydownType, Concession, Financing, Listing, ListingStatus, LoanOfficer, OpenHouse, PaymentSettings, HeadshotCrop } from "./types";
import { BUYDOWN_TYPES, LISTING_STATUSES } from "./types";
import { closingCostCredit, offeredBuydowns } from "./concessions";
import { slugify } from "./format";
import { isDefaultCrop, MAX_ZOOM, MIN_ZOOM } from "./headshotCrop";

/**
 * Input normalization shared by the JSON API (Zapier / Make / CRM webhooks)
 * and the admin forms. It is deliberately forgiving: numbers may arrive as
 * "$450,000", lists may arrive as newline/comma separated strings, and agent
 * fields may be nested (`agent.name`) or flat (`agentName`).
 */

export class ValidationError extends Error {
  constructor(public issues: string[]) {
    super(issues.join("; "));
  }
}

type Raw = Record<string, unknown>;

function str(v: unknown): string | undefined {
  if (v == null) return undefined;
  const s = String(v).trim();
  return s === "" ? undefined : s;
}

function num(v: unknown): number | undefined {
  if (v == null || v === "") return undefined;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  const n = Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? n : undefined;
}

function list(v: unknown, splitUrls = false): string[] {
  if (v == null) return [];
  // URLs may legitimately contain commas, so only split on a comma that starts a new URL.
  const arr = Array.isArray(v) ? v : String(v).split(splitUrls ? /\n+|,\s*(?=https?:)/ : /\n+/);
  return arr.map((x) => String(x).trim()).filter(Boolean);
}

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/** A list of email addresses typed with commas, semicolons, spaces or new lines. Bad ones go in issues. */
function emails(v: unknown, field: string, issues: string[], exclude?: string): string[] {
  if (v == null) return [];
  const parts = (Array.isArray(v) ? v.map(String) : String(v).split(/[\s,;]+/))
    .map((s) => s.trim().replace(/^<|>$/g, ""))
    .filter(Boolean);
  const out: string[] = [];
  for (const p of parts) {
    if (!EMAIL_RE.test(p)) {
      issues.push(`${field}: "${p}" isn't an email address`);
      continue;
    }
    const lower = p.toLowerCase();
    if (lower === exclude?.toLowerCase() || out.some((o) => o.toLowerCase() === lower)) continue;
    out.push(p);
  }
  return out;
}

function bool(v: unknown, fallback: boolean): boolean {
  if (v == null || v === "") return fallback;
  if (typeof v === "boolean") return v;
  return ["1", "true", "on", "yes"].includes(String(v).toLowerCase());
}

function hex(v: unknown): string | undefined {
  const s = str(v);
  if (!s) return undefined;
  const h = s.startsWith("#") ? s : `#${s}`;
  return /^#[0-9a-fA-F]{6}$/.test(h) ? h : undefined;
}

function url(v: unknown, field: string, issues: string[]): string | undefined {
  const s = str(v);
  if (!s) return undefined;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
    return u.toString();
  } catch {
    issues.push(`${field} must be a valid http(s) URL`);
    return undefined;
  }
}

/** "2/1", "2-1 buydown", "Closing costs" → BuydownType. */
export function normalizeBuydown(v: unknown): BuydownType | undefined {
  const s = String(v ?? "").toLowerCase().replace(/[/\s_]+/g, "-");
  if (/^3-2-1/.test(s)) return "3-2-1";
  if (/^2-1/.test(s)) return "2-1";
  if (/^1-0/.test(s)) return "1-0";
  if (/perm|point/.test(s)) return "permanent";
  if (/clos|credit|cost/.test(s)) return "closing-costs";
  return (BUYDOWN_TYPES as readonly string[]).includes(s) ? (s as BuydownType) : undefined;
}

const CREDIT_KEYS = ["sellerCredit", "sellerConcession", "concession.amount", "concession"];

/**
 * Seller incentive from `buydown` (2-1, 1-0, 3-2-1, permanent, closing-costs
 * or none). `sellerCredit` alone means a closing cost credit of that amount.
 * A request that leaves both out keeps the existing incentive.
 */
function parseConcession(raw: Raw, price: number | undefined, issues: string[], existing?: Concession): Concession | undefined {
  const typeKeys = ["buydown", "buydownType", "concessionType", "concession.type"];
  const present = [...CREDIT_KEYS, ...typeKeys].some((k) => k.split(".")[0] in raw);
  if (!present) return existing;
  const rawAmount = pick(raw, ...CREDIT_KEYS);
  const amount = typeof rawAmount === "object" ? undefined : num(rawAmount);
  if (rawAmount != null && typeof rawAmount !== "object" && amount == null) issues.push("sellerCredit must be a dollar amount like 10000");
  const rawType = pick(raw, ...typeKeys);
  if (rawType == null || /^(none|no|false|0)$/i.test(String(rawType))) {
    if (rawType != null || !amount || amount <= 0) return undefined;
    return { amount: Math.round(amount), type: "closing-costs" };
  }
  const type = normalizeBuydown(rawType);
  if (!type) {
    issues.push(`buydown must be one of ${BUYDOWN_TYPES.join(", ")} or none`);
    return undefined;
  }
  if (price != null && !offeredBuydowns(price).includes(type)) {
    issues.push(`buydown ${type} isn't offered on Luxury listings (over $900,000); use permanent, closing-costs or none`);
    return undefined;
  }
  if (type === "closing-costs") return { amount: Math.round(amount && amount > 0 ? amount : closingCostCredit(price ?? 0)), type };
  // Buydown costs are worked out per loan, so no amount is needed.
  return { amount: 0, type };
}

function pick(raw: Raw, ...keys: string[]): unknown {
  for (const k of keys) {
    const parts = k.split(".");
    let cur: unknown = raw;
    for (const p of parts) cur = cur && typeof cur === "object" ? (cur as Raw)[p] : undefined;
    if (cur != null && cur !== "") return cur;
  }
  return undefined;
}

function normalizeStatus(v: unknown): ListingStatus {
  const s = slugify(str(v) ?? "just-listed");
  if (s in LISTING_STATUSES) return s as ListingStatus;
  if (s === "sold") return "just-sold";
  if (s === "pending") return "under-contract";
  if (s === "featured-listing") return "featured";
  if (s === "price-reduced" || s === "price-reduction" || s === "price-improvement") return "price-improved";
  return "just-listed";
}

export function parseListingInput(raw: Raw, existing?: Listing): Omit<Listing, "slug"> & { slug?: string } {
  const issues: string[] = [];
  const now = new Date().toISOString();

  const agent: Agent = {
    name: str(pick(raw, "agentName", "agent.name")) ?? "",
    phone: str(pick(raw, "agentPhone", "agent.phone")),
    email: str(pick(raw, "agentEmail", "agent.email")),
    brokerage: str(pick(raw, "agentBrokerage", "brokerage", "agent.brokerage")),
    license: str(pick(raw, "agentLicense", "agent.license")),
    headshotUrl: url(pick(raw, "agentHeadshotUrl", "agent.headshotUrl"), "agent.headshotUrl", issues),
  };

  let openHouse: OpenHouse | undefined;
  const ohDate = str(pick(raw, "openHouseDate", "openHouse.date"));
  if (ohDate) {
    openHouse = {
      date: ohDate,
      startTime: str(pick(raw, "openHouseStart", "openHouse.startTime")) ?? "",
      endTime: str(pick(raw, "openHouseEnd", "openHouse.endTime")) ?? "",
    };
  }

  let financing: Financing | undefined;
  const rawRate = pick(raw, "rate", "ratePct", "interestRate", "financing.ratePct");
  const ratePct = num(String(rawRate ?? "").replace(/%/g, ""));
  if (rawRate != null && rawRate !== "" && ratePct == null) issues.push("rate must be a number like 6.5");
  if (ratePct != null) {
    financing = {
      ratePct,
      aprPct: num(pick(raw, "apr", "aprPct", "financing.aprPct")),
      fhaRatePct: num(pick(raw, "fhaRate", "fhaRatePct", "financing.fhaRatePct")),
      fhaAprPct: num(pick(raw, "fhaApr", "fhaAprPct", "financing.fhaAprPct")),
      vaRatePct: num(pick(raw, "vaRate", "vaRatePct", "financing.vaRatePct")),
      vaAprPct: num(pick(raw, "vaApr", "vaAprPct", "financing.vaAprPct")),
      annualTaxes: num(pick(raw, "annualTaxes", "taxes", "financing.annualTaxes")),
      annualInsurance: num(pick(raw, "annualInsurance", "insurance", "financing.annualInsurance")),
      hoaMonthly: num(pick(raw, "hoaMonthly", "hoa", "financing.hoaMonthly")),
    };
    const bad = (["ratePct", "aprPct", "fhaRatePct", "fhaAprPct", "vaRatePct", "vaAprPct"] as const).filter((k) => {
      const v = financing![k];
      return v != null && (v <= 0 || v > 20);
    });
    if (bad.length) issues.push(`${bad.join(", ")} must be an annual percentage like 6.5`);
  }

  const concession = parseConcession(raw, num(raw.price) ?? existing?.price, issues, existing?.concession);

  const listing = {
    slug: str(raw.slug) ? slugify(String(raw.slug)) : existing?.slug,
    loanOfficerSlug: str(pick(raw, "loanOfficerSlug", "loanOfficer")) ?? "",
    status: normalizeStatus(raw.status),
    address: str(pick(raw, "address", "street")) ?? "",
    unit: str(raw.unit),
    city: str(raw.city) ?? "",
    state: (str(raw.state) ?? "").toUpperCase(),
    zip: str(pick(raw, "zip", "postalCode")) ?? "",
    price: num(raw.price) ?? NaN,
    beds: num(pick(raw, "beds", "bedrooms")),
    baths: num(pick(raw, "baths", "bathrooms")),
    sqft: num(pick(raw, "sqft", "squareFeet")),
    lotSize: str(raw.lotSize),
    yearBuilt: num(raw.yearBuilt),
    description: str(raw.description),
    highlights: list(raw.highlights),
    photos: list(pick(raw, "photos", "photoUrls"), true)
      .map((p, i) => url(p, `photos[${i}]`, issues))
      .filter((p): p is string => !!p),
    listingUrl: url(raw.listingUrl, "listingUrl", issues),
    openHouse,
    agent,
    financing,
    concession,
    showPayment: bool(raw.showPayment, existing?.showPayment ?? true),
    source: existing?.source,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  if (!listing.loanOfficerSlug) issues.push("loanOfficerSlug is required");
  if (!listing.address) issues.push("address is required");
  if (!listing.city) issues.push("city is required");
  if (!listing.state) issues.push("state is required");
  if (!Number.isFinite(listing.price) || listing.price <= 0) issues.push("price must be a positive number");
  if (!agent.name) issues.push("agent.name is required");
  if (openHouse && (!openHouse.startTime || !openHouse.endTime))
    issues.push("openHouse needs startTime and endTime");

  if (issues.length) throw new ValidationError(issues);
  return listing;
}

export function parseLoanOfficerInput(raw: Raw, existing?: LoanOfficer): LoanOfficer {
  const issues: string[] = [];
  const now = new Date().toISOString();
  const name = str(raw.name) ?? "";

  let payment: PaymentSettings | undefined;
  const ratePct = num(pick(raw, "paymentRatePct", "payment.ratePct"));
  if (ratePct != null) {
    payment = {
      ratePct,
      aprPct: num(pick(raw, "paymentAprPct", "payment.aprPct")),
      downPaymentPct: num(pick(raw, "paymentDownPct", "payment.downPaymentPct")) ?? 20,
      termYears: num(pick(raw, "paymentTermYears", "payment.termYears")) ?? 30,
    };
  }

  const lo: LoanOfficer = {
    slug: existing?.slug ?? slugify(str(raw.slug) ?? name),
    name,
    title: str(raw.title),
    nmls: str(raw.nmls) ?? "",
    company: str(raw.company) ?? "",
    companyNmls: str(raw.companyNmls),
    phone: str(raw.phone),
    email: str(raw.email),
    ccEmails: undefined,
    applyUrl: url(raw.applyUrl, "applyUrl", issues),
    headshotUrl: url(raw.headshotUrl, "headshotUrl", issues),
    headshotCrop: undefined,
    logoUrl: url(raw.logoUrl, "logoUrl", issues),
    brandColor: hex(raw.brandColor),
    accentColor: hex(raw.accentColor),
    disclaimer: str(raw.disclaimer),
    showPayments: bool(raw.showPayments, existing?.showPayments ?? true),
    payment,
    // Set at signup, never by these forms.
    signedUpAt: existing?.signedUpAt,
    billing: existing?.billing,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  // Absent from the input (an API call that doesn't mention it) keeps the saved list.
  // An empty field clears it.
  const ccRaw = "ccEmails" in raw ? raw.ccEmails : raw.cc;
  lo.ccEmails = ccRaw === undefined ? existing?.ccEmails : emails(ccRaw, "CC emails", issues, lo.email);
  if (!lo.ccEmails?.length) delete lo.ccEmails;

  lo.headshotCrop = parseHeadshotCrop(raw, existing, lo.headshotUrl);
  if (!lo.headshotCrop) delete lo.headshotCrop;

  if (!lo.name) issues.push("name is required");
  if (!lo.slug) issues.push("slug could not be derived from name");
  if (!lo.nmls) issues.push("nmls is required");
  if (!lo.company) issues.push("company is required");
  if (issues.length) throw new ValidationError(issues);
  return lo;
}

/**
 * The admin form sends headshotCropX/Y/Zoom; the API may send headshotCrop.
 * When neither is sent, keep the saved crop unless the headshot itself changed.
 */
function parseHeadshotCrop(raw: Raw, existing: LoanOfficer | undefined, headshotUrl: string | undefined): HeadshotCrop | undefined {
  if (!headshotUrl) return undefined;
  const obj = raw.headshotCrop && typeof raw.headshotCrop === "object" ? (raw.headshotCrop as Raw) : undefined;
  const x = num(raw.headshotCropX ?? obj?.x);
  const y = num(raw.headshotCropY ?? obj?.y);
  const zoom = num(raw.headshotCropZoom ?? obj?.zoom);
  if (x != null && y != null && zoom != null) {
    const crop = {
      x: Math.min(1, Math.max(0, x)),
      y: Math.min(1, Math.max(0, y)),
      zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)),
    };
    return isDefaultCrop(crop) ? undefined : crop;
  }
  return existing?.headshotUrl === headshotUrl ? existing.headshotCrop : undefined;
}
