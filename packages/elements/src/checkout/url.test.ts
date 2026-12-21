import { describe, expect, it } from "vitest";
import { buildEmbedUrl, InvalidEmbedUrlError, parseCheckoutHref } from "./url.js";

const base = { mode: "sandbox" as const, embedId: "inf_emb_1", parentOrigin: "https://shop.acme.com" };

describe("buildEmbedUrl", () => {
  it("uses the checkout host AND the sandbox path prefix", () => {
    const url = new URL(buildEmbedUrl({ slug: "acme", linkToken: "plink_abc" }, base));
    // One checkout host serves both modes; the prefix picks which API it
    // talks to. Getting it wrong is the bug this repo already shipped (audit #3).
    expect(url.origin).toBe("https://pay.beinfi.com");
    expect(url.pathname).toBe("/embed/sandbox/acme/links/plink_abc");
  });

  it("uses the checkout host and the bare prefix for live", () => {
    const url = new URL(buildEmbedUrl({ slug: "acme", linkToken: "plink_abc" }, { ...base, mode: "live" }));
    expect(url.origin).toBe("https://pay.beinfi.com");
    expect(url.pathname).toBe("/embed/acme/links/plink_abc");
  });

  it("falls back to the slug-less route rather than interpolating a blank slug", () => {
    // Audit #11's lesson is "never build a URL that 404s silently", and this
    // honours it: with a token, no slug means the route that resolves the
    // merchant from the token — a working URL, not a broken one. A merchant
    // whose INFI_TENANT_SLUG is unset gets a checkout, not a 404.
    const url = new URL(buildEmbedUrl({ slug: "  ", linkToken: "plink_abc" }, base));
    expect(url.pathname).toBe("/embed/sandbox/links/plink_abc");
  });

  it("throws on an empty link token", () => {
    expect(() => buildEmbedUrl({ slug: "acme", linkToken: "" }, base)).toThrow(InvalidEmbedUrlError);
  });

  it("builds the invoice (cart) form", () => {
    const url = new URL(buildEmbedUrl({ slug: "acme", invoiceId: "inv_1" }, base));
    expect(url.pathname).toBe("/embed/sandbox/acme/invoices/inv_1");
  });

  it("carries embedId and parentOrigin so the child can target its reply", () => {
    const url = new URL(buildEmbedUrl({ slug: "acme", linkToken: "plink_abc" }, base));
    expect(url.searchParams.get("embedId")).toBe("inf_emb_1");
    expect(url.searchParams.get("parentOrigin")).toBe("https://shop.acme.com");
  });

  it("passes locale in the URL, because the locale cookie is SameSite=Lax", () => {
    const url = new URL(buildEmbedUrl({ slug: "acme", linkToken: "p" }, { ...base, locale: "pt-BR" }));
    expect(url.searchParams.get("locale")).toBe("pt-BR");
  });

  it("rejects a non-hex accent colour rather than passing it to a stylesheet", () => {
    expect(() =>
      buildEmbedUrl({ slug: "acme", linkToken: "p" }, {
        ...base,
        themeOptions: { accentColor: "red; background: url(evil)" },
      }),
    ).toThrow(/hex color/);
  });

  it("accepts both hex shorthands", () => {
    const url = new URL(
      buildEmbedUrl({ slug: "acme", linkToken: "p" }, {
        ...base,
        themeOptions: { accentColor: "#0f1", backgroundColor: "#0f172a" },
      }),
    );
    expect(url.searchParams.get("accent")).toBe("#0f1");
    expect(url.searchParams.get("bg")).toBe("#0f172a");
  });

  it("escapes a slug that would otherwise break out of the path", () => {
    const url = new URL(buildEmbedUrl({ slug: "a/../b", linkToken: "p" }, base));
    expect(url.pathname).toBe("/embed/sandbox/a%2F..%2Fb/links/p");
  });

  it("takes the whole hosted URL as one prop, on the host it names", () => {
    const url = new URL(
      buildEmbedUrl({ href: "http://localhost:3010/acme/links/plink_xyz" }, { ...base, mode: "live" }),
    );
    expect(url.origin).toBe("http://localhost:3010");
    expect(url.pathname).toBe("/embed/acme/links/plink_xyz");
  });

  it("frames the checkout host for an href from the dashboard's old /pay pages", () => {
    // app.beinfi.com/pay/… only redirects now: framing it would load the
    // checkout from another origin than the one the messages are checked against.
    for (const [href, mode, path] of [
      ["https://app.beinfi.com/pay/acme/links/plink_xyz", "live", "/embed/acme/links/plink_xyz"],
      ["https://sandbox.beinfi.com/pay/sandbox/acme/links/plink_xyz", "sandbox", "/embed/sandbox/acme/links/plink_xyz"],
    ] as const) {
      const url = new URL(buildEmbedUrl({ href }, { ...base, mode }));
      expect(url.origin).toBe("https://pay.beinfi.com");
      expect(url.pathname).toBe(path);
    }
  });

  it("lets an explicit appUrl beat the host in the href, for local dev", () => {
    const url = new URL(
      buildEmbedUrl(
        { href: "https://app.beinfi.com/pay/acme/links/plink_xyz" },
        { ...base, mode: "live", appUrl: "http://localhost:4003" },
      ),
    );
    expect(url.origin).toBe("http://localhost:4003");
  });
});

describe("parseCheckoutHref", () => {
  it("reads slug and token out of a link URL", () => {
    expect(parseCheckoutHref("https://pay.beinfi.com/acme/links/plink_1")).toEqual({
      slug: "acme",
      linkToken: "plink_1",
      appUrl: "https://pay.beinfi.com",
    });
  });

  it("reads the old /pay form without trusting its host", () => {
    expect(parseCheckoutHref("https://app.beinfi.com/pay/acme/links/plink_1")).toEqual({
      slug: "acme",
      linkToken: "plink_1",
      appUrl: undefined,
    });
  });

  it("reads the sandbox path form too", () => {
    for (const href of [
      "https://pay.beinfi.com/sandbox/acme/invoices/inv_9",
      "https://app-sandbox.beinfi.com/pay/sandbox/acme/invoices/inv_9",
    ]) {
      const parsed = parseCheckoutHref(href);
      expect(parsed.slug).toBe("acme");
      expect(parsed.invoiceId).toBe("inv_9");
    }
  });

  it("refuses a URL that is not a checkout URL", () => {
    expect(() => parseCheckoutHref("https://app.beinfi.com/dashboard")).toThrow(InvalidEmbedUrlError);
  });

  it("refuses a non-URL", () => {
    expect(() => parseCheckoutHref("plink_1")).toThrow(InvalidEmbedUrlError);
  });
});

describe("a link token on its own", () => {
  it("builds the slug-less route", () => {
    // The token is globally unique and carries its own tenant, so the slug is
    // a scoping check rather than a lookup key — and it can be dropped.
    const url = new URL(buildEmbedUrl({ linkToken: "plink_abc" }, base));
    expect(url.pathname).toBe("/embed/sandbox/links/plink_abc");
  });

  it("builds it for live too", () => {
    const url = new URL(buildEmbedUrl({ linkToken: "plink_abc" }, { ...base, mode: "live" }));
    expect(url.pathname).toBe("/embed/links/plink_abc");
  });

  it("still uses the tenant-scoped route when a slug is given", () => {
    const url = new URL(buildEmbedUrl({ linkToken: "plink_abc", slug: "acme" }, base));
    expect(url.pathname).toBe("/embed/sandbox/acme/links/plink_abc");
  });

  it("treats a blank slug as absent rather than interpolating it", () => {
    const url = new URL(buildEmbedUrl({ linkToken: "plink_abc", slug: "   " }, base));
    expect(url.pathname).toBe("/embed/sandbox/links/plink_abc");
  });

  it("still refuses an empty token", () => {
    expect(() => buildEmbedUrl({ linkToken: "" }, base)).toThrow(InvalidEmbedUrlError);
  });

  it("still requires a slug for an invoice, which names no merchant", () => {
    // An invoice id is a per-tenant uuid: dropping the slug here would be a
    // route that cannot resolve.
    expect(() =>
      buildEmbedUrl({ slug: "", invoiceId: "inv_1" } as never, base),
    ).toThrow(/slug/);
  });
});
