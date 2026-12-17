import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { db } from '../config/db.js';
import { logger } from '../config/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const STORAGE_ROOT = path.join(__dirname, '../../storage');

export type DocumentKind = 'vehicle_photo' | 'payment_proof' | 'proforma_pdf' | 'invoice_pdf';

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
};

function resolveExtension(mimeType?: string | null): string {
  return (mimeType && EXTENSION_BY_MIME[mimeType]) || 'bin';
}

/**
 * Writes a buffer to durable local storage under storage/<phone>/ and
 * records where, in `customer_documents` — so the app never has to re-fetch
 * a customer's file from Meta's Graph API (whose media URLs/ids expire
 * after ~30 days) or re-render a PDF that's already been generated. Covers
 * three kinds of file: inbound vehicle-ID photos and payment proofs (never
 * persisted anywhere before this), and generated proforma/invoice PDFs
 * (previously only ever written to a scratch `temp/` dir).
 */
export async function saveDocument(
  phone: string,
  kind: DocumentKind,
  buffer: Buffer,
  mimeType?: string | null,
  orderNumber?: string | null,
  mediaId?: string | null
): Promise<string> {
  const dir = path.join(STORAGE_ROOT, phone);
  fs.mkdirSync(dir, { recursive: true });

  const fileName = `${kind}-${Date.now()}.${resolveExtension(mimeType)}`;
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, buffer);

  await db.query(
    `INSERT INTO customer_documents (phone, kind, order_number, media_id, file_path, mime_type)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [phone, kind, orderNumber ?? null, mediaId ?? null, filePath, mimeType ?? null]
  );

  logger.debug(`[STORAGE] Saved ${kind} for ${phone} -> ${filePath}`);
  return filePath;
}

/**
 * Returns the most recently stored document of a given kind for a phone
 * (optionally scoped to the specific inbound media id it came from), read
 * straight off local disk — or null if nothing's been saved yet, in which
 * case the caller should fall back to `downloadWhatsAppMedia` + `saveDocument`.
 */
export async function getDocument(phone: string, kind: DocumentKind, mediaId?: string | null): Promise<Buffer | null> {
  const { rows } = await db.query(
    mediaId
      ? `SELECT file_path FROM customer_documents WHERE phone = $1 AND kind = $2 AND media_id = $3 ORDER BY created_at DESC LIMIT 1`
      : `SELECT file_path FROM customer_documents WHERE phone = $1 AND kind = $2 ORDER BY created_at DESC LIMIT 1`,
    mediaId ? [phone, kind, mediaId] : [phone, kind]
  );
  if (!rows.length) return null;

  try {
    return fs.readFileSync(rows[0].file_path);
  } catch (error: any) {
    logger.error(`[STORAGE] Error reading stored document ${rows[0].file_path}`, error);
    return null;
  }
}

export type CatalogImageKind = 'products' | 'services';

const CATALOG_STORAGE_ROOT = path.join(STORAGE_ROOT, 'catalog');

/**
 * Inspects file magic bytes to validate and determine the image extension.
 * Supports JPEG, PNG, and WebP. Returns null for any other payload.
 */
export function detectCatalogImageExt(buffer: Buffer): 'jpg' | 'png' | 'webp' | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpg';
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

/**
 * Saves an uploaded product or service image under `storage/catalog/<kind>/`,
 * removes any previous locally-hosted image for the same record, and returns
 * the relative API URL path (`/v1/media/catalog/<kind>/<filename>`).
 */
export function saveCatalogImage(
  kind: CatalogImageKind,
  recordId: number,
  buffer: Buffer,
  previousUrl?: string | null
): { url: string; ext: 'jpg' | 'png' | 'webp' } {
  const ext = detectCatalogImageExt(buffer);
  if (!ext) {
    throw new Error('UNSUPPORTED_IMAGE_FORMAT');
  }

  const dir = path.join(CATALOG_STORAGE_ROOT, kind);
  fs.mkdirSync(dir, { recursive: true });

  const fileName = `${recordId}-${Date.now()}.${ext}`;
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, buffer);

  // Clean up previous locally-stored image if it belonged to this catalog folder
  const prefix = `/v1/media/catalog/${kind}/`;
  if (previousUrl && previousUrl.startsWith(prefix)) {
    const oldName = path.basename(previousUrl.slice(prefix.length));
    const oldPath = path.join(dir, oldName);
    if (oldName !== fileName && fs.existsSync(oldPath)) {
      try {
        fs.unlinkSync(oldPath);
      } catch (err) {
        logger.warn(`[STORAGE] Could not remove replaced catalog image ${oldPath}`, err);
      }
    }
  }

  const url = `${prefix}${fileName}`;
  logger.debug(`[STORAGE] Saved catalog image ${kind}#${recordId} -> ${filePath}`);
  return { url, ext };
}

/**
 * Resolves a safe local file path for a catalog image, returning null if the
 * type/filename is invalid or the file does not exist.
 */
export function resolveCatalogImagePath(kind: string, filename: string): string | null {
  if (kind !== 'products' && kind !== 'services') return null;
  if (!/^[0-9]+-[0-9]+\.(jpg|png|webp)$/.test(filename)) return null;

  const filePath = path.join(CATALOG_STORAGE_ROOT, kind, filename);
  return fs.existsSync(filePath) ? filePath : null;
}
