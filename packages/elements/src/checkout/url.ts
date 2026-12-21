import { embedPathPrefix, resolveAppBase, type CheckoutMode } from "./hosts.js";

/**
 * What to check out. A discriminated union so the invalid combinations — a
 * token *and* an invoice, or neither — are a type error rather than a 404 the
 * buyer discovers.
 *
 * `linkToken` is one product and needs no server call per purchase; `invoiceId`
 * is a cart or a custom amount and comes from `infi.checkout()` on your server.
 */
export type EmbedSource =
  /**
   * Just the `plink_…` token of a payment link. The shortest form, and the one
   * to prefer: the token is globally unique and identifies the merchant on its
   * own, so nothing else is needed.
   */
  | { readonly linkToken: string; readonly slug?: string; readonly invoiceId?: never; readonly href?: never }
  /**
   * An invoice your server already created, plus your tenant slug. The slug is
   * required here and cannot be dropped the way it can for a link: an invoice
   * id is a per-tenant uuid, so it does not identify the merchant by itself.
   */
  | { readonly slug: string; readonly invoiceId: string; readonly linkToken?: never; readonly href?: never }
  /** The URL `links.create()` handed you, verbatim. Slug and token are read from it. */
  | { readonly href: string; readonly slug?: never; readonly linkToken?: never; readonly invoiceId?: never };

/** Colors accepted for the theme knobs. */
export type ThemeOptions = {
  /** `#rgb` or `#rrggbb`. Anything else throws — an unvalidated color reaches
   *  a stylesheet, and a stylesheet is not a safe place for arbitrary text. */
  readonly backgroundColor?: string;
  readonly accentColor?: string;
};

export interface EmbedUrlOptions {
  readonly mode: CheckoutMode;
  /** Per-iframe id, echoed on every message so two embeds stay independent. */
  readonly embedId: string;
  /** The exact origin the child must target when it posts back. */
  readonly parentOrigin: string;
  /** Override the host — local development against the frontend on :4003. */
  readonly appUrl?: string;
  /**
   * BCP-47 tag. It must travel in the URL: the checkout's locale cookie is
   * `SameSite=Lax`, so it is never sent to a third-party iframe and the embed
   * would otherwise always fall back to `Accept-Language`.
   */
  readonly locale?: string;
  readonly theme?: "light" | "dark" | "system";
  readonly themeOptions?: ThemeOptions;
  readonly hidePrice?: boolean;
  readonly prefill?: {
    readonly email?: string;
    readonly name?: string;
    /** CPF or CNPJ. Pix on Asaas refuses a payer without one. */
    readonly taxId?: string;
    readonly phone?: string;
  };
}

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** A hosted-checkout URL: `{checkout host}(/sandbox)/{slug}/links|invoices/{id}`,
 *  or the dashboard's old `{app host}/pay(/sandbox)/…`, which merchants pasted
 *  before the checkout had its own host. Group 1 marks the old form. */
const HREF = /^(\/pay)?(?:\/sandbox)?\/([^/]+)\/(links|invoices)\/([^/?#]+)$/;

export class InvalidEmbedUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidEmbedUrlError";
  }
}

function requireNonEmpty(value: string | undefined, field: string): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) {
    // Fail loudly. Interpolating an empty slug produces a URL that 404s in the
    // buyer's face with nothing in the console to explain it.
    throw new InvalidEmbedUrlError(`${field} is required and was empty.`);
  }
  return trimmed;
}

function color(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (!HEX_COLOR.test(value.trim())) {
    throw new InvalidEmbedUrlError(
      `${field} must be a hex color like "#0f172a" or "#0f1"; got ${JSON.stringify(value)}.`,
    );
  }
  return value.trim();
}

/** Pull `{ slug, linkToken | invoiceId, appUrl }` out of a hosted-checkout URL.
 *  `appUrl` is the href's own origin only when it is the checkout host: an old
 *  `/pay/…` href names the dashboard, which now only redirects. */
export function parseCheckoutHref(href: string): {
  slug: string;
  linkToken?: string;
  invoiceId?: string;
  appUrl?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    throw new InvalidEmbedUrlError(`href is not a URL: ${JSON.stringify(href)}.`);
  }

  const match = HREF.exec(parsed.pathname);
  if (!match?.[2] || !match[4]) {
    throw new InvalidEmbedUrlError(
      `href must look like /{slug}/links/{token} or /{slug}/invoices/{id}; got ${parsed.pathname}.`,
    );
  }
  const slug = decodeURIComponent(match[2]);
  const id = decodeURIComponent(match[4]);
  const appUrl = match[1] ? undefined : parsed.origin;
  return match[3] === "links" ? { slug, linkToken: id, appUrl } : { slug, invoiceId: id, appUrl };
}

/**
 * Turn props into the iframe `src`. The single place a host is chosen, so the
 * one bug this repo has already shipped twice — a browser feature hardcoding a
 * production host and 404ing under a sandbox key — has one place to live.
 */
export function buildEmbedUrl(source: EmbedSource, options: EmbedUrlOptions): string {
  let slug: string;
  let linkToken: string | undefined;
  let invoiceId: string | undefined;
  let appUrl = options.appUrl;

  if ("href" in source && source.href !== undefined) {
    const parsed = parseCheckoutHref(source.href);
    slug = parsed.slug;
    linkToken = parsed.linkToken;
    invoiceId = parsed.invoiceId;
    // An explicit appUrl still wins, so a merchant can point a production href
    // at a local frontend without rewriting the string.
    appUrl = appUrl ?? parsed.appUrl;
  } else {
    linkToken = source.linkToken;
    invoiceId = source.invoiceId;
    // An invoice id is a per-tenant uuid and names no merchant, so the slug is
    // still mandatory there. A link token names its own.
    slug = invoiceId !== undefined
      ? requireNonEmpty(source.slug, "slug")
      : (source.slug ?? "").trim();
  }

  const base = resolveAppBase(options.mode, appUrl);
  const prefix = embedPathPrefix(options.mode);
  const enc = encodeURIComponent;

  let path: string;
  if (linkToken !== undefined) {
    const token = enc(requireNonEmpty(linkToken, "linkToken"));
    // With a slug, the tenant-scoped route; without one, the route that resolves
    // the merchant from the token alone. Both work — the second is one prop.
    path = slug ? `${prefix}/${enc(slug)}/links/${token}` : `${prefix}/links/${token}`;
  } else if (invoiceId !== undefined) {
    path = `${prefix}/${enc(slug)}/invoices/${enc(requireNonEmpty(invoiceId, "invoiceId"))}`;
  } else {
    throw new InvalidEmbedUrlError("Pass linkToken, invoiceId or href.");
  }

  const q = new URLSearchParams();
  q.set("embedId", requireNonEmpty(options.embedId, "embedId"));
  q.set("parentOrigin", requireNonEmpty(options.parentOrigin, "parentOrigin"));

  if (options.locale) q.set("locale", options.locale);
  if (options.theme) q.set("theme", options.theme);

  const bg = color(options.themeOptions?.backgroundColor, "themeOptions.backgroundColor");
  const accent = color(options.themeOptions?.accentColor, "themeOptions.accentColor");
  if (bg) q.set("bg", bg);
  if (accent) q.set("accent", accent);

  if (options.hidePrice) q.set("hidePrice", "1");

  // Prefill rides the URL because it must be present on first paint; the child
  // never echoes it back, and it is the merchant's own data about their own buyer.
  if (options.prefill?.email) q.set("email", options.prefill.email);
  if (options.prefill?.name) q.set("name", options.prefill.name);
  if (options.prefill?.taxId) q.set("taxId", options.prefill.taxId);
  if (options.prefill?.phone) q.set("phone", options.prefill.phone);

  return `${base}${path}?${q.toString()}`;
}
