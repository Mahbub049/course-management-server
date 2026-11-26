const mongoose = require('mongoose');
const disputeSchema = new mongoose.Schema({
  form: { type: mongoose.Schema.Types.ObjectId, ref: 'PortalForm', required: true },
  submission: { type: mongoose.Schema.Types.ObjectId, ref: 'PortalFormSubmission', required: true },
  course: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', required: true },
  reportedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  message: { type: String, required: true, trim: true, maxlength: 1800 },
  status: { type: String, enum: ['open', 'resolved'], default: 'open' },
  teacherReply: { type: String, maxlength: 2000, default: '' },
}, { timestamps: true });
disputeSchema.index({ form: 1, submission: 1, reportedBy: 1, status: 1 });
module.exports = mongoose.model('PortalFormDispute', disputeSchema);
