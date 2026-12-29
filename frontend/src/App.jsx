import React, { useEffect, useMemo, useState } from "react";
import { CalendarDays, Bell, Truck, ClipboardList, FileText, Plus, ChevronLeft, ChevronRight, Download, Eye, LogOut, Users, Check, Search, X } from "lucide-react";
import {isSsoFlow,runSso} from "./sso.js";
const API = import.meta.env.VITE_API_URL || "http://localhost:3001/api";
async function api(path, options = {}) {
  const token = localStorage.getItem("token");
  const r = await fetch(API + path, {
    ...options,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
      ...options.headers,
    },
  });
  const d = r.status === 204 ? {} : await r.json().catch(()=>({}));
  if(r.status===401 && path!=="/auth/login")window.dispatchEvent(new Event("session-expired"));
  if (!r.ok) throw new Error(d.error || "Error");
  return d;
}
async function downloadExport(format) {
  const r = await fetch(`${API}/admin/export.${format}`, {
    headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
  });
  if (!r.ok) throw new Error("No fue posible exportar");
  const blob = await r.blob(),
    url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = `ATPAC_${format === "xlsx" ? "base" : "reporte"}.${format}`;
  a.click();
  URL.revokeObjectURL(url);
}
export default function App() {
  const [ssoLoading,setSsoLoading]=useState(()=>isSsoFlow()),[ssoError,setSsoError]=useState("");
  useEffect(()=>{
    if(!isSsoFlow())return;
    runSso("agenda",API+"/auth/sso").then(data=>{
      if(!data)return;
      localStorage.setItem("user",JSON.stringify(data.user));localStorage.setItem("token",data.token);setUser(data.user);setSsoLoading(false);
    }).catch(e=>{setUser(null);setSsoError(e.message||"No se pudo iniciar sesión.");setSsoLoading(false)});
  },[]);
  const [user, setUser] = useState(
    ()=>isSsoFlow()?null:JSON.parse(localStorage.getItem("user") || "null"),
  );
  useEffect(()=>{const expire=()=>{localStorage.removeItem("token");localStorage.removeItem("user");setUser(null)};window.addEventListener("session-expired",expire);return()=>window.removeEventListener("session-expired",expire);},[]);
  useEffect(()=>{if(user)api("/me").then(u=>{localStorage.setItem("user",JSON.stringify(u));setUser(old=>old?.role===u.role&&old?.name===u.name&&old?.email===u.email?old:u);}).catch(()=>{});},[user?.id]);
  if(ssoLoading)return <main className="login"><section><h1>Conectando con Portal AT-PAC...</h1></section></main>;
  if(ssoError)return <main className="login"><section><h1>No se pudo abrir Agenda</h1><p>{ssoError}</p><a href="https://atpac-portal-s6r4.onrender.com/">Volver al portal</a><button onClick={()=>setSsoError("")}>Usar acceso local</button></section></main>;
  if (!user)
    return (
      <Login
        done={(u, t) => {
          localStorage.setItem("user", JSON.stringify(u));
          localStorage.setItem("token", t);
          setUser(u);
        }}
      />
    );
  return (
    <Dashboard
      user={user}
      logout={() => {
        localStorage.removeItem("token");localStorage.removeItem("user");
        setUser(null);
      }}
    />
  );
}
function Login({ done }) {
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [error, setError] = useState("");
  return (
    <main className="login">
      <section>
        <div className="brand">
          <b>AT-PAC</b>
          <span>Agenda de bodegas</span>
        </div>
        <h1>Ingresar a la agenda</h1><p className="muted">Coordina el retiro y la entrega de materiales.</p>
        <label>
          Correo
          <input type="email" autoComplete="username" required placeholder="nombre@empresa.cl" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Contraseña
          <input
            type="password" autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && <p className="error">{error}</p>}
        <button
          onClick={async () => {
            try {
              const d = await api("/auth/login", {
                method: "POST",
                body: JSON.stringify({ email, password }),
              });
              done(d.user, d.token);
            } catch (e) {
              setError(e.message);
            }
          }}
        >
          Entrar al sistema
        </button>
      </section>
    </main>
  );
}
const LABELS={PENDIENTE:"Pendiente",ACEPTADA:"Aceptada",REAGENDADA:"Reagendada",CERRADA:"Cerrada",RECHAZADA:"Rechazada",CANCELADA:"Cancelada",CREADA:"Solicitud creada",MENSAJE:"Mensaje",DOCUMENTO:"Documento",INSPECCION:"Inspección"};
const CONDITION_LABELS={PERFECTO:"Perfecto estado",DANO_REPARABLE:"Daño reparable",DANO_IRREPARABLE:"Daño irreparable",FALTANTE:"Faltante",EXCEDENTE:"Excedente"};
const statuses=["PENDIENTE","ACEPTADA","REAGENDADA","CERRADA","RECHAZADA","CANCELADA"];
const terminal=r=>["CERRADA","RECHAZADA","CANCELADA"].includes(r.status);
const dayString=d=>String(d||"").slice(0,10);
const today=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"America/Santiago",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const dateLabel=d=>d?new Intl.DateTimeFormat("es-CL",{dateStyle:"medium",timeZone:"UTC"}).format(new Date(dayString(d)+"T12:00:00Z")):"—";
const timeLabel=(start,end)=>`${String(start).padStart(2,"0")}:00 – ${String(end).padStart(2,"0")}:00`;
const momentLabel=d=>d?new Date(d).toLocaleString("es-CL",{timeZone:"America/Santiago",dateStyle:"short",timeStyle:"short"}):"";
const FILE_ACCEPT=".pdf,.xlsx,.xls,.docx,.doc,.csv,.txt,.jpg,.jpeg,.png,.webp,.heic";
function Badge({status}){return <span className={"badge "+status}>{LABELS[status]||status}</span>}
function Field({label,children}){return <label>{label}{children}</label>}
function Calendar({date,onChange,rows=[],min,warehouseId}){
  const [month,setMonth]=useState((date||today()).slice(0,7));
  useEffect(()=>{if(date)setMonth(date.slice(0,7))},[date]);
  const [year,m]=month.split("-").map(Number),first=new Date(Date.UTC(year,m-1,1)),offset=(first.getUTCDay()+6)%7,count=new Date(Date.UTC(year,m,0)).getUTCDate();
  const label=first.toLocaleDateString("es-CL",{month:"long",year:"numeric",timeZone:"UTC"});
  const step=n=>{const d=new Date(Date.UTC(year,m-1+n,1));setMonth(d.toISOString().slice(0,7))};
  return <div className="calendar"><div className="calendar-head"><button type="button" className="icon-button" aria-label="Mes anterior" onClick={()=>step(-1)}><ChevronLeft size={19}/></button><strong>{label}</strong><button type="button" className="icon-button" aria-label="Mes siguiente" onClick={()=>step(1)}><ChevronRight size={19}/></button></div><div className="calendar-grid">
    {["Lu","Ma","Mi","Ju","Vi","Sá","Do"].map(d=><span className="weekday" key={d}>{d}</span>)}
    {Array.from({length:offset},(_,i)=><span key={"blank"+i}/>)}
    {Array.from({length:count},(_,i)=>{const d=`${month}-${String(i+1).padStart(2,"0")}`,n=rows.filter(r=>dayString(r.reservation_date)===d&&(!warehouseId||String(r.warehouse_id)===String(warehouseId))&&!["RECHAZADA","CANCELADA"].includes(r.status)).length;return <button type="button" key={d} aria-label={`${dateLabel(d)}${n?", "+n+" reservas":""}`} disabled={Boolean(min&&d<min)} className={`day ${d===date?"active":""} ${d===today()?"today":""}`} onClick={()=>onChange(d)}><span>{i+1}</span>{n>0&&<small>{n} {n===1?"reserva":"reservas"}</small>}</button>})}
    </div></div>
}
function Dashboard({user,logout}){
  const client=user.role==="CLIENTE";
  const [rows,setRows]=useState([]),[warehouses,setWarehouses]=useState([]),[view,setView]=useState("inicio"),[selected,setSelected]=useState(null),[error,setError]=useState(""),[busy,setBusy]=useState(true);
  const [notifications,setNotifications]=useState({events:[],unread:0}),[query,setQuery]=useState(""),[status,setStatus]=useState(""),[warehouse,setWarehouse]=useState(""),[calendarDay,setCalendarDay]=useState(today());
  const load=async()=>{try{const [r,w,n]=await Promise.all([api("/reservations"),api("/warehouses"),api("/notifications")]);setRows(r);setWarehouses(w);setNotifications(n);setError("");}catch(e){setError(e.message)}finally{setBusy(false)}};
  useEffect(()=>{load();const h=setInterval(()=>{api("/notifications").then(setNotifications).catch(()=>{});},25000);return()=>clearInterval(h)},[]);
  const nav=v=>{setView(v);setError("");if(v==="inicio"||v==="agenda"||v==="avisos")load()};
  const visible=useMemo(()=>rows.filter(r=>(!status||r.status===status)&&(!warehouse||String(r.warehouse_id)===warehouse)&&(!query||[r.id,r.company,r.work_name,r.project,r.client_name,r.operation,r.vehicle_plate].join(" ").toLowerCase().includes(query.toLowerCase()))),[rows,status,warehouse,query]);
  const read=async ids=>{try{await api("/notifications/read",{method:"POST",body:JSON.stringify({ids})});setNotifications(await api("/notifications"))}catch(e){setError(e.message)}};
  const openNotification=async e=>{try{const d=await api(`/reservations/${e.reservation_id}/detail`);setSelected(d.reservation);await read([e.id])}catch(err){setError(err.message)}};
  return <><header><div className="brand"><b>AT-PAC</b><span>Agenda de bodegas</span></div><nav>
    <button className={view==="inicio"?"nav-active":""} onClick={()=>nav("inicio")}><ClipboardList size={17}/> {client?"Mis solicitudes":"Solicitudes"}</button>
    <button className={view==="agenda"?"nav-active":""} onClick={()=>nav("agenda")}><CalendarDays size={17}/> Agenda</button>
    <button className={view==="avisos"?"nav-active":""} onClick={()=>nav("avisos")}><Bell size={17}/> Avisos {notifications.unread>0&&<span className="notification-count">{notifications.unread}</span>}</button>
    {user.role==="ADMIN"&&<button className={view==="usuarios"?"nav-active":""} onClick={()=>nav("usuarios")}><Users size={17}/> Usuarios</button>}
    <button onClick={logout}><LogOut size={17}/> Salir</button>
  </nav></header>
  <main className="page"><div className="page-heading"><div><p className="eyebrow">{client?"Portal cliente":"Administración de bodegas"}</p><h1>{view==="avisos"?"Avisos":view==="agenda"?"Agenda de movimientos":view==="usuarios"?"Usuarios":view==="nueva"?"Nueva solicitud":client?"Mis solicitudes":"Gestión de solicitudes"}</h1><p className="muted">{user.name} · {client?"Cliente":user.role==="ADMIN"?"Administrador":"Administrador operativo"}</p></div>
    {client&&view!=="nueva"&&<button onClick={()=>nav("nueva")}><Plus size={18}/> Nueva solicitud</button>}
    {user.role==="ADMIN"&&view==="inicio"&&<div className="actions"><button className="secondary" onClick={()=>downloadExport("xlsx").catch(e=>setError(e.message))}><Download size={16}/> Excel</button><button className="secondary" onClick={()=>downloadExport("pdf").catch(e=>setError(e.message))}><Download size={16}/> PDF</button></div>}
  </div>
  {error&&<p role="alert" className="error">{error}</p>}
  {view==="nueva"?<NewBooking warehouses={warehouses} done={()=>{setView("inicio");load()}}/>:view==="usuarios"?<AdminUsers currentUser={user}/>:view==="avisos"?<section className="card"><div className="section-heading"><h2>Notificaciones</h2><button className="secondary" disabled={!notifications.events.some(e=>!e.read)} onClick={()=>read(notifications.events.filter(e=>!e.read).map(e=>e.id))}><Check size={16}/> Marcar visibles como leídas</button></div>{notifications.events.length===0&&<p className="empty">No tienes avisos.</p>}{notifications.events.map(e=><button key={e.id} className={`notification ${!e.read?"unread":""}`} onClick={()=>openNotification(e)}><div><strong>{LABELS[e.event_type]||e.event_type} · Solicitud #{e.reservation_id}</strong><p>{e.detail}</p><small>{e.author||"Sistema"} · {momentLabel(e.created_at)}</small></div>{!e.read&&<span className="new-dot"/>}<ChevronRight size={20}/></button>)}</section>:<>
    {view==="inicio"&&<div className="stats">{[{t:"Total",n:rows.length},{t:"Pendientes",n:rows.filter(r=>r.status==="PENDIENTE").length},{t:"Programadas",n:rows.filter(r=>["ACEPTADA","REAGENDADA"].includes(r.status)).length},{t:"Cerradas",n:rows.filter(r=>r.status==="CERRADA").length}].map(s=><Stat key={s.t} {...s}/>)}</div>}
    <section className="card table"><div className="section-heading"><h2>{view==="agenda"?"Calendario":"Detalle de solicitudes"}</h2><button className="secondary" onClick={load}>Actualizar</button></div>
    <div className="filters"><Field label="Bodega"><select value={warehouse} onChange={e=>setWarehouse(e.target.value)}><option value="">Todas</option>{warehouses.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></Field><Field label="Estado"><select value={status} onChange={e=>setStatus(e.target.value)}><option value="">Todos</option>{statuses.map(s=><option key={s} value={s}>{LABELS[s]}</option>)}</select></Field><Field label="Buscar"><input placeholder="Obra, cliente, patente, número..." value={query} onChange={e=>setQuery(e.target.value)}/></Field></div>
    {view==="agenda"&&<div className="agenda-layout"><Calendar date={calendarDay} onChange={setCalendarDay} rows={visible} warehouseId={warehouse}/><div><h3>{dateLabel(calendarDay)}</h3>{visible.filter(r=>dayString(r.reservation_date)===calendarDay).sort((a,b)=>a.start_hour-b.start_hour).map(r=><button className="calendar-event" key={r.id} onClick={()=>setSelected(r)}><b>{timeLabel(r.start_hour,r.end_hour)} · {r.operation}</b><span>{r.work_name} · {r.warehouse_name}</span><Badge status={r.status}/></button>)}{!visible.some(r=>dayString(r.reservation_date)===calendarDay)&&<p className="empty">No hay solicitudes para este día.</p>}</div></div>}
    {view==="inicio"&&<><div className="table-scroll"><table><thead><tr><th>N°</th><th>Fecha / hora</th><th>Movimiento</th><th>Empresa / obra</th><th>Bodega</th><th>Estado</th><th>Detalle</th></tr></thead><tbody>{visible.map(r=><tr key={r.id}><td>#{r.id}</td><td><b>{dateLabel(r.reservation_date)}</b><br/><small>{timeLabel(r.start_hour,r.end_hour)}</small></td><td>{r.operation}</td><td><b>{r.company}</b><br/><small>{r.work_name}</small></td><td>{r.warehouse_name}</td><td><Badge status={r.status}/></td><td><button className="link" onClick={()=>setSelected(r)}>Ver detalle <ChevronRight size={16}/></button></td></tr>)}</tbody></table></div>{!visible.length&&<p className="empty">{busy?"Cargando solicitudes…":"No hay solicitudes para estos filtros."}</p>}</>}
    </section></>}
    {selected&&<Detail key={selected.id} row={selected} user={user} close={()=>setSelected(null)} saved={load}/>}
  </main></>
}
function SlotPicker({slots,start,setStart,loading}){
  return <div className="slots">{loading?<p className="muted">Consultando disponibilidad…</p>:slots.length===0?<p className="muted">Selecciona la bodega y la fecha.</p>:slots.map(s=><button key={s.hour} type="button" disabled={!s.available} className={String(s.hour)===String(start)?"selected":""} onClick={()=>setStart(String(s.hour))}><strong>{timeLabel(s.hour,s.endHour)}</strong><small>{s.available?"Disponible":"No disponible"}</small></button>)}</div>
}
function useSlots(w,date,exclude){
  const [slots,setSlots]=useState([]),[loading,setLoading]=useState(false),[error,setError]=useState("");
  useEffect(()=>{let active=true;setSlots([]);setError("");if(w&&date){setLoading(true);api(`/availability?warehouseId=${w}&date=${date}${exclude?"&excludeReservationId="+exclude:""}`).then(x=>{if(active)setSlots(x)}).catch(e=>{if(active)setError(e.message)}).finally(()=>{if(active)setLoading(false)})}else setLoading(false);return()=>{active=false}},[w,date,exclude]);
  return {slots,loading,error};
}
function NewBooking({warehouses,done}){
  const [w,setW]=useState(""),[date,setDate]=useState(today()),[start,setStart]=useState(""),[file,setFile]=useState(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
  const [data,setData]=useState({operation:"RETIRO",company:"",workName:"",project:"",originDestination:"",materialDetail:"",driverName:"",driverRut:"",driverPhone:"",vehiclePlate:"",trailerPlate:""});
  const availability=useSlots(w,date);
  const field=(k,label,required=true)=><Field key={k} label={label}><input required={required} value={data[k]} onChange={e=>setData({...data,[k]:e.target.value})}/></Field>;
  const submit=async e=>{e.preventDefault();setError("");if(!availability.slots.some(s=>s.available&&String(s.hour)===start))return setError("Selecciona un bloque disponible.");if(!file)return setError("Adjunta la guía o el listado de materiales.");setBusy(true);try{const form=new FormData();Object.entries({...data,warehouseId:w,date,startHour:start}).forEach(([k,v])=>form.append(k,v));form.append("file",file);await api("/reservations",{method:"POST",body:form});done()}catch(e){setError(e.message)}finally{setBusy(false)}};
  return <form className="booking-form" onSubmit={submit}><section className="card"><h2><CalendarDays size={22}/> Agendamiento</h2><div className="grid"><Field label="Bodega"><select required value={w} onChange={e=>{setW(e.target.value);setStart("")}}><option value="">Selecciona bodega</option>{warehouses.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></Field><Field label="Tipo de movimiento"><select value={data.operation} onChange={e=>setData({...data,operation:e.target.value})}><option value="RETIRO">Retiro de material</option><option value="ENTREGA">Entrega de material</option></select></Field></div><div className="agenda-layout"><Calendar date={date} min={today()} onChange={d=>{setDate(d);setStart("")}}/><div><h3>{dateLabel(date)}</h3><p className="muted">Cada bloque dura 3 horas.</p><SlotPicker {...availability} start={start} setStart={setStart}/>{availability.error&&<p className="error">{availability.error}</p>}</div></div></section>
  <section className="card"><h2><ClipboardList size={22}/> Empresa, obra y material</h2><div className="grid">{field("company","Empresa / cliente")}{field("workName","Nombre de la obra")}{field("project","Proyecto")}{field("originDestination",data.operation==="RETIRO"?"Dirección de destino":"Dirección de origen")}</div><Field label="Detalle de materiales"><textarea required maxLength={4000} rows={4} value={data.materialDetail} onChange={e=>setData({...data,materialDetail:e.target.value})}/></Field></section>
  <section className="card"><h2><Truck size={22}/> Transporte</h2><div className="grid">{field("driverName","Conductor")}{field("driverRut","RUT del conductor")}{field("driverPhone","Teléfono")}{field("vehiclePlate","Patente camión")}{field("trailerPlate","Patente rampla (opcional)",false)}</div></section>
  <section className="card"><h2><FileText size={22}/> Documentación de la carga</h2><Field label="Guía de despacho o listado de materiales"><input required type="file" accept={FILE_ACCEPT} onChange={e=>setFile(e.target.files[0]||null)}/></Field><p className="muted">PDF, Office, CSV, texto o imágenes. Máximo 15 MB por archivo.</p>{error&&<p role="alert" className="error">{error}</p>}<button disabled={busy||availability.loading} type="submit">{busy?"Enviando…":"Enviar solicitud"}</button></section></form>;
}
async function fetchDocument(row,doc,preview=false){
  const r=await fetch(`${API}/reservations/${row.id}/documents/${doc.id}`,{headers:{Authorization:`Bearer ${localStorage.getItem("token")}`}});
  if(!r.ok)throw new Error((await r.json().catch(()=>({}))).error||"No fue posible acceder al documento");
  const blob=await r.blob(),url=URL.createObjectURL(blob);
  if(preview)return url;
  const a=document.createElement("a");a.href=url;a.download=doc.file_name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function Detail({row,user,close,saved}){
  const staff=user.role!=="CLIENTE";
  const [detail,setDetail]=useState({reservation:row,documents:[],inspections:[],events:[]}),[tab,setTab]=useState("resumen"),[note,setNote]=useState(""),[date,setDate]=useState(dayString(row.reservation_date)),[start,setStart]=useState(""),[msg,setMsg]=useState(""),[file,setFile]=useState(null),[description,setDescription]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false),[preview,setPreview]=useState(null);
  const [inspection,setInspection]=useState({code:"",description:"",quantity:"",condition:"PERFECTO",note:""});
  const r=detail.reservation;
  const availability=useSlots(staff&&tab==="resumen"?row.warehouse_id:"",date,row.id);
  const refresh=async()=>{setDetail(await api(`/reservations/${row.id}/detail`))};
  useEffect(()=>{refresh().catch(e=>setError(e.message))},[row.id]);
  useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview.url)},[preview]);
  useEffect(()=>{const listener=e=>{if(e.key==="Escape"){if(preview)setPreview(null);else close()}};window.addEventListener("keydown",listener);return()=>window.removeEventListener("keydown",listener)},[preview,close]);
  const action=async fn=>{setBusy(true);setError("");try{await fn();await refresh();saved()}catch(e){setError(e.message)}finally{setBusy(false)}};
  const resolve=status=>action(async()=>{if(status==="REAGENDADA"&&!availability.slots.some(s=>s.available&&String(s.hour)===start))throw new Error("Selecciona un nuevo horario disponible.");if(["CERRADA","RECHAZADA","CANCELADA"].includes(status)&&!confirm(`¿Confirmas cambiar la solicitud a ${LABELS[status]}? Este cambio no se puede revertir.`))return;await api(`/reservations/${r.id}/resolve`,{method:"PATCH",body:JSON.stringify({status,note,date,startHour:start})});setNote("");setStart("")});
  const showFile=async(doc,show)=>{try{const url=await fetchDocument(r,doc,show);if(show)setPreview({url,doc})}catch(e){setError(e.message)}};
  return <div className="modal" role="dialog" aria-modal="true" aria-label={`Solicitud ${r.id}`}><section className="detail-dialog"><button className="close" aria-label="Cerrar detalle" onClick={close}><X size={24}/></button><p className="eyebrow">Solicitud #{r.id}</p><h2>{r.operation==="RETIRO"?"Retiro":"Entrega"} de material</h2><div className="detail-top"><Badge status={r.status}/><span>{r.warehouse_name} · {dateLabel(r.reservation_date)} · {timeLabel(r.start_hour,r.end_hour)}</span></div>
  <div className="tabs">{[["resumen","Resumen"],["documentos",`Documentos (${detail.documents.length})`],["inspeccion",`Inspección (${detail.inspections.length})`],["historial","Mensajes e historial"]].map(([k,t])=><button key={k} className={tab===k?"active":""} onClick={()=>{setTab(k);setError("")}}>{t}</button>)}</div>{error&&<p className="error" role="alert">{error}</p>}
  {tab==="resumen"&&<><div className="details-grid">{[["Empresa",r.company],["Obra",r.work_name],["Proyecto",r.project],["Origen / destino",r.origin_destination],["Conductor",r.driver_name],["RUT",r.driver_rut],["Teléfono",r.driver_phone],["Patente camión",r.vehicle_plate],["Patente rampla",r.trailer_plate]].map(([k,v])=><div key={k}><small>{k}</small><b>{v||"—"}</b></div>)}</div><h3>Detalle de materiales</h3><p className="prewrap">{r.material_detail}</p><div className="note"><b>Última respuesta de administración</b><p className="prewrap">{r.operations_note||"Sin comentario."}</p></div>
  {staff&&!terminal(r)&&<div className="resolution"><h3>Resolver solicitud</h3><Field label="Comentario para el cliente"><textarea rows={3} value={note} onChange={e=>setNote(e.target.value)} placeholder="Motivo o respuesta al cliente"/></Field><div className="actions">{["PENDIENTE","REAGENDADA"].includes(r.status)&&<button disabled={busy} onClick={()=>resolve("ACEPTADA")}>Aceptar</button>}{["ACEPTADA","REAGENDADA"].includes(r.status)&&<button disabled={busy} onClick={()=>resolve("CERRADA")}>Cerrar solicitud</button>}<button className="danger" disabled={busy} onClick={()=>resolve("RECHAZADA")}>Rechazar</button><button className="dark" disabled={busy} onClick={()=>resolve("CANCELADA")}>Cancelar</button></div><div className="reschedule"><h3>Reagendar</h3><Field label="Nueva fecha"><input type="date" min={today()} value={date} onChange={e=>{setDate(e.target.value);setStart("")}}/></Field><SlotPicker {...availability} start={start} setStart={setStart}/>{availability.error&&<p className="error">{availability.error}</p>}<button className="warn" disabled={busy||availability.loading||!start} onClick={()=>resolve("REAGENDADA")}>Confirmar nuevo horario</button></div></div>}</>}
  {tab==="documentos"&&<><h3>Guías y evidencias</h3>{!detail.documents.length&&<p className="empty">Aún no hay documentos.</p>}{detail.documents.map(d=><div className="file-row" key={d.id}><FileText size={25}/><div><b>{d.file_name}</b><p>{d.description}</p><small>{d.author||"Cliente"} · {momentLabel(d.created_at)} {d.size_bytes?"· "+(d.size_bytes/1024).toFixed(0)+" KB":""}</small>{d.available===false&&<p className="error">Archivo antiguo no disponible en el servidor.</p>}</div><div className="actions">{(d.mime==="application/pdf"||["image/jpeg","image/png","image/webp"].includes(d.mime))&&<button className="secondary" onClick={()=>showFile(d,true)}><Eye size={16}/> Ver</button>}<button className="secondary" disabled={d.available===false} onClick={()=>showFile(d,false)}><Download size={16}/> Descargar</button></div></div>)}{staff&&<form className="subform" onSubmit={e=>{e.preventDefault();action(async()=>{if(!file)throw new Error("Selecciona un archivo");const form=new FormData();form.append("file",file);form.append("description",description);await api(`/reservations/${r.id}/documents`,{method:"POST",body:form});setFile(null);setDescription("");e.target.reset()})}}><h3>Cargar guía, fotografía o comprobante</h3><Field label="Descripción"><input value={description} required onChange={e=>setDescription(e.target.value)}/></Field><Field label="Archivo (máximo 15 MB)"><input type="file" required accept={FILE_ACCEPT} onChange={e=>setFile(e.target.files[0])}/></Field><button disabled={busy}>Publicar documento</button></form>}</>}
  {tab==="inspeccion"&&<><h3>Estado de los materiales</h3>{!detail.inspections.length&&<p className="empty">Sin inspecciones registradas.</p>}{detail.inspections.map(i=><div className="inspection-row" key={i.id}><div><b>{i.code} · {i.description}</b><p>{i.quantity} unidad(es) · {CONDITION_LABELS[i.condition]}</p><small>{i.author} · {momentLabel(i.created_at)}</small>{i.note&&<p>{i.note}</p>}</div><span className={"condition "+i.condition}>{CONDITION_LABELS[i.condition]}</span></div>)}{staff&&["ACEPTADA","REAGENDADA"].includes(r.status)&&<form className="subform" onSubmit={e=>{e.preventDefault();action(async()=>{await api(`/reservations/${r.id}/inspections`,{method:"POST",body:JSON.stringify(inspection)});setInspection({code:"",description:"",quantity:"",condition:"PERFECTO",note:""})})}}><h3>Agregar resultado por material</h3><div className="grid">{[["code","Código"],["description","Material"],["quantity","Cantidad"]].map(([k,l])=><Field key={k} label={l}><input required type={k==="quantity"?"number":"text"} min={k==="quantity"?1:undefined} step={k==="quantity"?1:undefined} value={inspection[k]} onChange={e=>setInspection({...inspection,[k]:e.target.value})}/></Field>)}<Field label="Condición"><select value={inspection.condition} onChange={e=>setInspection({...inspection,condition:e.target.value})}>{Object.entries(CONDITION_LABELS).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></Field></div><Field label="Observación"><textarea value={inspection.note} onChange={e=>setInspection({...inspection,note:e.target.value})}/></Field><button disabled={busy}>Registrar condición</button></form>}{staff&&r.status==="PENDIENTE"&&<p className="muted">Acepta o reagenda la solicitud antes de registrar una inspección.</p>}</>}
  {tab==="historial"&&<><h3>Mensajes e historial</h3><form onSubmit={e=>{e.preventDefault();action(async()=>{await api(`/reservations/${r.id}/messages`,{method:"POST",body:JSON.stringify({message:msg})});setMsg("")})}}><Field label="Mensaje visible para cliente y administración"><textarea required maxLength={2500} rows={3} value={msg} onChange={e=>setMsg(e.target.value)} placeholder="Escribe aquí un aviso o comentario"/></Field><button disabled={busy}>Enviar mensaje</button></form><div className="timeline">{detail.events.map(e=><article key={e.id}><b>{LABELS[e.event_type]||e.event_type}</b><small>{e.author||"Sistema"} · {momentLabel(e.created_at)}</small><p className="prewrap">{e.detail||"Sin comentario"}</p></article>)}</div></>}
  {preview&&<div className="preview"><div className="section-heading"><b>{preview.doc.file_name}</b><button className="secondary" onClick={()=>setPreview(null)}>Cerrar vista</button></div>{preview.doc.mime.startsWith("image/")?<img src={preview.url} alt={preview.doc.file_name}/>:<iframe title={preview.doc.file_name} src={preview.url}/>}</div>}
  </section></div>;
}
function AdminUsers({ currentUser }) {
  const [users, setUsers] = useState([]),
    [editing, setEditing] = useState(null),
    [newUser, setNewUser] = useState({ name: "", email: "", password: "", role: "CLIENTE" }),
    [error, setError] = useState("");
  const load = () => api("/users").then(setUsers);
  useEffect(() => {
    load();
  }, []);
  const save = async () => {
    try {
      await api(`/users/${editing.id}`, {
        method: "PATCH",
        body: JSON.stringify(editing),
      });
      setEditing(null);
      load();
    } catch (e) {
      setError(e.message);
    }
  };
  const create = async () => {
    try {
      await api("/users", { method: "POST", body: JSON.stringify(newUser) });
      setNewUser({ name: "", email: "", password: "", role: "CLIENTE" });
      setError("");
      load();
    } catch (e) {
      setError(e.message);
    }
  };
  const password = async (u) => {
    const value = prompt(
      `Nueva contraseña para ${u.name} (mínimo 8 caracteres)`,
    );
    if (!value) return;
    try {
      await api(`/users/${u.id}/password`, {
        method: "PATCH",
        body: JSON.stringify({ password: value }),
      });
      alert("Contraseña actualizada");
    } catch (e) {
      setError(e.message);
    }
  };
  const remove = async (u) => {
    if (!confirm(`¿Eliminar a ${u.name}? Esta acción no se puede deshacer.`))
      return;
    try {
      await api(`/users/${u.id}`, { method: "DELETE" });
      load();
    } catch (e) {
      setError(e.message);
    }
  };
  return (
    <section className="card table">
      <h2>Administración de usuarios</h2>
      <div className="grid user-create">
        <label>Nombre<input value={newUser.name} onChange={(e)=>setNewUser({...newUser,name:e.target.value})}/></label>
        <label>Correo<input type="email" value={newUser.email} onChange={(e)=>setNewUser({...newUser,email:e.target.value})}/></label>
        <label>Contraseña<input type="password" value={newUser.password} onChange={(e)=>setNewUser({...newUser,password:e.target.value})}/></label>
        <label>Rol<select value={newUser.role} onChange={(e)=>setNewUser({...newUser,role:e.target.value})}><option value="CLIENTE">Cliente</option><option value="ADMIN">Administrador</option></select></label>
      </div>
      <button onClick={create}>Crear usuario</button>
      {error && <p className="error">{error}</p>}
      <table>
        <thead>
          <tr>
            <th>Nombre</th>
            <th>Correo</th>
            <th>Rol</th>
            <th>Estado</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>
                {editing?.id === u.id ? (
                  <input
                    value={editing.name}
                    onChange={(e) =>
                      setEditing({ ...editing, name: e.target.value })
                    }
                  />
                ) : (
                  u.name
                )}
              </td>
              <td>
                {editing?.id === u.id ? (
                  <input
                    value={editing.email}
                    onChange={(e) =>
                      setEditing({ ...editing, email: e.target.value })
                    }
                  />
                ) : (
                  u.email
                )}
              </td>
              <td>
                {editing?.id === u.id ? (
                  <select
                    value={editing.role}
                    onChange={(e) =>
                      setEditing({ ...editing, role: e.target.value })
                    }
                  >
                    <option value="ADMIN">Administrador</option>
                    {u.role==="OPERACIONES"&&<option value="OPERACIONES">Administrador operativo (existente)</option>}
                    <option value="CLIENTE">Cliente</option>
                  </select>
                ) : (
                  u.role==="ADMIN"?"Administrador":u.role==="OPERACIONES"?"Administrador operativo":"Cliente"
                )}
              </td>
              <td>
                {editing?.id === u.id ? (
                  <select
                    value={String(editing.active)}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        active: e.target.value === "true",
                      })
                    }
                  >
                    <option value="true">Activo</option>
                    <option value="false">Inactivo</option>
                  </select>
                ) : u.active ? (
                  "Activo"
                ) : (
                  "Inactivo"
                )}
              </td>
              <td className="user-actions">
                {editing?.id === u.id ? (
                  <>
                    <button onClick={save}>Guardar</button>
                    <button className="dark" onClick={() => setEditing(null)}>
                      Cerrar
                    </button>
                  </>
                ) : (
                  <>
                    <button onClick={() => setEditing({ ...u })}>
                      Modificar
                    </button>
                    <button className="warn" onClick={() => password(u)}>
                      Cambiar clave
                    </button>
                    <button
                      disabled={u.id === currentUser.id}
                      className="danger"
                      onClick={() => remove(u)}
                    >
                      Eliminar
                    </button>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
function Stat({ n, t }) {
  return (
    <div className="stat">
      <span>{t}</span>
      <b>{n}</b>
    </div>
  );
}
