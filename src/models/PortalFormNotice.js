const mongoose = require('mongoose');
const noticeSchema = new mongoose.Schema({
  form: { type: mongoose.Schema.Types.ObjectId, ref: 'PortalForm', required: true, index: true },
  course: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', required: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  audience: { type: String, enum: ['all', 'group', 'student'], required: true },
  targetId: { type: mongoose.Schema.Types.ObjectId, default: null },
  kind: { type: String, enum: ['instruction', 'topic'], default: 'instruction' },
  title: { type: String, trim: true, maxlength: 160, default: '' },
  value: { type: String, trim: true, maxlength: 500, default: '' },
  message: { type: String, trim: true, default: '', maxlength: 3000 },
}, { timestamps: true });
module.exports = mongoose.model('PortalFormNotice', noticeSchema);
