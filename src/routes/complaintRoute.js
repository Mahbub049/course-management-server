// server/src/routes/complaintRoute.js

const express = require('express');
const { issueAttachmentUpload } = require('../middleware/issueAttachmentUpload');
const router = express.Router();
const { getIssueReport } = require('../controllers/issueReportController');

const {
  authMiddleware,
  requireStudent,
  requireTeacher,
} = require('../middleware/authMiddleware');

const {
  createStudentComplaint,
  updateStudentComplaint,
  getStudentComplaints,
  getTeacherComplaints,
  replyToComplaint,
  resolveAttendanceComplaint,
  bulkManageIssueAccess,
} = require('../controllers/complaintController');

// STUDENT routes
router.post(
  '/student',
  authMiddleware,
  requireStudent,
  issueAttachmentUpload,
  createStudentComplaint
);

router.put('/student/:id', authMiddleware, requireStudent, issueAttachmentUpload, updateStudentComplaint);

router.get('/student', authMiddleware, requireStudent, getStudentComplaints);

// TEACHER routes
router.get('/teacher', authMiddleware, requireTeacher, getTeacherComplaints);
router.get('/teacher/report', authMiddleware, requireTeacher, getIssueReport);
router.post('/teacher/access/bulk', authMiddleware, requireTeacher, bulkManageIssueAccess);

router.post(
  '/teacher/:id/resolve-attendance',
  authMiddleware,
  requireTeacher,
  resolveAttendanceComplaint
);

router.put(
  '/teacher/:id',
  authMiddleware,
  requireTeacher,
  replyToComplaint
);

module.exports = router;
