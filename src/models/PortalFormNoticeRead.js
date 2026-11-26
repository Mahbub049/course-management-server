const mongoose = require('mongoose');

// A teacher's topic announcement is only shown once to each eligible student.
// Stored server-side so the read state is consistent across devices.
const schema = new mongoose.Schema({
  notice: { type: mongoose.Schema.Types.ObjectId, ref: 'PortalFormNotice', required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true });
schema.index({ notice: 1, student: 1 }, { unique: true });
module.exports = mongoose.model('PortalFormNoticeRead', schema);
