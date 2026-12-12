import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

const command = fileURLToPath(
  new URL("../dist/dashboard/daily-briefing.js", import.meta.url),
);
const token = "123456:test-only_token";
const briefing =
  /^LK FASHION MART daily briefing\n\d{1,2} [A-Z][a-z]{2} \d{4}\n\nOrders placed today: 0\nAwaiting Pathao booking in Admin: 0\n\nAs of \d{1,2}:\d{2} [AP]M \(Asia\/Dhaka\)\n\n/;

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
    environment: Record<string, string> = {
      TELEGRAM_BOT_TOKEN: token,
      TELEGRAM_CHAT_ID: "987654321",
    },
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
    expect((await run([])).code).toBe(0);
    expect(received).toEqual([]);
  });

  it("rejects unknown arguments and missing credentials before sending", async () => {
    expect((await run(["--sned"])).code).toBe(1);
    expect((await run(["--send", "now"])).code).toBe(1);
    const missing = await run(["--send"], {});
    expect(missing).toMatchObject({ code: 1, stdout: "" });
    expect(missing.stderr).toContain("TELEGRAM_BOT_TOKEN");
    expect(received).toEqual([]);
  });

  it("sends the previewed text once with --send", async () => {
    const result = await run(["--send"]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toMatch(briefing);
    expect(received).toHaveLength(1);
    expect(received[0]!.url).toBe(`/bot${token}/sendMessage`);
    expect(received[0]!.body.chat_id).toBe("987654321");
    expect(result.stdout).toBe(
      `${String(received[0]!.body.text)}\n\nSent to Telegram.\n`,
    );
  });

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
