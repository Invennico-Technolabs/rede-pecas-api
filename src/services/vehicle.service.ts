import { logger } from '../config/logger.js';
import { config } from '../config/config.js';
import { capitalize } from '../utils/helpers.js';
import {
  getMostRecentVehicle,
  saveVehicleSession,
  getNhtsaVehicle,
  saveNhtsaVehicle
} from '../models/vehicle.model.js';
import { downloadWhatsAppMedia } from './whatsapp.service.js';
import { saveDocument } from './storage.service.js';
import { sendReply, sendReplyButtons } from './reply.service.js';
import { extractDataWithClaudeVision, VisionData } from './ai.service.js';
import { resolveMessages } from './customer.service.js';
import { savePendingVehicleConfirm, expectVehiclePhoto, clearVehiclePhotoExpected } from './session.service.js';
import {
  isPlausibleYear,
  isPlausibleEngineNumber,
  isPlausibleLicensePlate,
  isValidVinChecksum,
  flagForReview
} from './validation.service.js';

const NHTSA_URL = config.nhtsa.apiUrl;

export interface VINInfo {
  vin: string;
  make: string;
  model: string | null;
  year: string;
  vehicle_type?: string | null;
  engine?: string | null;
  fuel_type?: string | null;
  manufacture_country?: string | null;
}

/**
 * Checks whether a string is a syntactically valid 17-character VIN
 * (excluding the letters I, O, and Q).
 */
export function isVIN(text: string): boolean {
  const vin = text.trim().toUpperCase();
  return /^[A-HJ-NPR-Z0-9]{17}$/.test(vin);
}

/**
 * Resolves a VIN to vehicle details, serving a cached NHTSA lookup when
 * available or querying the NHTSA decode API and caching a successful
 * result, returning null if the VIN can't be decoded.
 */
export async function decodeVIN(vin: string): Promise<VINInfo | null> {
  const vinClean = vin.toUpperCase();

  const cached = await getNhtsaVehicle(vinClean);
  if (cached) {
    logger.info(`[NHTSA] Cache hit for VIN ${vinClean}`);
    return {
      vin: cached.vin,
      make: cached.make,
      model: cached.model,
      year: cached.year,
      vehicle_type: cached.vehicle_type,
      engine: cached.engine,
      fuel_type: cached.fuel_type,
      manufacture_country: cached.manufacture_country,
    };
  }

  try {
    const res = await fetch(
      `${NHTSA_URL}/${vinClean}?format=json`,
      { signal: AbortSignal.timeout(8000) }
    );

    const data = await res.json() as any;
    if (!data?.Results) return null;

    const extract = (variable: string) =>
      data.Results.find((r: any) => r.Variable === variable)?.Value || null;

    const make = extract("Make");
    const model = extract("Model");
    const year = extract("Model Year");
    const vehicleType = extract("Body Class");
    const displacement = extract("Displacement (L)");
    const fuelType = extract("Fuel Type - Primary");
    const country = extract("Plant Country");
    const errors = extract("Error Text");

    if (!make || !year || errors?.includes("No candidates")) {
      logger.warn(`[NHTSA] No match for VIN ${vin}${errors ? `: ${errors}` : ''}`);
      return null;
    }

    logger.info(`[NHTSA] Decoded VIN ${vin}: ${make} ${model || '(model unresolved)'} ${year}`);

    const result: VINInfo = {
      vin: vinClean,
      make: capitalize(make),
      model: model ? capitalize(model) : null,
      year: year,
      vehicle_type: vehicleType || null,
      engine: displacement ? `${displacement}L` : null,
      fuel_type: translateFuelType(fuelType),
      manufacture_country: country || null,
    };

    if (result.model) {
      await saveNhtsaVehicle(result.vin, result as { model: string } & VINInfo);
    }

    return result;

  } catch (error: any) {
    logger.error(`[VIN] Error decoding chassis ${vin}: ${error.message}`);
    return null;
  }
}

/**
 * Translates an NHTSA fuel-type string into its Portuguese equivalent,
 * leaving unrecognized values unchanged.
 */
function translateFuelType(fuelType: string | null): string | null {
  if (!fuelType) return null;
  const map: { [key: string]: string } = {
    "Gasoline": "Gasolina",
    "Diesel": "Diesel",
    "Electric": "Eléctrico",
    "Hybrid": "Híbrido",
    "Flex Fuel": "Flex (gasolina/etanol)",
    "Natural Gas": "Gás Natural",
  };
  return map[fuelType] || fuelType;
}

/** Button ids of the three ways to add a vehicle (also used in the agent's prompt). */
export const VEHICLE_PHOTO_ID = 'vid_doc';
export const VEHICLE_VIN_ID = 'vid_vin';
export const VEHICLE_MANUAL_ID = 'vid_manual';

/**
 * The customer chose to add a vehicle by photo: asks for it, and from now on
 * their next photo is read as a vehicle document.
 */
export async function askForVehiclePhoto(phone: string): Promise<void> {
  await expectVehiclePhoto(phone);
  const messages = await resolveMessages(phone);
  await sendReply(phone, messages.document.askPhotoPrompt());
}

/**
 * Sends a document-processing failure message along with retry/manual
 * buttons. "Try again" is the photo option again, so it re-arms the wait.
 */
async function sendRetryOrManualPrompt(phone: string, body: string): Promise<void> {
  const messages = await resolveMessages(phone);
  await sendReplyButtons(phone, body, messages.document.retryButtons, [VEHICLE_PHOTO_ID, VEHICLE_MANUAL_ID]);
}

/**
 * Downloads a vehicle document/VIN photo and runs it through Claude
 * Vision, cross-checking any extracted VIN against NHTSA, then either bounces
 * back a retry/manual prompt on failure or asks the customer to confirm the extracted vehicle.
 */
export async function processVehicleDocument(phone: string, mediaId: string): Promise<void> {
  const messages = await resolveMessages(phone);
  await sendReply(phone, messages.document.received());

  const imageBase64 = await downloadWhatsAppMedia(mediaId);
  if (!imageBase64) {
    await sendRetryOrManualPrompt(phone, messages.document.downloadFailed());
    return;
  }

  // Persist the photo locally (never kept before this) so it's still
  // reachable after Meta's ~30-day media id/URL expiry, without a second
  // Graph API round trip. WhatsApp photo uploads are always JPEG.
  await saveDocument(phone, 'vehicle_photo', Buffer.from(imageBase64, 'base64'), 'image/jpeg', null, mediaId);

  let extracted: VisionData | null;
  try {
    extracted = await extractDataWithClaudeVision(imageBase64);
  } catch (error: any) {
    logger.error(`[VISION] Error processing document for ${phone}: ${error.message}`);
    await sendRetryOrManualPrompt(phone, messages.document.processingError());
    return;
  }

  if (!extracted) {
    // Not a vehicle document (maybe a payment proof): stop waiting for one, so
    // their next file isn't read as a vehicle unless they tap "Try again".
    await clearVehiclePhotoExpected(phone);
    await sendRetryOrManualPrompt(phone, messages.document.notRecognized());
    return;
  }

  let make = extracted.make || null;
  let model = extracted.model || null;
  let year = extracted.year || null;
  let fuelType = extracted.fuel_type || null;
  let engineSize = extracted.engine_size || null;
  let nhtsaConfirmed = false;
  let chassisChecksumValid: boolean | null = null;

  if (extracted.chassis_number && isVIN(extracted.chassis_number)) {
    chassisChecksumValid = isValidVinChecksum(extracted.chassis_number);
    const decoded = await decodeVIN(extracted.chassis_number.toUpperCase());
    if (decoded) {
      // NHTSA wins for every field it actually resolved, but a partial
      // decode must not erase what was read off the document — non-US-market
      // VINs (e.g. Kia Sportage KNAP…, Toyota JP, VW DE) often come back as
      // make + year with a null model, which used to wipe the livrete's
      // "SPORTAGE" and fail with missingEssentialData every time.
      make = decoded.make || make;
      model = decoded.model || model;
      year = decoded.year || year;
      fuelType = decoded.fuel_type || fuelType;
      engineSize = decoded.engine || engineSize;
      nhtsaConfirmed = true;
    }
  }

  if (!extracted.valid && !nhtsaConfirmed) {
    logger.info(`[VISION] Document extraction invalid for ${phone}: ${extracted.reason || 'no reason given'}`);
    await sendRetryOrManualPrompt(phone, messages.document.invalid());
    return;
  }

  if (!make || !model) {
    logger.info(
      `[VISION] Missing make/model for ${phone}: vision make="${extracted.make}" model="${extracted.model}" ` +
      `chassis="${extracted.chassis_number}" nhtsaDecoded=${nhtsaConfirmed} -> make="${make}" model="${model}"`
    );
    await sendRetryOrManualPrompt(phone, messages.document.missingEssentialData());
    return;
  }

  // Non-essential extracted fields are discarded (not retried) when
  // implausible, same treatment as a missing field — there's no
  // photo-retry loop for a single bad field once make/model are in hand.
  if (year && !isPlausibleYear(year)) {
    logger.info(`[VISION] Implausible year extracted for ${phone}, discarding: "${year}"`);
    year = null;
  }

  let engineNumber = extracted.engine_number || null;
  if (engineNumber && !isPlausibleEngineNumber(engineNumber)) {
    logger.info(`[VISION] Implausible engine number extracted for ${phone}, discarding: "${engineNumber}"`);
    engineNumber = null;
  }

  let licensePlate = extracted.license_plate || null;
  if (licensePlate && !isPlausibleLicensePlate(licensePlate)) {
    logger.info(`[VISION] Implausible license plate extracted for ${phone}, discarding: "${licensePlate}"`);
    licensePlate = null;
  }

  await saveVehicleSession(phone, {
    vin: extracted.chassis_number || null,
    make,
    model,
    year: year || null,
    fuel_type: fuelType,
    engine_size: engineSize,
    engine_number: engineNumber,
    license_plate: licensePlate,
  });
  await clearVehiclePhotoExpected(phone);

  if (nhtsaConfirmed && chassisChecksumValid === false) {
    // Same non-blocking treatment as the VIN-entry path — NHTSA already
    // confirmed this vehicle, so we flag rather than reject.
    const saved = await getMostRecentVehicle(phone);
    if (saved) {
      await flagForReview('vehicle', saved.id, 'vin', `NHTSA decoded this chassis number, but it failed the ISO 3779 check-digit verification: "${extracted.chassis_number}"`);
    }
  }

  const description = [
    `${make} ${model}${year ? ` ${year}` : ''}`,
    engineSize || null,
    fuelType || null,
    licensePlate ? messages.document.licensePlateLabel(licensePlate) : null,
    extracted.chassis_number ? messages.document.chassisLabel(extracted.chassis_number.toUpperCase()) : null,
  ].filter(Boolean).join(' · ');

  await sendReplyButtons(phone, messages.document.confirmBody(description), messages.vin.confirmButtons);
  // The vehicle is already saved; if the customer answers "Não" the sales
  // agent removes it via answer_pending_choice (vehicle_confirm).
  const saved = await getMostRecentVehicle(phone);
  if (saved) await savePendingVehicleConfirm(phone, { vehicleId: saved.id, description });
}
