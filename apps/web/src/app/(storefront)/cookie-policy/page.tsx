import type { Metadata } from "next";
import Link from "next/link";
import {
  LegalContact,
  LegalPage,
  LegalSection,
} from "@/features/legal/legal-page";
import { getPublicStorefrontSettings } from "@/features/storefront/storefront-settings";

export const metadata: Metadata = {
  title: "Cookie Policy",
  description:
    "The cookies and similar technologies used on the AARAJ website.",
};

const essentialCookies = [
  {
    name: "aaraj_guest_cart",
    purpose: "Remembers the items in your cart when you aren't signed in.",
    duration: "7 days",
  },
  {
    name: "aaraj_order_attempt_…",
    purpose:
      "Stops the same order being placed twice if checkout is submitted again.",
    duration: "Until you close your browser",
  },
  {
    name: "aaraj_order_…",
    purpose: "Lets you view an order you placed as a guest on this device.",
    duration: "Until you close your browser",
  },
  {
    name: "Sign-in session cookie",
    purpose: "Keeps you signed in to your account.",
    duration: "Until you sign out or the session expires",
  },
];

// Names, purposes and types from Microsoft's official Clarity cookie list:
// https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-cookies
const clarityCookies = [
  {
    name: "_clck",
    purpose:
      "Persists the Clarity user ID and preferences, unique to this site.",
    type: "First-party",
  },
  {
    name: "_clsk",
    purpose:
      "Connects multiple page views by a user into a single Clarity session recording.",
    type: "First-party",
  },
  {
    name: "CLID",
    purpose:
      "Identifies the first time Clarity saw this user on any site using Clarity.",
    type: "Third-party",
  },
  {
    name: "ANONCHK",
    purpose:
      "Indicates whether MUID is transferred to ANID, a cookie used for advertising. Clarity doesn't use ANID, so this is always set to 0.",
    type: "Third-party",
  },
  {
    name: "MR",
    purpose: "Indicates whether to refresh MUID.",
    type: "Third-party",
  },
  {
    name: "MUID",
    purpose:
      "Identifies unique web browsers visiting Microsoft sites. Used for advertising, site analytics and other operational purposes.",
    type: "Third-party",
  },
  {
    name: "SM",
    purpose: "Used in synchronizing the MUID across Microsoft domains.",
    type: "Third-party",
  },
];

export default async function CookiePolicyPage() {
  const settings = await getPublicStorefrontSettings();
  const store = settings.siteName;

  return (
    <LegalPage
      intro={
        <p>
          Cookies are small files a website stores in your browser. This page
          lists the cookies and similar technologies used on the {store} website
          and what they do. For how we handle personal information, see our{" "}
          <Link href="/privacy-policy">Privacy Policy</Link>.
        </p>
      }
      title="Cookie Policy"
    >
      <LegalSection title="Essential cookies">
        <p>
          These cookies are needed for the cart, checkout and accounts to work.
          They are set by {store} and aren&apos;t used for analytics or
          advertising.
        </p>
        <CookieTable
          columns={["Cookie", "Purpose", "Duration"]}
          rows={essentialCookies.map(({ name, purpose, duration }) => [
            name,
            purpose,
            duration,
          ])}
        />
        <p>
          Checkout also uses your browser&apos;s temporary session storage to
          avoid duplicate orders. It is cleared when you close the tab.
        </p>
      </LegalSection>

      <LegalSection title="Analytics cookies: Microsoft Clarity">
        <p>
          We use Microsoft Clarity to see how visitors use our website through
          heatmaps and session recordings, so we can improve it. According to
          Microsoft, Clarity can set the cookies below. For more information,
          see the{" "}
          <a href="https://privacy.microsoft.com/privacystatement">
            Microsoft Privacy Statement
          </a>
          .
        </p>
        <CookieTable
          columns={["Cookie", "Purpose", "Type"]}
          rows={clarityCookies.map(({ name, purpose, type }) => [
            name,
            purpose,
            type,
          ])}
        />
      </LegalSection>

      <LegalSection title="Analytics and advertising cookies: Google and Meta">
        <p>
          Google Analytics (through Google Tag Manager) and Meta Pixel set
          cookies to count visits, understand how visitors use our website, and
          measure the results of our ads on Facebook and Instagram. The exact
          cookies are set and controlled by these providers:
        </p>
        <ul>
          <li>
            <a href="https://policies.google.com/technologies/cookies">
              How Google uses cookies
            </a>
          </li>
          <li>
            <a href="https://www.facebook.com/privacy/policies/cookies/">
              Meta Cookies Policy
            </a>
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="Managing cookies">
        <p>
          You can block or delete cookies in your browser settings. If you block
          essential cookies, your cart and checkout may not work. Blocking
          analytics cookies doesn&apos;t affect shopping on our website. Google
          also offers a{" "}
          <a href="https://tools.google.com/dlpage/gaoptout">
            Google Analytics opt-out browser add-on
          </a>
          .
        </p>
      </LegalSection>

      <LegalSection title="Contact us">
        <LegalContact settings={settings} />
      </LegalSection>
    </LegalPage>
  );
}

function CookieTable({
  columns,
  rows,
}: Readonly<{ columns: [string, string, string]; rows: string[][] }>) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="border-b border-border">
            {columns.map((column) => (
              <th className="py-2 pr-4 font-semibold" key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, ...cells]) => (
            <tr className="border-b border-border align-top" key={name}>
              <th
                className="py-2 pr-4 font-mono text-xs font-medium"
                scope="row"
              >
                {name}
              </th>
              {cells.map((cell) => (
                <td className="py-2 pr-4 text-muted-foreground" key={cell}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
