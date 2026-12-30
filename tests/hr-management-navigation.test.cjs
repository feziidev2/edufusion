const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const cache={};
function load(name){
  if(cache[name])return cache[name];
  const out={};cache[name]=out;
  const code=ts.transpileModule(fs.readFileSync(path.resolve('src/lib',name+'.ts'),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  new Function('exports','require',code)(out,k=>k.startsWith('@/lib/')?load(k.slice(6)):require(k));return out;
}
const {HR_WORKFLOWS}=load('hr-navigation');
const {menuItems,pageForPath,menuAncestors,menuTrailForPath}=load('data');
const {filterMenuByAccess,canAccessPath,sectionForPath}=load('access-menu');
const {expandAccessKeys}=load('access-modules');
function leaves(items){return items.flatMap(item=>item.children?.length?leaves(item.children):[item]);}
test('HR has one menu and each workflow has one working submenu',()=>{
  assert.equal(menuItems.filter(m=>m.label==='HR Management').length,1);
  assert.ok(!menuItems.some(m=>['Staff Management','Salary & Loan Management'].includes(m.label)));
  for(const workflow of HR_WORKFLOWS){
    assert.equal(leaves(menuItems).filter(m=>m.href===workflow.href).length,1,workflow.href);
    assert.notEqual(pageForPath(workflow.href).title,'Page Not Found',workflow.href);
    assert.equal(pageForPath(workflow.href).active,'HR Management',workflow.href);
    assert.ok(menuAncestors(workflow.href).includes('/hr-management'),workflow.href);
    assert.deepEqual(menuTrailForPath(workflow.href),['HR Management',workflow.label],workflow.href);
  }
});
test('Legacy grants retain their own HR workflows without gaining other HR access',()=>{
  const hr=filterMenuByAccess(menuItems,['Staff Management']).find(m=>m.label==='HR Management');
  assert.ok(hr);
  for(const workflow of HR_WORKFLOWS){
    assert.equal(canAccessPath(workflow.href,['Staff Management']),workflow.accessSection==='Staff Management',workflow.href);
    assert.equal(leaves([hr]).some(m=>m.href===workflow.href),workflow.accessSection==='Staff Management',workflow.href);
    assert.equal(sectionForPath(workflow.href),workflow.accessSection,workflow.href);
  }
  assert.deepEqual(expandAccessKeys(['staff']),['Staff Management']);
  assert.ok(!expandAccessKeys(['accounting']).includes('HR Management'));
});
test('HR grant opens HR workflows and preserves unrelated restrictions',()=>{
  for(const item of HR_WORKFLOWS)assert.equal(canAccessPath(item.href,['HR Management']),true,item.href);
  assert.equal(canAccessPath('/hr-management',['HR Management']),true);
  assert.equal(canAccessPath('/hr-management/overview',['Manage Attendance']),true);
  assert.equal(canAccessPath('/hr-management/overview',['Fee Payment']),false);
  assert.equal(canAccessPath('/admissions/new',['HR Management']),false);
  assert.equal(canAccessPath('/settings/general-settings',['HR Management']),false);
  assert.equal(filterMenuByAccess(menuItems,['Fee Payment']).some(m=>m.label==='HR Management'),false);
});
test('Payroll and report descendants retain their original permission keys',()=>{
  const payroll='/salary-and-loan-management/generate-salary-increment/by-amount';
  assert.equal(sectionForPath(payroll),'Salary & Loan Management');
  assert.equal(canAccessPath(payroll,['Salary & Loan Management']),true);
  assert.equal(canAccessPath(payroll,['Staff Management']),false);
  assert.equal(canAccessPath('/reports/staff-salary-report',['Reporting Area']),true);
  assert.equal(canAccessPath('/reports/fee-defaulters-report',['HR Management']),false);
  assert.equal(canAccessPath('/certification/student-certificates',['HR Management']),false);
});
