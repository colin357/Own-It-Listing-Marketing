import { getKit } from "@/lib/listings";
import { buyerPagePath, originFromRequest } from "@/lib/site";
import { assetFilename, renderAssets } from "@/lib/render/render";
import { pngToLetterPdf } from "@/lib/render/pdf";
import { ASSETS, assetsFor, isAssetName, isPrintAsset } from "@/lib/render/templates";
import { parseLang } from "@/lib/lang";

// Images are cached at the CDN; the kit page appends ?v=<updatedAt> so edits bust the cache.
const CACHE = "public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400";
// When the listing photos couldn't be fetched, the graphic falls back to no photo; don't keep that for a week.
const SHORT_CACHE = "public, max-age=60, s-maxage=60";

export async function GET(req: Request, ctx: RouteContext<"/l/[slug]/assets/[file]">) {
  const { slug, file } = await ctx.params;
  const match = /^([a-z]+)\.(png|pdf)$/.exec(file);
  if (!match || !isAssetName(match[1])) return new Response("Not found", { status: 404 });
  const [, name, ext] = match;
  if (ext === "pdf" && !isPrintAsset(name)) return new Response("Not found", { status: 404 });

  const kit = await getKit(slug);
  if (!kit || !assetsFor(kit.listing, kit.lo).includes(name)) return new Response("Not found", { status: 404 });

  const params = new URL(req.url).searchParams;
  const download = params.has("download");
  const lang = parseLang(params.get("lang"));
  const filename = assetFilename(kit.listing, name, lang).replace(/\.png$/, `.${ext}`);
  const disposition = `${download ? "attachment" : "inline"}; filename="${filename}"`;

  const rendered = await renderAssets(kit.listing, kit.lo, [name], originFromRequest(req) + buyerPagePath(slug), undefined, lang);
  const [image] = rendered;
  const cache = rendered.photosFailed ? SHORT_CACHE : CACHE;
  if (ext === "png") {
    return new Response(image.body, {
      headers: { "Content-Type": "image/png", "Cache-Control": cache, "Content-Disposition": disposition },
    });
  }
  const pdf = await pngToLetterPdf(await image.arrayBuffer(), `${ASSETS[name].label} – ${kit.listing.address}`);
  return new Response(Buffer.from(pdf), {
    headers: { "Content-Type": "application/pdf", "Cache-Control": cache, "Content-Disposition": disposition },
  });
}
