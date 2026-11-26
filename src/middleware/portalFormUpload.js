const multer = require('multer');
const path = require('path');
const { MAX_SUBMISSION_UPLOAD_MB } = require('./submissionUploadMiddleware');
const DENIED = new Set(['.exe', '.bat', '.cmd', '.com', '.msi', '.scr', '.sh', '.php', '.js', '.html', '.svg']);
const MAX_FORM_FILE_MB = Math.min(20, MAX_SUBMISSION_UPLOAD_MB);
const portalFormUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FORM_FILE_MB * 1024 * 1024, files: 10, fields: 30 },
  fileFilter(_req, file, cb) {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!/^\.[a-z0-9]{1,10}$/.test(ext) || DENIED.has(ext)) {
      return cb(new Error('Invalid file type. Please upload a standard document or archive.'));
    }
    cb(null, true);
  },
});
module.exports = { portalFormUpload, MAX_FORM_FILE_MB };
