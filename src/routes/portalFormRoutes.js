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

router.get('/student/topic-alerts', ...studentOnly, c.unreadTopicAlerts);
router.post('/student/topic-alerts/seen', ...studentOnly, c.markTopicAlertsSeen);
router.get('/student', ...studentOnly, c.listStudent);
router.get('/student/:formId', ...studentOnly, c.studentDetails);
router.post('/student/:formId/submit', ...studentOnly, portalFormUpload.any(), c.submit);
router.put('/student/:formId/submissions/:submissionId/members', ...studentOnly, c.updateGroupMembers);
router.post('/student/:formId/disputes', ...studentOnly, c.addDispute);
module.exports = router;
