import express from 'express';
import multer from 'multer';
import {
  getProductsHandler,
  getProductHandler,
  updateProductHandler,
  deleteProductHandler,
  importProductsBatchHandler,
  importProductsFileHandler,
  downloadInventoryTemplateHandler,
  uploadProductImageHandler,
  bulkUploadProductImagesHandler,
} from '../../controllers/product.controller.js';
import { authMiddleware } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import { adminValidation } from '../../validations/index.js';

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

router.get('/products', authMiddleware, getProductsHandler);
router.post('/products/images/bulk', authMiddleware, imageUpload.array('images', 200), bulkUploadProductImagesHandler);
router.get('/products/:id', authMiddleware, validate(adminValidation.productIdParams), getProductHandler);
router.patch('/products/:id', authMiddleware, validate(adminValidation.productUpdate), updateProductHandler);
router.post('/products/:id/image', authMiddleware, validate(adminValidation.productIdParams), imageUpload.single('image'), uploadProductImageHandler);
router.delete('/products/:id', authMiddleware, validate(adminValidation.productIdParams), deleteProductHandler);
router.get('/inventory/template', authMiddleware, downloadInventoryTemplateHandler);
router.post('/inventory/upload', authMiddleware, validate(adminValidation.importProductsBatch), importProductsBatchHandler);
router.post('/inventory/import', authMiddleware, upload.single('file'), importProductsFileHandler);

export default router;
