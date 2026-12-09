import "server-only";
import { ImageResponse } from "next/og";
import type { Listing, LoanOfficer } from "../types";
import { graphicColors } from "../format";
import { paymentOptions, programOptions } from "../mortgage";
import { inlineHeadshot, inlineImage, loadFonts, qrDataUrl } from "./resources";
import { ASSETS, type AssetName, type RenderData } from "./templates";
import { withLang, type Lang } from "../lang";

async function buildRenderData(
  listing: Listing,
  lo: LoanOfficer,
  listingLink?: string,
): Promise<RenderData & { photosFailed: boolean }> {
  const colors = graphicColors(lo);
  const [photos, loHeadshot, agentHeadshot, logo, applyQr, listingQr] = await Promise.all([
    // Fetch a couple of spares so a broken URL doesn't leave a slot empty.
    Promise.all(listing.photos.slice(0, 6).map((url) => inlineImage(url))),
    inlineHeadshot(lo.headshotUrl, lo.headshotCrop),
    inlineImage(listing.agent.headshotUrl, 400),
    inlineImage(lo.logoUrl, 600),
    lo.applyUrl ? qrDataUrl(lo.applyUrl) : null,
    listingLink ? qrDataUrl(listingLink) : null,
  ]);
  const usable = photos.filter((p): p is string => !!p).slice(0, 4);
  return {
    listing,
    lo,
    photos: usable.length ? usable : [null],
    photosFailed: listing.photos.length > 0 && usable.length === 0,
    loHeadshot,
    agentHeadshot,
    logo,
    applyQr,
    listingQr,
    ...colors,
    payments: paymentOptions(listing, lo),
    programs: programOptions(listing, lo),
  };
}

/**
 * Render several assets for one listing, sharing fetched photos/fonts.
 * The flyer's "View listing" QR opens `listingLink` (the buyer page), else the MLS / Zillow link.
 * `lang` "es" renders the Spanish wording (see lang.ts).
 */
export function renderAssets(
  listing: Listing,
  lo: LoanOfficer,
  names: AssetName[],
  listingLink = listing.listingUrl,
  headers?: Record<string, string>,
  lang: Lang = "en",
): Promise<Response[] & { photosFailed: boolean }> {
  return withLang(lang, async () => {
    const [data, fonts] = await Promise.all([buildRenderData(listing, lo, listingLink), loadFonts()]);
    const images = names.map((name) => {
      const a = ASSETS[name];
      return new ImageResponse(a.render(data), { width: a.width, height: a.height, fonts, headers });
    });
    // Read each image to the end here, inside withLang, so the whole render
    // (which runs lazily as the body is read) sees the language.
    const done = await Promise.all(
      images.map(async (img) => new Response(await img.arrayBuffer(), { status: img.status, headers: img.headers })),
    );
    // The listing has photos but none could be fetched (photo host slow or down):
    // callers should not cache this render for long.
    return Object.assign(done, { photosFailed: data.photosFailed });
  });
}

export function assetFilename(listing: Listing, name: AssetName, lang: Lang = "en"): string {
  return `${listing.slug}-${name}${lang === "es" ? "-es" : ""}.png`;
}
