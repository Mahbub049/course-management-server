const mongoose = require('mongoose');

const formFieldSchema = new mongoose.Schema({
  key: { type: String, required: true },
  label: { type: String, required: true, trim: true },
  type: { type: String, enum: ['short_text', 'long_text', 'number', 'email', 'date', 'select', 'radio', 'multi_select', 'checkbox', 'file'], required: true },
  required: { type: Boolean, default: false },
  options: [{ type: String, trim: true }],
  hint: { type: String, default: '' },
}, { _id: false });

const portalFormSchema = new mongoose.Schema({
  course: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', required: true, index: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  title: { type: String, required: true, maxlength: 160, trim: true },
  description: { type: String, default: '', maxlength: 3000 },
  type: { type: String, enum: ['general', 'group', 'submission'], required: true, default: 'general' },
  status: { type: String, enum: ['draft', 'published', 'closed'], default: 'draft' },
  dueAt: { type: Date, default: null },
  fields: { type: [formFieldSchema], default: [] },
  groupNameEnabled: { type: Boolean, default: true },
  groupRules: {
    regularSize: { type: Number, min: 2, max: 30, default: 4 },
    // null keeps legacy group forms unrestricted until the teacher applies a quota.
    regularLimit: { type: Number, min: 0, max: 100, default: null },
    specialSize: { type: Number, min: 2, max: 30, default: 5 },
    specialLimit: { type: Number, min: 0, max: 100, default: 1 },
  },
  // Atomic reservation prevents two simultaneous groups using the same exceptional slot.
  specialTaken: { type: Number, default: 0 },
  regularTaken: { type: Number, default: 0 },
}, { timestamps: true });

module.exports = mongoose.model('PortalForm', portalFormSchema);
