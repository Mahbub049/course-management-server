const { createHash } = require("node:crypto");

// The portal uses the student's unique username (roll) in attendance records.
function matchAttendance(sourceRecords, targetStudents) {
  const source = new Map();
  for (const record of sourceRecords || []) {
    const roll = String(record.roll ?? "");
    if (roll) source.set(roll, Boolean(record.present));
  }
  const target = new Map(targetStudents.map(student => [String(student.roll), student]));
  const matched = [];
  const unmatched = [];
  for (const [roll, student] of target) {
    if (source.has(roll)) matched.push({ ...student, roll, present: source.get(roll) });
    else unmatched.push({ ...student, roll });
  }
  const sourceOnly = [...source.keys()].filter(roll => !target.has(roll));
  return { matched, unmatched, sourceOnly, sourceTotal: source.size, targetTotal: target.size };
}

function resolveAttendance(plan, decisions) {
  if (!Array.isArray(decisions)) return null;
  const required = new Set(plan.unmatched.map(student => student.roll));
  const provided = new Map();
  for (const decision of decisions) {
    if (!decision || typeof decision.roll !== "string" || typeof decision.present !== "boolean" || !required.has(decision.roll) || provided.has(decision.roll)) return null;
    provided.set(decision.roll, decision.present);
  }
  if (provided.size !== required.size) return null;
  return [...plan.matched.map(({ roll, present }) => ({ roll, present })), ...plan.unmatched.map(({ roll }) => ({ roll, present: provided.get(roll) }))]
    .sort((a, b) => a.roll.localeCompare(b.roll, undefined, { numeric: true }));
}

function previewKey(payload) {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

module.exports = { matchAttendance, resolveAttendance, previewKey };
