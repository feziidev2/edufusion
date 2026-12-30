"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { KeyRound, RefreshCw, Smartphone, ShieldCheck, Users } from "lucide-react";
import {
  StaffChannel,
  StaffHead,
  StaffMetrics,
  StaffPanel,
  StaffRail,
  staffStyles,
} from "@/components/staff-console-ui";
import styles from "./parent-app-login-view.module.css";

type Account={id:number;name:string;email:string;familyId:string;status:string;identityVerified:boolean;hasPassword:boolean;emailConflict:boolean;lastLoginAt:string;children:number};
type Entry={id:number;action:string;detail:string;actor:string;createdAt:string};

export default function ParentAppLoginView(){
  const [accounts,setAccounts]=useState<Account[]>([]);
  const [selected,setSelected]=useState<number|null>(null);
  const [search,setSearch]=useState("");
  const [password,setPassword]=useState("");
  const [confirm,setConfirm]=useState("");
  const [show,setShow]=useState(false);
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");
  const [log,setLog]=useState<Entry[]>([]);
  const request=useRef(0);
  const mutation=useRef(false);
  const account=accounts.find(item=>item.id===selected);
  const load=useCallback(async(id:number|null,signal?:AbortSignal)=>{
    const revision=++request.current;
    setLoading(true);
    try{
      const response=await fetch("/api/parent-app-accounts"+(id?`?parentId=${id}`:""),{cache:"no-store",signal});
      const data=await response.json();
      if(!response.ok) throw new Error(data.error||"Parent accounts could not be loaded.");
      if(signal?.aborted||revision!==request.current)return;
      setAccounts(data.accounts);setLog(data.log);
    }catch(caught){if(!signal?.aborted&&revision===request.current)setError(caught instanceof Error?caught.message:"Parent accounts could not be loaded.");}
    finally{if(!signal?.aborted&&revision===request.current)setLoading(false);}
  },[]);
  useEffect(()=>{const controller=new AbortController();const timer=setTimeout(()=>void load(selected,controller.signal),0);return()=>{clearTimeout(timer);controller.abort();};},[load,selected]);
  const choose=(id:number)=>{setSelected(id);setPassword("");setConfirm("");setShow(false);setError("");setMessage("");setLog([]);};
  const submit=async(event:FormEvent)=>{
    event.preventDefault();
    if(!account||mutation.current)return;
    setError("");setMessage("");
    if(password.trim().length<8){setError("Use at least 8 characters for the new password.");return;}
    if(password!==confirm){setError("The two passwords do not match.");return;}
    mutation.current=true;setSaving(true);
    try{
      const response=await fetch("/api/parent-app-accounts",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({parentId:account.id,action:account.hasPassword?"reset-password":"set-password",password})});
      const data=await response.json();
      if(!response.ok)throw new Error(data.error||"Password could not be saved.");
      setPassword("");setConfirm("");setShow(false);
      setMessage(data.status==="Active"?"Password saved. This parent can sign in to the mobile app and web portal with their email and new password.":`Password saved. This account remains ${data.status.toLowerCase()}. Reactivate it in Manage Accounts before login.`);
      await load(account.id);
    }catch(caught){setError(caught instanceof Error?caught.message:"Password could not be saved.");}
    finally{mutation.current=false;setSaving(false);}
  };
  const visible=accounts.filter(item=>`${item.name} ${item.email} ${item.familyId}`.toLowerCase().includes(search.trim().toLowerCase()));
  const activeCount=accounts.filter(item=>item.status==="Active").length;
  const passwordSetCount=accounts.filter(item=>item.hasPassword).length;
  const verifiedCount=accounts.filter(item=>item.identityVerified).length;
  return <section className={staffStyles.page}>
    <StaffHead
      actions={<>
        <button className={`${staffStyles.btn} ${staffStyles.btnPrimary}`} type="button" disabled={loading||saving} onClick={()=>void load(selected)} aria-label="Refresh parent accounts"><RefreshCw size={15}/>Refresh</button>
        <Link className={staffStyles.heroLink} href="/parent-accounts/manage-accounts">Manage Accounts</Link>
      </>}
      eyebrow="Parent Accounts"
      lead="Manage the guardian’s own login for the parent app and web portal."
      title="Parent Mobile App Login"
    />
    <StaffChannel
      icon={<Smartphone size={17}/>}
      tag={passwordSetCount?`${passwordSetCount} Ready`:"Setup Pending"}
      tagOn={passwordSetCount>0}
      title="Mobile app & web portal credentials"
    >
      In the mobile app, choose <strong>Parent</strong> and sign in with the guardian email and password. Password setup activates Pending or Verified accounts.
    </StaffChannel>
    <StaffMetrics metrics={[
      {label:"Parent Accounts",value:accounts.length,icon:<Users size={18}/>},
      {label:"Active Logins",value:activeCount,icon:<Smartphone size={18}/>},
      {label:"Password Set",value:passwordSetCount,icon:<KeyRound size={18}/>},
      {label:"Identity Verified",value:verifiedCount,icon:<ShieldCheck size={18}/>},
    ]}/>
    <StaffRail active={account?2:1} steps={["Select guardian","Credentials","Audit history"]}/>
    {error&&<div className={styles.error} role="alert">{error}</div>}
    {message&&<div className={styles.success} role="status">{message}</div>}
    <div className={styles.grid}>
      <StaffPanel
        controls={<span className={`${staffStyles.channelTag} ${staffStyles.channelTagOn}`} style={{marginLeft:0}}>{visible.length} Showing</span>}
        step="01"
        subtitle="Find a guardian by name, email or family ID."
        title="Parent accounts"
      >
        <label className={styles.search}><span>Find a guardian</span><input type="search" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Name, email or family ID"/></label>
        <div className={styles.list} aria-busy={loading}>{visible.map(item=><button type="button" key={item.id} disabled={saving} aria-pressed={selected===item.id} onClick={()=>choose(item.id)} className={selected===item.id?styles.selected:""}><strong>{item.name}</strong><span>{item.email}</span><small>{item.familyId||"No family ID"} · {item.status} · {item.hasPassword?"Password set":"No password"}</small></button>)}
          {!visible.length&&<p>{loading?"Loading accounts…":"No guardian matches this search."}</p>}</div>
        <Link href="/parent-accounts/manage-accounts">Create or edit a guardian account →</Link>
      </StaffPanel>
      <StaffPanel
        controls={account?<span className={`${staffStyles.channelTag} ${account.status==="Active"?staffStyles.channelTagOn:""}`} style={{marginLeft:0}}>{account.status}</span>:undefined}
        step="02"
        subtitle={account?`${account.familyId||"No family ID"} · ${account.email}`:"Choose an account on the left to manage its password."}
        title={account?account.name:"Select a parent account"}
      >
        {account?<>
          <dl className={styles.details}><div><dt>Login email</dt><dd>{account.email}</dd></div><div><dt>Children linked</dt><dd>{account.children}</dd></div><div><dt>Identity</dt><dd>{account.identityVerified?"Verified":"Not verified"}</dd></div><div><dt>Last login</dt><dd>{account.lastLoginAt}</dd></div></dl>
          <p className={styles.note}>In the mobile app, choose <strong>Parent</strong> and use this email and password. The same credentials open the web portal.</p>
          {account.emailConflict?<p className={styles.error}>This email is used by a staff login. Update the guardian email in Manage Accounts first.</p>:<form onSubmit={submit} className={styles.form}>
            <h3><KeyRound size={18}/>{account.hasPassword?"Reset password":"Set login password"}</h3>
            <label>New password<input type={show?"text":"password"} autoComplete="new-password" minLength={8} maxLength={100} required disabled={saving} value={password} onChange={event=>setPassword(event.target.value)}/></label>
            <label>Confirm password<input type={show?"text":"password"} autoComplete="new-password" maxLength={100} required disabled={saving} value={confirm} onChange={event=>setConfirm(event.target.value)}/></label>
            <label className={styles.check}><input type="checkbox" checked={show} onChange={event=>setShow(event.target.checked)}/>Show passwords</label>
            <p className={styles.note}>Password setup activates Pending or Verified accounts. Inactive and Suspended accounts stay blocked until reactivated in Manage Accounts.</p>
            <button type="submit" disabled={saving||loading}>{saving?"Saving…":account.hasPassword?"Reset password":"Set login password"}</button>
          </form>}
          <div className={styles.history}><h3>Recent account history</h3>{log.length?<ul>{log.map(entry=><li key={entry.id}><strong>{entry.action}</strong><span>{entry.createdAt} · {entry.actor}</span><p>{entry.detail}</p></li>)}</ul>:<p>No history to show.</p>}</div>
        </>:<div className={styles.empty}><Smartphone size={36}/><h2>Select a parent account</h2><p>Review the login email, set or reset the password and inspect recent account activity.</p></div>}
      </StaffPanel>
    </div>
  </section>;
}
