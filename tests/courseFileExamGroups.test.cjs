const test = require('node:test');
const assert = require('node:assert/strict');
const { canonicalExamGroup, reconcileExamSelections } = require('../src/utils/courseFileExamGroups');
const group = (scopeKey, ids, title = 'Mid') => ({ scopeKey, title, candidateCount: ids.length, allCandidates: ids.map(studentId => ({studentId})) });
const regular = group('assessment:a',['s1','s2'],'Mid');
const obe = group('obe:b',['s1','s3'],'Mid Term');
test('one mid, OBE wins despite different names', () => {const r=canonicalExamGroup('mid',[obe],[regular]); assert.equal(r.length,1);assert.equal(r[0].scopeKey,'obe:b');assert.equal(r[0].source,'OBE');assert.equal(r[0].title,'Mid Term');});
test('one final, even when names match', () => {const r=canonicalExamGroup('final',[group('obe:f',['s1'],'Final')],[group('assessment:f',['s2'],'Final')]);assert.equal(r.length,1);assert.equal(r[0].scopeKey,'obe:f');assert.equal(r[0].title,'Final Term');});
test('OBE exists without marks, no regular substitution',()=>assert.equal(canonicalExamGroup('mid',[group('obe:b',[])],[regular])[0].candidateCount,0));
test('no OBE: regular marks fallback',()=>assert.equal(canonicalExamGroup('mid',[],[regular])[0].source,'Marks'));
test('multiple definitions: first populated OBE by existing order',()=>assert.equal(canonicalExamGroup('mid',[group('obe:x',[]),obe,group('obe:y',['s1'])],[regular])[0].scopeKey,'obe:b'));
test('no matching exams yields no group',()=>assert.deepEqual(canonicalExamGroup('mid',[],[]),[]));
test('legacy confirmation for same eligible student is preserved',()=>{const old=[{scopeKey:'assessment:a',band:'best',studentId:'s1',included:true}];const rows=reconcileExamSelections(old,{mid:canonicalExamGroup('mid',[obe],[regular])});assert.equal(rows.length,2);assert.equal(rows[1].scopeKey,'obe:b');assert.equal(rows[1].included,true);assert.equal(old.length,1);});
test('invalid legacy student does not confirm a replacement',()=>{const old=[{scopeKey:'assessment:a',band:'poor',studentId:'s2',included:true}];assert.equal(reconcileExamSelections(old,{mid:canonicalExamGroup('mid',[obe],[regular])}).length,1);});
test('explicit canonical unchecked selection wins',()=>{const old=[{scopeKey:'assessment:a',band:'best',studentId:'s1',included:true},{scopeKey:'obe:b',band:'best',studentId:'s3',included:false}];assert.deepEqual(reconcileExamSelections(old,{mid:canonicalExamGroup('mid',[obe],[regular])}),old);});
// Exercise actual controller suggestion construction with in-memory Mongoose query stubs.
const fs=require('node:fs'); const vm=require('node:vm'); const path=require('node:path');
const controller=fs.readFileSync(path.join(__dirname,'../src/controllers/courseFileController.js'),'utf8');
function fakeBuilder(fixtures){
 const query = data => ({populate(){return this;},sort(){return this;},select(){return this;},lean(){return Promise.resolve(data);}});
 const module={exports:{}};
 const stubRequire=name=>name==='../utils/courseFileExamGroups'?require('../src/utils/courseFileExamGroups'):name.startsWith('../models/')?{find(){return query(fixtures[name.split('/').at(-1)]||[]);}}:{};
 vm.runInNewContext(controller+'\nmodule.exports.buildSuggestions=buildSuggestions;', {module,require:stubRequire,console});
 return module.exports.buildSuggestions;
}
test('controller ranks OBE scores instead of normal marks and retains distinct CTs and lab groups',async()=>{
 const assessments=[{_id:'a',name:'Mid',fullMarks:30,structureType:'lab'},{_id:'f',name:'Final',fullMarks:40},{_id:'ct',name:'CT1',fullMarks:10}];
 const builder=fakeBuilder({Enrollment:['s1','s2'].map(_id=>({student:{_id,name:_id,username:_id}})),Mark:[{assessment:'a',student:'s1',status:'present',obtainedMarks:29},{assessment:'a',student:'s2',status:'present',obtainedMarks:1}],ObeAssessmentBlueprint:[{_id:'b',assessmentType:'mid',assessmentName:'Mid Term',totalMarks:30},{_id:'bf',assessmentType:'final',assessmentName:'Final Exam',totalMarks:40},{_id:'c1',assessmentType:'ct',assessmentName:'CT-1',totalMarks:10},{_id:'c2',assessmentType:'ct',assessmentName:'CT-2',totalMarks:10}],ObeStudentMark:[{blueprint:'b',student:'s1',status:'present',totalMarks:8},{blueprint:'b',student:'s2',status:'present',totalMarks:22},{blueprint:'bf',student:'s1',status:'present',totalMarks:31}]});
 const {groups}=await builder('course',assessments,{});assert.equal(groups.mid.length,1);assert.equal(groups.mid[0].bands.best[0].studentId,'s2');assert.equal(groups.mid[0].bands.best[0].score,22);assert.equal(groups.final.length,1);assert.equal(groups.final[0].scopeKey,'obe:bf');assert.equal(groups.classTests.length,2);assert.equal(groups.labExams.length,1);
});
