import { NextRequest, NextResponse } from "next/server";
import { sendTelegramMessage, generateTodaySummary } from "@/lib/telegram";

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const summary = await generateTodaySummary(process.env.TARGET_GROUP_CHAT_ID!);
  await sendTelegramMessage(
    process.env.ALLOWED_ADMIN_USER_ID!,
    `*Daily Group Digest:*\n\n${summary}`
  );

  return NextResponse.json({ ok: true });
}
