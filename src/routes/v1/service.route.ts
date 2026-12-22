import express from 'express';
import multer from 'multer';
import {
  getServicesHandler,
  getServiceHandler,
  updateServiceHandler,
  deleteServiceHandler,
  importServicesBatchHandler,
  importServicesFileHandler,
  downloadServicesTemplateHandler,
  uploadServiceImageHandler,
  bulkUploadServiceImagesHandler,
} from '../../controllers/service.controller.js';
import { authMiddleware } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import { serviceValidation } from '../../validations/index.js';

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

router.get('/services', authMiddleware, getServicesHandler);
router.post('/services/images/bulk', authMiddleware, imageUpload.array('images', 200), bulkUploadServiceImagesHandler);
router.get('/services/template', authMiddleware, downloadServicesTemplateHandler);
router.post('/services/upload', authMiddleware, validate(serviceValidation.importServicesBatch), importServicesBatchHandler);
router.post('/services/import', authMiddleware, upload.single('file'), importServicesFileHandler);
router.get('/services/:id', authMiddleware, validate(serviceValidation.serviceIdParams), getServiceHandler);
router.patch('/services/:id', authMiddleware, validate(serviceValidation.serviceUpdate), updateServiceHandler);
router.post('/services/:id/image', authMiddleware, validate(serviceValidation.serviceIdParams), imageUpload.single('image'), uploadServiceImageHandler);
router.delete('/services/:id', authMiddleware, validate(serviceValidation.serviceIdParams), deleteServiceHandler);

export default router;
