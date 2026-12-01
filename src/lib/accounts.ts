import "server-only";
import { loanOfficers, locks, uniqueSlug } from "./store";
import { slugify } from "./format";
import { accountPath } from "./loLinks";
import { mailConfigured, sendMail } from "./mail";
import type { LoanOfficer } from "./types";
import { sendMetaEvent, type MetaClick } from "./metaCapi";

/**
 * Free self-signup. A loan officer fills in the signup form and their loan
 * officer record is created right away; they land on their account page and
 * get its link by email. Own It then loads their headshot, logo, agents and
 * areas.
 */

/** What the signup form collects. */
export interface SignupInput {
  name: string;
  email: string;
  phone?: string;
  title?: string;
  company: string;
  nmls: string;
  companyNmls?: string;
}

/** Creates the loan officer for a signup and sends the welcome emails. */
export async function createAccount(input: SignupInput, origin: string, click?: MetaClick): Promise<LoanOfficer> {
  const email = input.email.trim().toLowerCase();
  // A double-clicked submit creates one account, not two.
  const lock = await locks.acquire(`signup-${email}`, 30);
  if (!lock) {
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const [made] = await findByEmail(email);
      if (made) return made;
    }
  }
  try {
    const [existing] = await findByEmail(email);
    if (existing) return existing;
    const now = new Date().toISOString();
    const lo: LoanOfficer = {
      slug: await uniqueSlug(loanOfficers, slugify(input.name) || "loan-officer"),
      name: input.name,
      title: input.title,
      nmls: input.nmls,
      company: input.company,
      companyNmls: input.companyNmls,
      phone: input.phone,
      email: input.email.trim(),
      showPayments: true,
      signedUpAt: now,
      createdAt: now,
      updatedAt: now,
    };
    await loanOfficers.save(lo);
    await sendWelcome(lo, origin).catch((err) => console.error("Welcome email failed", err));
    await sendMetaEvent({
      name: "CompleteRegistration",
      id: `signup-${lo.slug}`,
      email: lo.email,
      phone: lo.phone,
      fullName: lo.name,
      url: `${origin}/signup`,
      click,
    });
    return lo;
  } finally {
    if (lock) await locks.release(`signup-${email}`, lock);
  }
}

/** Loan officers with this email (case-insensitive). */
export async function findByEmail(email: string): Promise<LoanOfficer[]> {
  const e = email.trim().toLowerCase();
  if (!e) return [];
  return (await loanOfficers.list()).filter((lo) => lo.email?.trim().toLowerCase() === e);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function emailShell(body: string): string {
  return `<div style="background:#f4f3f1;padding:32px 16px;font-family:Arial,Helvetica,sans-serif;color:#0a0a0a">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;padding:32px">
    <p style="margin:0 0 24px;text-align:center;font-family:'Arial Black',Arial,sans-serif;font-weight:900;font-size:22px;letter-spacing:-0.5px;line-height:1">OWN IT<br>SOCIAL</p>
    ${body}
  </div>
</div>`;
}

function button(href: string, label: string): string {
  return `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:24px 0"><tr><td style="background:#0a0a0a;border-radius:999px;padding:14px 28px"><a href="${esc(href)}" style="color:#ffffff;text-decoration:none;font-weight:bold;font-size:14px;letter-spacing:1px;text-transform:uppercase">${esc(label)}</a></td></tr></table>`;
}

/** Account link email: sent after signup and whenever someone asks to sign in. */
export async function sendAccountLink(lo: LoanOfficer, origin: string, welcome = false): Promise<string[]> {
  if (!lo.email) return ["No email address on file"];
  const link = `${origin}${accountPath(lo.slug)}`;
  const first = lo.name.split(/\s+/)[0];
  const body = welcome
    ? `<p style="font-size:16px;line-height:1.6;margin:0 0 14px">Hi ${esc(first)},</p>
    <p style="font-size:16px;line-height:1.6;margin:0 0 14px">Welcome to Listing Kits. Our team will reach out to get your headshot and logo and to set up the agents you work with and the areas you cover.</p>
    ${button(link, "Finish setup")}
    <p style="font-size:14px;line-height:1.6;margin:0 0 14px;color:#5b5b5b">Once your agents are set up, we check for their new listings every Monday and Thursday morning and email you each finished kit. You can build a kit for any listing yourself from your account page today.</p>
    <p style="font-size:14px;line-height:1.6;margin:0;color:#5b5b5b">Keep this email: the button is your private sign-in link.</p>`
    : `<p style="font-size:16px;line-height:1.6;margin:0 0 14px">Hi ${esc(first)},</p>
    <p style="font-size:16px;line-height:1.6;margin:0 0 14px">Here's your sign-in link for Listing Kits.</p>
    ${button(link, "Open my account")}
    <p style="font-size:14px;line-height:1.6;margin:0;color:#5b5b5b">If you didn't ask for this, you can ignore it.</p>`;
  return sendMail([
    { to: [lo.email], subject: welcome ? "Welcome to Listing Kits: finish your setup" : "Your Listing Kits sign-in link", html: emailShell(body) },
  ]);
}

async function sendWelcome(lo: LoanOfficer, origin: string) {
  if (!mailConfigured()) return;
  const errors = await sendAccountLink(lo, origin, true);
  if (errors.length) console.error(errors.join("; "));
  // Let the team know someone signed up.
  const notify = process.env.SIGNUP_NOTIFY_EMAIL || process.env.MAIL_FROM;
  if (notify)
    await sendMail([
      {
        to: [notify],
        subject: `New Listing Kits signup: ${lo.name}`,
        html: emailShell(
          `<p style="font-size:15px;line-height:1.6">${esc(lo.name)}${lo.title ? `, ${esc(lo.title)}` : ""}<br>${esc(lo.company)} · NMLS #${esc(lo.nmls)}<br>${esc(lo.email ?? "")}${lo.phone ? ` · ${esc(lo.phone)}` : ""}</p><p style="font-size:15px;line-height:1.6">Signed up for free. Load their headshot, logo, agents and areas to start their kits.</p>${button(`${origin}/admin/loan-officers`, "Open admin")}`,
        ),
      },
    ]);
}
