export const INTERACTIVE_BODY_LIMIT = 1024;
export const TEXT_BODY_LIMIT = 4096;

export interface HumanizeOptions {
  locale: 'pt' | 'en';
  contextual?: boolean;
  phone?: string;
  preserve?: string[];
  maxLength?: number;
}

/**
 * Extracts the inner text of every *bold*-wrapped span in a string.
 * Kept as a lightweight helper for callers that highlight critical terms.
 */
export function extractBoldTerms(text: string): string[] {
  return (text.match(/\*([^*\n]+)\*/g) ?? []).map((m) => m.slice(1, -1).trim()).filter(Boolean);
}

/**
 * Pass-through: the AI + Tool-Calling Orchestrator writes natural, human-sounding
 * replies directly in the customer's locked locale ('pt' | 'en'), so the separate
 * Claude rewrite pass is disabled to eliminate extra latency, token cost, and
 * meaning-drift rejections.
 */
export async function humanize(text: string, _opts: HumanizeOptions): Promise<string> {
  return text;
}
