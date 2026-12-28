import fs from 'fs';
import { config } from '../config/config.js';
import { logger } from '../config/logger.js';
import { getAllAdmins } from '../models/adminUser.model.js';
import { appendChatMessage } from './session.service.js';
import { getString, setString } from './cache.service.js';
import { resolveCatalogImagePath } from './storage.service.js';
import { getMessages, type Messages } from '../i18n/messages.js';

const WHATSAPP_API_URL = `${config.whatsapp.graphApiUrl}/${config.whatsapp.phoneNumberId}/messages`;

const INTERACTIVE_BODY_LIMIT = 1024;

/**
 * Truncates an interactive message body to WhatsApp's 1024-character
 * limit, logging a warning when truncation was needed.
 */
function clampBody(body: string, context: string): string {
  if (body.length <= INTERACTIVE_BODY_LIMIT) return body;
  logger.warn(`${context} body exceeded ${INTERACTIVE_BODY_LIMIT} chars (${body.length}), truncating`);
  return body.slice(0, INTERACTIVE_BODY_LIMIT - 1) + '…';
}

// Meta rejects the whole message (error 131009) when any interactive label
// is over these limits, so the customer gets no reply at all.
const BUTTON_TITLE_LIMIT = 20;
const LIST_BUTTON_LIMIT = 20;
const LIST_ROW_TITLE_LIMIT = 24;
const LIST_ROW_DESCRIPTION_LIMIT = 72;

/**
 * Truncates a button/list label to WhatsApp's limit as a last-resort safety
 * net, logging a warning so the offending catalog string gets shortened at
 * the source. Counts code points so an emoji is never split in half.
 */
function clampLabel(label: string, limit: number, context: string): string {
  const chars = [...label];
  if (chars.length <= limit) return label;
  logger.warn(`${context} exceeded ${limit} chars (${chars.length}), truncating: "${label}"`);
  return chars.slice(0, limit - 1).join('') + '…';
}

/**
 * Sends a plain text message to a phone number via the WhatsApp Cloud API.
 */
export async function sendWhatsAppMessage(phone: string, text: string): Promise<any> {
  logger.debug(`[TEST-CAPTURE] text -> ${phone}: ${text}`);
  await appendChatMessage(phone, 'out', text);
  try {
    const response = await fetch(WHATSAPP_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.whatsapp.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: phone,
        type: "text",
        text: { body: text },
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      logger.error('WhatsApp API sending error', error);
      throw new Error(`WhatsApp API error: ${response.status}`);
    }

    return response.json();
  } catch (error: any) {
    logger.error(`Error sending message to ${phone}: ${error.message}`);
    throw error;
  }
}

/**
 * Sends WhatsApp's native location-request message: the body plus a
 * "Send location" button (label rendered by the WhatsApp client in the
 * customer's app language). The reply arrives as a `location` message.
 */
export async function sendWhatsAppLocationRequest(phone: string, body: string): Promise<any> {
  logger.debug(`[TEST-CAPTURE] location-request -> ${phone}: ${body}`);
  await appendChatMessage(phone, 'out', body);
  try {
    const response = await fetch(WHATSAPP_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.whatsapp.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: phone,
        type: "interactive",
        interactive: {
          type: "location_request_message",
          body: { text: clampBody(body, 'Location request') },
          action: { name: "send_location" },
        },
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      logger.error('WhatsApp API sending error', error);
      throw new Error(`WhatsApp API error: ${response.status}`);
    }

    return response.json();
  } catch (error: any) {
    logger.error(`Error sending location request to ${phone}: ${error.message}`);
    throw error;
  }
}

/**
 * Sends an image message by an existing WhatsApp media id (e.g. one a
 * customer just sent — Meta lets the same id be re-sent, no re-upload), with
 * a caption truncated to WhatsApp's 1024-character limit.
 */
export async function sendWhatsAppImage(
  phone: string,
  media: string | { id?: string; link?: string },
  caption: string
): Promise<any> {
  // A string is a Meta media id; an object may carry a public https link instead.
  const target = typeof media === 'string' ? { id: media } : media.id ? { id: media.id } : { link: media.link };
  logger.debug(`[TEST-CAPTURE] image -> ${phone}: ${caption}`);
  await appendChatMessage(phone, 'out', `[image] ${caption}`);
  try {
    const response = await fetch(WHATSAPP_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.whatsapp.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: phone,
        type: "image",
        image: { ...target, ...(caption ? { caption: clampBody(caption, 'Image caption') } : {}) },
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      logger.error('WhatsApp API sending error', error);
      throw new Error(`WhatsApp API error: ${response.status}`);
    }

    return response.json();
  } catch (error: any) {
    logger.error(`Error sending image to ${phone}: ${error.message}`);
    throw error;
  }
}

/**
 * Marks an inbound WhatsApp message as read and shows the typing
 * indicator to the customer while a reply is being prepared.
 */
export async function sendTypingIndicator(messageId: string): Promise<void> {
  try {
    const response = await fetch(WHATSAPP_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.whatsapp.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        status: "read",
        message_id: messageId,
        typing_indicator: { type: "text" },
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      logger.error('WhatsApp API typing-indicator error', error);
    }
  } catch (error: any) {
    logger.error(`Error sending typing indicator: ${error.message}`);
  }
}

/**
 * Resolves a WhatsApp media id to its download URL via the Graph API,
 * downloads the file, and returns it as a base64 string, or null on any failure.
 */
export async function downloadWhatsAppMedia(mediaId: string): Promise<string | null> {
  try {
    const metaRes = await fetch(`${config.whatsapp.graphApiUrl}/${mediaId}`, {
      headers: { Authorization: `Bearer ${config.whatsapp.token}` },
    });
    if (!metaRes.ok) {
      logger.error(`WhatsApp media lookup error for ${mediaId}: ${metaRes.status}`);
      return null;
    }
    const { url } = await metaRes.json() as { url?: string };
    if (!url) return null;

    const mediaRes = await fetch(url, {
      headers: { Authorization: `Bearer ${config.whatsapp.token}` },
    });
    if (!mediaRes.ok) {
      logger.error(`WhatsApp media download error for ${mediaId}: ${mediaRes.status}`);
      return null;
    }

    const buffer = await mediaRes.arrayBuffer();
    return Buffer.from(buffer).toString('base64');
  } catch (error: any) {
    logger.error(`Error downloading WhatsApp media ${mediaId}: ${error.message}`);
    return null;
  }
}

/**
 * Sends a WhatsApp interactive reply-button message (up to 3 buttons),
 * optionally with an image/document header, via the Cloud API.
 */
export async function sendWhatsAppButtons(
  phone: string,
  body: string,
  buttons: string[],
  ids?: string[],
  media?: { type: 'image' | 'document'; id?: string; link?: string; filename?: string }
): Promise<any> {
  const header = media
    ? media.type === 'document'
      ? { type: 'document', document: { ...(media.id ? { id: media.id } : { link: media.link }), filename: media.filename ?? 'payment-proof.pdf' } }
      : { type: 'image', image: media.id ? { id: media.id } : { link: media.link } }
    : undefined;

  const payload = {
    messaging_product: "whatsapp",
    to: phone,
    type: "interactive",
    interactive: {
      type: "button",
      ...(header ? { header } : {}),
      body: { text: clampBody(body, 'Buttons') },
      action: {
        buttons: buttons.slice(0, 3).map((b, i) => ({
          type: "reply",
          reply: { id: ids?.[i] ?? `btn_${i}`, title: clampLabel(b, BUTTON_TITLE_LIMIT, 'Button title') },
        })),
      },
    },
  };
  logger.debug(`[TEST-CAPTURE] buttons -> ${phone}: ${body} | [${buttons.join(' / ')}]`);
  await appendChatMessage(phone, 'out', `${body} [${buttons.join(' / ')}]`);

  try {
    const response = await fetch(WHATSAPP_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.whatsapp.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const error = await response.json();
      logger.error('WhatsApp API sending buttons error', error);
      throw new Error(`WhatsApp API button error: ${response.status}`);
    }

    return response.json();
  } catch (error: any) {
    logger.error(`Error sending buttons to ${phone}: ${error.message}`);
    throw error;
  }
}

/**
 * Sends a WhatsApp interactive List Message (up to 10 rows) via the Cloud API.
 */
export async function sendWhatsAppList(
  phone: string,
  body: string,
  buttonText: string,
  rows: { id: string; title: string; description?: string }[]
): Promise<any> {
  const payload = {
    messaging_product: "whatsapp",
    to: phone,
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: clampBody(body, 'List') },
      action: {
        button: clampLabel(buttonText, LIST_BUTTON_LIMIT, 'List button'),
        sections: [{
          rows: rows.slice(0, 10).map((row) => ({
            ...row,
            title: clampLabel(row.title, LIST_ROW_TITLE_LIMIT, 'List row title'),
            ...(row.description
              ? { description: clampLabel(row.description, LIST_ROW_DESCRIPTION_LIMIT, 'List row description') }
              : {}),
          })),
        }],
      },
    },
  };
  logger.debug(`[TEST-CAPTURE] list -> ${phone}: ${body} | button="${buttonText}" | rows=${JSON.stringify(rows)}`);
  await appendChatMessage(phone, 'out', `${body} [list: ${buttonText}]`);

  try {
    const response = await fetch(WHATSAPP_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.whatsapp.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const error = await response.json();
      logger.error('WhatsApp API sending list error', error);
      throw new Error(`WhatsApp API list error: ${response.status}`);
    }

    return response.json();
  } catch (error: any) {
    logger.error(`Error sending list to ${phone}: ${error.message}`);
    throw error;
  }
}

export interface WhatsAppCarouselCard {
  imageUrl?: string;
  mediaId?: string;
  bodyText: string;
  buttonId: string;
  buttonTitle: string;
  /** Optional second quick-reply on the card (e.g. "📷 Mais fotos"). */
  extraButton?: { id: string; title: string };
}

/**
 * Uploads a local `/v1/media/catalog/<type>/<filename>` image to Meta's
 * `/media` endpoint and caches the resulting `media_id` for 24 hours so
 * product/service images work on WhatsApp even when `APP_URL` is localhost.
 */
export async function uploadCatalogImageToMeta(relativeUrl: string): Promise<string | null> {
  const match = relativeUrl.match(/^\/v1\/media\/catalog\/(products|services)\/([^/?#]+)$/);
  if (!match) return null;

  const filePath = resolveCatalogImagePath(match[1], match[2]);
  if (!filePath) return null;

  // The file's modified time is part of the key: re-uploading the same image
  // name replaces the file, and Meta must get the new photo, not the cached one.
  const cacheKey = `meta_catalog_media:${relativeUrl}:${Math.floor(fs.statSync(filePath).mtimeMs)}`;
  const cached = await getString(cacheKey);
  if (cached) return cached;

  const ext = match[2].split('.').pop()?.toLowerCase();
  const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  const buffer = fs.readFileSync(filePath);

  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('file', new Blob([buffer], { type: mime }), match[2]);

  try {
    const res = await fetch(`${config.whatsapp.graphApiUrl}/${config.whatsapp.phoneNumberId}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.whatsapp.token}` },
      body: form,
    });
    if (!res.ok) {
      logger.warn('[MEDIA UPLOAD] Meta /media upload failed', await res.text());
      return null;
    }
    const json = (await res.json()) as { id?: string };
    if (json.id) {
      await setString(cacheKey, json.id, 86400);
      return json.id;
    }
    return null;
  } catch (err: any) {
    logger.warn(`[MEDIA UPLOAD] Error uploading catalog image to Meta: ${err.message}`);
    return null;
  }
}

/**
 * Sends a Meta WhatsApp interactive Media Card Carousel (`type: "carousel"`),
 * displaying 2–10 product/service cards with image headers and quick-reply
 * buttons. Throws on API failure so callers can fall back to `sendWhatsAppList`.
 */
export async function sendWhatsAppCarousel(
  phone: string,
  body: string,
  cards: WhatsAppCarouselCard[]
): Promise<any> {
  const payload = {
    messaging_product: 'whatsapp',
    to: phone,
    type: 'interactive',
    interactive: {
      type: 'carousel',
      body: { text: clampBody(body, 'Carousel') },
      action: {
        cards: cards.slice(0, 10).map((card, index) => ({
          card_index: index,
          type: 'cta_url',
          // Interactive media-card carousel uses quick_reply buttons via action;
          // if Meta rejects cta_url/quick_reply for this WABA, caller falls back to list.
          header: {
            type: 'image',
            image: card.mediaId ? { id: card.mediaId } : { link: card.imageUrl },
          },
          body: { text: clampBody(card.bodyText, `Carousel card ${index + 1}`) },
          action: {
            buttons: [
              { id: card.buttonId, title: card.buttonTitle },
              ...(card.extraButton ? [card.extraButton] : []),
            ].map((b) => ({
              type: 'quick_reply',
              quick_reply: { id: b.id, title: clampLabel(b.title, BUTTON_TITLE_LIMIT, 'Carousel button') },
            })),
          },
        })),
      },
    },
  };

  logger.debug(`[TEST-CAPTURE] carousel -> ${phone}: ${body} | cards=${cards.length}`);

  const response = await fetch(WHATSAPP_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.whatsapp.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const error = await response.json();
    logger.warn('WhatsApp API carousel error (caller should fall back to list)', error);
    throw new Error(`WhatsApp API carousel error: ${response.status}`);
  }

  // Recorded only once Meta accepted it: on failure the caller sends a list instead.
  await appendChatMessage(phone, 'out', `${body} [carousel: ${cards.length} cards]`);
  return response.json();
}

// WhatsApp Manager offers no way to add a second language to a template, so the
// Portuguese version of each one is its own template, named with a "_pt" suffix.
const TEMPLATE_NAME_SUFFIX = { pt: '_pt', en: '' } as const;
const TEMPLATE_LANGUAGE_CODES = { pt: 'pt_PT', en: 'en' } as const;

const TEMPLATE_PARAM_LIMIT = 500;

/**
 * Makes a value safe as a template variable: one line (no line breaks, tabs
 * or runs of spaces), never empty, and short enough that the filled-in body
 * stays under WhatsApp's 1024 characters.
 */
function cleanTemplateParam(text: string): string {
  const chars = [...text.replace(/\s+/g, ' ').trim()];
  if (!chars.length) return '-';
  return chars.length > TEMPLATE_PARAM_LIMIT ? chars.slice(0, TEMPLATE_PARAM_LIMIT - 1).join('') + '…' : chars.join('');
}

export interface WhatsAppTemplateOptions {
  /** English template name; the Portuguese one is derived from it. */
  templateName: string;
  bodyParams?: string[];
  headerMedia?: { type: 'image' | 'document'; id?: string; link?: string };
  buttonPayloads?: string[];
  /** One-time code for an Authentication template's "Copy code" button. */
  copyCode?: string;
  fallbackText?: string;
  fallbackButtons?: { titles: string[]; ids: string[] };
}

/**
 * Sends a Meta WhatsApp template message (Utility / Authentication) so
 * proactive messages (admin alerts, customer restock notices) work outside the 24-hour customer-service window.
 * If Meta rejects the template (e.g., template not yet approved) and a
 * fallbackText is provided, falls back to free-form message/buttons so dev
 * and staging remain operational.
 */
export async function sendWhatsAppTemplate(
  phone: string,
  opts: WhatsAppTemplateOptions,
  locale: 'pt' | 'en'
): Promise<any> {
  const templateName = `${opts.templateName}${TEMPLATE_NAME_SUFFIX[locale]}`;
  const components: any[] = [];

  if (opts.headerMedia) {
    components.push({
      type: 'header',
      parameters: [
        {
          type: opts.headerMedia.type,
          [opts.headerMedia.type]: opts.headerMedia.id
            ? { id: opts.headerMedia.id }
            : { link: opts.headerMedia.link },
        },
      ],
    });
  }

  if (opts.bodyParams?.length) {
    components.push({
      type: 'body',
      parameters: opts.bodyParams.map((text) => ({ type: 'text', text: cleanTemplateParam(text) })),
    });
  }

  if (opts.buttonPayloads?.length) {
    opts.buttonPayloads.forEach((payload, index) => {
      components.push({
        type: 'button',
        sub_type: 'quick_reply',
        index: String(index),
        parameters: [{ type: 'payload', payload }],
      });
    });
  }

  // Meta turns the "Copy code" button into a URL button that takes the code as text.
  if (opts.copyCode) {
    components.push({
      type: 'button',
      sub_type: 'url',
      index: '0',
      parameters: [{ type: 'text', text: opts.copyCode }],
    });
  }

  const body = {
    messaging_product: 'whatsapp',
    to: phone,
    type: 'template',
    template: {
      name: templateName,
      language: { code: TEMPLATE_LANGUAGE_CODES[locale] },
      ...(components.length ? { components } : {}),
    },
  };

  logger.debug(`[TEST-CAPTURE] template(${templateName}) -> ${phone}`);

  try {
    const response = await fetch(WHATSAPP_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.whatsapp.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const error = await response.json();
      logger.warn(`[TEMPLATE] Meta rejected template "${templateName}" (${TEMPLATE_LANGUAGE_CODES[locale]}) for ${phone}`, error);
      if (opts.fallbackButtons && opts.fallbackText) {
        return sendWhatsAppButtons(
          phone,
          opts.fallbackText,
          opts.fallbackButtons.titles,
          opts.fallbackButtons.ids,
          opts.headerMedia?.id ? { type: opts.headerMedia.type, id: opts.headerMedia.id } : undefined
        );
      }
      if (opts.fallbackText) {
        return sendWhatsAppMessage(phone, opts.fallbackText);
      }
      throw new Error(`WhatsApp API template error: ${response.status}`);
    }

    await appendChatMessage(phone, 'out', opts.fallbackText || `[template:${templateName}]`);
    return response.json();
  } catch (error: any) {
    logger.warn(`[TEMPLATE] Error sending "${templateName}" to ${phone}: ${error.message}`);
    if (opts.fallbackButtons && opts.fallbackText) {
      return sendWhatsAppButtons(
        phone,
        opts.fallbackText,
        opts.fallbackButtons.titles,
        opts.fallbackButtons.ids,
        opts.headerMedia?.id ? { type: opts.headerMedia.type, id: opts.headerMedia.id } : undefined
      );
    }
    if (opts.fallbackText) {
      return sendWhatsAppMessage(phone, opts.fallbackText);
    }
    throw error;
  }
}

/**
 * Broadcasts a Meta template alert to every admin in `admin_users`
 * (using `sendWhatsAppTemplate` with automatic free-form fallback when
 * templates are not yet approved on the WABA). `build` runs once per admin
 * with the messages of the alert language saved on their account.
 */
export async function notifyAdminsWithTemplate(
  build: (messages: Messages, locale: 'pt' | 'en') => WhatsAppTemplateOptions,
  context = 'Admin alert'
): Promise<void> {
  const admins = await getAllAdmins();
  for (const admin of admins) {
    try {
      await sendWhatsAppTemplate(admin.phone, build(getMessages(admin.locale), admin.locale), admin.locale);
    } catch (error: any) {
      logger.error(`[ADMIN NOTIFY] ${context} failed for ${admin.phone}: ${error.message}`);
    }
  }
}
