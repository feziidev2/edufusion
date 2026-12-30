const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
const path=require('node:path');
const cache={};
let fixture,connection;
const next={NextResponse:{json:(body,options)=>Response.json(body,options)}};
function load(name){
  if(cache[name])return cache[name];
  const mod={exports:{}};cache[name]=mod.exports;
  const source=fs.readFileSync(path.join(__dirname,'../src/lib',name+'.ts'),'utf8');
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function('exports','require',code)(mod.exports,k=>{
    if(k==='next/server')return next;
    if(k==='@/lib/db')return {db:{getConnection:async()=>connection}};
    if(k==='@/lib/staff-attendance-sheet')return {staffSheet:async()=>fixture};
    if(k.startsWith('@/lib/'))return load(k.slice(6));
    return require(k);
  });
  return mod.exports;
}
const {calculate}=load('staff-attendance-review');
const policy='Morning (08:00 - 16:00)';
const row={staffId:2147000001,id:'DEMO-HR-TEST',name:'Review fixture',department:'Review fixture',campus:'Review fixture',shift:'Morning',role:'Test',checkIn:'08:00:00',checkOut:'16:00:00',scanCount:0,breakMinutes:30,manualStatus:'Present',manualReason:'Regression test',canMark:true,exception:'Normal'};
test('Unmarked stays unresolved and is never silently absent',()=>{
  const r=calculate({...row,manualStatus:null,checkIn:'',checkOut:''},policy,'2026-12-18');
  assert.equal(r.status,'Unmarked');assert.equal(r.needsReview,true);
});
test('Incomplete punches block payroll finalization, including manual Present',()=>{
  for(const manualStatus of ['Present',null])assert.equal(calculate({...row,manualStatus,checkOut:''},policy,'2026-12-18').needsReview,true);
});
test('Complete attendance and explicit approved leave can be finalized',()=>{
  assert.equal(calculate(row,policy,'2026-12-18').needsReview,false);
  assert.equal(calculate({...row,manualStatus:'Approved Leave',checkIn:'',checkOut:''},policy,'2026-12-18').needsReview,false);
});
test('Database workflow persists, rejects changed records and feeds payroll only after approval',{skip:!process.env.TEST_STAFF_REVIEW_DB},async()=>{
  require('node:process').loadEnvFile('.env.local');
  const db=await require('mysql2/promise').createConnection({host:process.env.DB_HOST,port:Number(process.env.DB_PORT||3306),user:process.env.DB_USER,password:process.env.DB_PASSWORD||'',database:process.env.DB_NAME});
  await db.beginTransaction();
  connection={query:db.query.bind(db),beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}};
  fixture=[{...row}];
  const flow=load('staff-attendance-workflow');
  const request=action=>new Request('http://localhost/api/staff-attendance',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,date:'2099-01-01',policy,department:'Review fixture'})});
  const user={id:0,name:'Regression test',role:'admin',email:'test@example.invalid'};
  try {
    let reply=await flow.transitionReview(request('approve'),user);
    assert.equal(reply.status,409);
    reply=await flow.transitionReview(request('finalize'),user);assert.equal(reply.status,200,JSON.stringify(await reply.json()));
    let refreshed=await flow.reviewSheet(connection,fixture,'2099-01-01',policy);
    assert.ok(refreshed[0].finalizedAt);assert.equal(refreshed[0].approvedAt,null);
    fixture[0].breakMinutes=31;
    reply=await flow.transitionReview(request('approve'),user);assert.equal(reply.status,409);
    fixture[0].breakMinutes=30;
    reply=await flow.transitionReview(request('approve'),user);assert.equal(reply.status,200,JSON.stringify(await reply.json()));
    refreshed=await flow.reviewSheet(connection,fixture,'2099-01-01',policy);
    assert.ok(refreshed[0].approvedAt);assert.equal(refreshed[0].approvedBy,user.name);
    const [records]=await db.query('SELECT is_finalized,status FROM attendance_records WHERE person_type=\'Staff\' AND person_id=? AND unit_date=?',[row.staffId,'2099-01-01']);
    assert.equal(records[0].is_finalized,1);assert.equal(records[0].status,'Present');
    const [events]=await db.query('SELECT action FROM staff_attendance_review_events WHERE staff_id=? AND attendance_date=? ORDER BY id',[row.staffId,'2099-01-01']);
    assert.deepEqual(events.map(e=>e.action),['finalize','approve']);
    fixture[0].checkOut='';
    reply=await flow.transitionReview(request('finalize'),user);assert.equal(reply.status,409);
    assert.ok((await reply.json()).pending.includes(row.name));
  } finally {await db.rollback();await db.end();}
});
