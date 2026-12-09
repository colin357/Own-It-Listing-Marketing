import { firstName, streetLine } from "./format";
import { programOptions } from "./mortgage";
import { buyerPagePath } from "./site";
import type { Listing, LoanOfficer } from "./types";

/**
 * The email a loan officer sends a listing agent with their kit (or, for an
 * agent with several new listings, all their kits in one email).
 *
 * The words live in one place (emailParts) and come out as plain text for
 * the one-tap mailto: draft. Plain-text links are clickable only where the
 * agent's mail app linkifies them (most phones; desktop Outlook often doesn't).
 */

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

type Step = { label: string; text: string; url?: string };
type Part =
  | { kind: "p"; text: string }
  | { kind: "link"; heading?: string; text?: string; url: string }
  | { kind: "homes"; heading: string; homes: { name: string; links: { label: string; url: string }[] }[] }
  | { kind: "steps"; heading: string; steps: Step[]; short: string };

const forSale = (l: Listing) => l.status !== "just-sold" && l.status !== "under-contract";
// The seller credit section only shows on kits that show payments.
const hasSellerCredit = (l: Listing, lo: LoanOfficer | null) =>
  forSale(l) && !!lo && !!programOptions({ ...l, concession: undefined }, lo);

function emailParts(ls: Listing[], lo: LoanOfficer | null, origin: string): Part[] {
  const who = firstName(ls[0].agent.name);
  const hi: Part = { kind: "p", text: `Hi${who ? ` ${who}` : ""},` };
  // Opens by introducing the loan officer, since some agents don't know them yet (Colin, 2026-12-09).
  const title = lo?.title?.trim() || "loan officer";
  const intro: Part[] = lo?.name?.trim()
    ? [{ kind: "p", text: `This is ${lo.name.trim()}, ${title}${lo.company?.trim() ? ` with ${lo.company.trim()}` : ""}.` }]
    : [];
  // The email is about helping the agent and their business, not their buyers (Colin, 2026-12-09).
  const bye: Part = {
    kind: "p",
    text: "I'm here to support you and your business. Call or text me anytime for changes, another kit, or help with a buyer's financing.",
  };
  // Short signature: the loan officer's name, NMLS #, phone and company (Colin, 2026-11-10; NMLS # added 2026-11-16).
  const nmls = lo?.nmls?.trim() ? `NMLS #${lo.nmls.trim()}` : "";
  const sigLines = lo ? [lo.name, nmls, lo.phone, lo.company].map((x) => x?.trim()).filter(Boolean) : [];
  const sig: Part[] = sigLines.length ? [{ kind: "p", text: sigLines.join("\n") }] : [];
  const payments = lo?.showPayments === false ? "" : " and payments";
  const short =
    "Each kit has social posts with captions, a printable flyer, a buyer page to text or post, and ready-to-send emails, plus a Download all button.";

  if (ls.length === 1) {
    const l = ls[0];
    const kitUrl = `${origin}/l/${l.slug}`;
    return [
      hi,
      ...intro,
      {
        kind: "p",
        text:
          l.status === "just-listed"
            ? `Congrats on your new listing at ${streetLine(l)}! I made you a free marketing kit to help you promote it and keep your name out there. It's ready to post, print or send.`
            : `I made you a free marketing kit for your listing at ${streetLine(l)} to help you promote it and keep your name out there. It's ready to post, print or send.`,
      },
      { kind: "link", heading: "YOUR KIT", url: kitUrl },
      ...(l.photos.length
        ? []
        : [{ kind: "p" as const, text: "We couldn't find your listing photos yet. Add them at the top of the kit and every graphic updates." }]),
      {
        kind: "steps",
        heading: "HOW TO USE IT",
        short,
        steps: [
          { label: "Social posts", text: "Save a post or story and share it on Instagram, Facebook or LinkedIn. Captions are written for you, just tap Copy." },
          { label: "Flyers", text: "Print the flyer for showings and open houses. The QR code takes buyers to the home's page." },
          {
            label: "Buyer page",
            text: `Text or post this link. Buyers see photos, details${payments}, and can call you for a tour in one tap:`,
            url: `${origin}${buyerPagePath(l.slug)}`,
          },
          ...(hasSellerCredit(l, lo)
            ? [{ label: "Seller credit", text: "If your seller will help with buyer costs, pick an option and every graphic and flyer updates to show the lower payment." }]
            : []),
          { label: "Emails", text: "Ready-to-send emails for your sphere and past clients are at the bottom of the kit." },
        ],
      },
      { kind: "link", text: "Download everything at once:", url: `${kitUrl}/download` },
      bye,
      ...sig,
    ];
  }

  const missingPhotos = ls.filter((l) => !l.photos.length);
  return [
    hi,
    ...intro,
    {
      kind: "p",
      text: ls.every((l) => l.status === "just-listed")
        ? `Congrats on your new listings! I made you a free marketing kit for each one to help you promote them. They're ready to post, print or send.`
        : `I made you a free marketing kit for each of your ${ls.length} listings to help you promote them. They're ready to post, print or send.`,
    },
    {
      kind: "homes",
      heading: "YOUR KITS",
      homes: ls.map((l) => ({
        name: streetLine(l),
        links: [
          { label: "Kit", url: `${origin}/l/${l.slug}` },
          { label: "Buyer page", url: `${origin}${buyerPagePath(l.slug)}` },
        ],
      })),
    },
    ...(missingPhotos.length
      ? [{ kind: "p" as const, text: `We couldn't find listing photos for ${missingPhotos.map(streetLine).join(", ")} yet. Add them at the top of that kit and every graphic updates.` }]
      : []),
    {
      kind: "steps",
      heading: "HOW TO USE THEM",
      short,
      steps: [
        { label: "Social posts", text: "Save a post or story and share it on Instagram, Facebook or LinkedIn. Captions are written for you, just tap Copy." },
        { label: "Flyers", text: "Print the flyer for showings and open houses. The QR code takes buyers to the home's page." },
        { label: "Buyer pages", text: `Text or post the buyer page link for each home. Buyers see photos, details${payments}, and can call you for a tour in one tap.` },
        ...(ls.some((l) => hasSellerCredit(l, lo))
          ? [{ label: "Seller credit", text: "If a seller will help with buyer costs, pick an option on that kit and every graphic and flyer updates to show the lower payment." }]
          : []),
        { label: "Emails", text: "Ready-to-send emails for your sphere and past clients are at the bottom of each kit." },
        { label: "Download", text: "Each kit has a Download all button to save everything at once." },
      ],
    },
    bye,
    ...sig,
  ];
}

function toText(parts: Part[], opts: { shortGuide?: boolean; buyerLinks?: boolean } = {}): string {
  return parts
    .map((p) => {
      switch (p.kind) {
        case "p":
          return p.text;
        case "link":
          return [p.heading, p.text, p.url].filter(Boolean).join("\n");
        case "homes":
          return `${p.heading}\n\n${p.homes
            .map(
              (h, i) =>
                `${i + 1}. ${h.name}\n` +
                h.links
                  .filter((k) => opts.buyerLinks !== false || k.label === "Kit")
                  .map((k) => `${k.label}: ${k.url}`)
                  .join("\n"),
            )
            .join("\n\n")}`;
        case "steps":
          if (opts.shortGuide) return p.short;
          return `${p.heading}\n\n${p.steps.map((s, i) => `${i + 1}. ${s.label}: ${s.text}${s.url ? `\n${s.url}` : ""}`).join("\n\n")}`;
      }
    })
    .join("\n\n");
}

const encodedBodyLength = (body: string) => encodeURIComponent(body.replace(/\n/g, "\r\n")).length;

/**
 * Longest encoded multi-listing body before it's cut down. Some mail apps
 * (Outlook for Windows) drop mailto: links much over 2,000 characters, and the
 * address and subject take up to ~150 more.
 */
const GROUP_BODY_MAX = 1850;

/**
 * Plain text of the email: short CAPS headings, numbered steps, links on their
 * own lines. For several listings, if it would be too long for a mailto: link,
 * the guide is cut to one line (then buyer page links dropped) so every kit
 * link still fits.
 */
export function agentEmailBody(ls: Listing | Listing[], lo: LoanOfficer | null, origin: string): string {
  const list = Array.isArray(ls) ? ls : [ls];
  const parts = emailParts(list, lo, origin);
  if (list.length === 1) return toText(parts);
  const tries = [toText(parts), toText(parts, { shortGuide: true }), toText(parts, { shortGuide: true, buyerLinks: false })];
  return tries.find((b) => encodedBodyLength(b) <= GROUP_BODY_MAX) ?? tries[tries.length - 1];
}

export function agentEmailSubject(ls: Listing | Listing[]): string {
  const list = Array.isArray(ls) ? ls : [ls];
  return list.length === 1 ? `Your marketing kit for ${streetLine(list[0])}` : `Marketing kits for your ${list.length} listings`;
}

/** The agent email address we'd send to: the first usable one across their listings. */
export function agentEmailAddress(ls: Listing | Listing[]): string | null {
  const list = Array.isArray(ls) ? ls : [ls];
  return list.map((l) => l.agent.email?.trim() ?? "").find((e) => EMAIL_RE.test(e)) ?? null;
}

/** mailto: link. Leave body out to open an empty draft (To and Subject only) to paste into. */
export function mailtoHref(to: string | null, subject: string, body?: string): string {
  // encodeURIComponent (not URLSearchParams) so spaces become %20, which every mail app reads.
  const addr = to ? encodeURIComponent(to).replace(/%40/g, "@") : "";
  return `mailto:${addr}?subject=${encodeURIComponent(subject)}${
    body === undefined ? "" : `&body=${encodeURIComponent(body.replace(/\n/g, "\r\n"))}`
  }`;
}

/**
 * Listings grouped by listing agent (same name, or same email when there's no
 * name), agents in alphabetical order and each agent's homes by address.
 */
export function groupByAgent(ls: Listing[]): Listing[][] {
  const key = (l: Listing) =>
    l.agent.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() || (l.agent.email ?? "").trim().toLowerCase() || l.slug;
  const groups = new Map<string, Listing[]>();
  for (const l of ls) groups.set(key(l), [...(groups.get(key(l)) ?? []), l]);
  return [...groups.values()]
    .map((g) => g.sort((a, b) => a.address.localeCompare(b.address)))
    .sort((a, b) => a[0].agent.name.localeCompare(b[0].agent.name) || a[0].address.localeCompare(b[0].address));
}
