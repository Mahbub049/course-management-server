const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

function bp(id, type, max, co) {
  return { _id:id, assessmentName:id, assessmentType:type, totalMarks:max, items:[{key:'q1', marks:max, coCode:co}] };
}
const theoryBlueprints = [
  bp('ct1','ct',7.5,'CO1'), bp('ct2','ct',7.5,'CO1'),
  bp('asn','assignment',10,'CO3'), bp('mid','mid',30,'CO1'),
  bp('final','final',40,'CO2'), bp('at','attendance',5,'CO3'),
];
const roster = ['s1','s2','s3','s4'].map(id=>({student:{_id:id,username:id,name:id}}));
const sample = {
  s1:[7.5,5,10,17.5,30.5,3], // original reported discrepancy 73.5 -> 76
  s2:[7.5,4,10,22,31,5], // 79.5 -> 83
  s3:[7,3,10,23,30,5], // 78 -> 82
  s4:[7.5,7.5,10,25,0,5],
};
let fixture;
const q = (rows) => ({ populate:async()=>rows, sort:async()=>rows, then:(resolve,reject)=>Promise.resolve(rows).then(resolve,reject) });
const models = {
  Course:{findById:async()=>fixture.course},
  Enrollment:{find:()=>q(fixture.roster)},
  CourseOutcome:{find:()=>q([{code:'CO1'},{code:'CO2'},{code:'CO3'}])},
  CourseObeConfig:{findOne:async()=>({thresholdPercent:40,attainmentLevels:[],mappings:[],poStatements:[]})},
  ObeAssessmentBlueprint:{find:()=>q(fixture.blueprints)},
  ObeStudentMark:{find:()=>q(fixture.marks)},
  Assessment:{find:()=>q([])},Mark:{find:()=>q([])},AttendanceSummary:{find:()=>q([])},
};
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.startsWith('../models/')) return models[request.slice(10)];
  if(request==='./obeContinuousAssessment')return {buildContinuousAssessmentData:()=>({students:[]})};
  if(request==='./obeClp')return {buildLabClpData:async()=>fixture.clp};
  return load.apply(this,arguments);
};
const {buildOutputData} = require('../src/utils/obeCalculation.js');
Module._load = load;
function createFixture(policy = {}, blueprints = theoryBlueprints, samples = sample, assignmentPolicy) {
  const records = Object.entries(samples).flatMap(([student,values]) =>
    blueprints.map((b,index)=>({student,blueprint:b._id,status:student==='s4'&&b.assessmentType==='final'?'absent':'present',entries:[{itemKey:'q1',obtainedMarks:values[index]??0}]})));
  return {course:{courseType:'theory', classTestPolicy:{mode:'best_one_scaled',totalWeight:15,...policy},assignmentPolicy},blueprints,roster:roster.filter(r=>samples[r.student._id]),marks:records};
}
const byId = (result,id) => result.students.find(s=>s.studentId===id);
const countGrade = (result,grade) => result.gradeDistribution.find(row=>row.grade===grade).count;

test('best-one CT matches OBE grid and refresh reflects updated saved scores',async()=>{
  fixture=createFixture();
  const initial=await buildOutputData('course');
  assert.equal(initial.totalPossibleMarks,100);
  assert.equal(byId(initial,'s1').courseObtained,76);
  assert.equal(byId(initial,'s1').grade,'A');
  assert.equal(byId(initial,'s2').courseObtained,83);
  assert.equal(byId(initial,'s3').courseObtained,82);
  assert.equal(countGrade(initial,'A+'),2);
  assert.equal(countGrade(initial,'I'),1);
  assert.equal(byId(initial,'s1').coRows.find(row=>row.code==='CO1').obtainedMarks,30);
  fixture.marks.find(m=>m.student==='s1'&&m.blueprint==='final').entries[0].obtainedMarks=35;
  const refreshed=await buildOutputData('course');
  assert.equal(byId(refreshed,'s1').courseObtained,80.5);
  assert.equal(countGrade(refreshed,'A+'),3);
});

test('best-average and best-individual CT retain the grid calculation',async()=>{
  for(const mode of ['best_n_average_scaled','best_n_individual_scaled']){
    fixture=createFixture({mode,bestCount:2});
    const result=await buildOutputData('course');
    assert.equal(byId(result,'s1').courseObtained,73.5);
    assert.equal(result.totalPossibleMarks,100);
  }
});
test('manual selection uses the same blueprint-ID selection as the grid',async()=>{
  fixture=createFixture({mode:'manual_average_scaled',manualSelectedAssessmentIds:['ct2']});
  const result=await buildOutputData('course');
  assert.equal(byId(result,'s1').courseObtained,71);
});
test('multiple differently weighted assignments and attendance cap',async()=>{
  const all=[bp('a1','assignment',10,'CO3'),bp('a2','assignment',20,'CO3'),bp('at','attendance',10,'CO3')];
  for(const [mode,expected] of [['equal_parts_scaled',12.5],['proportional_full_marks',11.67]]){
    fixture=createFixture({},all,{s1:[10,10,8]},{mode,totalWeight:10});
    const result=await buildOutputData('course');
    assert.equal(result.totalPossibleMarks,15);
    assert.equal(byId(result,'s1').courseObtained,expected);
    assert.equal(byId(result,'s1').coRows[2].obtainedMarks,28);
  }
});
test('zero policy weight is respected; no extra marks are created',async()=>{
  fixture=createFixture({totalWeight:0},theoryBlueprints,{s1:sample.s1},{totalWeight:0});
  const result=await buildOutputData('course');
  assert.equal(result.totalPossibleMarks,75);
  assert.equal(byId(result,'s1').courseObtained,51);
});
test('lab continuous marks and exam totals remain unchanged',async()=>{
  const all=[bp('mid','mid',30,'CO1'),bp('final','final',40,'CO2')];
  fixture=createFixture({},all,{s1:[20,35]});
  fixture.course={courseType:'lab'};
  fixture.clp={attendanceCoCode:'CO3',items:[{key:'lab1',marks:25,coCode:'CO1'}],students:[{studentId:'s1',attendance:5,values:{lab1:20}}]};
  const result=await buildOutputData('course');
  assert.equal(result.totalPossibleMarks,100);
  assert.equal(byId(result,'s1').courseObtained,80);
  assert.equal(byId(result,'s1').grade,'A+');
  assert.equal(result.gradeCalculation,'lab-continuous-and-exams');
});
