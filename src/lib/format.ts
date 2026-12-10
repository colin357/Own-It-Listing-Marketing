import type { Listing, LoanOfficer, PaymentSettings } from "./types";
import { LISTING_STATUSES } from "./types";
import { activeConcession, BUYDOWNS, concessionBenefit, concessionEffect } from "./concessions";
import { principalAndInterest } from "./amortize";
import { isEs, locale, tr } from "./lang";

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function formatPrice(price: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(price);
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat("en-US").format(n);
}

const STATUS_ES: Record<keyof typeof LISTING_STATUSES, string> = {
  "coming-soon": "Próximamente",
  "just-listed": "Recién Listada",
  featured: "Casa Destacada",
  "new-construction": "Nueva Construcción",
  "open-house": "Casa Abierta",
  "price-improved": "Nuevo Precio",
  "under-contract": "Bajo Contrato",
  "just-sold": "Recién Vendida",
};

export function statusLabel(listing: Listing): string {
  return isEs() ? STATUS_ES[listing.status] : LISTING_STATUSES[listing.status];
}

export function streetLine(l: Listing): string {
  return l.unit ? `${l.address} ${l.unit}` : l.address;
}

export function cityLine(l: Listing): string {
  return `${l.city}, ${l.state} ${l.zip}`.trim();
}

export function fullAddress(l: Listing): string {
  return `${streetLine(l)}, ${cityLine(l)}`;
}

/** "4 Beds · 3 Baths · 2,450 Sq Ft" */
export function statsLine(l: Listing, sep = " · "): string {
  const parts: string[] = [];
  if (isEs()) {
    if (l.beds != null) parts.push(`${l.beds} ${l.beds === 1 ? "Habitación" : "Habitaciones"}`);
    if (l.baths != null) parts.push(`${l.baths} ${l.baths === 1 ? "Baño" : "Baños"}`);
    if (l.sqft != null) parts.push(`${formatNumber(l.sqft)} Pies²`);
    return parts.join(sep);
  }
  if (l.beds != null) parts.push(`${l.beds} Bed${l.beds === 1 ? "" : "s"}`);
  if (l.baths != null) parts.push(`${l.baths} Bath${l.baths === 1 ? "" : "s"}`);
  if (l.sqft != null) parts.push(`${formatNumber(l.sqft)} Sq Ft`);
  return parts.join(sep);
}

export function formatOpenHouse(l: Listing): string | null {
  if (!l.openHouse) return null;
  const d = new Date(`${l.openHouse.date}T12:00:00`);
  const day = isNaN(d.getTime())
    ? l.openHouse.date
    : d.toLocaleDateString(locale(), { weekday: "long", month: "long", day: "numeric" });
  return `${day} · ${l.openHouse.startTime} – ${l.openHouse.endTime}`;
}

/** Principal & interest only. */
export function monthlyPayment(price: number, p: PaymentSettings): number {
  const principal = price * (1 - p.downPaymentPct / 100);
  const r = p.ratePct / 100 / 12;
  const n = p.termYears * 12;
  if (r === 0) return principal / n;
  return (principal * r) / (1 - Math.pow(1 + r, -n));
}

/**
 * Principal & interest teaser shown on the social graphics. Uses the rate
 * sent with the listing, falling back to the loan officer's default.
 */
export function paymentInfo(l: Listing, lo: LoanOfficer) {
  if (!l.showPayment) return null;
  if (l.status === "just-sold" || l.status === "under-contract") return null;
  const ratePct = l.financing?.ratePct ?? lo.payment?.ratePct;
  if (ratePct == null) return null;
  const settings: PaymentSettings = {
    ratePct,
    downPaymentPct: lo.payment?.downPaymentPct ?? 20,
    termYears: lo.payment?.termYears ?? 30,
  };
  let monthly = monthlyPayment(l.price, settings);
  let apr = l.financing?.ratePct != null ? l.financing.aprPct : lo.payment?.aprPct;
  // A seller-paid permanent buydown lowers the advertised rate; temporary buydowns don't.
  let buydownNote = "";
  const c = activeConcession(l);
  if (c?.type === "permanent" && settings.termYears === 30) {
    const loanAmount = l.price * (1 - settings.downPaymentPct / 100);
    const e = concessionEffect(
      { program: "conventional", downPct: settings.downPaymentPct, loanAmount, ratePct, aprPct: apr, principalInterest: monthly, total: monthly, cashToClose: 0 },
      l.price,
      c,
    );
    if (e.rateCut > 0) {
      buydownNote = tr(
        ` Reflects a seller-paid permanent buydown of ${e.points} discount points from ${ratePct}%.`,
        ` Refleja una reducción permanente de tasa pagada por el vendedor de ${e.points} puntos de descuento desde ${ratePct}%.`,
      );
      settings.ratePct = e.ratePct;
      monthly = e.principalInterest;
      apr = e.aprPct;
    }
  }
  return {
    monthly,
    ratePct: settings.ratePct,
    aprPct: apr,
    loanAmount: l.price * (1 - settings.downPaymentPct / 100),
    termYears: settings.termYears,
    label: `${formatPrice(monthly)}${tr("/mo", "/mes")}*`,
    disclaimer: isEs()
      ? `*Estimado solo de capital e intereses en un préstamo a tasa fija de ${settings.termYears} años al ${settings.ratePct}% de interés${apr ? ` (${apr}% APR)` : ""} con ${settings.downPaymentPct}% de pago inicial.${buydownNote} No incluye impuestos, seguro, HOA ni PMI.${l.financing?.ratePct != null && l.financing.rateNote ? ` ${l.financing.rateNote}` : ""} Tasas sujetas a cambio. No es un compromiso de préstamo.`
      : `*Est. principal & interest only on a ${settings.termYears}-yr fixed loan at ${settings.ratePct}% interest${apr ? ` (${apr}% APR)` : ""} with ${settings.downPaymentPct}% down.${buydownNote} Excludes taxes, insurance, HOA and PMI.${l.financing?.ratePct != null && l.financing.rateNote ? ` ${l.financing.rateNote}` : ""} Rates subject to change. Not a commitment to lend.`,
  };
}

/** One step of a temporary buydown on the graphics: "Year 1" over "2% lower rate". */
export type BenefitStep = { label: string; value: string };

/**
 * What the seller's incentive does for the buyer, for the graphics. Buyers
 * don't know what a "2-1 buydown" is, so it's explained in plain words, with
 * no rates (Colin, 2026-12-10):
 *
 *   SELLER-PAID 2-1 BUYDOWN
 *   The seller pays to lower your rate for the first 2 years, so your payment starts lower.
 *   YEAR 1          YEAR 2          YEARS 3–30
 *   2% lower rate   1% lower rate   Your full rate
 *
 * Showing no actual rate keeps the box clear of Reg Z's rate trigger (a
 * stated rate needs every step rate and the APR beside it, equally
 * prominent). The disclaimer still spells out the buydown. `big` is a single
 * headline for the other incentives (closing costs, permanent buydown savings).
 */
export function buyerBenefit(
  l: Listing,
  lo: LoanOfficer,
): { title: string; line: string; big: string | null; steps: BenefitStep[] } | null {
  const c = activeConcession(l);
  if (!c) return null;
  const line = concessionBenefit(c);
  if (c.type === "closing-costs")
    return {
      title: tr("Seller-paid closing costs", "Gastos de cierre pagados por el vendedor"),
      big: tr(`${formatPrice(c.amount)} toward closing costs`, `${formatPrice(c.amount)} para gastos de cierre`),
      line,
      steps: [],
    };
  if (c.type === "permanent") {
    const none = { title: tr("Seller-paid rate buydown", "Reducción de tasa pagada por el vendedor"), line, big: null, steps: [] };
    const pay = paymentInfo(l, lo);
    if (!pay || pay.termYears !== 30) return none;
    // paymentInfo already shows the bought-down payment; show what it saves.
    const before = principalAndInterest(pay.loanAmount, (l.financing?.ratePct ?? lo.payment?.ratePct)!);
    const saved = before - pay.monthly;
    return { ...none, big: saved >= 1 ? tr(`Save ${formatPrice(Math.round(saved))}/mo*`, `Ahorre ${formatPrice(Math.round(saved))}/mes*`) : null };
  }
  const cuts = BUYDOWNS[c.type].steps ?? [];
  const steps: BenefitStep[] = cuts.map((cut, i) => ({
    label: tr(`Year ${i + 1}`, `Año ${i + 1}`),
    value: tr(`${cut}% lower rate`, `Tasa ${cut}% más baja`),
  }));
  steps.push({ label: tr(`Years ${cuts.length + 1}–30`, `Años ${cuts.length + 1}–30`), value: tr("Your full rate", "Su tasa completa") });
  return {
    title: tr(`Seller-paid ${c.type} buydown`, `Reducción de tasa ${c.type} pagada por el vendedor`),
    line: tr(`${line}, so your payment starts lower.`, `${line}, así su pago empieza más bajo.`),
    big: null,
    steps,
  };
}

export function complianceLine(lo: LoanOfficer): string {
  const parts = [`${lo.name} NMLS #${lo.nmls}`];
  parts.push(lo.companyNmls ? `${lo.company} NMLS #${lo.companyNmls}` : lo.company);
  parts.push(tr("Equal Housing Opportunity", "Igualdad de Oportunidades en la Vivienda"));
  return parts.join(" | ");
}

// Own It Social house palette. Loan officers can override brand/accent.
export const INK = "#0a0a0a";
export const PAPER = "#f4f3f1";
export const LINE = "#e4e3e0";
export const DEFAULT_BRAND = INK;
export const DEFAULT_ACCENT = "#8b3dff";
/** Neutral accent for generated graphics (warm stone), so they suit any brand. */
export const GRAPHIC_ACCENT = "#d9d2c5";

/** Black or white, whichever reads better on `hex`. */
export function readableOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Pick whichever has the higher WCAG contrast ratio.
  return 1.05 / (lum + 0.05) >= (lum + 0.05) / 0.05 ? "#ffffff" : INK;
}

/** Colors for the generated graphics: neutral unless the LO set their own accent. */
export function graphicColors(lo: LoanOfficer) {
  const brand = lo.brandColor || DEFAULT_BRAND;
  const accent = lo.accentColor || GRAPHIC_ACCENT;
  return { brand, accent, onBrand: readableOn(brand), onAccent: readableOn(accent) };
}

/** Colors for the web kit page (Own It purple by default). */
export function brandColors(lo: LoanOfficer) {
  const brand = lo.brandColor || DEFAULT_BRAND;
  const accent = lo.accentColor || DEFAULT_ACCENT;
  return { brand, accent, onBrand: readableOn(brand), onAccent: readableOn(accent) };
}

const TEAM_WORDS = /\b(team|group|realty|homes|properties|partners|associates|collective|llc|inc)\b/i;

/** "Jordan Avery" → "Jordan". null for team or company names ("The Wheaton Group"). */
export function firstName(name: string): string | null {
  const words = name.trim().split(/\s+/).filter((w) => w && !/^the$/i.test(w));
  if (!words.length || TEAM_WORDS.test(name)) return null;
  return words[0];
}
