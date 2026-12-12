import {
  formatDailyBriefing,
  readScheduledDestination,
  readTelegramConfiguration,
  sendTelegramMessage,
} from "./daily-briefing-message.js";

const telegram = { token: "123456:test-only_token", chatId: "987654321" };

describe("daily briefing message", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function failureMessage(fetchMock: ReturnType<typeof vi.fn>) {
    vi.stubGlobal("fetch", fetchMock);
    const error = await sendTelegramMessage(telegram, "briefing").then(
      () => null,
      (reason: unknown) => reason as Error,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(error).toBeInstanceOf(Error);
    expect(`${error!.stack} ${String(error!.cause)}`).not.toContain(
      telegram.token,
    );
    return error!.message;
  }

  it("contains only the date, time, and two counts", () => {
    expect(
      formatDailyBriefing({
        reportDate: "12 Dec 2026",
        asOf: "6:45 PM",
        ordersPlacedToday: 14,
        awaitingPathaoBooking: 5,
      }),
    ).toBe(
      [
        "LK FASHION MART daily briefing",
        "12 Dec 2026",
        "",
        "Orders placed today: 14",
        "Today’s orders still awaiting Pathao booking: 5",
        "",
        "As of 6:45 PM (Asia/Dhaka)",
      ].join("\n"),
    );
  });

  it("accepts only a bot token and a private chat ID", () => {
    const environment = (token: string, chatId: string) => ({
      TELEGRAM_BOT_TOKEN: token,
      TELEGRAM_CHAT_ID: chatId,
    });
    expect(
      readTelegramConfiguration(
        "dm",
        environment(telegram.token, telegram.chatId),
      ),
    ).toEqual(telegram);
    for (const chatId of ["", "-1001234567890", "@lkops_bot"]) {
      expect(() =>
        readTelegramConfiguration("dm", environment(telegram.token, chatId)),
      ).toThrow("TELEGRAM_CHAT_ID");
    }
    expect(() =>
      readTelegramConfiguration(
        "dm",
        environment("bad token", telegram.chatId),
      ),
    ).toThrow(/^TELEGRAM_BOT_TOKEN is missing or malformed\.$/);
  });

  it("sends scheduled briefings to the DM unless the channel is chosen", () => {
    const destination = (value?: string) =>
      readScheduledDestination({ BRIEFING_DESTINATION: value });
    expect(destination()).toBe("dm");
    expect(destination("")).toBe("dm");
    expect(destination("dm")).toBe("dm");
    expect(destination("channel")).toBe("channel");
    for (const value of ["chanel", "both", "dm,channel", "CHANNEL"]) {
      expect(() => destination(value)).toThrow(
        "BRIEFING_DESTINATION must be dm or channel.",
      );
    }
  });

  it("accepts only a numeric channel ID for the channel", () => {
    const configuration = (channelId: string) =>
      readTelegramConfiguration("channel", {
        TELEGRAM_BOT_TOKEN: telegram.token,
        TELEGRAM_CHAT_ID: telegram.chatId,
        TELEGRAM_CHANNEL_ID: channelId,
      });
    expect(configuration("-1001234567890")).toEqual({
      token: telegram.token,
      chatId: "-1001234567890",
    });
    for (const channelId of ["", telegram.chatId, "-123456", "@lkfm_daily"]) {
      expect(() => configuration(channelId)).toThrow("TELEGRAM_CHANNEL_ID");
    }
  });

  it("sends one plain message to the configured chat", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await sendTelegramMessage(telegram, "briefing");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `https://api.telegram.org/bot${telegram.token}/sendMessage`,
    );
    expect(JSON.parse(init.body as string)).toEqual({
      chat_id: telegram.chatId,
      text: "briefing",
    });
  });

  it("reports rejected and unreachable sends as not sent", async () => {
    expect(
      await failureMessage(
        vi.fn().mockResolvedValue(new Response("{}", { status: 403 })),
      ),
    ).toBe("Telegram rejected the briefing (HTTP 403). It was not sent.");
    expect(
      await failureMessage(
        vi.fn().mockRejectedValue(
          new TypeError(`fetch failed ${telegram.token}`, {
            cause: { code: "ECONNREFUSED" },
          }),
        ),
      ),
    ).toContain("The briefing was not sent.");
  });

  it("does not resend when the outcome is unknown", async () => {
    for (const fetchMock of [
      vi
        .fn()
        .mockRejectedValue(
          new DOMException(`timed out ${telegram.token}`, "TimeoutError"),
        ),
      vi
        .fn()
        .mockRejectedValue(
          new TypeError("fetch failed", { cause: { code: "UND_ERR_SOCKET" } }),
        ),
      vi.fn().mockResolvedValue(new Response("{}", { status: 502 })),
    ]) {
      expect(await failureMessage(fetchMock)).toContain(
        "Check the chat before sending again.",
      );
    }
  });
});
