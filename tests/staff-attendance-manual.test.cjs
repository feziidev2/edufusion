const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const {randomBytes}=require('node:crypto');

test('Manual attendance POST is returned by the real sheet GET and remains unapproved',{skip:!process.env.TEST_STAFF_REVIEW_DB},async()=>{
  process.loadEnvFile('.env.local');
  const db=await require('mysql2/promise').createConnection({host:process.env.DB_HOST,port:Number(process.env.DB_PORT||3306),user:process.env.DB_USER,password:process.env.DB_PASSWORD||'',database:process.env.DB_NAME});
  await db.beginTransaction();
  const connection={query:db.query.bind(db),beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}};
  const cache={};
  function load(file){
    if(cache[file])return cache[file];
    const out={};cache[file]=out;
    const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    new Function('exports','require',code)(out,k=>{
      if(k==='server-only')return {};
      if(k==='next/server')return {NextResponse:{json:(body,options)=>Response.json(body,options)}};
      if(k==='@/lib/db')return {db:{...connection,getConnection:async()=>connection}};
      if(k==='@/lib/auth')return {getSessionUser:async()=>({id:0,name:'Regression test',role:'admin',email:'test@example.invalid'})};
      if(k.startsWith('@/'))return load(path.resolve('src',k.slice(2)+'.ts'));
      return require(k);
    });return out;
  }
  const employeeId='HR-REG-'+randomBytes(4).toString('hex');
  try {
    await db.query(`INSERT INTO staff (employee_id,first_name,mobile,joining_date,designation,status,campus,shift)
      VALUES (?,'Regression fixture','0000000000','2099-01-01','Test','Active','Review fixture','Morning')`,[employeeId]);
    const route=load(path.resolve('src/app/api/staff-attendance/route.ts'));
    for(const status of ['Present','Absent']){
      const request=new Request('http://localhost/api/staff-attendance',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({employeeId,date:'2099-01-01',status,checkIn:status==='Present'?'08:00':'',checkOut:status==='Present'?'16:00':'',reason:'Regression test',breakMinutes:0})});
      const response=await route.POST(request);
      const saved=await response.json();
      assert.equal(response.status,200,JSON.stringify(saved));
      assert.equal(saved.row.id,employeeId);
      assert.equal(saved.row.manualStatus,status);
      assert.equal(saved.row.finalizedAt,null);
      const refreshed=await route.GET(new Request('http://localhost/api/staff-attendance?date=2099-01-01'));
      assert.equal(refreshed.status,200);
      const sheet=await refreshed.json();
      const record=sheet.rows.find(r=>r.id===employeeId);
      assert.equal(record.manualStatus,status);
      assert.equal(record.finalizedAt,null);
      assert.equal(record.approvedAt,null);
      assert.equal(record.checkIn,status==='Present'?'08:00:00':'');
    }
    const invalid=await route.POST(new Request('http://localhost/api/staff-attendance',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({employeeId,date:'2099-01-01',status:'Present',checkIn:'16:00',checkOut:'08:00',reason:'Regression test'})}));
    assert.equal(invalid.status,400);
    const unchanged=await route.GET(new Request('http://localhost/api/staff-attendance?date=2099-01-01'));
    assert.equal((await unchanged.json()).rows.find(r=>r.id===employeeId).manualStatus,'Absent');
  }finally{await db.rollback();await db.end();}
});
