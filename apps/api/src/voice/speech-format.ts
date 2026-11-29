/**
 * Speech text preparation for Concierge voice replies.
 *
 * Rules (PRD §19 + task spec #4):
 * - Same facts and same message as chat (NO separate "voice persona").
 * - Strip markdown syntax so TTS reads naturally.
 * - Never drop safety instructions, emergency numbers, case references, coupon codes,
 *   or concrete next-update commitments.
 * - Strip duplicate AI disclosure prefix if the call already spoke the AI disclosure at call start.
 */
import { hasAiIdentityDisclosure } from '../agents/service-standards.js';

export interface PrepareSpeechOptions {
  /** True when the call has already spoken the EU AI Act Art. 50 disclosure at call start. */
  aiAlreadyDisclosedInCall: boolean;
  /** True for immediate life-safety emergency replies (NEVER condense line 1). */
  isSafetyEmergency?: boolean;
  /** Soft character cap for spoken turns to keep audio crisp (default 520 chars). */
  maxSpokenChars?: number;
}

function stripMarkdown(input: string): string {
  return input
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1') // [label](url) -> label
    .replace(/\*\*([^*]+)\*\*/g, '$1') // **bold** -> bold
    .replace(/\*([^*]+)\*/g, '$1') // *italic* -> italic
    .replace(/`([^`]+)`/g, '$1') // `code` -> code
    .replace(/^[\s]*[-*•]\s+/gm, '') // list bullets
    .replace(/^\s*#+\s+/gm, '') // headings
    .replace(/\r\n/g, '\n')
    .replace(/\n{2,}/g, ' ')
    .replace(/\n/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function stripLeadingAiDisclosure(raw: string): string {
  // Split paragraphs first: composeFirstReply prepends AI disclosure as the first paragraph (`\n\n`).
  const paragraphs = raw
    .split(/\n\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (paragraphs.length > 1 && hasAiIdentityDisclosure(paragraphs[0]!)) {
    // Never strip a paragraph that contains an emergency number or safety instruction!
    if (!/\b(?:112|911|999)\b/.test(paragraphs[0]!)) {
      return paragraphs.slice(1).join('\n\n');
    }
  }
  return raw;
}

/**
 * Prepares a Concierge reply for TTS without altering facts or inventing a separate persona.
 */
export function prepareConciergeTextForSpeech(
  chatBody: string,
  options: PrepareSpeechOptions,
): string {
  const withoutDupDisclosure = options.aiAlreadyDisclosedInCall
    ? stripLeadingAiDisclosure(chatBody)
    : chatBody;

  const plain = stripMarkdown(withoutDupDisclosure);
  const maxChars = options.maxSpokenChars ?? 520;
  if (plain.length <= maxChars) return plain;

  // Keep complete sentences up to maxChars; always preserve the first sentence (safety / core fact)
  // AND the last sentence if it contains a concrete update time or reference.
  const sentences = plain
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (sentences.length <= 2) return plain;

  const first = sentences[0]!;
  const last = sentences[sentences.length - 1]!;
  const keepLast =
    /\b(?:\d{1,2}:\d{2}|[A-Z]{2,6}-\d{4,}|112|911|999)\b/.test(last) && last !== first;

  const kept: string[] = [first];
  let budget = maxChars - first.length - (keepLast ? last.length + 1 : 0);

  for (let i = 1; i < sentences.length - (keepLast ? 1 : 0); i++) {
    const s = sentences[i]!;
    if (s.length + 1 <= budget) {
      kept.push(s);
      budget -= s.length + 1;
    } else {
      break;
    }
  }
  if (keepLast) kept.push(last);
  return kept.join(' ').trim();
}
