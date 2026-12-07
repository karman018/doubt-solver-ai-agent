/**
 * Privacy-preserving scoping helper for teacher/admin review of flagged answers.
 * Exposes ONLY:
 * - Each reported/flagged assistant response
 * - Its linked student question (`replyToMessageId`) or immediately preceding user prompt
 * Never exposes unrelated private messages from the rest of the conversation.
 */
export function extractFlaggedReviewMessages<
  T extends {
    id: string;
    role: string;
    isFlagged?: boolean;
    is_flagged?: boolean;
    replyToMessageId?: string;
    reply_to_message_id?: string | null;
  }
>(messages: T[]): T[] {
  const includedIds = new Set<string>();
  const byId = new Map(messages.map((m) => [m.id, m]));

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const flagged = Boolean(msg.isFlagged ?? msg.is_flagged);
    if (!flagged || msg.role !== 'assistant') continue;

    includedIds.add(msg.id);

    const explicitReplyId = (msg.replyToMessageId ?? msg.reply_to_message_id) || undefined;
    if (explicitReplyId && byId.get(explicitReplyId)?.role === 'user') {
      includedIds.add(explicitReplyId);
      continue;
    }

    // Fallback: include only the immediately preceding student question
    for (let j = i - 1; j >= 0; j--) {
      if (messages[j].role === 'user') {
        includedIds.add(messages[j].id);
        break;
      }
    }
  }

  return messages.filter((m) => includedIds.has(m.id));
}
