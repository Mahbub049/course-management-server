const express = require("express");
const router = express.Router();

const { authMiddleware, requireTeacher } = require("../middleware/authMiddleware");
const { getMarkEntryProgress } = require("../controllers/markEntryDashboardController");

// Controllers
const {
  createCourse,
  getCourses,
  getCourseById,
  deleteCourse,
  updateCourse,
} = require("../controllers/courseController");

const {
  addStudentToCourse,
  bulkAddStudentsToCourse,
  copyStudentsFromCourse,
  getCourseStudents,
  updateCourseStudent,
  removeStudentFromCourse,
  removeAllStudentsFromCourse,
  resetStudentPassword,
  resetAllStudentPasswords,
  exportCourseStudents,
  sendPasswordsByEmail,
} = require("../controllers/enrollmentController");

const {
  getAssessmentsForCourse,
  createAssessment,
  updateAssessment,
  deleteAssessment,
  publishAssessment,
  unpublishAssessment,
  updateAssessmentStudentVisibility,
} = require("../controllers/assessmentController");

const {
  getMarksForCourse,
  saveMarksForCourse,
  syncMarksFromObe,
} = require("../controllers/markController");


const {
  getObeSetup,
  saveObeSetup,
} = require('../controllers/obeSetupController');

const {
  getObeBlueprints,
  createObeBlueprint,
  updateObeBlueprint,
  deleteObeBlueprint,
} = require('../controllers/obeBlueprintController');

const {
  getObeMarkEntry,
  saveObeMarks,
} = require('../controllers/obeMarkController');

const {
  getObeOutput,
} = require('../controllers/obeOutputController');

const {
  getObeClp,
  saveObeClpSetup,
  saveObeClpMarks,
} = require('../controllers/obeClpController');

const {
  reuseObeData,
} = require('../controllers/obeReuseController');

const {
  getObeExportPayload,
  downloadCourseReviewReport,
} = require("../controllers/obeReportController");

const {
  getAttendanceSummary,
  saveAttendanceSummary,
  getAttendanceSummaryFromSheet,
} = require("../controllers/attendanceSummaryController");

const {
  getTeacherCourseMaterials,
  createCourseMaterial,
  updateCourseMaterial,
  deleteCourseMaterial,
} = require("../controllers/courseMaterialController");

const {
  getTeacherProjectGroups,
  createTeacherProjectGroup,
  updateTeacherProjectGroup,
  deleteTeacherProjectGroup,
} = require("../controllers/projectGroupController");

const {
  getTeacherProjectPhases,
  createProjectPhase,
  moveProjectPhase,
  updateProjectPhase,
  deleteProjectPhase,
} = require("../controllers/projectPhaseController");

const {
  getTeacherProjectSubmissions,
  downloadTeacherProjectSubmissionZip,
} = require("../controllers/projectSubmissionController");

const {
  getTeacherProjectEvaluations,
  saveProjectEvaluation,
} = require("../controllers/projectEvaluationController");


const {
  getSelfStudyBill,
  updateSelfStudyBillIntakes,
  downloadSelfStudyBill,
} = require("../controllers/selfStudyBillController");


const { courseFileUpload } = require("../middleware/courseFileUploadMiddleware");
const {
  getCourseFileState,
  saveCourseFileSetup,
  saveCourseFileMappings,
  saveCourseFileSelection,
  uploadCourseFileDocuments,
  importLabSubmissionToCourseFile,
  updateCourseFileDocument,
  deleteCourseFileDocument,
  downloadCourseFileDocument,
  convertCourseFileOfficeToPdf,
} = require("../controllers/courseFileController");

const {
  getTeacherProjectSyncState,
  saveTeacherProjectSyncConfig,
  runProjectFinalSync,
} = require("../controllers/projectFinalSyncController");

// ✅ Helper middleware chain (order matters!)
const teacherOnly = [authMiddleware, requireTeacher];

// ===================================================
// ✅ COURSES
// ===================================================
router.get("/", ...teacherOnly, getCourses);
router.get("/mark-entry-progress", ...teacherOnly, getMarkEntryProgress);
router.get("/:courseId/students/export", ...teacherOnly, exportCourseStudents);
router.get("/:courseId/self-study-bill", ...teacherOnly, getSelfStudyBill);
router.put("/:courseId/self-study-bill/intakes", ...teacherOnly, updateSelfStudyBillIntakes);
router.post("/:courseId/self-study-bill/download", ...teacherOnly, downloadSelfStudyBill);

router.post("/", ...teacherOnly, createCourse);
router.post("/:courseId/students/send-password-emails", ...teacherOnly, sendPasswordsByEmail);

router.get("/:id", ...teacherOnly, getCourseById);

router.delete("/:id", ...teacherOnly, deleteCourse);

router.put("/:id", ...teacherOnly, updateCourse);


// ===================================================
// ✅ STUDENTS (Enrollment)
// ===================================================
router.post("/:courseId/students", ...teacherOnly, addStudentToCourse);
router.post("/:courseId/students/bulk", ...teacherOnly, bulkAddStudentsToCourse);
router.post("/:courseId/students/copy-from-course", ...teacherOnly, copyStudentsFromCourse);
router.get("/:courseId/students", ...teacherOnly, getCourseStudents);
router.patch("/:courseId/students/:studentId", ...teacherOnly, updateCourseStudent);

// ✅ NEW: remove all students in a course (must be above /:enrollmentId route?)
// This is safe because /students/:enrollmentId has extra segment.
router.delete("/:courseId/students", ...teacherOnly, removeAllStudentsFromCourse);

router.delete("/:courseId/students/:enrollmentId", ...teacherOnly, removeStudentFromCourse);

router.post("/:courseId/students/:studentId/reset-password", ...teacherOnly, resetStudentPassword);

router.post("/:courseId/students/reset-password-all", ...teacherOnly, resetAllStudentPasswords);
// ===================================================
// ✅ ASSESSMENTS
// ===================================================
router.get("/:courseId/assessments", ...teacherOnly, getAssessmentsForCourse);
router.post("/:courseId/assessments", ...teacherOnly, createAssessment);
router.put("/assessments/:assessmentId", ...teacherOnly, updateAssessment);
router.delete("/assessments/:assessmentId", ...teacherOnly, deleteAssessment);

// ===================================================
// ✅ MARKS
// ===================================================
router.get("/:courseId/marks", ...teacherOnly, getMarksForCourse);
router.post("/:courseId/marks", ...teacherOnly, saveMarksForCourse);
router.post("/:courseId/marks/sync-from-obe", ...teacherOnly, syncMarksFromObe);


// ===================================================
// ✅ OBE / CO-PO MODULE
// ===================================================
router.post('/:courseId/obe/reuse', ...teacherOnly, reuseObeData);

router.get('/:courseId/obe/setup', ...teacherOnly, getObeSetup);
router.put('/:courseId/obe/setup', ...teacherOnly, saveObeSetup);

router.get('/:courseId/obe/blueprints', ...teacherOnly, getObeBlueprints);
router.post('/:courseId/obe/blueprints', ...teacherOnly, createObeBlueprint);
router.put('/:courseId/obe/blueprints/:blueprintId', ...teacherOnly, updateObeBlueprint);
router.delete('/:courseId/obe/blueprints/:blueprintId', ...teacherOnly, deleteObeBlueprint);


router.get('/:courseId/obe/marks', ...teacherOnly, getObeMarkEntry);
router.post('/:courseId/obe/marks', ...teacherOnly, saveObeMarks);
router.get('/:courseId/obe/output', ...teacherOnly, getObeOutput);

router.get('/:courseId/obe/clp', ...teacherOnly, getObeClp);
router.put('/:courseId/obe/clp', ...teacherOnly, saveObeClpSetup);
router.post('/:courseId/obe/clp/marks', ...teacherOnly, saveObeClpMarks);

router.get("/:courseId/obe/export-payload", ...teacherOnly, getObeExportPayload);
router.get("/:courseId/obe/crr/download", ...teacherOnly, downloadCourseReviewReport);
// ===================================================
// ✅ ATTENDANCE SUMMARY
// ===================================================
router.get("/:courseId/attendance-summary", ...teacherOnly, getAttendanceSummary);
router.post("/:courseId/attendance-summary", ...teacherOnly, saveAttendanceSummary);

router.get("/:courseId/attendance-summary/from-sheet", ...teacherOnly, getAttendanceSummaryFromSheet);


router.post("/:courseId/assessments/:assessmentId/publish", ...teacherOnly, publishAssessment);
router.post("/:courseId/assessments/:assessmentId/unpublish", ...teacherOnly, unpublishAssessment);
router.patch(
  "/:courseId/assessments/:assessmentId/student-visibility",
  ...teacherOnly,
  updateAssessmentStudentVisibility
);


// ===================================================
// ✅ COURSE MATERIALS
// ===================================================
router.get("/:courseId/materials", ...teacherOnly, getTeacherCourseMaterials);
router.post("/:courseId/materials", ...teacherOnly, createCourseMaterial);
router.put("/materials/:materialId", ...teacherOnly, updateCourseMaterial);
router.delete("/materials/:materialId", ...teacherOnly, deleteCourseMaterial);



// ===================================================
// COURSE FILE PREPARATION (Day courses only)
// ===================================================
router.get("/:courseId/course-file", ...teacherOnly, getCourseFileState);
router.put("/:courseId/course-file/setup", ...teacherOnly, saveCourseFileSetup);
router.put("/:courseId/course-file/mappings", ...teacherOnly, saveCourseFileMappings);
router.put("/:courseId/course-file/selection", ...teacherOnly, saveCourseFileSelection);
router.post("/:courseId/course-file/convert-office-pdf", ...teacherOnly, courseFileUpload.single("file"), convertCourseFileOfficeToPdf);
router.post(
  "/:courseId/course-file/documents",
  ...teacherOnly,
  courseFileUpload.array("files", 40),
  uploadCourseFileDocuments
);
router.post(
  "/:courseId/course-file/import-submission",
  ...teacherOnly,
  importLabSubmissionToCourseFile
);
router.patch(
  "/:courseId/course-file/documents/:documentId",
  ...teacherOnly,
  updateCourseFileDocument
);
router.get(
  "/:courseId/course-file/documents/:documentId/download",
  ...teacherOnly,
  downloadCourseFileDocument
);
router.delete(
  "/:courseId/course-file/documents/:documentId",
  ...teacherOnly,
  deleteCourseFileDocument
);

// ===================================================
// ✅ PROJECT GROUPS (Teacher)
// ===================================================
router.get("/:courseId/project-groups", ...teacherOnly, getTeacherProjectGroups);
router.post("/:courseId/project-groups", ...teacherOnly, createTeacherProjectGroup);
router.put("/:courseId/project-groups/:groupId", ...teacherOnly, updateTeacherProjectGroup);
router.delete("/:courseId/project-groups/:groupId", ...teacherOnly, deleteTeacherProjectGroup);


// ===================================================
// ✅ PROJECT PHASES (Teacher)
// ===================================================
router.get("/:courseId/project-phases", ...teacherOnly, getTeacherProjectPhases);
router.post("/:courseId/project-phases", ...teacherOnly, createProjectPhase);
router.put("/:courseId/project-phases/:phaseId", ...teacherOnly, updateProjectPhase);
router.post("/:courseId/project-phases/:phaseId/move", ...teacherOnly, moveProjectPhase);
router.delete("/:courseId/project-phases/:phaseId", ...teacherOnly, deleteProjectPhase);

router.get("/:courseId/project-submissions", ...teacherOnly, getTeacherProjectSubmissions);
router.get(
  "/:courseId/project-submissions/:phaseId/download-zip",
  ...teacherOnly,
  downloadTeacherProjectSubmissionZip
);

router.get("/:courseId/project-evaluations", ...teacherOnly, getTeacherProjectEvaluations);
router.post("/:courseId/project-evaluations/:phaseId", ...teacherOnly, saveProjectEvaluation);

router.get("/:courseId/project-sync", ...teacherOnly, getTeacherProjectSyncState);

router.get("/:courseId/project-sync", ...teacherOnly, getTeacherProjectSyncState);
router.put("/:courseId/project-sync", ...teacherOnly, saveTeacherProjectSyncConfig);
router.post("/:courseId/project-sync/run", ...teacherOnly, runProjectFinalSync);
module.exports = router;

