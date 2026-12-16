import { homeAgenda } from "../../lib/home";
import { Fragment, useContext, useState } from "react";
import { day, type BriefItem, type exposure } from "../../lib/brief";
import { formatDate } from "../../lib/displayDate";
import { OrganizerContext } from "../../hooks/useOrganizer";
import { HomeNav, More } from "./HomeNav";
import { CheckIcon, ChevronRightIcon, ChevronDownIcon } from "./icons";
import s from "./Start.module.css";

function Landscape() {
  return <svg className={s.art} viewBox="0 0 360 200" aria-hidden="true">
    <defs>
      <linearGradient id="dawn" x2="0" y2="1"><stop stopColor="#f9bd6a"/><stop offset="1" stopColor="#ffe4a8"/></linearGradient>
      <path id="pine" d="M0 0 -4 13 -2 12 -7 23 -4 22 -10 32 -6 31 -12 43 12 43 6 31 10 32 4 22 7 23 2 12 4 13Z"/>
    </defs>
    <circle cx="238" cy="82" r="52" fill="#fed392" opacity=".19"/>
    <circle cx="238" cy="82" r="38" fill="url(#dawn)"/>
    <g stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" opacity=".62">
      <path d="M154 49q6-1 10 4 2-6 10-7M181 34q5 0 7 3 2-5 7-5M134 63q4-1 7 2 1-4 5-5"/>
    </g>
    <path fill="#92b9c9" d="M0 154 80 114 121 122 163 90 181 94 204 78 244 112 277 105 316 73 360 89V200H0Z"/>
    <path fill="#6e9dae" d="M0 167Q31 140 107 125L175 105 236 135 285 104 339 80 360 78V200H0Z"/>
    <path fill="#558492" d="M0 171Q61 157 93 141T168 130Q238 152 269 132T360 94V200H0Z"/>
    <path fill="#bad7d8" d="M67 149H360V200H35Z"/>
    <path stroke="#fdf1dd" strokeWidth="2" opacity=".8" d="M216 153h35m-47 5h31m-40 6h49m-39 6h17m-37 7h66"/>
    <path fill="#396b76" d="M0 143Q58 135 93 147L189 171Q116 171 90 181H0ZM360 125Q305 150 280 153L241 165H360Z"/>
    <g fill="#234f5a">
      {[ [290,132,.72],[305,109,1.3],[323,83,2],[348,65,2.4],[270,151,.55],[251,160,.45],[214,176,.38],[127,157,.58],[102,130,1.1],[82,142,1] ].map(([x,y,k])=><use key={x} href="#pine" transform={`translate(${x} ${y}) scale(${k})`}/>)}
      <path d="M0 147Q103 142 184 200H0ZM154 200Q213 180 243 176T360 139V200Z"/>
    </g>
  </svg>
}

type Props = {
  shown: ReturnType<typeof exposure> | null;
  today: string;
  focus?: string;
  arrivals: string[];
  visit: (i:BriefItem)=>void;
  finish: (i:BriefItem)=>void;
  pin: (id:string)=>void;
  snooze: (i:BriefItem)=>void;
  hide: (id:string)=>void;
  enabled: boolean;
  paused:boolean;
  weekly:boolean;
  enable:()=>void;
};
export function Start({shown,today,focus,arrivals,visit,finish,pin,snooze,hide,enabled,paused,weekly,enable}:Props) {
  const {go,resume,start,page,write,noteTitle}=useContext(HomeNav);
  const m=useContext(OrganizerContext);
  const [expanded,setExpanded]=useState<string[]>([]);
  const active=enabled&&!paused;
  const {first,groups}=active&&shown?homeAgenda(shown,today,focus):{first:undefined,groups:[]};
  const label=(i:BriefItem)=>{
    if(!i.date)return "";
    if(i.date===today)return "Due today";
    if(i.date===day(new Date(today+"T12:00:00"),1))return "Tomorrow";
    return (i.date<today?"Overdue · ":"Due ")+formatDate(new Date(i.date+"T12:00:00"));
  };
  const canFinish=(i:BriefItem)=>i.actionable && m?.finish.available;
  const disabled=!!m?.finish.busy||m?.busy;
  const options=(i:BriefItem)=><More label={"Options for "+i.title}>
    <button onClick={()=>pin((i.thread??i.id)===focus?"":i.thread??i.id)}>{(i.thread??i.id)===focus?"Unpin":"Make my focus"}</button>
    <button onClick={()=>snooze(i)}>Snooze until tomorrow</button>
    <button onClick={()=>hide(i.id)}>Hide from Home</button>
  </More>;
  const task=(i:BriefItem)=><div key={i.id} className={s.row}>
    {canFinish(i)&&<button className={s.tick} disabled={disabled} aria-label={"Mark done: "+i.title} title="Mark done" onClick={()=>finish(i)}><span><CheckIcon size={13}/></span></button>}
    <button className={s.task} onClick={()=>visit(i)} title={noteTitle?.(i.path)}>
      <span>{i.title}</span><small className={i.date&&i.date<today?s.late:""}>{(i.thread??i.id)===focus?"Focus · ":arrivals.includes(i.id)?"New · ":""}{label(i)}</small>
    </button>
    {options(i)}
  </div>;
  if(page==="All tasks"){
    return <div className={s.start}>
      {shown ? <>
        {[
          {title:"Due today",list:shown.imminent.filter(i=>i.date===today)},
          {title:"Overdue",list:shown.overdue},
          {title:"Coming up",list:shown.visible.filter(i=>i.date&&i.date>today)},
          {title:"No deadline",list:shown.undated},
        ].map(({title,list})=>list.length>0&&<section key={title} className={s.queue}><h2>{title}</h2>{list.map(task)}</section>)}
        {!shown.work.length&&<p>No open tasks.</p>}
      </>:<span role="status">Checking tasks…</span>}
      <div className={s.prompts}>
        <button onClick={()=>go("Hidden")}>Hidden tasks <ChevronRightIcon size={13}/></button>
        <button onClick={()=>go("View all")}>Manage tasks <ChevronRightIcon size={13}/></button>
      </div>
    </div>;
  }
  const open=()=>first?visit(first):resume?resume.open():start();
  const heading=first?((first.thread??first.id)===focus?"Your focus":"Up next"):resume?"Continue writing":"Get started";
  const source=first&&noteTitle?.(first.path);
  const title=first?.title??resume?.title??"Write your first note";
  const showSource=source&&source.length<=17&&source!==title;
  return <div className={s.start}>
    <section className={s.hero}>
      <Landscape/>
      <div className={s.kicker}>{heading}{first?.date && <span className={first.date<today?s.late:""}>{arrivals.includes(first.id)?"New · ":""}{label(first)}</span>}</div>
      <h2><button onClick={open} title={source}>{title}</button></h2>
      <div className={s.buttons}>
        <button className={s.open} onClick={open} title={source}>{first?showSource?"Open "+source:"Open note":resume?"Continue":"New note"} <ChevronRightIcon/></button>
        {first && canFinish(first) && <button className={s.done} disabled={disabled} onClick={()=>finish(first)}><CheckIcon/> {m?.finish.busy===first.id?"Saving…":"Done"}</button>}
        {first && options(first)}
      </div>
    </section>
    {write}
    {active && shown && <section className={s.queue}>
      <div className={s.heading}><h2>{groups.some(g=>g.items.length)?"Also on your list":first?"Your tasks":shown.work.length?"No deadlines today":"Nothing due today"}</h2>
      <button onClick={()=>go("All tasks")}>All tasks <ChevronRightIcon size={13}/></button></div>
      {groups.map(({label,items,count})=>{
        const isOpen=expanded.includes(label);
        return <Fragment key={label}>
          {items.slice(0,isOpen?undefined:count).map(task)}
          {items.length>count&&<button className={s.link+" "+(label==="overdue"?s.late:"")} aria-expanded={isOpen}
            onClick={()=>setExpanded(isOpen?expanded.filter(v=>v!==label):[...expanded,label])}>
            {isOpen?"Show less":(items.length-count)+(count?" more ":" ")+label}
            <ChevronDownIcon size={14}/>
          </button>}
        </Fragment>
      })}
    </section>}
    {!active && <button className={s.link} onClick={enable}>{paused?"Resume daily tasks":"Show my due tasks here"} <ChevronRightIcon size={13}/></button>}
    {active&&!shown && <span role="status">Checking today’s tasks…</span>}
    {active && (m?.dueDecision || weekly) && <div className={s.prompts}>
      {m?.dueDecision && <button onClick={()=>go("Decisions")}>Revisit your decision “{m.dueDecision.title}” <ChevronRightIcon size={13}/></button>}
      {weekly && <button onClick={()=>go("Weekly review")}>Weekly review ready <ChevronRightIcon size={13}/></button>}
    </div>}
  </div>
}
