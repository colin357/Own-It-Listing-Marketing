import { blobMode, handleBrowserUpload } from "@/lib/blob";
import { listings } from "@/lib/store";
import { fullAddress } from "@/lib/format";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * GET /l/<slug>/photos: the listing's photos, full size, on one page. This is
 * the "Photos" link in the Google Sheet (src/lib/sheet.ts); it shows whatever
 * the kit has now, so photos that load after the row was added still appear.
 */
export async function GET(_req: Request, ctx: RouteContext<"/l/[slug]/photos">) {
  const { slug } = await ctx.params;
  const listing = await listings.get(slug);
  if (!listing) return new Response("Not found", { status: 404 });
  const title = esc(fullAddress(listing));
  const photos = listing.photos.filter((u) => /^https?:\/\//i.test(u));
  const body = photos.length
    ? photos
        .map(
          (u, i) =>
            `<figure><a href="${esc(u)}" target="_blank" rel="noreferrer"><img src="${esc(u)}" alt="Photo ${i + 1}" loading="lazy"></a><figcaption><a href="${esc(u)}" download>Photo ${i + 1}</a></figcaption></figure>`,
        )
        .join("")
    : `<p>No photos yet. They usually load within a day of the kit being made.</p>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Photos: ${title}</title><style>body{margin:0;padding:16px;font-family:Montserrat,Arial,sans-serif;background:#F4F3F1;color:#0A0A0A}h1{font-size:20px;margin:0 0 4px}p{margin:0 0 16px;color:#555}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}figure{margin:0;background:#fff;border-radius:8px;overflow:hidden}img{display:block;width:100%;aspect-ratio:4/3;object-fit:cover}figcaption{padding:8px 10px;font-size:13px}a{color:inherit}</style></head><body><h1>${title}</h1><p>${photos.length} photo${photos.length === 1 ? "" : "s"} · <a href="/l/${esc(slug)}">Listing kit</a></p><main>${body}</main></body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

/**
 * Upload tokens for the agent's own photos, for kits created without any
 * (e.g. detected listings whose photos couldn't be found). Only open while
 * the listing has no photos, so a shared link can't be used to swap them later.
 */
export async function POST(req: Request, ctx: RouteContext<"/l/[slug]/photos">) {
  if (!blobMode())
    return Response.json({ error: "Photo uploads aren't set up yet." }, { status: 501 });
  const { slug } = await ctx.params;
  const listing = await listings.get(slug);
  if (!listing) return Response.json({ error: "Not found" }, { status: 404 });
  if (listing.photos.length) return Response.json({ error: "This listing already has photos." }, { status: 409 });
  try {
    return Response.json(
      await handleBrowserUpload(req, (pathname) => {
        if (!pathname.startsWith(`listings/${slug}/`)) throw new Error("Invalid upload path");
      }),
    );
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
