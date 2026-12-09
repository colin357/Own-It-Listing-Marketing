import { createHmac, timingSafeEqual } from "node:crypto";
import { findByEmail } from "@/lib/accounts";
import { accountPath } from "@/lib/loLinks";
import { originFromRequest } from "@/lib/site";

/**
 * Hand-off from the Own It client portal's "Marketing Kits" tab.
 *
 *   GET /go/portal?email=<loan officer email>&exp=<unix seconds>&sig=<sig>
 *
 * sig = base64url(HMAC-SHA256(PORTAL_LINK_SECRET, "<email lowercased>|<exp>")).
 * The portal signs the link at click time with a short expiry, so a copied
 * link stops working after a few minutes. A valid link for a known email
 * lands on that loan officer's account page; anything else goes to /login,
 * where they can ask for their sign-in link.
 */
export const dynamic = "force-dynamic";

const MAX_AHEAD_SECONDS = 15 * 60;

function validSig(email: string, exp: string, sig: string): boolean {
  const secret = process.env.PORTAL_LINK_SECRET;
  if (!secret || !email || !/^\d+$/.test(exp) || !sig) return false;
  const now = Math.floor(Date.now() / 1000);
  const e = Number(exp);
  if (e < now || e > now + MAX_AHEAD_SECONDS) return false;
  const expected = createHmac("sha256", secret).update(`${email}|${exp}`).digest("base64url");
  const a = Buffer.from(expected);
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const origin = originFromRequest(req);
  const login = Response.redirect(`${origin}/login`, 302);
  const email = (url.searchParams.get("email") ?? "").trim().toLowerCase();
  if (!validSig(email, url.searchParams.get("exp") ?? "", url.searchParams.get("sig") ?? "")) return login;

  try {
    const [lo] = await findByEmail(email);
    const path = lo ? accountPath(lo.slug) : null;
    return path ? Response.redirect(`${origin}${path}`, 302) : login;
  } catch (err) {
    console.error("Portal hand-off failed", err);
    return login;
  }
}
