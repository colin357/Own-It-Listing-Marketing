import type { Listing, LoanOfficer } from "./types";
import {
  cityLine,
  formatOpenHouse,
  formatPrice,
  fullAddress,
  paymentInfo,
  statsLine,
  streetLine,
} from "./format";
import { activeConcession, concessionSentence } from "./concessions";
import { isEs } from "./lang";

export interface Caption {
  id: string;
  label: string;
  text: string;
}

const HEADLINES: Record<Listing["status"], string> = {
  "coming-soon": "🔜 COMING SOON",
  "just-listed": "🏡 JUST LISTED",
  featured: "🏡 FEATURED LISTING",
  "new-construction": "🏗️ NEW CONSTRUCTION",
  "open-house": "🚪 OPEN HOUSE",
  "price-improved": "📉 PRICE IMPROVED",
  "under-contract": "✍️ UNDER CONTRACT",
  "just-sold": "🎉 JUST SOLD",
};

const STATUS_TAGS: Record<Listing["status"], string> = {
  "coming-soon": "#ComingSoon",
  "just-listed": "#JustListed",
  featured: "#FeaturedListing",
  "new-construction": "#NewConstruction",
  "open-house": "#OpenHouse",
  "price-improved": "#PriceImprovement",
  "under-contract": "#UnderContract",
  "just-sold": "#JustSold",
};

function hashtags(l: Listing): string {
  const city = l.city.replace(/[^a-zA-Z]/g, "");
  const tags = [
    `#${city}RealEstate`,
    `#${city}Homes`,
    STATUS_TAGS[l.status],
    "#HomeForSale",
    "#RealEstate",
    // Hand-built kits are for homes that have been on the market a while.
    l.status === "featured" || l.status === "new-construction" ? "#HouseHunting" : "#NewListing",
    "#Homebuying",
    "#DreamHome",
  ];
  if (l.status === "just-sold") tags.splice(3, 3, "#Sold", "#ClosingDay");
  return [...new Set(tags)].join(" ");
}

function callToAction(l: Listing): string {
  const agentContact = l.agent.phone ?? "";
  switch (l.status) {
    case "just-sold":
      return `Thinking about buying or selling? Let's talk! ${agentContact}`.trim();
    case "under-contract":
      return `More homes like this are coming — reach out to get ahead of the next one. ${agentContact}`.trim();
    default:
      return `📲 DM me or call ${l.agent.phone ?? "me"} to schedule a private showing.`;
  }
}

function financingLine(l: Listing, lo: LoanOfficer): string | null {
  if (l.status === "just-sold") return null;
  const pay = paymentInfo(l, lo);
  const who = `${lo.name}${lo.company ? ` with ${lo.company}` : ""}`;
  return pay
    ? `💰 Estimated payment: ${pay.label} — financing questions? ${who} (NMLS #${lo.nmls}) can get you pre-approved fast.`
    : `💰 Financing questions? ${who} (NMLS #${lo.nmls}) can get you pre-approved fast.`;
}

/** "🎁 The seller is offering $10,000 toward a 2-1 rate buydown…" */
function creditLine(l: Listing): string | null {
  const c = activeConcession(l);
  return c ? `🎁 ${concessionSentence(c)} Ask me how it works!` : null;
}

/** `link` is where buyers see the home: the buyer page, or the MLS / Zillow link. */
export function buildCaptions(l: Listing, lo: LoanOfficer, link = l.listingUrl): Caption[] {
  if (isEs()) return buildCaptionsEs(l, lo, link);
  const headline = HEADLINES[l.status];
  const stats = statsLine(l, " | ");
  const oh = formatOpenHouse(l);
  const fin = financingLine(l, lo);
  const highlights = l.highlights.slice(0, 4).map((h) => `✔️ ${h}`).join("\n");
  const pay = paymentInfo(l, lo);
  const credit = creditLine(l);
  const c = activeConcession(l);

  const instagram = [
    `${headline} 📍 ${streetLine(l)}, ${l.city}`,
    "",
    `${formatPrice(l.price)}${stats ? ` | ${stats}` : ""}`,
    oh ? `\n🗓️ ${oh}` : null,
    highlights ? `\n${highlights}` : null,
    credit ? `\n${credit}` : null,
    "",
    callToAction(l),
    fin ? `\n${fin}` : null,
    pay ? `\n${pay.disclaimer}` : null,
    "",
    hashtags(l),
  ]
    .filter((x) => x != null)
    .join("\n");

  const facebook = [
    `${headline}: ${fullAddress(l)}`,
    "",
    l.description ?? `Don't miss this ${stats.toLowerCase() || "home"} in ${l.city}, offered at ${formatPrice(l.price)}.`,
    oh ? `\nJoin us for an open house ${oh}.` : null,
    highlights ? `\n${highlights}` : null,
    credit ? `\n${credit}` : null,
    link ? `\nFull details & photos: ${link}` : null,
    "",
    callToAction(l),
    fin ? `\n${fin}` : null,
    pay ? `\n${pay.disclaimer}` : null,
  ]
    .filter((x) => x != null)
    .join("\n");

  const linkedin = [
    `${HEADLINES[l.status].replace(/^\S+\s/, "")} in ${l.city}: ${streetLine(l)}`,
    "",
    `${formatPrice(l.price)}${stats ? ` · ${stats}` : ""}`,
    "",
    l.status === "just-sold"
      ? `Proud to have helped make this one happen in partnership with ${lo.name} of ${lo.company}. If you or someone you know is thinking about a move, I'd love to help.`
      : `Proud to partner with ${lo.name} of ${lo.company} on financing for this listing. If you know someone looking in ${l.city}, I'd appreciate the introduction.`,
    link ? `\n${link}` : null,
  ]
    .filter((x) => x != null)
    .join("\n");

  const text = [
    `${headline.replace(/^\S+\s/, "")}: ${streetLine(l)}, ${cityLine(l)} — ${formatPrice(l.price)}${stats ? ` (${stats})` : ""}.`,
    oh ? `Open house ${oh}.` : null,
    c ? concessionSentence(c) : null,
    link ? `Details: ${link}` : null,
    l.status !== "just-sold" ? `Want to see it? Reply and I'll set up a showing!` : null,
  ]
    .filter(Boolean)
    .join(" ");

  return [
    { id: "instagram", label: "Instagram", text: instagram },
    { id: "facebook", label: "Facebook", text: facebook },
    { id: "linkedin", label: "LinkedIn", text: linkedin },
    { id: "text", label: "Text message", text },
  ].map((c) => ({ ...c, text: c.text.replace(/\n{3,}/g, "\n\n").trim() }));
}

/* ------------------------------- Spanish ------------------------------- */

const HEADLINES_ES: Record<Listing["status"], string> = {
  "coming-soon": "🔜 PRÓXIMAMENTE",
  "just-listed": "🏡 RECIÉN LISTADA",
  featured: "🏡 CASA DESTACADA",
  "new-construction": "🏗️ NUEVA CONSTRUCCIÓN",
  "open-house": "🚪 CASA ABIERTA",
  "price-improved": "📉 NUEVO PRECIO",
  "under-contract": "✍️ BAJO CONTRATO",
  "just-sold": "🎉 RECIÉN VENDIDA",
};

const STATUS_TAGS_ES: Record<Listing["status"], string> = {
  "coming-soon": "#Proximamente",
  "just-listed": "#RecienListada",
  featured: "#CasaDestacada",
  "new-construction": "#NuevaConstruccion",
  "open-house": "#CasaAbierta",
  "price-improved": "#NuevoPrecio",
  "under-contract": "#BajoContrato",
  "just-sold": "#Vendida",
};

function hashtagsEs(l: Listing): string {
  const city = l.city.replace(/[^a-zA-Z]/g, "");
  const tags = [
    `#BienesRaices${city}`,
    `#Casas${city}`,
    STATUS_TAGS_ES[l.status],
    "#CasaEnVenta",
    "#BienesRaices",
    "#CasaPropia",
    "#ComprarCasa",
    // English tags still reach bilingual buyers searching in English.
    `#${city}RealEstate`,
  ];
  if (l.status === "just-sold") tags.splice(3, 1, "#DiaDeCierre");
  return [...new Set(tags)].join(" ");
}

function callToActionEs(l: Listing): string {
  const agentContact = l.agent.phone ?? "";
  switch (l.status) {
    case "just-sold":
      return `¿Está pensando en comprar o vender? ¡Hablemos! ${agentContact}`.trim();
    case "under-contract":
      return `Vienen más casas como esta. Escríbame para ser de los primeros en verlas. ${agentContact}`.trim();
    default:
      return l.agent.phone
        ? `📲 Envíeme un mensaje o llame al ${l.agent.phone} para agendar una visita privada.`
        : "📲 Envíeme un mensaje o llámeme para agendar una visita privada.";
  }
}

function financingLineEs(l: Listing, lo: LoanOfficer): string | null {
  if (l.status === "just-sold") return null;
  const pay = paymentInfo(l, lo);
  const who = `${lo.name}${lo.company ? ` de ${lo.company}` : ""}`;
  return pay
    ? `💰 Pago estimado: ${pay.label}. ¿Preguntas sobre el financiamiento? ${who} (NMLS #${lo.nmls}) le ayuda a obtener su preaprobación rápido.`
    : `💰 ¿Preguntas sobre el financiamiento? ${who} (NMLS #${lo.nmls}) le ayuda a obtener su preaprobación rápido.`;
}

function buildCaptionsEs(l: Listing, lo: LoanOfficer, link = l.listingUrl): Caption[] {
  const headline = HEADLINES_ES[l.status];
  const stats = statsLine(l, " | ");
  const oh = formatOpenHouse(l);
  const fin = financingLineEs(l, lo);
  const highlights = l.highlights.slice(0, 4).map((h) => `✔️ ${h}`).join("\n");
  const pay = paymentInfo(l, lo);
  const c = activeConcession(l);
  const credit = c ? `🎁 ${concessionSentence(c)} ¡Pregúnteme cómo funciona!` : null;
  const plain = headline.replace(/^\S+\s/, "");

  const instagram = [
    `${headline} 📍 ${streetLine(l)}, ${l.city}`,
    "",
    `${formatPrice(l.price)}${stats ? ` | ${stats}` : ""}`,
    oh ? `\n🗓️ ${oh}` : null,
    highlights ? `\n${highlights}` : null,
    credit ? `\n${credit}` : null,
    "",
    callToActionEs(l),
    fin ? `\n${fin}` : null,
    pay ? `\n${pay.disclaimer}` : null,
    "",
    hashtagsEs(l),
  ]
    .filter((x) => x != null)
    .join("\n");

  // The listing description comes from the MLS in English, so the Spanish post uses its own line.
  const facebook = [
    `${headline}: ${fullAddress(l)}`,
    "",
    `No se pierda esta casa${stats ? ` de ${stats.toLowerCase()}` : ""} en ${l.city}, a un precio de ${formatPrice(l.price)}.`,
    oh ? `\nLo esperamos en la casa abierta el ${oh}.` : null,
    highlights ? `\n${highlights}` : null,
    credit ? `\n${credit}` : null,
    link ? `\nTodos los detalles y fotos: ${link}` : null,
    "",
    callToActionEs(l),
    fin ? `\n${fin}` : null,
    pay ? `\n${pay.disclaimer}` : null,
  ]
    .filter((x) => x != null)
    .join("\n");

  const linkedin = [
    `${plain.charAt(0) + plain.slice(1).toLowerCase()} en ${l.city}: ${streetLine(l)}`,
    "",
    `${formatPrice(l.price)}${stats ? ` · ${stats}` : ""}`,
    "",
    l.status === "just-sold"
      ? `Orgulloso de haber logrado esta venta junto con ${lo.name} de ${lo.company}. Si usted o alguien que conoce está pensando en mudarse, con gusto le ayudo.`
      : `Orgulloso de trabajar con ${lo.name} de ${lo.company} en el financiamiento de esta propiedad. Si conoce a alguien que busca casa en ${l.city}, le agradezco la recomendación.`,
    link ? `\n${link}` : null,
  ]
    .filter((x) => x != null)
    .join("\n");

  const text = [
    `${plain.charAt(0) + plain.slice(1).toLowerCase()}: ${streetLine(l)}, ${cityLine(l)}, ${formatPrice(l.price)}${stats ? ` (${stats})` : ""}.`,
    oh ? `Casa abierta el ${oh}.` : null,
    c ? concessionSentence(c) : null,
    link ? `Detalles: ${link}` : null,
    l.status !== "just-sold" ? "¿Le gustaría verla? ¡Contésteme y le agendo una visita!" : null,
  ]
    .filter(Boolean)
    .join(" ");

  return [
    { id: "instagram", label: "Instagram", text: instagram },
    { id: "facebook", label: "Facebook", text: facebook },
    { id: "linkedin", label: "LinkedIn", text: linkedin },
    { id: "text", label: "Mensaje de texto", text },
  ].map((c) => ({ ...c, text: c.text.replace(/\n{3,}/g, "\n\n").trim() }));
}
