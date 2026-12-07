import type { Metadata } from "next";
import Link from "next/link";
import {
  LegalContact,
  LegalPage,
  LegalSection,
} from "@/features/legal/legal-page";
import { getPublicStorefrontSettings } from "@/features/storefront/storefront-settings";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description:
    "How AARAJ collects, uses, shares and protects your information.",
};

export default async function PrivacyPolicyPage() {
  const settings = await getPublicStorefrontSettings();
  const store = settings.siteName;

  return (
    <LegalPage
      intro={
        <p>
          This policy explains what information {store} collects when you use
          this website, how we use it, who we share it with, and the choices you
          have.
        </p>
      }
      title="Privacy Policy"
    >
      <LegalSection title="Who we are">
        <p>
          {store} is an online clothing store in Bangladesh. We are responsible
          for the information described in this policy. You can contact us at:
        </p>
        <LegalContact settings={settings} />
      </LegalSection>

      <LegalSection title="Information you give us">
        <ul>
          <li>
            <strong>Orders.</strong> When you place an order, we collect your
            name, mobile number, delivery address and delivery area, and the
            items and amounts in your order.
          </li>
          <li>
            <strong>Unfinished checkouts.</strong> Once you enter a valid mobile
            number on the checkout page, we save the name, mobile number,
            delivery details and cart you have entered so far, even if you
            don&apos;t place the order. Our team may call you to help you
            complete it. These details are stored encrypted and are deleted
            automatically 7 days after your last checkout activity.
          </li>
          <li>
            <strong>Accounts.</strong> If you create an account, we collect your
            name, email address and password. We don&apos;t store your password
            in readable form.
          </li>
          <li>
            <strong>Order tracking.</strong> To show your delivery status, we
            ask for your order ID and mobile number.
          </li>
          <li>
            <strong>Messages.</strong> If you contact us, we keep what you send
            us so we can respond.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="How we use your information">
        <ul>
          <li>To process, confirm and deliver your orders.</li>
          <li>
            To call you to confirm your order and delivery details before we
            hand your parcel to the courier.
          </li>
          <li>To help you finish an unfinished checkout by phone.</li>
          <li>To answer your questions and handle returns and refunds.</li>
          <li>
            To understand how visitors use our website so we can improve it.
          </li>
          <li>To measure how well our advertising works.</li>
          <li>To keep our website and your account secure.</li>
        </ul>
      </LegalSection>

      <LegalSection title="Website analytics and advertising tools">
        <p>
          We use the following services to understand how visitors use our
          website and to measure our advertising. They use cookies and similar
          technologies; see our <Link href="/cookie-policy">Cookie Policy</Link>
          .
        </p>
        <ul>
          <li>
            <strong>Microsoft Clarity.</strong> We partner with Microsoft
            Clarity to capture how you use and interact with our website through
            behavioral metrics, heatmaps and session replay, to improve our
            website and products. Website usage data is captured using first-
            and third-party cookies and other tracking technologies. Clarity
            records interactions such as clicks, scrolling, mouse movement and
            the pages you view. Text typed into form fields is masked, so it
            isn&apos;t captured, and numbers and email addresses shown on our
            pages are masked too. For more information about how Microsoft
            collects and uses your data, see the{" "}
            <a href="https://privacy.microsoft.com/privacystatement">
              Microsoft Privacy Statement
            </a>
            .
          </li>
          <li>
            <strong>Google Analytics</strong>, loaded through Google Tag
            Manager, receives the pages you visit and shopping events such as
            viewing a product, adding to cart, starting checkout and placing an
            order (with the order reference, items and amounts). See{" "}
            <a href="https://policies.google.com/technologies/partner-sites">
              how Google uses information from sites that use its services
            </a>
            .
          </li>
          <li>
            <strong>Meta Pixel and Meta Conversions API</strong> receive the
            same kinds of page and shopping events, from your browser and from
            our server-side tagging service, so we can measure and improve our
            ads on Facebook and Instagram. See the{" "}
            <a href="https://www.facebook.com/privacy/policy/">
              Meta Privacy Policy
            </a>
            .
          </li>
        </ul>
        <p>
          We don&apos;t send your name, mobile number, email address or delivery
          address to these services, and we don&apos;t use them to identify you.
          These providers may combine the data with information they already
          hold, under their own privacy policies.
        </p>
      </LegalSection>

      <LegalSection title="Who we share your information with">
        <ul>
          <li>
            <strong>Our courier partner (Pathao).</strong> To deliver your
            parcel, we share your name, mobile number, delivery address,
            delivery instructions, order reference, number of items and the
            cash-on-delivery amount.
          </li>
          <li>
            <strong>Service providers</strong> that host our website or provide
            the analytics and advertising services described above.
          </li>
          <li>
            <strong>Authorities</strong>, when the law requires it.
          </li>
        </ul>
        <p>We don&apos;t sell your personal information.</p>
      </LegalSection>

      <LegalSection title="How long we keep your information">
        <ul>
          <li>
            Unfinished checkout details: deleted 7 days after your last checkout
            activity. If you ask us not to call you, we keep a coded (hashed)
            copy of your number only so that we don&apos;t call it again.
          </li>
          <li>
            Orders: kept as long as we need them to run our business and meet
            legal and accounting obligations.
          </li>
          <li>
            Accounts: kept until you ask us to close your account, except order
            records we must keep.
          </li>
          <li>
            Microsoft Clarity: according to Microsoft, session recordings are
            kept for 30 days, and heatmap and click data for 9 months.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="How we protect your information">
        <p>
          Our website uses HTTPS. Delivery addresses and unfinished checkout
          details are stored encrypted, and only authorised staff can access
          order details. No method of storage or transmission is completely
          secure, but we work to protect your information.
        </p>
      </LegalSection>

      <LegalSection title="Your choices">
        <ul>
          <li>
            You can ask us for a copy of your information, or ask us to correct
            or delete it, subject to records we must keep by law.
          </li>
          <li>You can ask us not to call you about unfinished checkouts.</li>
          <li>
            You can block or delete cookies in your browser settings. See our{" "}
            <Link href="/cookie-policy">Cookie Policy</Link>.
          </li>
        </ul>
        <p>To make a request, contact us using the details above.</p>
      </LegalSection>

      <LegalSection title="Children">
        <p>
          Our website is not directed at children under 18, and we don&apos;t
          knowingly collect information from them.
        </p>
      </LegalSection>

      <LegalSection title="Changes to this policy">
        <p>
          We may update this policy. The date at the top shows when it was last
          changed.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
