import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { loadLocalEnvironment } from "../platform/config/local-environment.js";
import { DatabaseModule } from "../platform/database/database.module.js";
import {
  formatDailyBriefing,
  readScheduledDestination,
  readTelegramConfiguration,
  sendTelegramMessage,
} from "./daily-briefing-message.js";
import { DashboardService } from "./dashboard.service.js";

@Module({ imports: [DatabaseModule], providers: [DashboardService] })
class DailyBriefingModule {}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const send = args[0] === "--send";
  const testChannel = args[0] === "--test-channel";
  if (args.length > (send || testChannel ? 1 : 0)) {
    throw new Error("Usage: daily-briefing [--send | --test-channel]");
  }
  loadLocalEnvironment();
  const destination = testChannel
    ? "channel"
    : send
      ? readScheduledDestination()
      : null;
  const telegram = destination ? readTelegramConfiguration(destination) : null;

  const app = await NestFactory.createApplicationContext(DailyBriefingModule, {
    logger: ["error"],
  });
  let message: string;
  try {
    message = formatDailyBriefing(
      await app.get(DashboardService).getDailyBriefing(),
    );
  } finally {
    await app.close();
  }

  console.log(message);
  if (telegram) {
    await sendTelegramMessage(telegram, message);
    console.log(
      destination === "channel"
        ? "\nSent to the Telegram channel only."
        : "\nSent to Telegram.",
    );
  } else {
    console.log("\nPreview only. Nothing was sent.");
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Briefing failed.");
  process.exitCode = 1;
}
