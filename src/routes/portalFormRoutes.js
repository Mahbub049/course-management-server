const router = require('express').Router();
const c = require('../controllers/portalFormController');
const { teacherOnly, studentOnly } = require('../middleware/authMiddleware');
const { portalFormUpload } = require('../middleware/portalFormUpload');

router.get('/teacher/course/:courseId', ...teacherOnly, c.listTeacher);
router.get('/teacher/course/:courseId/roster', ...teacherOnly, c.getCourseRoster);
router.post('/teacher/course/:courseId', ...teacherOnly, c.create);
router.get('/teacher/:formId', ...teacherOnly, c.teacherDetails);
router.put('/teacher/:formId', ...teacherOnly, c.update);
router.delete('/teacher/:formId', ...teacherOnly, c.remove);
router.put('/teacher/:formId/submissions/:submissionId/members', ...teacherOnly, c.updateGroupMembers);
router.delete('/teacher/:formId/submissions/:submissionId', ...teacherOnly, c.deleteSubmission);
router.post('/teacher/:formId/topics', ...teacherOnly, c.assignTopics);
router.post('/teacher/:formId/notices', ...teacherOnly, c.addNotice);
router.delete('/teacher/:formId/notices/:noticeId', ...teacherOnly, c.deleteNotice);
router.put('/teacher/:formId/disputes/:disputeId', ...teacherOnly, c.resolveDispute);

// Temporary student-only pause; teacher routes and saved form data remain intact.
// Match the client STUDENT_FORMS_ENABLED switch when re-enabling.
const STUDENT_FORMS_ENABLED = false;
router.use('/student', ...studentOnly, (_req, res, next) => {
  if (!STUDENT_FORMS_ENABLED) {
    return res.status(403).json({ message: 'Student forms are temporarily unavailable.' });
  }
  next();
});

router.get('/student/topic-alerts', c.unreadTopicAlerts);
router.post('/student/topic-alerts/seen', c.markTopicAlertsSeen);
router.get('/student', c.listStudent);
router.get('/student/:formId', c.studentDetails);
router.post('/student/:formId/submit', portalFormUpload.any(), c.submit);
router.put('/student/:formId/submissions/:submissionId/members', c.updateGroupMembers);
router.post('/student/:formId/disputes', c.addDispute);
module.exports = router;
