/**
 * English / Spanish for the listing kit materials (graphics, flyers, captions
 * and emails). The kit page passes ?lang=es; everything rendered inside
 * withLang("es", ...) picks the Spanish wording through tr().
 *
 * The language rides on AsyncLocalStorage so the many small text helpers
 * (format.ts, mortgage.ts, concessions.ts) don't each need a new argument.
 * Next.js puts AsyncLocalStorage on globalThis on the server; in the browser
 * there is none and everything stays English, so this file is safe to import
 * from client code (the seller incentive calculator uses concessions.ts).
 */

export type Lang = "en" | "es";

export function parseLang(v: unknown): Lang {
  return v === "es" ? "es" : "en";
}

interface Store {
  run<T>(store: Lang, fn: () => T): T;
  getStore(): Lang | undefined;
}

let made: Store | null | undefined;
function als(): Store | null {
  if (made === undefined) {
    const ALS = (globalThis as { AsyncLocalStorage?: new () => Store }).AsyncLocalStorage;
    made = ALS ? new ALS() : null;
  }
  return made;
}

/** Run `fn` (and everything it awaits) in `lang`. */
export function withLang<T>(lang: Lang, fn: () => T): T {
  const store = als();
  return store ? store.run(lang, fn) : fn();
}

export function currentLang(): Lang {
  return als()?.getStore() ?? "en";
}

export function isEs(): boolean {
  return currentLang() === "es";
}

/** The English or Spanish wording, by the current language. */
export function tr(en: string, es: string): string {
  return isEs() ? es : en;
}

/** "en-US" or "es-US", for dates. */
export function locale(): string {
  return isEs() ? "es-US" : "en-US";
}
