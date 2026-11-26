const mongoose = require('mongoose');
const submissionSchema = new mongoose.Schema({
  form: { type: mongoose.Schema.Types.ObjectId, ref: 'PortalForm', required: true },
  course: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', required: true },
  submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  createdByStudent: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  groupName: { type: String, trim: true, maxlength: 100, default: '' },
  members: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  isSpecialGroup: { type: Boolean, default: false },
  answers: { type: mongoose.Schema.Types.Mixed, default: {} },
  attachments: [{ fieldKey: String, filename: String, mimeType: String, size: Number, storagePath: String }],
}, { timestamps: true, optimisticConcurrency: true });
// MongoDB unique multikey index enforces exclusive group membership, even under concurrent submits.
submissionSchema.index({ form: 1, members: 1 }, { unique: true, partialFilterExpression: { 'members.0': { $exists: true } } });
submissionSchema.index({ form: 1, submittedBy: 1 }, { unique: true });
module.exports = mongoose.model('PortalFormSubmission', submissionSchema);
