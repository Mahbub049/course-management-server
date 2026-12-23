const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src/controllers/complaintController.js'), 'utf8');
const settings = require('../src/utils/issueSettings');
const ref = (day, period = 1) => ({ date: `2026-12-${String(day).padStart(2,'0')}`, period });
const file = (id, size=100) => ({ _id:id, name:`${id}.pdf`, mimeType:'application/pdf', size, storagePath:`private/${id}`, toObject(){ const {toObject, ...data}=this; return data; } });
const incoming = { originalname:'new.pdf', size:50, mimetype:'application/pdf', buffer:Buffer.from('test') };
function setup({status='open', category='attendance', message='old text', existing=[file('old')], target=50, closed=false, extra=[], legacy=false, archived=false, enrolled=true, revision=0}={}) {
  let serial=0;
  const course={_id:'c', createdBy:'t', archived, complaintSettings:{attendanceTargetPercentage:target, allowStudentComplaints:!closed}};
  const user={_id:'s',username:'123'};
  const logs={uploaded:[],cleaned:[],locks:0};
  const docs=Array.from({length:10},(_,i)=>({_id:`a${i}`,course:'c',date:new Date(`${ref(i+1).date}T00:00:00Z`),period:1,records:[{roll:'123',present:i<2}], async save(){}}));
  if(legacy){docs[2].period=null;docs[2].numClasses=2;}
  const issue={_id:'i',student:'s',course:'c',teacher:'t',category,status,assessment:category==='marks'?'assessment':null,message,attachments:existing,attendanceRefs:category==='attendance'?[ref(3)]:[],attendanceRef:category==='attendance'?ref(3):null,studentRevision:revision,reply:'teacher reply',createdAt:new Date('2026-12-01'),async save(){}};
  const records=[issue,...extra];
  function match(x, filter){return Object.entries(filter||{}).every(([k,v])=>{
    if(k==='$or')return v.some(f=>match(x,f));
    let actual=k.split('.').reduce((a,b)=>Array.isArray(a)?a.map(y=>y[b]):a?.[b],x);
    if(actual?._id)actual=actual._id;
    if(v && typeof v==='object' && '$ne' in v)return actual!==v.$ne;
    if(v && typeof v==='object' && '$in' in v)return (Array.isArray(actual)?actual:[actual]).some(a=>v.$in.some(b=>a instanceof Date && b instanceof Date?+a===+b:a===b));
    return actual===v;
  });}
  function q(get){let pops=[];return {select(){return this},lean(){return this},session(){return this},sort(){return this},populate(k){pops.push(k);return this},then(ok,bad){try{let data=get();if(pops.length){const populate=x=>{if(!x)return x;const copy={...x};for(const p of pops){if(p==='student')copy.student=user;if(p==='course')copy.course=course;if(p==='assessment'&&x.assessment)copy.assessment={_id:x.assessment,name:'CT1'};}copy.save=async()=>{const {course:c,student:s,...rest}=copy;Object.assign(x,rest);};return copy;};data=Array.isArray(data)?data.map(populate):populate(data);}return Promise.resolve(data).then(ok,bad);}catch(e){return Promise.reject(e).then(ok,bad);}}};}
  const Complaint={find:f=>q(()=>records.filter(x=>match(x,f))),findOne:f=>q(()=>records.find(x=>match(x,f))),findById:id=>q(()=>records.find(x=>x._id===id)),create:async p=>{const created={...p[0],_id:`new${++serial}`,studentRevision:0};records.push(created);return[created];},updateMany:async(f,u)=>{records.filter(x=>match(x,f)).forEach(x=>Object.assign(x,u.$set));}};
  const modules={mongoose:{isValidObjectId:x=>typeof x==='string'&&!!x,connection:{transaction:async fn=>fn({})}},'../models/Complaint':Complaint,'../models/Course':{findById:id=>q(()=>id==='c'?course:null)},'../models/Enrollment':{exists:()=>q(()=>enrolled?{}:null),findOne:()=>q(()=>null),findOneAndUpdate:()=>q(()=>{logs.locks++;return enrolled?{}:null;})},'../models/Assessment':{exists:()=>q(()=>({}))},'../models/Attendance':{find:f=>q(()=>docs.filter(x=>match(x,f)))},'../models/User':{findById:()=>q(()=>user)},'../utils/issueSettings':settings,'../utils/issueAttendanceStats':{withAttendanceStats:async x=>x},'../utils/issueAttachments':{uploadIssueAttachments:async files=>files.map(f=>{const result=file(`up${++serial}`,f.size);logs.uploaded.push(result.storagePath);return result;}),cleanupAttachments:async files=>{logs.cleaned.push(...files.map(f=>f.storagePath));},attachSignedIssueFiles:async xs=>xs.map(x=>({...x,attachments:(x.attachments||[]).map(({storagePath,toObject,...f})=>f)}))}};
  const context={require:n=>{if(!(n in modules))throw Error(n);return modules[n];},module:{exports:{}},console:{error(){}},Map,Set,Date,Object,Array,Number,String,Error,JSON,Math};
  vm.runInNewContext(source,context);
  const controller=context.module.exports;
  async function call(method,{body={},files=[],student='s',id='i'}={}){let code=200,data;const res={status(v){code=v;return this;},json(v){data=v;return this;}};await controller[method]({user:{userId:student},params:{id},body,files},res);return{code,data};}
  return{issue,records,logs,docs,call,edit:(body={},opts={})=>call('updateStudentComplaint',{body:{expectedRevision:revision,...body},...opts})};
}
test('open issue can retain a file and add eligible sessions without counting itself',async()=>{const f=setup();const r=await f.edit({message:'new text',attendanceRefs:[ref(3),ref(4),ref(5)],retainedAttachmentIds:['old']});assert.equal(r.code,200);assert.equal(f.issue.status,'open');assert.equal(f.issue.studentRevision,1);assert.equal(f.issue.attendanceRefs.length,3);assert.equal(f.issue.reply,'teacher reply');assert.equal(f.issue.attachments[0]._id,'old');assert.equal(f.logs.cleaned.length,0);});
test('in-review file-only update keeps status and can append documents',async()=>{const f=setup({status:'in_review'});const r=await f.edit({message:' ',retainedAttachmentIds:['old']},{files:[incoming]});assert.equal(r.code,200);assert.equal(f.issue.status,'in_review');assert.equal(f.issue.message,'');assert.equal(f.issue.attachments.length,2);assert.equal(f.issue.studentRevision,1);});
test('replace file and clean up old file after success',async()=>{const f=setup();const r=await f.edit({message:'',retainedAttachmentIds:[]},{files:[incoming]});assert.equal(r.code,200);assert.equal(f.issue.attachments.length,1);assert.deepEqual(f.logs.cleaned,['private/old']);});
test('remove all attachments with text',async()=>{const f=setup();const r=await f.edit({message:'explanation',retainedAttachmentIds:[]});assert.equal(r.code,200);assert.equal(f.issue.attachments.length,0);});
test('cannot remove last evidence with blank application',async()=>{const f=setup();const r=await f.edit({message:'  ',retainedAttachmentIds:[]});assert.equal(r.code,400);assert.equal(f.issue.attachments.length,1);assert.equal(f.logs.cleaned.length,0);});
for(const status of ['resolved','rejected'])test(`${status} is locked`,async()=>{const f=setup({status});assert.equal((await f.edit()).code,409);assert.equal(f.logs.uploaded.length,0);});
test('student ownership enforced',async()=>{const f=setup();assert.equal((await f.edit({}, {student:'other'})).code,404);});
test('stale student revision rejected',async()=>{const f=setup({revision:2});assert.equal((await f.edit({expectedRevision:1})).data.code,'ISSUE_CHANGED');});
test('unknown attachment ID cannot be retained',async()=>{const f=setup();assert.equal((await f.edit({retainedAttachmentIds:['other']})).code,400);});
test('combined attachment limit enforced',async()=>{const f=setup({existing:Array.from({length:5},(_,i)=>file(`f${i}`))});assert.equal((await f.edit({}, {files:[incoming]})).code,400);});
test('empty new attachment rejected for attendance',async()=>{const f=setup();assert.equal((await f.edit({}, {files:[{...incoming,size:0}]})).code,400);});
test('present session rejected',async()=>{const f=setup();assert.equal((await f.edit({attendanceRefs:[ref(1)]})).code,400);});
test('over 50% limit rejected (2/10 present allows 3)',async()=>{const f=setup();assert.equal((await f.edit({attendanceRefs:[3,4,5,6].map(x=>ref(x))})).code,400);});
test('other pending issues reduce remaining capacity',async()=>{const f=setup({extra:[{_id:'other',student:'s',course:'c',category:'attendance',status:'in_review',attendanceRefs:[ref(6)]}]});assert.equal((await f.edit({attendanceRefs:[ref(3),ref(4),ref(5)]})).code,400);assert.equal((await f.edit({attendanceRefs:[ref(3),ref(4)]})).code,200);});
test('duplicate from another issue rejected regardless of status',async()=>{const f=setup({extra:[{_id:'other',student:'s',course:'c',category:'attendance',status:'rejected',attendanceRefs:[ref(6)]}]});assert.equal((await f.edit({attendanceRefs:[ref(6)]})).data.code,'DUPLICATE_ATTENDANCE_COMPLAINT');});
test('legacy multi-period record cannot be partially selected',async()=>{const f=setup({legacy:true});assert.equal((await f.edit({attendanceRefs:[ref(3)]})).code,400);assert.equal((await f.edit({attendanceRefs:[ref(3),ref(3,2)]})).code,200);});
test('closed submission remains closed for edits',async()=>{const f=setup({closed:true});assert.equal((await f.edit()).code,403);});
test('archived course and missing enrollment blocked',async()=>{assert.equal((await setup({archived:true}).edit()).code,404);assert.equal((await setup({enrolled:false}).edit()).code,403);});
test('general still requires text; marks still rejects attachments',async()=>{const g=setup({category:'general'});assert.equal((await g.edit({message:''})).code,400);const m=setup({category:'marks',existing:[]});assert.equal((await m.edit({}, {files:[incoming]})).code,400);assert.equal((await m.edit({message:'corrected'})).code,200);});
test('course, category and assessment identity cannot be changed',async()=>{const f=setup();assert.equal((await f.edit({category:'general'})).code,400);assert.equal((await f.edit({courseId:'other'})).code,400);});
test('creation uses the same validation and counts existing pending sessions',async()=>{const f=setup();const base={courseId:'c',category:'attendance',message:'test'};assert.equal((await f.call('createStudentComplaint',{body:{...base,attendanceRefs:[ref(4),ref(5),ref(6)]}})).code,400);assert.equal((await f.call('createStudentComplaint',{body:{...base,attendanceRefs:[ref(4),ref(5)]}})).code,201);});
test('teacher stale rejection is rejected; current revision accepted',async()=>{const f=setup({revision:1});const r=await f.call('replyToComplaint',{student:'t',body:{status:'rejected',expectedRevision:0}});assert.equal(r.data.code,'ISSUE_CHANGED');assert.equal(f.issue.status,'open');assert.equal((await f.call('replyToComplaint',{student:'t',body:{status:'rejected',expectedRevision:1}})).code,200);assert.equal(f.issue.status,'rejected');});
test('teacher stale attendance approval cannot update attendance',async()=>{const f=setup({revision:1});const r=await f.call('resolveAttendanceComplaint',{student:'t',body:{expectedRevision:0}});assert.equal(r.data.code,'ISSUE_CHANGED');assert.equal(f.docs[2].records[0].present,false);});
test('teacher current attendance approval writes and locks issue',async()=>{const f=setup({revision:1});const r=await f.call('resolveAttendanceComplaint',{student:'t',body:{expectedRevision:1}});assert.equal(r.code,200);assert.equal(f.docs[2].records[0].present,true);assert.equal(f.issue.status,'resolved');assert.equal((await f.edit()).code,409);});
test('custom 60% target permits four selected sessions at 2/10 present',async()=>{const f=setup({target:60});assert.equal((await f.edit({attendanceRefs:[3,4,5,6].map(x=>ref(x))})).code,200);});
test('at least one attendance session must remain',async()=>{const f=setup();assert.equal((await f.edit({attendanceRefs:[]})).code,400);});
test('bulk approval rejects unseen applications',async()=>{const other={_id:'other',student:'s',course:'c',category:'attendance',status:'open',attendanceRefs:[ref(4)],studentRevision:0};const f=setup({extra:[other]});const r=await f.call('resolveAttendanceComplaint',{student:'t',body:{includePendingForStudent:true,expectedRevision:0,reviewedRevisions:{i:0}}});assert.equal(r.data.code,'ISSUE_CHANGED');assert.equal(f.issue.status,'open');assert.equal(f.docs[2].records[0].present,false);});
test('bulk approval accepts exactly the reviewed pending set and revisions',async()=>{const other={_id:'other',student:'s',course:'c',category:'attendance',status:'open',attendanceRefs:[ref(4)],studentRevision:2};const f=setup({extra:[other]});const r=await f.call('resolveAttendanceComplaint',{student:'t',body:{includePendingForStudent:true,expectedRevision:0,reviewedRevisions:{i:0,other:2}}});assert.equal(r.code,200);assert.equal(r.data.updatedSessions,2);assert.equal(other.status,'resolved');});
