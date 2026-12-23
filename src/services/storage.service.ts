import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { config } from '../config/config.js';
import { db } from '../config/db.js';
import { logger } from '../config/logger.js';

const STORAGE_ROOT = config.storageDir;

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

const MIME_BY_EXT: Record<'jpg' | 'png' | 'webp', string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

/**
 * Turns an uploaded file name or a name typed in the import sheet into the
 * library name both sides match on: an image extension dropped, lower case,
 * spaces / "/" / "." as "_", only a-z 0-9 _ - kept, no "_" at the ends
 * ("Oil Filter_1.JPG" → "oil_filter_1", "4010A038/MR_1" → "4010a038_mr_1").
 * Returns "" when nothing usable is left.
 */
export function normalizeImageName(raw: string): string {
  return raw
    .trim()
    .replace(/\.(jpe?g|png|webp)$/i, '')
    .toLowerCase()
    .replace(/[\s/.]+/g, '_')
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/^_+|_+$/g, '');
}

/** The URL path a library file is served at (see media.route.ts). */
export function catalogImageUrl(kind: CatalogImageKind, fileName: string): string {
  return `/v1/media/catalog/${kind}/${fileName}`;
}

export interface LibraryImage {
  name: string;
  fileName: string;
  url: string;
}

/**
 * Saves an image into the catalog image library under its own name
 * (`<name>.<ext>` in `<STORAGE_DIR>/catalog/<kind>/`) and records it in
 * `catalog_images`. Uploading a name that already exists replaces its file —
 * that is how a photo is changed. WebP is converted to JPEG, because WhatsApp
 * image messages accept only JPEG and PNG. Throws UNSUPPORTED_IMAGE_FORMAT for
 * anything but JPEG/PNG/WebP and INVALID_IMAGE_NAME for a name with no
 * usable characters.
 */
export async function saveLibraryImage(
  kind: CatalogImageKind,
  name: string,
  buffer: Buffer
): Promise<LibraryImage> {
  let ext = detectCatalogImageExt(buffer);
  if (!ext) throw new Error('UNSUPPORTED_IMAGE_FORMAT');
  if (!name) throw new Error('INVALID_IMAGE_NAME');
  if (ext === 'webp') {
    buffer = await sharp(buffer).flatten({ background: '#ffffff' }).jpeg({ quality: 85 }).toBuffer();
    ext = 'jpg';
  }

  const dir = path.join(CATALOG_STORAGE_ROOT, kind);
  fs.mkdirSync(dir, { recursive: true });
  const fileName = `${name}.${ext}`;
  fs.writeFileSync(path.join(dir, fileName), buffer);

  const { rows } = await db.query<{ old_file: string | null }>(
    `WITH prev AS (SELECT file_name FROM catalog_images WHERE kind = $1 AND name = $2)
     INSERT INTO catalog_images (kind, name, file_name, mime_type)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (kind, name)
       DO UPDATE SET file_name = EXCLUDED.file_name, mime_type = EXCLUDED.mime_type, updated_at = NOW()
     RETURNING (SELECT file_name FROM prev) AS old_file`,
    [kind, name, fileName, MIME_BY_EXT[ext]]
  );

  // Same name re-uploaded in another format (oilfilter_1.png → .jpg): drop the old file.
  const oldFile = rows[0]?.old_file;
  if (oldFile && oldFile !== fileName) {
    try {
      fs.unlinkSync(path.join(dir, oldFile));
    } catch (err) {
      logger.warn(`[STORAGE] Could not remove replaced catalog image ${oldFile}`, err);
    }
  }

  logger.debug(`[STORAGE] Saved library image ${kind}/${fileName}`);
  return { name, fileName, url: catalogImageUrl(kind, fileName) };
}

/**
 * Resolves a safe local file path for a catalog image, returning null if the
 * type/filename is invalid or the file does not exist.
 */
export function resolveCatalogImagePath(kind: string, filename: string): string | null {
  if (kind !== 'products' && kind !== 'services') return null;
  if (!/^[a-z0-9_-]+\.(jpg|png|webp)$/.test(filename)) return null;

  const filePath = path.join(CATALOG_STORAGE_ROOT, kind, filename);
  return fs.existsSync(filePath) ? filePath : null;
}
