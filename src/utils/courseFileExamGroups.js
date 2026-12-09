// The course-file checklist has one mid and one final per section. OBE is
// authoritative whenever its blueprint exists, even if marks are not yet entered.
function canonicalExamGroup(period, obeGroups = [], regularGroups = []) {
  const source = obeGroups.length ? obeGroups : regularGroups;
  if (!source.length) return [];
  // Prefer a populated blueprint if there are accidentally multiple definitions.
  const chosen = source.find((group) => group.candidateCount > 0) || source[0];
  return [{ ...chosen, title: period === 'mid' ? 'Mid Term' : 'Final Term',
    source: obeGroups.length ? 'OBE' : 'Marks',
    legacyScopeKeys: [...obeGroups, ...regularGroups].map((group) => group.scopeKey).filter((key) => key !== chosen.scopeKey),
  }];
}

// Read-time compatibility: never delete old selections. A canonical selection
// takes precedence (including an explicitly unchecked one). Only carry across
// confirmations if the same student actually exists in the canonical marks.
function reconcileExamSelections(selections = [], groups = {}) {
  const rows = [...(selections || [])];
  for (const period of ['mid', 'final']) {
    const group = groups[period]?.[0];
    if (!group) continue;
    const eligible = new Set((group.allCandidates || []).map((row) => String(row.studentId)));
    for (const band of ['best', 'mediocre', 'poor']) {
      const canonical = rows.find((row) => row.scopeKey === group.scopeKey && row.band === band);
      const legacy = (group.legacyScopeKeys || []).map((scopeKey) => rows.find((row) => row.scopeKey === scopeKey && row.band === band && eligible.has(String(row.studentId)))).find(Boolean);
      if (!canonical && legacy) rows.push({ scopeKey: group.scopeKey, band, studentId: legacy.studentId, included: legacy.included === true });
    }
  }
  return rows;
}
module.exports = { canonicalExamGroup, reconcileExamSelections };
