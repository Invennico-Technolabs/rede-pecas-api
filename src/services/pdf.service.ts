import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';
import { config } from '../config/config.js';
import { logger } from '../config/logger.js';
import { formatPrice } from '../utils/helpers.js';
import { getMessages, DEFAULT_LOCALE } from '../i18n/messages.js';
import { sendWhatsAppMessage } from './whatsapp.service.js';
import { sendReplyButtons } from './reply.service.js';
import { db } from '../config/db.js';

/**
 * Formats a Date as a DD/MM/YYYY string for display on generated PDFs.
 */
function formatDate(date: Date): string {
  const d = new Date(date);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

/**
 * Returns a new Date offset by the given number of days from the input date.
 */
function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

/**
 * Tracks a generated PDF's durable on-disk location in `customer_documents`
 * (see storage.service.ts) so it never needs to be re-rendered or
 * re-fetched from Meta once already generated.
 */
async function recordGeneratedDocument(
  phone: string,
  kind: 'proforma_pdf' | 'invoice_pdf',
  filePath: string,
  orderNumber: string
): Promise<void> {
  await db.query(
    `INSERT INTO customer_documents (phone, kind, order_number, file_path, mime_type) VALUES ($1, $2, $3, $4, 'application/pdf')`,
    [phone, kind, orderNumber, filePath]
  );
}

export interface ProformaLineItem {
  description: string;
  reference: string;
  price: number;
  supplierNote?: string | null;
  // True for an attached installation-style service line (see
  // orders.service_name/items[].serviceName) — rendered in a distinct
  // "Services" section below the products table, not interleaved with them.
  isService?: boolean;
}

type PdfDoc = InstanceType<typeof PDFDocument>;

// Layout bounds on an A4 page (842pt tall). Content stops at CONTENT_BOTTOM
// so it never runs into the proforma footer rule drawn at y = 760.
const PAGE_TOP = 50;
const CONTENT_BOTTOM = 745;
const TABLE_X = 50;
const TABLE_WIDTH = 495;
const HEADER_HEIGHT = 28;
const ROW_HEIGHT = 36;
const SERVICE_HEADER_HEIGHT = 24;
const SERVICE_ROW_HEIGHT = 28;

/** Column labels both PDFs share (from `pdf.proforma` / `pdf.invoice`). */
interface LineItemTableLabels {
  tableDescription: string;
  tableReference: string;
  tableQty: string;
  tableUnitPrice: string;
  tableTotal: string;
  servicesHeader: () => string;
  servicesTotal: () => string;
}

/** Colours and options that differ between the proforma and the invoice. */
interface LineItemTableTheme {
  headerColor: string;
  rowColor: string;
  serviceHeaderColor: string;
  serviceRowColor: string;
  // Thin grey border around each table segment (proforma only).
  border: boolean;
  // Draws page furniture (e.g. the footer) before a new page is added.
  beforePageBreak?: () => void;
}

/**
 * Adds a page when `needed` points no longer fit below `y`, and returns the
 * y to continue drawing at.
 */
function ensureRoom(doc: PdfDoc, y: number, needed: number, theme: LineItemTableTheme): number {
  if (y + needed <= CONTENT_BOTTOM) return y;
  theme.beforePageBreak?.();
  doc.addPage();
  return PAGE_TOP;
}

/**
 * Draws the products table and, when present, the services section, from
 * `startY`, breaking onto new pages as needed and repeating the column
 * header on each one. Returns the y just below the last thing drawn.
 */
function drawLineItemTables(
  doc: PdfDoc,
  lineItems: ProformaLineItem[],
  startY: number,
  labels: LineItemTableLabels,
  theme: LineItemTableTheme
): number {
  const products = lineItems.filter((line) => !line.isService);
  const services = lineItems.filter((line) => line.isService);

  const strokeSegment = (top: number, bottom: number) => {
    if (!theme.border) return;
    doc.rect(TABLE_X, top, TABLE_WIDTH, bottom - top).strokeColor('#CCCCCC').lineWidth(0.5).stroke();
  };

  const drawProductHeader = (y: number): number => {
    doc.rect(TABLE_X, y, TABLE_WIDTH, HEADER_HEIGHT).fillColor(theme.headerColor).fill();
    doc.fontSize(10).fillColor('#FFFFFF').font('Helvetica-Bold')
      .text(labels.tableDescription, 60, y + 9)
      .text(labels.tableReference, 265, y + 9)
      .text(labels.tableQty, 360, y + 9, { width: 30, align: 'center' })
      .text(labels.tableUnitPrice, 395, y + 9, { width: 75, align: 'right' })
      .text(labels.tableTotal, 475, y + 9, { width: 65, align: 'right' });
    return y + HEADER_HEIGHT;
  };

  // Products: header plus at least one row must fit before starting.
  let segmentTop = ensureRoom(doc, startY, HEADER_HEIGHT + ROW_HEIGHT, theme);
  let y = drawProductHeader(segmentTop);
  for (const line of products) {
    // A long name wraps; the row grows so the supplier note sits below it.
    doc.fontSize(10).font('Helvetica');
    const descriptionHeight = doc.heightOfString(line.description, { width: 195 });
    const noteHeight = line.supplierNote ? 11 : 0;
    const rowHeight = Math.max(ROW_HEIGHT, 6 + descriptionHeight + noteHeight + 6);

    if (y + rowHeight > CONTENT_BOTTOM) {
      strokeSegment(segmentTop, y);
      segmentTop = ensureRoom(doc, y, rowHeight, theme);
      y = drawProductHeader(segmentTop);
    }
    doc.rect(TABLE_X, y, TABLE_WIDTH, rowHeight).fillColor(theme.rowColor).fill();
    doc.fontSize(10).fillColor('#333333').font('Helvetica')
      .text(line.description, 60, y + 6, { width: 195 })
      .text(line.reference, 265, y + 12)
      .text('1', 360, y + 12, { width: 30, align: 'center' })
      .text(formatPrice(line.price), 395, y + 12, { width: 75, align: 'right' })
      .text(formatPrice(line.price), 475, y + 12, { width: 65, align: 'right' });
    if (line.supplierNote) {
      doc.fontSize(8).fillColor('#777777').text(line.supplierNote, 60, y + 6 + descriptionHeight + 1);
    }
    y += rowHeight;
  }
  strokeSegment(segmentTop, y);

  if (services.length === 0) return y;

  const drawServiceHeader = (top: number): number => {
    doc.rect(TABLE_X, top, TABLE_WIDTH, SERVICE_HEADER_HEIGHT).fillColor(theme.serviceHeaderColor).fill();
    doc.fontSize(10).fillColor('#FFFFFF').font('Helvetica-Bold')
      .text(labels.tableDescription, 60, top + 7)
      .text(labels.tableTotal, 475, top + 7, { width: 65, align: 'right' });
    return top + SERVICE_HEADER_HEIGHT;
  };

  // Section title (20 gap + 18 label) stays with its header and first row.
  const labelY = ensureRoom(doc, y + 20, 18 + SERVICE_HEADER_HEIGHT + SERVICE_ROW_HEIGHT, theme);
  doc.fontSize(11).fillColor(theme.headerColor).font('Helvetica-Bold').text(labels.servicesHeader(), 50, labelY);
  segmentTop = labelY + 18;
  y = drawServiceHeader(segmentTop);
  for (const line of services) {
    if (y + SERVICE_ROW_HEIGHT > CONTENT_BOTTOM) {
      strokeSegment(segmentTop, y);
      segmentTop = ensureRoom(doc, y, SERVICE_ROW_HEIGHT, theme);
      y = drawServiceHeader(segmentTop);
    }
    doc.rect(TABLE_X, y, TABLE_WIDTH, SERVICE_ROW_HEIGHT).fillColor(theme.serviceRowColor).fill();
    doc.fontSize(10).fillColor('#333333').font('Helvetica')
      .text(line.description, 60, y + 8, { width: 400 })
      .text(formatPrice(line.price), 475, y + 8, { width: 65, align: 'right' });
    y += SERVICE_ROW_HEIGHT;
  }
  strokeSegment(segmentTop, y);

  const servicesTotal = services.reduce((sum, line) => sum + (Number(line.price) || 0), 0);
  const totalY = ensureRoom(doc, y + 6, 14, theme);
  doc.fontSize(9).fillColor(theme.headerColor).font('Helvetica-Bold')
    .text(`${labels.servicesTotal()}: ${formatPrice(servicesTotal)}`, 50, totalY, { width: 495, align: 'right' });
  return totalY + 14;
}

/**
 * Renders a locale-aware proforma invoice PDF for an order (one row per
 * line item, totals, and payment instructions) to a temp file and resolves
 * with its path once the write stream finishes. Takes the line items
 * directly — one product line (+ an optional following service line) for a
 * single-product order, or one line per available product/service for a
 * multi-item "basket" order — so this is the one PDF renderer for both.
 */
export async function generateProformaPDF(
  orderNumber: string,
  phone: string,
  lineItems: ProformaLineItem[],
  locale: 'pt' | 'en' = DEFAULT_LOCALE
): Promise<string> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const customerDir = path.join(config.storageDir, phone);
    if (!fs.existsSync(customerDir)) {
      fs.mkdirSync(customerDir, { recursive: true });
    }
    const filePath = path.join(customerDir, `proforma-${orderNumber}.pdf`);
    const stream = fs.createWriteStream(filePath);
    doc.pipe(stream);

    const pc = getMessages(locale).pdf.proforma;

    doc.fontSize(20).fillColor('#1A3A5C').font('Helvetica-Bold').text(pc.companyName, 50, 50);
    doc.fontSize(10).fillColor('#555555').font('Helvetica')
      .text(pc.tagline, 50, 76)
      .text(pc.phone, 50, 90)
      .text(pc.email, 50, 104);

    doc.fontSize(16).fillColor('#1A3A5C').font('Helvetica-Bold')
      .text(pc.title, 300, 50, { align: 'right', width: 245 });
    doc.fontSize(10).fillColor('#555555').font('Helvetica')
      .text(pc.numberLabel(orderNumber), 300, 74, { align: 'right', width: 245 })
      .text(pc.dateLabel(formatDate(new Date())), 300, 88, { align: 'right', width: 245 })
      .text(pc.validityLabel(formatDate(addDays(new Date(), 2))), 300, 102, { align: 'right', width: 245 });

    doc.moveTo(50, 145).lineTo(545, 145).strokeColor('#2E6DA4').lineWidth(2).stroke();

    doc.fontSize(11).fillColor('#1A3A5C').font('Helvetica-Bold').text(pc.clientHeader, 50, 160);
    doc.fontSize(10).fillColor('#333333').font('Helvetica')
      .text(pc.whatsappLabel(phone), 50, 178)
      .text(pc.clientDataNote, 50, 193);

    // Footer rule + text, drawn on every page (before each break and at the end).
    const drawFooter = () => {
      doc.moveTo(50, 760).lineTo(545, 760).strokeColor('#2E6DA4').lineWidth(1).stroke();
      doc.fontSize(8).fillColor('#999999').font('Helvetica')
        .text(pc.footer, 50, 768, { align: 'center', width: 495 });
    };
    const theme: LineItemTableTheme = {
      headerColor: '#1A3A5C',
      rowColor: '#F5F7FA',
      serviceHeaderColor: '#2E6DA4',
      serviceRowColor: '#EAF1F8',
      border: true,
      beforePageBreak: drawFooter,
    };

    const contentEndY = drawLineItemTables(doc, lineItems, 240, pc, theme);

    const total = lineItems.reduce((sum, line) => sum + (Number(line.price) || 0), 0);

    // The total, payment instructions and terms note (~205pt) stay together.
    const totalY = ensureRoom(doc, contentEndY + 36, 205, theme);
    doc.rect(350, totalY, 195, 28).fillColor('#1A3A5C').fill();
    doc.fontSize(12).fillColor('#FFFFFF').font('Helvetica-Bold')
      .text(pc.totalDue, 360, totalY + 8)
      .text(formatPrice(total), 455, totalY + 8, { width: 85, align: 'right' });

    const payY = totalY + 60;
    doc.fontSize(11).fillColor('#1A3A5C').font('Helvetica-Bold')
      .text(pc.paymentInstructionsHeader, 50, payY);
    doc.rect(50, payY + 18, 495, 80).fillColor('#EEF4FB').strokeColor('#2E6DA4').lineWidth(0.5).fillAndStroke();
    doc.fontSize(10).fillColor('#333333').font('Helvetica')
      .text(pc.bankLine, 60, payY + 28)
      .text(pc.multicaixaLine, 60, payY + 44)
      .text(pc.referenceLine(orderNumber), 60, payY + 60)
      .text(pc.afterPaymentLine, 60, payY + 76);

    doc.fontSize(9).fillColor('#777777').font('Helvetica')
      .text(pc.termsNote, 50, payY + 120, { width: 495 });

    drawFooter();

    doc.end();
    stream.on('finish', async () => {
      try {
        await recordGeneratedDocument(phone, 'proforma_pdf', filePath, orderNumber);
      } catch (err) {
        logger.error(`Error recording generated proforma PDF for order ${orderNumber}`, err);
      }
      resolve(filePath);
    });
    stream.on('error', (err) => reject(err));
  });
}

/**
 * Uploads a generated proforma PDF to the WhatsApp Cloud API and sends it
 * to the customer as a document message with a locale-aware caption.
 */
export async function sendProformaWhatsApp(
  phone: string,
  pdfPath: string,
  orderNumber: string,
  locale: 'pt' | 'en' = DEFAULT_LOCALE
): Promise<void> {
  const API_URL = `${config.whatsapp.graphApiUrl}/${config.whatsapp.phoneNumberId}`;
  const token = config.whatsapp.token;

  try {
    const fileBuffer = fs.readFileSync(pdfPath);
    const formData = new FormData();
    formData.append('messaging_product', 'whatsapp');
    formData.append('type', 'application/pdf');
    formData.append('file', new Blob([fileBuffer], { type: 'application/pdf' }), `${orderNumber}.pdf`);

    const uploadRes = await fetch(`${API_URL}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    });

    if (!uploadRes.ok) {
      const uploadError = await uploadRes.json();
      logger.error('WhatsApp PDF Media Upload Failed', uploadError);
      throw new Error(`Media upload failed with status ${uploadRes.status}`);
    }

    const { id: mediaId } = await uploadRes.json() as any;

    await fetch(`${API_URL}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: phone,
        type: 'document',
        document: {
          id: mediaId,
          filename: `Proforma_${orderNumber}.pdf`,
          caption: getMessages(locale).pdf.sendMessage.documentCaption(orderNumber),
        },
      }),
    });

    logger.info(`Proforma PDF sent successfully to ${phone}`);
  } catch (error: any) {
    logger.error(`Error sending proforma to ${phone}: ${error.message}`);
    throw error;
  }
}

/**
 * Uploads a generated final invoice PDF to the WhatsApp Cloud API and
 * sends the customer a locale-aware notification text followed by the invoice document.
 */
export async function sendFinalInvoiceWhatsApp(
  phone: string,
  pdfPath: string,
  orderNumber: string,
  customerName: string,
  locale: 'pt' | 'en' = DEFAULT_LOCALE
): Promise<void> {
  const API_URL = `${config.whatsapp.graphApiUrl}/${config.whatsapp.phoneNumberId}`;
  const token = config.whatsapp.token;

  try {
    const fileBuffer = fs.readFileSync(pdfPath);
    const formData = new FormData();
    formData.append('messaging_product', 'whatsapp');
    formData.append('type', 'application/pdf');
    formData.append('file', new Blob([fileBuffer], { type: 'application/pdf' }), `Factura_${orderNumber}.pdf`);

    const uploadRes = await fetch(`${API_URL}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    });

    if (!uploadRes.ok) {
      throw new Error(`Media upload for final invoice failed: ${uploadRes.status}`);
    }

    const { id: mediaId } = await uploadRes.json() as any;

    const mc = getMessages(locale).pdf.finalInvoice;
    await sendWhatsAppMessage(phone, mc.notification(customerName));

    // The invoice document and the Order Status button ride in the same
    // interactive message — sendReplyButtons (not a raw whatsapp.service.ts
    // call) so the button inherits the standard active-prompt dedupe.
    await sendReplyButtons(
      phone,
      mc.documentCaption(orderNumber),
      [mc.orderStatusButtonLabel()],
      [`order_status_${orderNumber}`],
      { type: 'document', id: mediaId, filename: `Factura_${orderNumber}.pdf` }
    );

    logger.info(`Final invoice PDF sent successfully to ${phone}`);
  } catch (error: any) {
    logger.error(`Error sending final invoice to ${phone}: ${error.message}`);
    throw error;
  }
}

/**
 * Renders a locale-aware final invoice PDF for an approved order (one row
 * per line item, total paid) to a temp file and resolves with its path once
 * the write stream finishes. Takes the line items directly, same shape and
 * same reasoning as `generateProformaPDF` — one renderer for both a
 * single-product order and a multi-item "basket" order.
 */
export async function generateInvoicePDF(
  order: any,
  lineItems: ProformaLineItem[],
  locale: 'pt' | 'en' = DEFAULT_LOCALE
): Promise<string> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const customerDir = path.join(config.storageDir, order.customer_phone);
    if (!fs.existsSync(customerDir)) {
      fs.mkdirSync(customerDir, { recursive: true });
    }
    const filePath = path.join(customerDir, `invoice-${order.number}.pdf`);
    const stream = fs.createWriteStream(filePath);
    doc.pipe(stream);

    const mc = getMessages(locale).pdf.invoice;

    doc.fontSize(20).fillColor('#2E7D32').font('Helvetica-Bold').text(mc.headerTitle, 50, 50);
    doc.fontSize(10).fillColor('#555555').font('Helvetica')
      .text(mc.tagline, 50, 76);

    doc.fontSize(16).fillColor('#2E7D32').font('Helvetica-Bold')
      .text(mc.title, 300, 50, { align: 'right', width: 245 });
    doc.fontSize(10).fillColor('#555555').font('Helvetica')
      .text(mc.numberLabel(`FA-${new Date().getFullYear()}/${order.number.split('-').pop()}`), 300, 74, { align: 'right', width: 245 })
      .text(mc.dateLabel(formatDate(new Date())), 300, 88, { align: 'right', width: 245 });

    doc.moveTo(50, 145).lineTo(545, 145).strokeColor('#2E7D32').lineWidth(2).stroke();

    const clientName = order.customer_name || 'Cliente';

    doc.fontSize(11).fillColor('#2E7D32').font('Helvetica-Bold').text(mc.clientHeader, 50, 160);
    doc.fontSize(10).fillColor('#333333').font('Helvetica')
      .text(mc.nameLabel(clientName), 50, 178)
      .text(mc.whatsappLabel(order.customer_phone), 50, 193);

    const theme: LineItemTableTheme = {
      headerColor: '#2E7D32',
      rowColor: '#F1F8E9',
      serviceHeaderColor: '#2E7D32',
      serviceRowColor: '#F1F8E9',
      border: false,
    };

    const contentEndY = drawLineItemTables(doc, lineItems, 240, mc, theme);

    const total = lineItems.reduce((sum, line) => sum + (Number(line.price) || 0), 0);

    // The total and the AGT stamp below it (~135pt) stay together.
    const totalY = ensureRoom(doc, contentEndY + 36, 135, theme);
    doc.rect(350, totalY, 195, 28).fillColor('#2E7D32').fill();
    doc.fontSize(12).fillColor('#FFFFFF').font('Helvetica-Bold')
      .text(mc.totalPaid, 360, totalY + 8)
      .text(formatPrice(total), 455, totalY + 8, { width: 85, align: 'right' });

    doc.fontSize(8).fillColor('#555555').font('Helvetica-Oblique')
      .text(mc.agtStamp, 50, totalY + 120);

    doc.end();
    stream.on('finish', async () => {
      try {
        await recordGeneratedDocument(order.customer_phone, 'invoice_pdf', filePath, order.number);
      } catch (err) {
        logger.error(`Error recording generated invoice PDF for order ${order.number}`, err);
      }
      resolve(filePath);
    });
    stream.on('error', (err) => reject(err));
  });
}
