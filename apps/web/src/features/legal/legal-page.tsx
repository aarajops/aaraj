import Link from "next/link";
import type { PublicStorefrontSettings } from "@aaraj/contracts";

export const LEGAL_LAST_UPDATED = "7 December 2026";

export const legalPages = [
  { href: "/privacy-policy", label: "Privacy Policy" },
  { href: "/cookie-policy", label: "Cookie Policy" },
  { href: "/refund-policy", label: "Refund Policy" },
  { href: "/terms-and-conditions", label: "Terms & Conditions" },
] as const;

export function LegalPage({
  title,
  intro,
  children,
}: Readonly<{
  title: string;
  intro: React.ReactNode;
  children: React.ReactNode;
}>) {
  return (
    <main className="flex-1 bg-background px-5 py-10 text-foreground sm:py-14">
      <article className="mx-auto max-w-2xl text-sm leading-6">
        <header className="border-b border-border pb-6">
          <h1 className="text-3xl font-medium tracking-tight">{title}</h1>
          <p className="mt-2 text-muted-foreground">
            Last updated: {LEGAL_LAST_UPDATED}
          </p>
          <div className="mt-4 grid gap-3">{intro}</div>
        </header>
        <div className="grid gap-8 py-6 [&_a]:font-medium [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-4 [&_li]:mt-1 [&_ul]:list-disc [&_ul]:pl-5">
          {children}
        </div>
        <nav
          aria-label="Legal pages"
          className="border-t border-border pt-6 text-muted-foreground"
        >
          <ul className="flex flex-wrap gap-x-4 gap-y-2">
            {legalPages.map(({ href, label }) => (
              <li key={href}>
                <Link className="hover:text-foreground" href={href}>
                  {label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </article>
    </main>
  );
}

export function LegalSection({
  title,
  children,
}: Readonly<{ title: string; children: React.ReactNode }>) {
  return (
    <section className="grid gap-3">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export function LegalContact({
  settings,
}: Readonly<{
  settings: Pick<
    PublicStorefrontSettings,
    "siteName" | "supportEmail" | "supportPhone" | "businessAddress"
  >;
}>) {
  const hasContact =
    settings.supportEmail || settings.supportPhone || settings.businessAddress;
  if (!hasContact) {
    return (
      <p>
        Contact {settings.siteName} through the details shown in the footer of
        this website.
      </p>
    );
  }

  return (
    <address className="grid gap-1 not-italic">
      <span className="font-medium">{settings.siteName}</span>
      {settings.businessAddress && (
        <span className="whitespace-pre-line">{settings.businessAddress}</span>
      )}
      {settings.supportEmail && (
        <span>
          Email:{" "}
          <a href={`mailto:${settings.supportEmail}`}>
            {settings.supportEmail}
          </a>
        </span>
      )}
      {settings.supportPhone && (
        <span>
          Phone:{" "}
          <a href={`tel:${settings.supportPhone}`}>{settings.supportPhone}</a>
        </span>
      )}
    </address>
  );
}
