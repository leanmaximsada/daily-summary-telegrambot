import { NextRequest, NextResponse } from "next/server";
import { supabase, sendTelegramMessage, generateTodaySummary, askGroupChat } from "@/lib/telegram";

export async function POST(req: NextRequest) {
  const secret = req.headers.get("x-telegram-bot-api-secret-token");
  if (secret !== process.env.TELEGRAM_WEBHOOK_SECRET) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const update = await req.json();
  const msg = update.message;
  if (!msg) return NextResponse.json({ ok: true });

  const text = msg.text || msg.caption;
  if (!text) return NextResponse.json({ ok: true });

  const trimmed = text.trim();
  const chatType = msg.chat.type;
  const isGroup = chatType === "group" || chatType === "supergroup";
  const isTodayCommand = /^\/today(@\w+)?(\s|$)/i.test(trimmed);
  const askMatch = trimmed.match(/^\/ask(@\w+)?(?:\s+([\s\S]+))?$/i);
  const senderId = String(msg.from?.id || "");
  const senderName =
    [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ") ||
    msg.from?.username ||
    "Unknown";

  const targetGroupId = isGroup ? msg.chat.id : process.env.TARGET_GROUP_CHAT_ID!;

  // 1. Handle /today
  if (isTodayCommand) {
    if (senderId !== process.env.ALLOWED_ADMIN_USER_ID) {
      await sendTelegramMessage(msg.chat.id, "Unauthorized.");
      return NextResponse.json({ ok: true });
    }

    const summary = await generateTodaySummary(targetGroupId);
    await sendTelegramMessage(msg.chat.id, `*Today's Group Summary:*\n\n${summary}`);
    return NextResponse.json({ ok: true });
  }

  // 2. Handle /ask <your question>
  if (askMatch) {
    if (senderId !== process.env.ALLOWED_ADMIN_USER_ID) {
      await sendTelegramMessage(msg.chat.id, "Unauthorized.");
      return NextResponse.json({ ok: true });
    }

    const question = askMatch[2]?.trim();
    if (!question) {
      await sendTelegramMessage(msg.chat.id, "Usage: `/ask what did we decide about tonight?`");
      return NextResponse.json({ ok: true });
    }

    const answer = await askGroupChat(targetGroupId, question);
    await sendTelegramMessage(msg.chat.id, answer);
    return NextResponse.json({ ok: true });
  }

  // 3. Log regular group messages
  if (isGroup) {
    const { error } = await supabase.from("telegram_messages").insert({
      chat_id: msg.chat.id,
      chat_title: msg.chat.title || null,
      message_id: msg.message_id,
      sender_name: senderName,
      text,
    });

    if (error) {
      console.error("Supabase insert failed:", {
        chatId: msg.chat.id,
        chatType,
        error,
      });
    }
  }


  return NextResponse.json({ ok: true });
}
