import { db } from '../config/db.js';

export interface Conversation {
  id: number;
  customer_phone: string;
  channel: string;
  status: string;
  started_at: Date;
  last_message_at: Date;
}

export interface ConversationMessage {
  id: number;
  conversation_id: number;
  customer_phone: string;
  direction: 'in' | 'out';
  sender_type: 'customer' | 'ai' | 'system';
  content: string;
  media_type: string | null;
  media_id: string | null;
  tool_calls: unknown | null;
  created_at: Date;
}

/**
 * Returns the customer's active conversation row, creating one if none exists.
 */
export async function getOrCreateActiveConversation(
  phone: string,
  channel = 'whatsapp'
): Promise<Conversation> {
  const existing = await db.query<Conversation>(
    `SELECT id, customer_phone, channel, status, started_at, last_message_at
     FROM conversations
     WHERE customer_phone = $1 AND status = 'active'
     ORDER BY last_message_at DESC
     LIMIT 1`,
    [phone]
  );
  if (existing.rows.length) return existing.rows[0];

  const inserted = await db.query<Conversation>(
    `INSERT INTO conversations (customer_phone, channel, status)
     VALUES ($1, $2, 'active')
     RETURNING id, customer_phone, channel, status, started_at, last_message_at`,
    [phone, channel]
  );
  return inserted.rows[0];
}

/**
 * Persists a single inbound or outbound message for a customer and stamps
 * `conversations.last_message_at`.
 */
export async function appendConversationMessage(params: {
  conversationId: number;
  customerPhone: string;
  direction: 'in' | 'out';
  senderType: 'customer' | 'ai' | 'system';
  content: string;
  mediaType?: string | null;
  mediaId?: string | null;
  toolCalls?: unknown | null;
}): Promise<ConversationMessage> {
  const { rows } = await db.query<ConversationMessage>(
    `INSERT INTO messages (
       conversation_id, customer_phone, direction, sender_type, content, media_type, media_id, tool_calls
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      params.conversationId,
      params.customerPhone,
      params.direction,
      params.senderType,
      params.content,
      params.mediaType ?? null,
      params.mediaId ?? null,
      params.toolCalls ? JSON.stringify(params.toolCalls) : null,
    ]
  );

  await db.query('UPDATE conversations SET last_message_at = NOW() WHERE id = $1', [
    params.conversationId,
  ]);

  return rows[0];
}

/**
 * Convenience helper that ensures an active conversation exists for `phone`
 * and stores a message in one call.
 */
export async function logCustomerMessage(params: {
  phone: string;
  direction: 'in' | 'out';
  senderType: 'customer' | 'ai' | 'system';
  content: string;
  mediaType?: string | null;
  mediaId?: string | null;
  toolCalls?: unknown | null;
  channel?: string;
}): Promise<ConversationMessage> {
  const conversation = await getOrCreateActiveConversation(params.phone, params.channel ?? 'whatsapp');
  return appendConversationMessage({
    conversationId: conversation.id,
    customerPhone: params.phone,
    direction: params.direction,
    senderType: params.senderType,
    content: params.content,
    mediaType: params.mediaType,
    mediaId: params.mediaId,
    toolCalls: params.toolCalls,
  });
}

/**
 * Returns the most recent `limit` messages for a customer in chronological
 * order (oldest -> newest) for AI context loading.
 */
export async function getRecentMessagesByPhone(
  phone: string,
  limit = 20
): Promise<ConversationMessage[]> {
  const { rows } = await db.query<ConversationMessage>(
    `SELECT * FROM (
       SELECT * FROM messages
       WHERE customer_phone = $1
       ORDER BY id DESC
       LIMIT $2
     ) sub
     ORDER BY id ASC`,
    [phone, limit]
  );
  return rows;
}
