import { createClient } from "@supabase/supabase-js";
import { GoogleGenAI } from "@google/genai";

export const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });

export async function sendTelegramMessage(chatId: number | string, text: string) {
  await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKENS}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "Markdown",
    }),
  });
}

export async function generateTodaySummary(groupChatId: number | string) {
  // Calculate start of "today" in UTC+7 (Asia/Phnom_Penh)
  const now = new Date();
  const utcPlus7Offset = 7 * 60 * 60 * 1000;
  const localNow = new Date(now.getTime() + utcPlus7Offset);
  localNow.setUTCHours(0, 0, 0, 0);
  const startOfTodayUtc = new Date(localNow.getTime() - utcPlus7Offset).toISOString();

  const { data: messages, error } = await supabase
    .from("telegram_messages")
    .select("sender_name, text, created_at")
    .eq("chat_id", groupChatId)
    .gte("created_at", startOfTodayUtc)
    .order("created_at", { ascending: true })
    .limit(500);

  if (error) throw error;
  if (!messages || messages.length === 0) {
    return "No messages recorded in the group today.";
  }

  const transcript = messages
    .map((m) => `${m.sender_name}: ${m.text}`)
    .join("\n");

const response = await ai.models.generateContent({
  model: "gemini-3.5-flash-lite",
  contents: `Summarize what happened today in our Telegram group chat:\n${transcript}`,
});


  return response.text || "Could not generate summary.";
}

export async function askGroupChat(groupChatId: number | string, question: string) {
  const phnomPenhDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Phnom_Penh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const startOfTodayUtc = new Date(`${phnomPenhDate}T00:00:00+07:00`).toISOString();

  const { data: messages, error } = await supabase
    .from("telegram_messages")
    .select("sender_name, text, created_at")
    .eq("chat_id", groupChatId)
    .gte("created_at", startOfTodayUtc)
    .order("created_at", { ascending: true })
    .limit(500);

  if (error) throw error;
  if (!messages || messages.length === 0) {
    return "No messages recorded in the group today yet.";
  }

  const transcript = messages
    .map((m) => `${m.sender_name}: ${m.text}`)
    .join("\n");

  const response = await ai.models.generateContent({
    model: "gemini-3.5-flash-lite",
    contents: `You are a helpful assistant for a Telegram group chat.
Answer the user's question based on today's chat log below. If the answer isn't in the chat log, say so clearly and helpfully.

User Question: ${question}

Today's Chat Log:
${transcript}`,
  });

  return response.text || "Could not generate an answer.";
}

export async function sendTelegramPhoto(
  chatId: number | string,
  photoFileId: string,
  caption: string
) {
  const token = process.env.TELEGRAM_BOT_TOKENS!;
  const res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      photo: photoFileId,
      caption,
    }),
  });

  if (!res.ok) {
    console.error("Failed to send Telegram photo:", await res.text());
  }
}


export async function chatWithBot(senderName: string, userMessage: string): Promise<string> {
  const response = await ai.models.generateContent({
    model: "gemini-3.5-flash-lite",
    contents: `${senderName} says: ${userMessage}`,
    config: {
      systemInstruction:
        "You are a witty, playful, slightly sarcastic AI hanging out in a friends' Telegram group chat in Phnom Penh. but saying in simple words because some words may make us don't understand. " +
        "Keep answers punchy, funny, and under 3–4 short sentences unless asked for more. " +
        "Match the user's vibe (English, Khmer, or Hinglish/Khmer-English mix), roast gently when provoked, and never be boring.",
      temperature: 0.9,
    },
  });

  return response.text?.trim() || "My brain lagged—ask me again in 5 seconds.";
}
