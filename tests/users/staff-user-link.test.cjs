const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const {randomBytes}=require('node:crypto');

test('Direct, existing-staff and new-email accounts retain working credentials and staff links',{skip:!process.env.TEST_STAFF_REVIEW_DB},async()=>{
  process.loadEnvFile('.env.local');
  const db=await require('mysql2/promise').createConnection({host:process.env.DB_HOST,port:Number(process.env.DB_PORT||3306),user:process.env.DB_USER,password:process.env.DB_PASSWORD||'',database:process.env.DB_NAME,namedPlaceholders:true});
  await db.beginTransaction();
  const connection={query:db.query.bind(db),execute:db.execute.bind(db),beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}};
  const cache={};
  function load(file){
    if(cache[file])return cache[file];
    const out={};cache[file]=out;
    const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
    new Function('exports','require',code)(out,k=>{
      if(k==='server-only')return {};
      if(k==='next/server')return {NextResponse:{json:(body,options)=>{
        const response=Response.json(body,options);response.cookies={set:(name,value)=>response.headers.append('Set-Cookie',name+'='+value)};return response;
      }}};
      if(k==='@/lib/db')return {db:{...connection,getConnection:async()=>connection},query:async(sql,args)=>(await db.query(sql,args))[0]};
      if(k==='@/lib/auth')return {getSessionUser:async()=>({id:0,name:'Regression test',role:'admin',email:'test@example.invalid'})};
      if(k.startsWith('@/'))return load(path.resolve('src',k.slice(2)+'.ts'));
      return require(k);
    });return out;
  }
  const token=randomBytes(5).toString('hex');
  const password='Fixture#2026';
  const fixture=[];
  try {
    for(let i=0;i<3;i++){
      const email=i<2?`staff-${i}-${token}@example.invalid`:null;
      const [created]=await db.query(`INSERT INTO staff (employee_id,first_name,mobile,joining_date,designation,status,campus,shift,email)
        VALUES (?,'Account fixture','0000000000','2099-01-01','Test','Active','Review fixture','Morning',?)`,['UA-'+i+'-'+token,i===0?email.toUpperCase():email]);
      fixture.push({id:created.insertId,email});
    }
    const route=load(path.resolve('src/app/api/users/route.ts'));
    const create=async body=>route.POST(new Request('http://localhost/api/users',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password,role:'staff',modules:['HR Management'],...body})}));
    const direct=await create({accountType:'not_staff',name:'Direct fixture',email:`direct-${token}@example.invalid`,role:'admin'});
    assert.equal(direct.status,200,JSON.stringify(await direct.clone().json()));
    const directBody=await direct.json();
    assert.equal(directBody.user.staffId,null);
    assert.equal(directBody.user.role,'admin');
    const [roleLinks]=await db.query('SELECT user_id FROM admin_role_users WHERE user_id=?',[directBody.user.id]);
    assert.equal(roleLinks.length,1);
    const existing=await create({accountType:'staff',staffId:fixture[0].id,emailMode:'existing',email:`ignored-${token}@example.invalid`,name:'Ignored name'});
    const existingBody=await existing.json();assert.equal(existing.status,200,JSON.stringify(existingBody));
    assert.equal(existingBody.user.email,fixture[0].email);assert.equal(existingBody.user.name,'Account fixture');
    assert.equal(existingBody.user.staffId,fixture[0].id);
    const [normalized]=await db.query('SELECT email FROM staff WHERE id=?',[fixture[0].id]);assert.equal(normalized[0].email,existingBody.user.email);
    const newEmail=`new-${token}@example.invalid`;
    const changed=await create({accountType:'staff',staffId:fixture[1].id,emailMode:'new',email:newEmail});
    const changedBody=await changed.json();assert.equal(changed.status,200,JSON.stringify(changedBody));
    const [staffRows]=await db.query('SELECT email FROM staff WHERE id=?',[fixture[1].id]);assert.equal(staffRows[0].email,newEmail);
    const noEmail=await create({accountType:'staff',staffId:fixture[2].id,emailMode:'existing'});assert.equal(noEmail.status,400);
    const duplicate=await create({accountType:'staff',staffId:fixture[0].id,emailMode:'new',email:`duplicate-${token}@example.invalid`});assert.equal(duplicate.status,409);
    const renamed=`renamed-${token}@example.invalid`;
    await load(path.resolve('src/lib/user-account-store.ts')).updateLinkedUserEmail(changedBody.user.id,renamed);
    const [synced]=await db.query('SELECT s.email AS staffEmail,u.email AS loginEmail,u.password_hash FROM staff s JOIN users u ON u.staff_id=s.id WHERE s.id=?',[fixture[1].id]);
    assert.equal(synced[0].staffEmail,renamed);assert.equal(synced[0].loginEmail,renamed);
    assert.notEqual(synced[0].password_hash,password);assert.equal(await require('bcryptjs').compare(password,synced[0].password_hash),true);
    const login=load(path.resolve('src/app/api/auth/login/route.ts'));
    for(const email of [existingBody.user.email,renamed,`direct-${token}@example.invalid`]){
      const response=await login.POST(new Request('http://localhost/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','x-forwarded-for':'198.51.100.19'},body:JSON.stringify({email,password})}));
      assert.equal(response.status,200,'Fixture email/password login failed');
    }
    const listed=await route.GET();const listedBody=await listed.json();
    assert.equal(listedBody.staffOptions.find(s=>s.id===fixture[0].id).hasAccount,true);
    assert.equal(listedBody.staffOptions.find(s=>s.id===fixture[1].id).hasAccount,true);
    assert.equal(listedBody.staffOptions.find(s=>s.id===fixture[2].id).hasAccount,false);
  }finally{await db.rollback();await db.end();}
});
