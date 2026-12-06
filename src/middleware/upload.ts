import multer from 'multer';

// Use memoryStorage so the uploaded file buffer is processed in memory,
// validated with binary signatures, and durably sent directly to the Storage Service.
const storage = multer.memoryStorage();

export const upload = multer({
  storage,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB max limit
  },
  fileFilter: (req, file, cb) => {
    const allowedMime = [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/msword',
      'image/png',
      'image/jpeg',
      'image/jpg',
    ];

    if (allowedMime.includes(file.mimetype) && file.originalname.match(/\.(pdf|docx|doc|png|jpg|jpeg)$/i)) {
      cb(null, true);
    } else {
      const err: any = new Error('Invalid document format. Only PDF, DOCX, and image formats are accepted.');
      err.statusCode = 400;
      cb(err);
    }
  },
});
