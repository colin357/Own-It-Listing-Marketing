"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { siteUrl } from "@/lib/site";
import { createAccount, findByEmail, sendAccountLink, type SignupInput } from "@/lib/accounts";
import { accountPath } from "@/lib/loLinks";
import { CONTACT_EMAIL } from "@/lib/plan";
import { countToday } from "@/lib/store";

export interface SignupState {
  issues?: string[];
  notice?: string;
  values?: Record<string, string>;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function signupAction(_prev: SignupState, fd: FormData): Promise<SignupState> {
  const v = (k: string) => String(fd.get(k) ?? "").trim();
  const values = Object.fromEntries(["name", "email", "phone", "title", "company", "nmls", "companyNmls"].map((k) => [k, v(k)]));
  const issues: string[] = [];
  if (!values.name) issues.push("Enter your full name.");
  if (!EMAIL.test(values.email)) issues.push("Enter a valid email address.");
  if (!values.company) issues.push("Enter your company.");
  if (!/^\d{3,10}$/.test(values.nmls.replace(/\D/g, ""))) issues.push("Enter your NMLS # (numbers only).");
  if (issues.length) return { issues, values };

  const site = await siteUrl();
  const [existing] = await findByEmail(values.email);
  if (existing) {
    if ((await countToday(`login:${values.email.toLowerCase()}`)) <= 5) await sendAccountLink(existing, site);
    return { notice: "You already have an account. We just emailed your sign-in link.", values };
  }

  const click = await metaClick();
  // Signup is free now, so cap how many accounts one connection can make in a day.
  if (click.ip && (await countToday(`signup-ip:${click.ip}`)) > 10)
    return { issues: [`Too many signups from here today. Email ${CONTACT_EMAIL} and we'll set you up.`], values };

  const input: SignupInput = {
    name: values.name,
    email: values.email,
    phone: values.phone || undefined,
    title: values.title || undefined,
    company: values.company,
    nmls: values.nmls.replace(/\D/g, ""),
    companyNmls: values.companyNmls.replace(/\D/g, "") || undefined,
  };
  let path: string | null;
  try {
    const lo = await createAccount(input, site, click);
    path = accountPath(lo.slug);
  } catch (err) {
    console.error("Signup failed", err);
    return { issues: ["We couldn't create your account. Try again in a minute."], values };
  }
  if (!path) return { notice: "You're signed up. We just emailed your sign-in link.", values };
  redirect(`${path}?welcome=1`);
}

/** Meta ad-click cookies and browser details, so the signup can be credited to the ad that brought them. */
async function metaClick() {
  const c = await cookies();
  const h = await headers();
  return {
    fbp: c.get("_fbp")?.value,
    fbc: c.get("_fbc")?.value,
    ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined,
    ua: h.get("user-agent") ?? undefined,
  };
}
