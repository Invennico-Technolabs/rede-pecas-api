import path from 'path';
import { Request, Response } from 'express';
import { catchAsync } from '../utils/catchAsync.js';
import { ApiError } from '../utils/ApiError.js';
import { db } from '../config/db.js';
import * as serviceService from '../services/service.service.js';
import { saveCatalogImage } from '../services/storage.service.js';
import {
  getAllServices,
  getServiceById,
  updateService,
  hardDeleteService,
  importServicesBatch,
  resolveServiceProviderForEdit,
  Service,
} from '../models/service.model.js';

/**
 * Backs the admin service-list endpoint — returns every service row with its
 * provider details joined in, newest-updated first.
 */
export const getServicesHandler = catchAsync(async (req: Request, res: Response) => {
  const services = await getAllServices();

  res.status(200).json({
    success: true,
    message: 'Services retrieved.',
    code: 200,
    data: services,
    meta: { timestamp: new Date().toISOString() },
  });
});

/**
 * Backs the admin single-service endpoint — looks up one service by id,
 * 404ing if it doesn't exist.
 */
export const getServiceHandler = catchAsync(async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const service = await getServiceById(id);
  if (!service) throw new ApiError(404, `Service ${id} not found`);

  res.status(200).json({
    success: true,
    message: 'Service retrieved.',
    code: 200,
    data: service,
    meta: { timestamp: new Date().toISOString() },
  });
});

/**
 * Backs the admin service-update endpoint — applies whichever service fields
 * were supplied to the `services` row, resolving/creating a new provider row via
 * `resolveServiceProviderForEdit` when the provider details changed, then returns the refreshed service.
 */
export const updateServiceHandler = catchAsync(async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const existing = await getServiceById(id);
  if (!existing) throw new ApiError(404, `Service ${id} not found`);

  const {
    service_name,
    service_category,
    service_base_price,
    service_duration_h,
    available_at_home,
    base_travel_fee,
    logistics_fee_notes,
    image_url,
    active,
    providerName,
    providerAddress,
    providerProvince,
    providerPhone,
  } = req.body;
  const fields: Partial<Service> = {};
  if (service_name !== undefined) fields.service_name = service_name;
  if (service_category !== undefined) fields.service_category = service_category;
  if (service_base_price !== undefined) fields.service_base_price = service_base_price;
  if (service_duration_h !== undefined) fields.service_duration_h = service_duration_h;
  if (available_at_home !== undefined) fields.available_at_home = available_at_home;
  if (base_travel_fee !== undefined) fields.base_travel_fee = base_travel_fee;
  if (logistics_fee_notes !== undefined) fields.logistics_fee_notes = logistics_fee_notes;
  if (image_url !== undefined) fields.image_url = image_url;
  if (active !== undefined) fields.active = active;

  if (
    existing.provider_id &&
    (providerName !== undefined || providerAddress !== undefined || providerProvince !== undefined || providerPhone !== undefined)
  ) {
    const targetName = providerName !== undefined ? providerName : existing.provider_name;
    const targetProvince = providerProvince !== undefined ? providerProvince : existing.provider_province ?? null;
    const targetPhone = providerPhone !== undefined ? providerPhone : existing.provider_phone ?? null;

    if (targetName) {
      fields.provider_id = await resolveServiceProviderForEdit(
        targetName,
        providerAddress ?? null,
        targetProvince,
        targetPhone,
        existing.provider_id
      );
    }
  }

  await updateService(id, fields);
  const updated = await getServiceById(id);

  res.status(200).json({
    success: true,
    message: `Service ${id} updated.`,
    code: 200,
    data: updated,
    meta: { timestamp: new Date().toISOString() },
  });
});

/**
 * Backs `POST /v1/admin/services/:id/image` — saves an uploaded JPEG/PNG/WebP
 * image to disk, updates `services.image_url`, and returns the refreshed service.
 */
export const uploadServiceImageHandler = catchAsync(async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const existing = await getServiceById(id);
  if (!existing) throw new ApiError(404, `Service ${id} not found`);
  if (!req.file) throw new ApiError(400, 'Image file is required (field name: image).');

  let saved: { url: string };
  try {
    saved = saveCatalogImage('services', id, req.file.buffer, existing.image_url);
  } catch (err: any) {
    if (err?.message === 'UNSUPPORTED_IMAGE_FORMAT') {
      throw new ApiError(400, 'Unsupported image format. Allowed formats: JPEG, PNG, WebP.');
    }
    throw err;
  }

  await updateService(id, { image_url: saved.url });
  const updated = await getServiceById(id);

  res.status(200).json({
    success: true,
    message: `Service ${id} image updated.`,
    code: 200,
    data: updated,
    meta: { timestamp: new Date().toISOString() },
  });
});

/**
 * Backs `POST /v1/admin/services/images/bulk` — matches uploaded image filenames
 * strictly by numeric Service ID (e.g. `12.jpg` -> service #12), saves valid
 * JPEG/PNG/WebP files, and updates `services.image_url` in batch.
 */
export const bulkUploadServiceImagesHandler = catchAsync(async (req: Request, res: Response) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!files.length) throw new ApiError(400, 'At least one image file is required (field name: images).');

  const { rows } = await db.query<{ id: number; service_name: string; image_url: string | null }>(
    'SELECT id, service_name, image_url FROM services'
  );

  const byId = new Map<number, { id: number; service_name: string; image_url: string | null }>();
  for (const row of rows) {
    byId.set(row.id, row);
  }

  const matched: { filename: string; reference: string; imageUrl: string }[] = [];
  const unmatched: { filename: string; reason: 'id_not_found' | 'unsupported_format' }[] = [];

  for (const file of files) {
    const stem = path.parse(file.originalname).name.trim();
    const serviceId = /^\d+$/.test(stem) ? Number(stem) : NaN;
    const service = Number.isInteger(serviceId) ? byId.get(serviceId) : undefined;
    if (!service) {
      unmatched.push({ filename: file.originalname, reason: 'id_not_found' });
      continue;
    }

    try {
      const saved = saveCatalogImage('services', service.id, file.buffer, service.image_url);
      await db.query('UPDATE services SET image_url = $1, updated_at = NOW() WHERE id = $2', [saved.url, service.id]);
      service.image_url = saved.url;
      matched.push({ filename: file.originalname, reference: `#${service.id} (${service.service_name})`, imageUrl: saved.url });
    } catch (err: any) {
      if (err?.message === 'UNSUPPORTED_IMAGE_FORMAT') {
        unmatched.push({ filename: file.originalname, reason: 'unsupported_format' });
        continue;
      }
      throw err;
    }
  }

  res.status(200).json({
    success: true,
    message: `Processed ${files.length} image(s): ${matched.length} matched, ${unmatched.length} unmatched.`,
    code: 200,
    data: {
      matchedCount: matched.length,
      unmatchedCount: unmatched.length,
      matched,
      unmatched,
    },
    meta: { timestamp: new Date().toISOString() },
  });
});

/**
 * Backs the admin service-delete endpoint — hard-deletes a `services` row,
 * refusing (409) if it's still active, and 404ing if it doesn't exist.
 */
export const deleteServiceHandler = catchAsync(async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const result = await hardDeleteService(id);

  if (result === 'not_found') throw new ApiError(404, `Service ${id} not found`);
  if (result === 'still_active') {
    throw new ApiError(409, `Service ${id} is still active — deactivate it first before deleting.`);
  }

  res.status(200).json({
    success: true,
    message: `Service ${id} deleted.`,
    code: 200,
    data: null,
    meta: { timestamp: new Date().toISOString() },
  });
});

/**
 * Backs the admin services-batch-import endpoint — upserts a JSON array of
 * service items into `services` (and `service_providers` as needed) via `importServicesBatch`.
 */
export const importServicesBatchHandler = catchAsync(async (req: Request, res: Response) => {
  const { providerId, items } = req.body;

  if (!Array.isArray(items)) {
    throw new ApiError(400, 'Invalid parameters. items is required.');
  }

  const result = await importServicesBatch(items, providerId ? Number(providerId) : null);

  res.status(200).json({
    success: true,
    message: 'Services imported.',
    code: 200,
    data: result,
    meta: { timestamp: new Date().toISOString() },
  });
});

/**
 * Backs the admin services-file-import endpoint — parses an uploaded services
 * spreadsheet file and imports its rows, requiring the `file` field to be present.
 */
export const importServicesFileHandler = catchAsync(async (req: Request, res: Response) => {
  if (!req.file) {
    throw new ApiError(400, 'File is required (field name: file).');
  }

  const result = await serviceService.importServicesFromFile(req.file.buffer);

  res.status(200).json({
    success: true,
    message: 'Services file imported.',
    code: 200,
    data: result,
    meta: { timestamp: new Date().toISOString() },
  });
});

/**
 * Backs `GET /v1/admin/services/template` — generates and streams the blank
 * services-import spreadsheet template (.xlsx) for staff to fill in.
 */
export const downloadServicesTemplateHandler = catchAsync(async (req: Request, res: Response) => {
  const file = serviceService.generateServicesTemplateFile();

  res.status(200);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="services-template.xlsx"');
  res.send(file);
});
