import type { DailyBriefing } from "./dashboard.service.js";

const TELEGRAM_TIMEOUT_MS = 10_000;
const UNDELIVERED_CODES = [
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
];

export type TelegramDestination = "dm" | "channel";
export type TelegramConfiguration = { token: string; chatId: string };

export function formatDailyBriefing(briefing: DailyBriefing): string {
  return [
    "LK FASHION MART daily briefing",
    briefing.reportDate,
    "",
    `Orders placed today: ${briefing.ordersPlacedToday}`,
    `Today’s orders still awaiting Pathao booking: ${briefing.awaitingPathaoBooking}`,
    "",
    `As of ${briefing.asOf} (Asia/Dhaka)`,
  ].join("\n");
}

export function readScheduledDestination(
  environment: NodeJS.ProcessEnv = process.env,
): TelegramDestination {
  const destination = environment.BRIEFING_DESTINATION?.trim() || "dm";
  if (destination !== "dm" && destination !== "channel") {
    throw new Error("BRIEFING_DESTINATION must be dm or channel.");
  }
  return destination;
}

export function readTelegramConfiguration(
  destination: TelegramDestination,
  environment: NodeJS.ProcessEnv = process.env,
): TelegramConfiguration {
  const token = environment.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  if (!/^\d+:[\w-]+$/.test(token)) {
    throw new Error("TELEGRAM_BOT_TOKEN is missing or malformed.");
  }
  if (destination === "channel") {
    const channelId = environment.TELEGRAM_CHANNEL_ID?.trim() ?? "";
    if (!/^-100\d+$/.test(channelId)) {
      throw new Error(
        "TELEGRAM_CHANNEL_ID must be a numeric channel ID that starts with -100.",
      );
    }
    return { token, chatId: channelId };
  }
  const chatId = environment.TELEGRAM_CHAT_ID?.trim() ?? "";
  if (!/^[1-9]\d*$/.test(chatId)) {
    throw new Error("TELEGRAM_CHAT_ID must be a numeric private chat ID.");
  }
  return { token, chatId };
}

export async function sendTelegramMessage(
  { token, chatId }: TelegramConfiguration,
  text: string,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
      redirect: "error",
      signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
    });
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code ?? "";
    throw new Error(
      UNDELIVERED_CODES.includes(code)
        ? `Telegram could not be reached (${code}). The briefing was not sent.`
        : "Telegram did not confirm the send. Check the chat before sending again.",
    );
  }
  if (response.status >= 500) {
    throw new Error(
      `Telegram returned HTTP ${response.status}. Check the chat before sending again.`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `Telegram rejected the briefing (HTTP ${response.status}). It was not sent.`,
    );
  }
}
