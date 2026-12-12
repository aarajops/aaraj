import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

const command = fileURLToPath(
  new URL("../dist/dashboard/daily-briefing.js", import.meta.url),
);
const token = "123456:test-only_token";
const channelId = "-1001234567890";
const telegram = {
  TELEGRAM_BOT_TOKEN: token,
  TELEGRAM_CHAT_ID: "987654321",
  TELEGRAM_CHANNEL_ID: channelId,
};
const briefing =
  /^LK FASHION MART daily briefing\n\d{1,2} [A-Z][a-z]{2} \d{4}\n\nOrders placed today: 0\nToday’s orders still awaiting Pathao booking: 0\n\nAs of \d{1,2}:\d{2} [AP]M \(Asia\/Dhaka\)\n\n/;

describe("daily briefing command", () => {
  let server: Server;
  let respond: "accept" | "reject" | "disconnect" | "hang";
  let received: Array<{ url: string; body: Record<string, unknown> }>;

  beforeAll(async () => {
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        received.push({ url: request.url!, body: JSON.parse(body) });
        if (respond === "disconnect") request.socket.destroy();
        else if (respond !== "hang") {
          response.writeHead(respond === "accept" ? 200 : 403);
          response.end("{}");
        }
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
  });

  beforeEach(() => {
    respond = "accept";
    received = [];
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  async function run(
    args: string[],
    environment: Record<string, string> = telegram,
  ) {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const redirectTelegram = `data:text/javascript,${encodeURIComponent(
      `const send = globalThis.fetch;
       globalThis.fetch = (url, init) =>
         send(url.replace("https://api.telegram.org", "${origin}"), init);`,
    )}`;
    const child = spawn(
      process.execPath,
      ["--import", redirectTelegram, command, ...args],
      {
        env: {
          ...process.env,
          TELEGRAM_BOT_TOKEN: "",
          TELEGRAM_CHAT_ID: "",
          TELEGRAM_CHANNEL_ID: "",
          BRIEFING_DESTINATION: "",
          ...environment,
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const code = await new Promise<number | null>((resolve) =>
      child.on("close", resolve),
    );
    expect(stdout + stderr).not.toContain(token);
    return { code, stdout, stderr };
  }

  it("previews without Telegram credentials or a Telegram request", async () => {
    const result = await run([], {});
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toMatch(briefing);
    expect(result.stdout).toContain("Preview only. Nothing was sent.");
    for (const destination of ["", "dm", "channel"]) {
      const preview = await run([], {
        ...telegram,
        BRIEFING_DESTINATION: destination,
      });
      expect(preview.code).toBe(0);
      expect(preview.stdout).toContain("Preview only. Nothing was sent.");
    }
    expect(received).toEqual([]);
  });

  it("rejects unknown arguments and missing credentials before sending", async () => {
    expect((await run(["--sned"])).code).toBe(1);
    expect((await run(["--send", "now"])).code).toBe(1);
    expect((await run(["--send", "--test-channel"])).code).toBe(1);
    expect((await run(["--test-channel", "--send"])).code).toBe(1);
    const missing = await run(["--send"], {});
    expect(missing).toMatchObject({ code: 1, stdout: "" });
    expect(missing.stderr).toContain("TELEGRAM_BOT_TOKEN");
    const noChannel = await run(["--test-channel"], {
      ...telegram,
      TELEGRAM_CHANNEL_ID: "",
    });
    expect(noChannel).toMatchObject({ code: 1, stdout: "" });
    expect(noChannel.stderr).toContain("TELEGRAM_CHANNEL_ID");
    expect(received).toEqual([]);
  });

  it.each([
    ["unset", "", channelId],
    ["unset without a channel ID", "", ""],
    ["dm", "dm", channelId],
  ])(
    "sends --send once to the DM when the destination is %s",
    async (_, destination, channel) => {
      const result = await run(["--send"], {
        ...telegram,
        BRIEFING_DESTINATION: destination,
        TELEGRAM_CHANNEL_ID: channel,
      });
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(result.stdout).toMatch(briefing);
      expect(received).toHaveLength(1);
      expect(received[0]!.url).toBe(`/bot${token}/sendMessage`);
      expect(received[0]!.body.chat_id).toBe("987654321");
      expect(result.stdout).toBe(
        `${String(received[0]!.body.text)}\n\nSent to Telegram.\n`,
      );
    },
  );

  it("sends --send once to the channel when the destination is channel", async () => {
    const result = await run(["--send"], {
      ...telegram,
      BRIEFING_DESTINATION: "channel",
    });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toMatch(briefing);
    expect(result.stdout).toContain("Sent to the Telegram channel only.");
    expect(received.map(({ body }) => body.chat_id)).toEqual([channelId]);
  });

  it.each([
    ["a missing channel ID", "channel", "", "TELEGRAM_CHANNEL_ID"],
    ["a DM ID", "channel", "987654321", "TELEGRAM_CHANNEL_ID"],
    ["a channel username", "channel", "@lkfm_daily", "TELEGRAM_CHANNEL_ID"],
    ["an unknown destination", "chanel", channelId, "BRIEFING_DESTINATION"],
  ])(
    "fails --send without using the DM for %s",
    async (_, destination, channel, setting) => {
      const result = await run(["--send"], {
        ...telegram,
        BRIEFING_DESTINATION: destination,
        TELEGRAM_CHANNEL_ID: channel,
      });
      expect(result).toMatchObject({ code: 1, stdout: "" });
      expect(result.stderr).toContain(setting);
      expect(received).toEqual([]);
    },
  );

  it("sends only to the channel with --test-channel", async () => {
    const result = await run(["--test-channel"], {
      ...telegram,
      BRIEFING_DESTINATION: "dm",
    });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toMatch(briefing);
    expect(received).toHaveLength(1);
    expect(received[0]!.body.chat_id).toBe(channelId);
    expect(result.stdout).toBe(
      `${String(received[0]!.body.text)}\n\nSent to the Telegram channel only.\n`,
    );
  });

  it.each(["--send", "--test-channel"])(
    "does not fall back to the DM when the channel rejects %s",
    async (option) => {
      respond = "reject";
      const result = await run([option], {
        ...telegram,
        BRIEFING_DESTINATION: "channel",
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("It was not sent.");
      expect(received.map(({ body }) => body.chat_id)).toEqual([channelId]);
    },
  );

  it.each([
    ["reject", "It was not sent."],
    ["disconnect", "Check the chat before sending again."],
    ["hang", "Check the chat before sending again."],
  ] as const)(
    "exits with an error after one attempt when Telegram responds with %s",
    async (behavior, message) => {
      respond = behavior;
      const result = await run(["--send"]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(message);
      expect(result.stdout).not.toContain("Sent to Telegram.");
      expect(received).toHaveLength(1);
    },
    20_000,
  );
});
