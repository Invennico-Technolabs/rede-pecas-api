import { db } from '../config/db.js';
import {
  normalizeImageName,
  saveLibraryImage,
  type CatalogImageKind,
} from './storage.service.js';

/**
 * The catalog image library: admins bulk-upload images that keep their own
 * name ("oilfilter_1"), and products/services point at them by name through
 * their `images` array (filled from the import sheet's `images` column). A
 * name can be listed before its file exists; it links up once uploaded.
 *
 * Until every reader moves to `images`, the legacy single `image_url` column
 * is kept in step with the first image (syncLegacyImageUrl).
 */

/** Which table and label column each kind's records live in. */
const RECORDS: Record<CatalogImageKind, { table: string; label: string }> = {
  products: { table: 'products', label: 'reference' },
  services: { table: 'services', label: 'service_name' },
};

export interface UploadedFile {
  originalname: string;
  buffer: Buffer;
}

export interface BulkImageResult {
  saved: { filename: string; name: string; url: string; usedBy: string[] }[];
  rejected: { filename: string; reason: 'unsupported_format' | 'invalid_name' }[];
  /** Saved images no product/service lists yet (add their names in the sheet). */
  unusedCount: number;
}

/**
 * Reads an `images` cell from an import sheet: names separated by "," ";" or
 * new lines, each normalised like an uploaded file name (so "OilFilter_1.jpg"
 * and "oilfilter_1" match). A full http(s) URL is kept as-is. Duplicates and
 * blanks are dropped; order is kept (the first is the main photo).
 */
export function parseImageNames(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const names = String(raw)
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .map((s) => (/^https?:\/\//i.test(s) ? s : normalizeImageName(s)))
    .filter(Boolean);
  return [...new Set(names)];
}

/**
 * Points the legacy `image_url` at the first image in `images` that can be
 * shown (an uploaded library file, or a full URL), or NULL when none can yet.
 * Only rows that have `images` are touched. Scope: rows listing any of
 * `names`, one record `id`, or every row. Keeps the bot and older admin
 * builds — which still read image_url — in step. Removed once image_url is
 * dropped.
 */
export async function syncLegacyImageUrl(
  kind: CatalogImageKind,
  where: { names?: string[]; id?: number; all?: true }
): Promise<void> {
  const { table } = RECORDS[kind];
  const filter = where.all ? 'true' : where.id != null ? 't.id = $2' : 't.images && $2::text[]';
  const params: unknown[] = [kind];
  if (!where.all) params.push(where.id ?? where.names ?? []);
  await db.query(
    `UPDATE ${table} t SET image_url = sub.url, updated_at = NOW()
       FROM (
         SELECT t.id, (
           SELECT CASE WHEN u.n ~* '^https?://' THEN u.n
                       ELSE '/v1/media/catalog/' || $1 || '/' || ci.file_name END
             FROM unnest(t.images) WITH ORDINALITY AS u(n, i)
             LEFT JOIN catalog_images ci ON ci.kind = $1 AND ci.name = u.n
            WHERE u.n ~* '^https?://' OR ci.name IS NOT NULL
            ORDER BY u.i
            LIMIT 1
         ) AS url
         FROM ${table} t
         WHERE t.images <> '{}' AND ${filter}
       ) sub
      WHERE t.id = sub.id AND t.image_url IS DISTINCT FROM sub.url`,
    params
  );
}

/**
 * For records just imported, lists the image names that have no uploaded
 * file yet — reported as a warning so admins know which photos to upload.
 */
export async function findMissingImages(
  kind: CatalogImageKind,
  records: { label: string; images: string[] }[]
): Promise<{ record: string; name: string }[]> {
  const names = [...new Set(records.flatMap((r) => r.images).filter((n) => !/^https?:\/\//i.test(n)))];
  if (!names.length) return [];
  const { rows } = await db.query<{ name: string }>(
    `SELECT name FROM catalog_images WHERE kind = $1 AND name = ANY($2::text[])`,
    [kind, names]
  );
  const uploaded = new Set(rows.map((r) => r.name));
  return records.flatMap((r) =>
    r.images.filter((n) => !/^https?:\/\//i.test(n) && !uploaded.has(n)).map((name) => ({ record: r.label, name }))
  );
}

/**
 * Saves every valid uploaded file into the library under its own name (no
 * matching against SKUs or ids) and reports which products/services already
 * list each name. Same name twice in one batch: the later file wins.
 */
export async function addImagesToLibrary(kind: CatalogImageKind, files: UploadedFile[]): Promise<BulkImageResult> {
  const result: BulkImageResult = { saved: [], rejected: [], unusedCount: 0 };

  for (const file of files) {
    try {
      const image = await saveLibraryImage(kind, normalizeImageName(file.originalname), file.buffer);
      result.saved.push({ filename: file.originalname, name: image.name, url: image.url, usedBy: [] });
    } catch (err: any) {
      if (err?.message === 'UNSUPPORTED_IMAGE_FORMAT' || err?.message === 'INVALID_IMAGE_NAME') {
        result.rejected.push({
          filename: file.originalname,
          reason: err.message === 'INVALID_IMAGE_NAME' ? 'invalid_name' : 'unsupported_format',
        });
        continue;
      }
      throw err;
    }
  }

  const names = [...new Set(result.saved.map((s) => s.name))];
  if (names.length) {
    const { table, label } = RECORDS[kind];
    const { rows } = await db.query<{ name: string; used_by: string[] }>(
      `SELECT n AS name, array_agg(t.${label}::text ORDER BY t.id) AS used_by
         FROM ${table} t, unnest(t.images) AS n
        WHERE n = ANY($1::text[])
        GROUP BY n`,
      [names]
    );
    const usedBy = new Map(rows.map((r) => [r.name, r.used_by]));
    for (const s of result.saved) s.usedBy = usedBy.get(s.name) ?? [];
    await syncLegacyImageUrl(kind, { names });
  }
  result.unusedCount = result.saved.filter((s) => !s.usedBy.length).length;
  return result;
}

/**
 * The `data` of a bulk-upload response. `saved`/`rejected`/`unusedCount` are
 * the new shape; `matchedCount`/`unmatchedCount`/`matched`/`unmatched` keep
 * the old keys so the current admin modal still shows a result.
 */
export function toBulkResponseData(result: BulkImageResult) {
  return {
    ...result,
    matchedCount: result.saved.length,
    unmatchedCount: result.rejected.length,
    matched: result.saved.map((s) => ({
      filename: s.filename,
      reference: s.usedBy.length ? `${s.name} → ${s.usedBy.join(', ')}` : `${s.name} (not used yet)`,
      imageUrl: s.url,
    })),
    unmatched: result.rejected,
  };
}

/**
 * Backs the single-image upload in a product/service edit form: saves the
 * file into the library and appends its name to that record's `images`.
 * The name comes from the file name; if another record already uses that
 * name, "_2", "_3"… is added so this upload never replaces someone else's
 * photo. Returns false when the record does not exist.
 */
export async function attachImageToRecord(kind: CatalogImageKind, id: number, file: UploadedFile): Promise<boolean> {
  const { table } = RECORDS[kind];
  const { rows } = await db.query<{ images: string[] }>(`SELECT images FROM ${table} WHERE id = $1`, [id]);
  if (!rows.length) return false;
  const own = new Set(rows[0].images);

  const base = normalizeImageName(file.originalname) || `${kind === 'products' ? 'product' : 'service'}_${id}`;
  let name = base;
  for (let n = 2; ; n++) {
    if (own.has(name)) break; // replacing one of this record's own photos
    const { rowCount } = await db.query(`SELECT 1 FROM catalog_images WHERE kind = $1 AND name = $2`, [kind, name]);
    if (!rowCount) break;
    name = `${base}_${n}`;
  }

  await saveLibraryImage(kind, name, file.buffer);
  await db.query(
    `UPDATE ${table} SET images = array_append(images, $2), updated_at = NOW()
      WHERE id = $1 AND NOT ($2 = ANY(images))`,
    [id, name]
  );
  await syncLegacyImageUrl(kind, { id });
  return true;
}
