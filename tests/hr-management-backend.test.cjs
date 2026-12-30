const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const {randomBytes}=require('node:crypto');

test('HR leave queue reads and approves staff only; existing payroll and attendance APIs still load',{skip:!process.env.TEST_STAFF_REVIEW_DB},async()=>{
  process.loadEnvFile('.env.local');
  const db=await require('mysql2/promise').createConnection({host:process.env.DB_HOST,port:Number(process.env.DB_PORT||3306),user:process.env.DB_USER,password:process.env.DB_PASSWORD||'',database:process.env.DB_NAME});
  await db.beginTransaction();
  const connection={query:db.query.bind(db),execute:db.execute.bind(db),beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}};
  const cache={};
  function load(file){
    if(cache[file])return cache[file];
    const out={};cache[file]=out;
    const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
    new Function('exports','require',code)(out,k=>{
      if(k==='server-only')return {};
      if(k==='next/server')return {NextResponse:{json:(body,options)=>Response.json(body,options)}};
      if(k==='@/lib/db')return {db:{...connection,getConnection:async()=>connection},query:async(sql,args)=>(await db.query(sql,args))[0]};
      if(k==='@/lib/auth')return {getSessionUser:async()=>({id:0,name:'HR regression test',role:'admin',email:'test@example.invalid'})};
      if(k.startsWith('@/'))return load(path.resolve('src',k.slice(2)+'.ts'));
      return require(k);
    });return out;
  }
  const route=load(path.resolve('src/app/api/leave-management/route.ts'));
  const token='HR-REG-'+randomBytes(4).toString('hex');
  const ids={};
  try {
    for(const type of ['Staff','Student']){
      const [result]=await db.query(`INSERT INTO leave_applications
        (applicant_type,applicant_name,applicant_ref,campus,leave_type,day_part,from_date,to_date,reason,status,created_by)
        VALUES (?,?,?,'Review fixture','Sick','Full Day','2099-02-01','2099-02-01','Regression fixture','Pending','HR regression test')`,[type,token,type+token]);
      ids[type]=result.insertId;
    }
    const staffResponse=await route.GET(new Request('http://localhost/api/leave-management?applicantType=Staff'));
    assert.equal(staffResponse.status,200);
    const staffBody=await staffResponse.json();
    assert.ok(staffBody.leaves.some(r=>r.id===ids.Staff));
    assert.ok(staffBody.leaves.every(r=>r.applicantType==='Staff'));
    const allResponse=await route.GET(new Request('http://localhost/api/leave-management'));
    const allBody=await allResponse.json();
    assert.ok(allBody.leaves.some(r=>r.id===ids.Student));
    const decide=async id=>route.POST(new Request('http://localhost/api/leave-management?applicantType=Staff',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'decide',id,decision:'Approved'})}));
    assert.equal((await decide(ids.Student)).status,400);
    assert.equal((await decide(ids.Staff)).status,200);
    const [persisted]=await db.query('SELECT id,status FROM leave_applications WHERE id IN (?,?)',[ids.Staff,ids.Student]);
    assert.equal(persisted.find(r=>r.id===ids.Staff).status,'Approved');
    assert.equal(persisted.find(r=>r.id===ids.Student).status,'Pending');
    for(const endpoint of ['staff-attendance','attendance-reports','staff','departments','job-inquiries',
      'salary-management/generate','salary-management/manage','salary-management/loan',
      'salary-management/increment-percentage','salary-management/increment-amount',
      'salary-management/decrement-percentage','salary-management/decrement-amount',
      'salary-management/settings','salary-management/reports','reports/staff-salary',
      'certification/staff-certificates','staff-id-cards']){
      const module=load(path.resolve('src/app/api',endpoint,'route.ts'));
      const response=await module.GET(new Request('http://localhost/api/'+endpoint+'?date=2099-02-01&from=2099-02-01&to=2099-02-01&personType=Staff'));
      assert.equal(response.status,200,endpoint+' '+JSON.stringify(await response.json()));
    }
  } finally {await db.rollback();await db.end();}
});
