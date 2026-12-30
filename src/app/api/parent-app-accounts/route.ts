import { NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2/promise";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { POST as issuePassword } from "../parent-accounts/[id]/route";

async function visibleAccounts(request: Request) {
  const scope = campusScope(request,"s.campus");
  const [rows] = await db.query(`SELECT p.id,p.full_name AS name,p.email,COALESCE(p.family_code,'') AS familyId,
    p.status,COALESCE(p.identity_verified,0) AS identityVerified,
    (p.password_hash IS NOT NULL AND p.password_hash<>'') AS hasPassword,
    COALESCE(DATE_FORMAT(p.last_login_at,'%Y-%m-%d %H:%i'),'Never') AS lastLoginAt,
    (SELECT COUNT(*) FROM parent_student_links l WHERE l.parent_id=p.id) AS children,
    EXISTS(SELECT 1 FROM users u WHERE u.email=p.email) AS emailConflict
    FROM parent_accounts p ${scope.sql ? `WHERE EXISTS(SELECT 1 FROM parent_student_links l JOIN students s ON s.admission_no=l.admission_no WHERE l.parent_id=p.id AND ${scope.sql})` : ""}
    ORDER BY p.full_name,p.id`,scope.values);
  return (rows as RowDataPacket[]).map(row=>({...row,id:Number(row.id),children:Number(row.children),identityVerified:Boolean(row.identityVerified),hasPassword:Boolean(row.hasPassword),emailConflict:Boolean(row.emailConflict)}));
}

export async function GET(request: Request) {
  const user=await getSessionUser();
  if(!user) return NextResponse.json({error:"Sign in to continue."},{status:401});
  if(user.role!=="admin") return NextResponse.json({error:"Only administrators can manage parent login credentials."},{status:403});
  try {
    const accounts=await visibleAccounts(request);
    const parentId=Number(new URL(request.url).searchParams.get("parentId"));
    let log: unknown[]=[];
    if(parentId) {
      if(!accounts.some(account=>account.id===parentId)) return NextResponse.json({error:"Parent account is not available in the selected campus."},{status:404});
      const [rows]=await db.query(`SELECT id,action,detail,actor,DATE_FORMAT(created_at,'%Y-%m-%d %H:%i') AS createdAt
        FROM parent_account_log WHERE parent_id=? ORDER BY id DESC LIMIT 15`,[parentId]);
      log=rows as unknown[];
    }
    return NextResponse.json({accounts,log},{headers:{"Cache-Control":"private, no-store"}});
  } catch(error) {
    console.error("Parent app account list failed:",error);
    return NextResponse.json({error:"Parent login accounts could not be loaded."},{status:500});
  }
}

export async function POST(request: Request) {
  const user=await getSessionUser();
  if(!user) return NextResponse.json({error:"Sign in to continue."},{status:401});
  if(user.role!=="admin") return NextResponse.json({error:"Only administrators can manage parent login credentials."},{status:403});
  const body=await request.json().catch(()=>null);
  if(!body || !Number.isSafeInteger(body.parentId) || body.parentId<1 || !["set-password","reset-password"].includes(body.action))
    return NextResponse.json({error:"Select a parent account and a password action."},{status:400});
  try {
    const accounts=await visibleAccounts(request);
    if(!accounts.some(account=>account.id===body.parentId)) return NextResponse.json({error:"Parent account is not available in the selected campus."},{status:404});
    return issuePassword(new Request(request.url,{method:"POST",headers:request.headers,body:JSON.stringify({password:body.password})}),{params:Promise.resolve({id:String(body.parentId)})});
  }catch(error){
    console.error("Parent app password update failed:",error);
    return NextResponse.json({error:"The parent password could not be updated."},{status:500});
  }
}
