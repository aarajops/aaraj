import type { Metadata } from "next";
import Link from "next/link";
import {
  LegalContact,
  LegalPage,
  LegalSection,
} from "@/features/legal/legal-page";
import { getPublicStorefrontSettings } from "@/features/storefront/storefront-settings";

export const metadata: Metadata = {
  title: "Terms & Conditions",
  description:
    "The terms that apply when you use the AARAJ website and place an order.",
};

export default async function TermsAndConditionsPage() {
  const settings = await getPublicStorefrontSettings();
  const store = settings.siteName;

  return (
    <LegalPage
      intro={
        <p>
          These terms apply when you use the {store} website and when you place
          an order with us. By using this website, you agree to them.
        </p>
      }
      title="Terms & Conditions"
    >
      <LegalSection title="Products and prices">
        <ul>
          <li>Prices are shown in Bangladeshi Taka (BDT).</li>
          <li>
            The delivery charge depends on your delivery area and is shown at
            checkout before you place your order.
          </li>
          <li>
            We try to show products accurately, but colours may look slightly
            different depending on your screen.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="Orders">
        <ul>
          <li>
            After you place an order, we contact you by phone to confirm your
            order and delivery details before we hand it to the courier.
          </li>
          <li>
            We may cancel an order, for example if an item is unavailable, a
            price or product detail was clearly wrong, or we can&apos;t confirm
            the order with you.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="Payment">
        <p>
          All orders are paid by cash on delivery. You pay the courier the
          amount due when your parcel is delivered.
        </p>
      </LegalSection>

      <LegalSection title="Delivery">
        <p>
          We deliver within Bangladesh through our courier partner. Delivery
          times are estimates. You can follow your parcel on our{" "}
          <Link href="/track-order">Track My Order</Link> page.
        </p>
      </LegalSection>

      <LegalSection title="Returns, exchanges and refunds">
        <p>
          See our <Link href="/refund-policy">Refund Policy</Link>.
        </p>
      </LegalSection>

      <LegalSection title="Your account">
        <p>
          Keep your password private. You are responsible for activity on your
          account. Tell us straight away if you think someone else has used it.
        </p>
      </LegalSection>

      <LegalSection title="Using our website">
        <p>
          Don&apos;t misuse the website, for example by placing false orders,
          trying to access other people&apos;s information, or interfering with
          how the website works. Text, photos, logos and other content on this
          website belong to {store} and can&apos;t be copied for commercial use
          without our permission.
        </p>
      </LegalSection>

      <LegalSection title="Privacy">
        <p>
          Our <Link href="/privacy-policy">Privacy Policy</Link> and{" "}
          <Link href="/cookie-policy">Cookie Policy</Link> explain how we handle
          your information.
        </p>
      </LegalSection>

      <LegalSection title="Liability">
        <p>
          To the extent the law allows, {store} isn&apos;t responsible for
          indirect losses arising from your use of this website. Nothing in
          these terms limits your rights under the laws of Bangladesh.
        </p>
      </LegalSection>

      <LegalSection title="Governing law">
        <p>These terms are governed by the laws of Bangladesh.</p>
      </LegalSection>

      <LegalSection title="Changes to these terms">
        <p>
          We may update these terms. The date at the top shows when they were
          last changed. Orders are governed by the terms in force when they were
          placed.
        </p>
      </LegalSection>

      <LegalSection title="Contact us">
        <LegalContact settings={settings} />
      </LegalSection>
    </LegalPage>
  );
}
