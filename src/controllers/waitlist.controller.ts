import { Request, Response } from 'express';
import { catchAsync } from '../utils/catchAsync.js';
import { ApiError } from '../utils/ApiError.js';
import { formatDateTime } from '../utils/helpers.js';
import { getProductById } from '../models/product.model.js';
import {
  countWaitlistByStatus,
  deleteWaitlistRequest,
  getWaitlistRequest,
  listWaitlistRequests,
  markWaitlistRequestNotified,
  type WaitlistStatus,
} from '../models/waitlist.model.js';
import { notifyWaitlistedCustomers } from '../services/product.service.js';

/**
 * Backs `GET /v1/admin/waitlist?status=` — returns `{ requests, counts }`:
 * up to 500 requests (one status, or all), newest first, with the customer,
 * the offer and its current stock, and the number of requests per status.
 */
export const getWaitlistHandler = catchAsync(async (req: Request, res: Response) => {
  const status = req.query.status as WaitlistStatus | undefined;
  const [requests, counts] = await Promise.all([listWaitlistRequests(status), countWaitlistByStatus()]);

  res.status(200).json({
    success: true,
    message: 'Waitlist retrieved.',
    code: 200,
    data: {
      requests: requests.map((r) => ({
        ...r,
        price: Number(r.price),
        created_at: formatDateTime(r.created_at),
        notified_at: formatDateTime(r.notified_at),
        responded_at: formatDateTime(r.responded_at),
      })),
      counts,
    },
    meta: { timestamp: new Date().toISOString() },
  });
});

/**
 * Backs `POST /v1/admin/waitlist/:id/notify` — sends that customer the
 * restock message now (Order now / Not now buttons). Refused with 409 while
 * the offer is out of stock or inactive, since there would be nothing to order.
 */
export const notifyWaitlistRequestHandler = catchAsync(async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const request = await getWaitlistRequest(id);
  if (!request) throw new ApiError(404, `Waitlist request ${id} not found`);

  const product = await getProductById(request.product_id);
  if (!product || Number(product.quantity) <= 0) {
    throw new ApiError(409, 'This product is out of stock or inactive. Add stock before notifying the customer.');
  }

  await markWaitlistRequestNotified(id);
  await notifyWaitlistedCustomers([
    { productId: request.product_id, productName: product.name, phones: [request.customer_phone] },
  ]);

  res.status(200).json({
    success: true,
    message: `Customer notified about ${product.name}.`,
    code: 200,
    data: null,
    meta: { timestamp: new Date().toISOString() },
  });
});

/**
 * Backs `DELETE /v1/admin/waitlist/:id` — removes the request; the customer
 * is no longer told when the product is restocked.
 */
export const deleteWaitlistRequestHandler = catchAsync(async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const deleted = await deleteWaitlistRequest(id);
  if (!deleted) throw new ApiError(404, `Waitlist request ${id} not found`);

  res.status(200).json({
    success: true,
    message: `Waitlist request ${id} removed.`,
    code: 200,
    data: null,
    meta: { timestamp: new Date().toISOString() },
  });
});
