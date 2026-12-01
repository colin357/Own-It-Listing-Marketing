"use client";

import { useActionState } from "react";
import { signupAction, type SignupState } from "./actions";
import { trackMeta } from "@/components/site/MetaPixel";

export function SignupForm() {
  const [state, action, pending] = useActionState<SignupState, FormData>(signupAction, {});
  const v = state.values ?? {};
  const input = (name: string, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="site-field">
      <span>{label}</span>
      <input name={name} defaultValue={v[name] ?? ""} {...props} />
    </label>
  );
  return (
    <form action={action} onSubmit={() => trackMeta("Lead")} className="site-form" key={state.values ? JSON.stringify(state.values) : "initial"}>
      {state.issues?.length ? (
        <div className="site-alert" role="alert">
          {state.issues.map((i) => (
            <p key={i}>{i}</p>
          ))}
        </div>
      ) : null}
      {state.notice ? <div className="site-note">{state.notice}</div> : null}
      <div className="site-grid">
        {input("name", "Full name", { required: true, autoComplete: "name" })}
        {input("email", "Email", { required: true, type: "email", autoComplete: "email" })}
        {input("phone", "Mobile phone", { type: "tel", autoComplete: "tel" })}
        {input("title", "Title", { placeholder: "Senior Loan Officer" })}
        {input("company", "Company", { required: true, autoComplete: "organization" })}
        {input("nmls", "Your NMLS #", { required: true, inputMode: "numeric" })}
        {input("companyNmls", "Company NMLS #", { inputMode: "numeric" })}
      </div>
      <div className="site-form-actions">
        <button className="pill pill-lg" type="submit" disabled={pending}>
          {pending ? "Setting up your account…" : "Create my account"}
        </button>
      </div>
    </form>
  );
}
