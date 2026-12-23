/**
 * SQL snippets that turn a row's `images` (catalog image-library names, or
 * full http(s) URLs) into what API responses show. Shared by the product
 * and service queries so both resolve images the same way.
 *
 * `column` is the images column with its table alias (e.g. "p.images").
 */
type Kind = 'products' | 'services';

/** The URL for one entry `u.n`: itself when it is a full URL, else the uploaded file's path (NULL if not uploaded). */
function entryUrl(kind: Kind): string {
  return `CASE WHEN u.n ~* '^https?://' THEN u.n
               WHEN ci.file_name IS NOT NULL THEN '/v1/media/catalog/${kind}/' || ci.file_name END`;
}

function entries(column: string, kind: Kind): string {
  return `FROM unnest(${column}) WITH ORDINALITY AS u(n, i)
          LEFT JOIN catalog_images ci ON ci.kind = '${kind}' AND ci.name = u.n`;
}

/** text[] of the photos that can be shown, in order (names not uploaded yet are left out). */
export function imageUrlsSql(column: string, kind: Kind): string {
  return `ARRAY(SELECT ${entryUrl(kind)} ${entries(column, kind)}
                 WHERE u.n ~* '^https?://' OR ci.name IS NOT NULL
                 ORDER BY u.i)`;
}

/** JSON [{ name, url }] of every listed image, in order; url is null while the file isn't uploaded. */
export function imageListSql(column: string, kind: Kind): string {
  return `COALESCE((SELECT json_agg(json_build_object('name', u.n, 'url', ${entryUrl(kind)}) ORDER BY u.i)
                     ${entries(column, kind)}), '[]'::json)`;
}

/**
 * The SELECT columns every product/service response carries:
 * `images` (names), `image_list` ({ name, url }[]), `image_urls` (shown
 * photos) and `image_url` (the first shown photo — what the bot and older
 * admin builds read).
 */
export function imageSelectColumns(column: string, kind: Kind): string {
  const urls = imageUrlsSql(column, kind);
  return `${column},
    ${imageListSql(column, kind)} AS image_list,
    ${urls} AS image_urls,
    (${urls})[1] AS image_url`;
}
