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


const GROUP_DIRECTORY = `
Group Name: SKY INDEPENDENT (Friends group in Phnom Penh)
Members & Roles:
- LEAN Maximsada(លាន មែកស៊ីមសាដា), Max(មែក): Group admin, IT & English student, creator of this bot.
- TITH PHANITH (ទិត្យ ផានិត): The group's lawyer ("Mr. Lawyer").
- Roeung Sithai: Studies/affiliated with NUM.
- Samon Sok: Nickname/title "Mogha Purisa, English teacher".
- Chan Sovandarith (ចាន់ សុវណ្ណដារិទ្ធ): Title "Sovannpum Teacher ".
- SOK SINGHA: Group member , Mr ABA bank employee.
- SOK TRY: Nickname "Ah K'banh Try".
- Meach Sokha (索卡): "Dr. Meach Sokha".
- Piseth: Title "BA KuLen".
`;

export async function chatWithBot(
  chatId: number | string,
  senderName: string,
  userMessage: string
): Promise<string> {
  try {
    // 1. Fetch recent conversation history for this chat
    const { data: recentRows } = await supabase
      .from("chat_history")
      .select("role, sender_name, content")
      .eq("chat_id", chatId)
      .order("created_at", { ascending: false })
      .limit(16);

    const historyLines = (recentRows || [])
      .reverse()
      .map((row) =>
        row.role === "assistant"
          ? `Bot: ${row.content}`
          : `${row.sender_name}: ${row.content}`
      )
      .join("\n");

    const promptWithMemory = historyLines
      ? `Recent conversation in this chat:\n${historyLines}\n\nNew message from ${senderName}: ${userMessage}`
      : `${senderName} says: ${userMessage}`;

    // 2. Generate reply using your retry helper
    const reply = await generateWithRetry({
      contents: promptWithMemory,
      systemInstruction:
        "You are a warm, gentle, friendly, and polite AI assistant in the 'SKY INDEPENDENT' Telegram group chat in Phnom Penh. " +
        "Always speak kindly, respectfully, and with light, wholesome humor—never roast, mock, or use harsh sarcasm. " +
        "Keep replies concise (2–4 short sentences) and match the user's language (English or Khmer). " +
        "Remember earlier messages in the conversation history above when answering follow-up questions. " +
        "Use the member directory below whenever someone asks about people in the group:\n" +
        GROUP_DIRECTORY,
      temperature: 0.7,
    });

    // 3. Save user turn + bot reply to Supabase
    await supabase.from("chat_history").insert([
      {
        chat_id: chatId,
        role: "user",
        sender_name: senderName,
        content: userMessage,
      },
      {
        chat_id: chatId,
        role: "assistant",
        sender_name: "Admin Sky Independent",
        content: reply,
      },
    ]);

    return reply;
  } catch (err) {
    console.error("chatWithBot Gemini error:", err);
    return "Sorry, Gemini is a bit busy right now. Please try again in a few seconds!";
  }
}



async function generateWithRetry(params: {
  contents: any;
  systemInstruction?: string;
  temperature?: number;
}): Promise<string> {
  // Prioritize your primary model first, then quick fallback models
  const models = ["gemini-3.5-flash-lite", "gemini-2.5-flash", "gemini-2.0-flash"];

  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: params.contents,
          config: {
            ...(params.systemInstruction ? { systemInstruction: params.systemInstruction } : {}),
            ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
          },
        });

        const text = response.text?.trim();
        if (text) return text;
      } catch (err: any) {
        const statusCode = Number(err?.status || err?.code || err?.error?.code || 0);
        const msg = String(err?.message || err?.error?.message || err);
        const isTransient =
          statusCode === 429 ||
          statusCode === 503 ||
          statusCode === 500 ||
          /429|503|high demand|overloaded|unavailable|quota|rate/i.test(msg);

        console.warn(`Gemini error on ${model} (attempt ${attempt}, status ${statusCode}):`, msg);

        if (!isTransient) {
          throw err;
        }

        // Short backoff so transient load spikes can clear without slowing the webhook
        await new Promise((r) => setTimeout(r, attempt * 600));
      }
    }
  }

  throw new Error("All Gemini model attempts failed.");
}

