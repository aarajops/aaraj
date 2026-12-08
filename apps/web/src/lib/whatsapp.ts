/**
 * A wa.me chat link for an E.164 phone, prefilled with one message line per
 * entry. Empty strings become blank lines; other falsy entries are skipped.
 */
export function whatsappLink(
  phone: string,
  lines: Array<string | null | undefined | false>,
): string {
  const text = lines
    .filter((line): line is string => typeof line === "string")
    .join("\n");
  return `https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;
}
