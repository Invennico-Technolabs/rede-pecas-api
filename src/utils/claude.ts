import type Anthropic from '@anthropic-ai/sdk';

/**
 * The `thinking` setting that turns thinking off for `model` — spread into
 * every `anthropic.messages.create` call. Our calls want a short JSON/text
 * answer; thinking tokens are billed and count toward `max_tokens`. The off
 * switch differs by model: Claude Sonnet 5.5 rejects `{type: 'disabled'}`
 * with a 400 and takes `{type: 'between_tools'}` instead; Haiku 5.5 and 4.5
 * accept `disabled` (at the default effort).
 */
export function thinkingOff(model: string): { thinking: Anthropic.ThinkingConfigParam } {
  if (model.startsWith('claude-sonnet-5-5')) {
    return { thinking: { type: 'between_tools' } };
  }
  return { thinking: { type: 'disabled' } };
}

/**
 * Returns the text of a Claude response by joining its text blocks. Never
 * read `content[0]` directly — newer models can return a thinking block
 * first, which would silently turn every answer into an empty string.
 */
export function responseText(content: Anthropic.ContentBlock[]): string {
  return content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('');
}
