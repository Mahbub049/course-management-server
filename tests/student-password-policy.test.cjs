const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
let account, decoded, course, enrolled, updates, cleanup, created;
class User {
  constructor(data) { Object.assign(this, data); this._id="new"; this.passwordVersion=0; }
  async setPassword(value){this.passwordHash="hash:"+value;}
  async validatePassword(value){return this.passwordHash==="hash:"+value;}
  async save(){created=this;return this;}
  static async findOne(){return account;}
  static findById(){return Object.assign(Promise.resolve(account), {select:()=>Object.assign(Promise.resolve(account),{lean:async()=>account})});}
  static async updateOne(filter, change){updates.push({filter, change});return {matchedCount:1,modifiedCount:1};}
}
const Enrollment = {
  findOne:()=>({select:async()=>enrolled,populate:async()=>enrolled}),
  create:async()=>({_id:"enrollment"}),
  updateMany:async(filter, change)=>{cleanup.push({filter,change});},
};
const original = Module._load;
Module._load = function(name, parent, isMain) {
  if(name==="jsonwebtoken")return {verify:()=>decoded,sign:(payload,secret,opts)=>JSON.stringify({payload,opts})};
  if(name==="../models/User")return User;
  if(name==="../models/Enrollment")return Enrollment;
  if(name==="../models/Course")return {findOne:async()=>course};
  if(name==="../utils/mailer")return {sendMail:async()=>{}};
  if(name.startsWith("../models/"))return {};
  return original.call(this,name,parent,isMain);
};
const auth=require("../src/controllers/authController");
const middleware=require("../src/middleware/authMiddleware");
const enrollment=require("../src/controllers/enrollmentController");
Module._load=original;
const response=()=>({statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}});
function fixture(){
  account=new User({_id:"s",username:"20261234567",name:"Sample Student",email:"student@example.invalid",role:"student",passwordHash:"hash:20261234567",firstLogin:true,passwordSetupMode:"roll",passwordVersion:0});
  account._id="s"; decoded={id:"s",role:"student",passwordVersion:0}; course={_id:"c"};enrolled={_id:"e",student:account};updates=[];cleanup=[];created=null;
}
const request=()=>({headers:{authorization:"Bearer token"},user:{userId:"s",role:"student"},params:{courseId:"c",studentId:"s"},body:{}});
test("first login only returns setup token and no private profile fields; protected APIs are blocked",async()=>{
  fixture();const req=request();req.body={username:account.username,password:account.username};let res=response();
  await auth.login(req,res);assert.equal(res.body.firstLogin,true);assert.equal(res.body.email,undefined);assert.equal(JSON.parse(res.body.token).opts.expiresIn,"15m");
  res=response();let passed=false;await middleware.authMiddleware(req,res,()=>passed=true);assert.equal(res.statusCode,403);assert.equal(res.body.code,"PASSWORD_CHANGE_REQUIRED");assert.equal(passed,false);
  res=response();await middleware.passwordSetupAuth(req,res,()=>passed=true);assert.equal(passed,true);
  res=response();await auth.getProfile(req,res);assert.equal(res.body.email,undefined);
});
test("new password cannot be the roll; successful change rotates token and removes legacy plaintext",async()=>{
  fixture();const req=request();req.body={oldPassword:account.username,newPassword:account.username};let res=response();await auth.changePassword(req,res);assert.equal(res.statusCode,400);
  req.body.newPassword="PersonalPass!";res=response();await auth.changePassword(req,res);assert.equal(res.statusCode,200);assert.equal(updates[0].change.$set.firstLogin,false);assert.equal(updates[0].change.$set.passwordVersion,1);assert.equal(JSON.parse(res.body.token).payload.passwordVersion,1);assert.equal(cleanup.length,1);
  res=response();await middleware.authMiddleware(req,res,()=>assert.fail("Old token passed"));assert.equal(res.statusCode,401);
});
test("teacher reset requires ownership and enrollment, resets only the targeted account, invalidating sessions",async()=>{
  fixture();const req=request();req.user={userId:"teacher",role:"teacher"};let res=response();course=null;
  await enrollment.resetStudentPassword(req,res);assert.equal(res.statusCode,404);assert.equal(updates.length,0);
  course={_id:"c"};enrolled=null;res=response();await enrollment.resetStudentPassword(req,res);assert.equal(res.statusCode,404);
  enrolled={_id:"e",student:account};res=response();await enrollment.resetStudentPassword(req,res);assert.equal(res.statusCode,200);assert.equal(updates[0].change.$set.passwordHash,"hash:"+account.username);assert.equal(updates[0].change.$set.firstLogin,true);assert.equal(updates[0].change.$inc.passwordVersion,1);
  res=response();await enrollment.resetAllStudentPasswords(req,res);assert.equal(res.statusCode,400);
});
test("enrollment creates roll-password account only for a new student",async()=>{
 fixture();const req=request();req.user={userId:"teacher",role:"teacher"};req.body={roll:"20261234567",name:"Student"};account=null;enrolled=null;let res=response();
 await enrollment.addStudentToCourse(req,res);assert.equal(res.statusCode,200);assert.equal(created.passwordHash,"hash:20261234567");assert.equal(created.firstLogin,true);assert.equal(res.body.temporaryPassword,null);
 account=created;account.firstLogin=false;account.passwordHash="hash:PersonalPass!";created=null;res=response();await enrollment.addStudentToCourse(req,res);
 assert.equal(res.statusCode,200);assert.equal(created,null);assert.equal(account.passwordHash,"hash:PersonalPass!");
});
