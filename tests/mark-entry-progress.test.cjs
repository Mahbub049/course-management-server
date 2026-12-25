const {test}=require("node:test");
const assert=require("node:assert/strict");
const {summarizeMarkEntry}=require("../src/utils/markEntryProgress");
test("saved zero/absence counts; incomplete is review; unconfigured assessments and stale roster are excluded",()=>{
  const courses=[{_id:"c",code:"CSE-1"},{_id:"d"},{_id:"e"}];
  const roster=[{course:"c",student:"s1"},{course:"c",student:"s2"},{course:"c",student:"s2"},{course:"d",student:"s1"}];
  const assessments=[
    {_id:"a",course:"c",name:"Final",fullMarks:40,isPublished:true},
    {_id:"b",course:"c",name:"CT",fullMarks:15},
    {_id:"upload",course:"c",structureType:"lab_submission",fullMarks:10},
    {_id:"zero",course:"c",name:"Empty",fullMarks:0},
    {_id:"e1",course:"e",fullMarks:30}
  ];
  const marks=[
    {course:"c",student:"s1",assessment:"a",obtainedMarks:0,status:"present"},
    {course:"c",student:"s2",assessment:"a",obtainedMarks:0,status:"absent"},
    {course:"c",student:"s1",assessment:"b",obtainedMarks:0,status:"incomplete"},
    {course:"c",student:"removed",assessment:"b",obtainedMarks:12},
    {course:"c",student:"s1",assessment:"upload",obtainedMarks:10}
  ];
  const [row,empty,noStudents]=summarizeMarkEntry(courses,roster,assessments,marks);
  assert.equal(row.expected,4);assert.equal(row.entered,3);assert.equal(row.missing,1);
  assert.equal(row.incomplete,1);assert.equal(row.absent,1);assert.equal(row.unpublished,1);
  assert.equal(row.status,"pending");assert.equal(row.percent,75);
  assert.equal(empty.status,"no_assessments");assert.equal(noStudents.status,"no_students");
});
