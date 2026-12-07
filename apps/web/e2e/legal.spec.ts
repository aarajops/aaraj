import { expect, test } from "@playwright/test";

const legalPages = [
  { path: "/privacy-policy", heading: "Privacy Policy" },
  { path: "/cookie-policy", heading: "Cookie Policy" },
  { path: "/refund-policy", heading: "Refund Policy" },
  { path: "/terms-and-conditions", heading: "Terms & Conditions" },
];

for (const { path, heading } of legalPages) {
  test(`${heading} page renders with the Clarity site disclosure`, async ({
    page,
  }) => {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole("heading", { name: heading, level: 1 }),
    ).toBeVisible();
    await expect(page.getByText(/Last updated:/)).toBeVisible();

    const footer = page.getByRole("contentinfo");
    await expect(
      footer.getByText(/using Microsoft Clarity to see how you use it/),
    ).toBeVisible();
    await expect(
      footer.getByRole("link", { name: "Privacy Policy", exact: true }),
    ).toHaveAttribute("href", "/privacy-policy");
  });
}

test("privacy policy discloses Clarity and links Microsoft's privacy statement", async ({
  page,
}) => {
  await page.goto("/privacy-policy");
  await expect(
    page.getByRole("link", { name: "Microsoft Privacy Statement" }),
  ).toHaveAttribute("href", "https://privacy.microsoft.com/privacystatement");
  await expect(
    page.getByText(/deleted automatically 7 days after your last checkout/),
  ).toBeVisible();
});
