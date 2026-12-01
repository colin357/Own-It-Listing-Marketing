import type { Metadata } from "next";
import { SiteFooter, SiteHeader } from "@/components/site/SiteChrome";
import { SignupForm } from "./SignupForm";
import "../site.css";

export const metadata: Metadata = { title: "Sign up · Listing Kits" };
export const dynamic = "force-dynamic";

export default function SignupPage() {
  return (
    <div className="site">
      <SiteHeader />
      <main className="wrap signup">
        <div className="signup-copy">
          <p className="eyebrow">Free</p>
          <h1 className="display display-md">Get your listing kits</h1>
          <p className="lead muted">
            Tell us who you are. Then our team gets your headshot and logo and sets up your agents.
          </p>
          <ul className="signup-points">
            <li>Kits for every new listing by your agents, plus any listing you choose</li>
            <li>We set up your agents and service area for you</li>
            <li>No card, no cost</li>
          </ul>
        </div>
        <div className="signup-form">
          <SignupForm />
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
