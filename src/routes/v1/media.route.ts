import express, { Request, Response } from 'express';
import { resolveCatalogImagePath } from '../../services/storage.service.js';
import { ApiError } from '../../utils/ApiError.js';

const router = express.Router();

router.get('/catalog/:type/:filename', (req: Request, res: Response) => {
  const type = String(req.params.type);
  const filename = String(req.params.filename);
  const filePath = resolveCatalogImagePath(type, filename);
  if (!filePath) {
    throw new ApiError(404, 'Image not found.');
  }

  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(filePath);
});

export default router;
