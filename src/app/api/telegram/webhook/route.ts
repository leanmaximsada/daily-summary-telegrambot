import { NextRequest, NextResponse } from "next/server";
import { supabase, sendTelegramMessage, generateTodaySummary, askGroupChat, sendTelegramPhoto, chatWithBot, } from "@/lib/telegram";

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
      // Helper: extract mentioned @username or Telegram text_mention user_id
  const entities = msg.entities || msg.caption_entities || [];
  const textMentionEntity = entities.find((e: any) => e.type === "text_mention");
  const mentionEntity = entities.find((e: any) => e.type === "mention");
  const rawText = msg.text || msg.caption || "";
  const mentionedUsername = mentionEntity
    ? rawText.slice(mentionEntity.offset + 1, mentionEntity.offset + mentionEntity.length).toLowerCase()
    : null;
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



    // 1. Handle /today (open to all members inside the group; admin-only in private DMs)
  if (isTodayCommand) {
    if (!isGroup && senderId !== process.env.ALLOWED_ADMIN_USER_ID) {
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

    // 2.7 Handle /chat <anything> (open to all group members for fun Q&A)
  const botUsername = "mister32bot";
  const isMentioned = new RegExp(`@${botUsername}\\b`, "i").test(trimmed);
  const chatMatch = trimmed.match(/^\/chat(@\w+)?(?:\s+([\s\S]+))?$/i);

    if (chatMatch) {
    const prompt = chatMatch[2]?.trim();
    if (!prompt) {
      await sendTelegramMessage(msg.chat.id, "Ask me anything! Example: /chat who is @user1?");
      return NextResponse.json({ ok: true });
    }

    // Check if the user mentioned someone via @tag OR plain name in their /chat question
    let targetProfile: { display_name: string; bio: string | null; photo_file_id: string | null } | null = null;

    if (textMentionEntity?.user) {
      const { data } = await supabase
        .from("member_profiles")
        .select("display_name, bio, photo_file_id")
        .eq("user_id", textMentionEntity.user.id)
        .maybeSingle();
      targetProfile = data;
    } else if (mentionedUsername) {
      const { data } = await supabase
        .from("member_profiles")
        .select("display_name, bio, photo_file_id")
        .eq("username", mentionedUsername)
        .maybeSingle();
      targetProfile = data;
    } else {
      // Fallback: match plain names (e.g. "who is Phanith?" or "tell me about Sithai")
      const { data: allProfiles } = await supabase
        .from("member_profiles")
        .select("display_name, username, bio, photo_file_id");

      if (allProfiles && allProfiles.length > 0) {
        const lowerPrompt = prompt.toLowerCase();

        targetProfile =
          allProfiles.find((p) => {
            // Check full display_name (without leading @)
            const cleanName = p.display_name.replace(/^@/, "").trim().toLowerCase();
            if (cleanName.length >= 3 && lowerPrompt.includes(cleanName)) return true;

            // Check username without @
            if (p.username && p.username.length >= 3 && lowerPrompt.includes(p.username.toLowerCase())) {
              return true;
            }

            // Check individual name parts (e.g. "Phanith" from "TITH PHANITH" or "Sithai" from "Roeung Sithai")
            const nameTokens = cleanName
              .split(/[\s\-()]+/)
              .filter((part: string) => part.length >= 3 && !["mr", "dr", "ms", "ba", "sp"].includes(part));

            return nameTokens.some((token: string) => new RegExp(`\\b${token}\\b`, "i").test(lowerPrompt));
          }) || null;
      }
    }


    // Generate the AI response (passing any saved bio as extra context)
    const enrichedPrompt = targetProfile?.bio
      ? `${prompt}\n[Profile info for ${targetProfile.display_name}: ${targetProfile.bio}]`
      : prompt;

    const reply = await chatWithBot(msg.chat.id, senderName, enrichedPrompt);

    // If the mentioned person has a saved photo, send their photo with the AI description as the caption
    if (targetProfile?.photo_file_id) {
      await sendTelegramPhoto(msg.chat.id, targetProfile.photo_file_id, reply.slice(0, 1024));
    } else {
      await sendTelegramMessage(msg.chat.id, reply);
    }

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

    // Extract highest-resolution photo if attached or replied to
  const photos = msg.photo || msg.reply_to_message?.photo;
  const highestResPhoto = Array.isArray(photos) ? photos[photos.length - 1] : null;

  // 2.5 Handle /setqr (send QR photo with caption "/setqr" or reply "/setqr" to a QR photo)
  if (/^\/setqr(@\w+)?(\s|$)/i.test(trimmed)) {
    if (!highestResPhoto) {
      await sendTelegramMessage(
        msg.chat.id,
        "Send your payment QR photo with the caption `/setqr` (or reply `/setqr` to your QR image)."
      );
      return NextResponse.json({ ok: true });
    }

    const { error } = await supabase.from("member_payment_qrs").upsert({
      user_id: msg.from.id,
      username: msg.from.username || null,
      display_name: senderName,
      qr_file_id: highestResPhoto.file_id,
      updated_at: new Date().toISOString(),
    });

    if (error) {
      console.error("Error saving QR:", error);
      await sendTelegramMessage(msg.chat.id, "Failed to save QR code. Please try again.");
    } else {
      await sendTelegramMessage(
        msg.chat.id,
        `Saved payment QR for *${senderName}*! Next time you pay, use \`/split <amount> @member1 @member2\`.`
      );
    }
    return NextResponse.json({ ok: true });
  }

  // 2.6 Handle /split <amount> <@mentions or number_of_people>
  // Supports: /split 18.50 @a @b | /split $18.50 4 | /split 50000 @a @b | /split 50,000r 3 | /split 50k @a
  const splitMatch = trimmed.match(
    /^\/split(@\w+)?\s+(\$?[\d,]+(?:\.\d+)?\s*(?:\$|r|riel|៛|k)?)\s+(.+)$/i
  );

  if (splitMatch) {
    const rawAmountToken = splitMatch[2].trim();
    const participantsRaw = splitMatch[3].trim();

    // Detect currency & parse numeric amount
    const isShorthandK = /k$/i.test(rawAmountToken);
    const hasRielMarker = /(r|riel|៛|k)$/i.test(rawAmountToken);
    const hasDollarMarker = /\$/.test(rawAmountToken);

    const numericPart = parseFloat(rawAmountToken.replace(/[$rR៛kK,\s]|riel/gi, ""));
    const totalAmount = isShorthandK ? numericPart * 1000 : numericPart;

    if (isNaN(totalAmount) || totalAmount <= 0) {
      await sendTelegramMessage(
        msg.chat.id,
        "Usage:\n• USD: /split 18.50 @user1 @user2 (or /split 18.50 4)\n• Riel: /split 60000 @user1 @user2 (or /split 60k 4)"
      );
      return NextResponse.json({ ok: true });
    }

    // Decide currency: explicit marker first, otherwise >= 500 defaults to KHR
    const isKHR = hasRielMarker || (!hasDollarMarker && totalAmount >= 500);

    // Check headcount vs @mentions
    const headcount = /^\d+$/.test(participantsRaw) ? parseInt(participantsRaw, 10) : null;
    const mentions = participantsRaw.match(/@\w+/g) || [];
    const totalPeople = headcount ?? mentions.length + 1;

    if (totalPeople < 2) {
      await sendTelegramMessage(
        msg.chat.id,
        "Please tag at least one friend or enter total people (e.g. /split 15 @friend or /split 60000 3)."
      );
      return NextResponse.json({ ok: true });
    }

    // Format amounts cleanly for USD vs KHR
    const formatMoney = (amount: number) => {
      if (isKHR) {
        // Round to nearest 100 KHR (standard in Cambodia)
        const roundedRiel = Math.round(amount / 100) * 100;
        return `${roundedRiel.toLocaleString("en-US")} ៛`;
      }
      return `$${amount.toFixed(2)}`;
    };

    const totalFormatted = isKHR
      ? `${Math.round(totalAmount).toLocaleString("en-US")} ៛`
      : `$${totalAmount.toFixed(2)}`;

    const perPersonFormatted = formatMoney(totalAmount / totalPeople);

    // Optional helpful conversion note (using ~4,000 KHR = $1)
    const approxAlt = isKHR
      ? ` (~$${(totalAmount / totalPeople / 4000).toFixed(2)})`
      : ` (~${(Math.round(((totalAmount / totalPeople) * 4000) / 100) * 100).toLocaleString("en-US")} ៛)`;

    // Fetch payer's saved QR code
    const { data: qrRecord } = await supabase
      .from("member_payment_qrs")
      .select("qr_file_id, display_name")
      .eq("user_id", msg.from.id)
      .single();

    const payerLabel = qrRecord?.display_name || senderName;
    const whoPaysLine =
      mentions.length > 0
        ? `Each person owes: ${perPersonFormatted}${approxAlt} (${mentions.join(", ")})`
        : `Each person owes: ${perPersonFormatted}${approxAlt} (split ${totalPeople} ways)`;

    const summaryCaption =
      `🍽️ Lunch Bill Split (${isKHR ? "KHR" : "USD"})\n` +
      `• Paid by: ${payerLabel}\n` +
      `• Total: ${totalFormatted} ÷ ${totalPeople} people\n` +
      `• ${whoPaysLine}`;

    if (qrRecord?.qr_file_id) {
      await sendTelegramPhoto(msg.chat.id, qrRecord.qr_file_id, summaryCaption);
    } else {
      await sendTelegramMessage(
        msg.chat.id,
        `${summaryCaption}\n\n⚠️ ${payerLabel} hasn't saved a QR yet. Send your QR photo with caption /setqr so members can scan next time!`
      );
    }

    return NextResponse.json({ ok: true });
  }



  // 1. Handle /setphoto (send photo with caption "/setphoto" or "/setphoto @friend", or reply "/setphoto" to a photo)
  if (/^\/setphoto(@\w+)?(\s|$)/i.test(trimmed)) {
    const photos = msg.photo || msg.reply_to_message?.photo;
    const highestResPhoto = Array.isArray(photos) ? photos[photos.length - 1] : null;

    if (!highestResPhoto) {
      await sendTelegramMessage(
        msg.chat.id,
        "Send a photo with caption /setphoto (or /setphoto @friend), or reply /setphoto to a photo."
      );
      return NextResponse.json({ ok: true });
    }

    // If admin tags someone (e.g. /setphoto @user1), save it for that friend; otherwise save for sender
    const isAdminTagging =
      senderId === process.env.ALLOWED_ADMIN_USER_ID && (textMentionEntity?.user || mentionedUsername);

    if (isAdminTagging && textMentionEntity?.user) {
      const targetUser = textMentionEntity.user;
      const targetName = [targetUser.first_name, targetUser.last_name].filter(Boolean).join(" ");
      await supabase.from("member_profiles").upsert({
        user_id: targetUser.id,
        username: targetUser.username?.toLowerCase() || null,
        display_name: targetName,
        photo_file_id: highestResPhoto.file_id,
        updated_at: new Date().toISOString(),
      });
      await sendTelegramMessage(msg.chat.id, `Saved profile photo for ${targetName}!`);
      return NextResponse.json({ ok: true });
    }

    if (isAdminTagging && mentionedUsername) {
      // Check if we already have this username in member_profiles, otherwise create a placeholder ID
      const { data: existing } = await supabase
        .from("member_profiles")
        .select("user_id, display_name")
        .eq("username", mentionedUsername)
        .maybeSingle();

      await supabase.from("member_profiles").upsert({
        user_id: existing?.user_id || Math.floor(Math.random() * 1000000000),
        username: mentionedUsername,
        display_name: existing?.display_name || `@${mentionedUsername}`,
        photo_file_id: highestResPhoto.file_id,
        updated_at: new Date().toISOString(),
      });
      await sendTelegramMessage(msg.chat.id, `Saved profile photo for @${mentionedUsername}!`);
      return NextResponse.json({ ok: true });
    }

    // Default: save for the person who sent the command
    await supabase.from("member_profiles").upsert({
      user_id: msg.from.id,
      username: msg.from.username?.toLowerCase() || null,
      display_name: senderName,
      photo_file_id: highestResPhoto.file_id,
      updated_at: new Date().toISOString(),
    });

    await sendTelegramMessage(msg.chat.id, `Saved profile photo for ${senderName}!`);
    return NextResponse.json({ ok: true });
  }

  // 2. Handle /setbio <info> (or admin: /setbio @friend <info>)
  const setBioMatch = trimmed.match(/^\/setbio(@\w+)?\s+([\s\S]+)$/i);
  if (setBioMatch) {
    const bioContent = setBioMatch[2].trim();
    await supabase.from("member_profiles").upsert({
      user_id: msg.from.id,
      username: msg.from.username?.toLowerCase() || null,
      display_name: senderName,
      bio: bioContent,
      updated_at: new Date().toISOString(),
    });
    await sendTelegramMessage(msg.chat.id, `Updated bio for ${senderName}!`);
    return NextResponse.json({ ok: true });
  }


  

  return NextResponse.json({ ok: true });
}
