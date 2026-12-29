import "dotenv/config";
import express from "express";
import cors from "cors";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import multer from "multer";
import nodemailer from "nodemailer";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import {STAFF, STATUSES, CONDITION_LABELS, isTerminal, canTransition, validId, validDate, slotsFor, validateSlot, requiredText, optionalText, fileInput, inspectionInput} from "./agenda.js";
import {migrate} from "./migration.js";
pg.types.setTypeParser(1082,v=>v);

import ssoLib from './sso.cjs';
const sso=ssoLib.createSso('agenda');
const app=express();
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.NODE_ENV==="production"?{rejectUnauthorized:false}:false});
const uploads=path.resolve(process.env.UPLOAD_DIR||"./uploads");
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:15*1024*1024,files:1,fields:20,fieldSize:10000}});
app.use(cors({origin:process.env.FRONTEND_URL?.split(",")||true}));
app.use(express.json());
app.use("/api",(_req,res,next)=>{res.set("Cache-Control","no-store");next();});

await pool.query(`
CREATE TABLE IF NOT EXISTS users(
 id SERIAL PRIMARY KEY,name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('ADMIN','CLIENTE')),active BOOLEAN NOT NULL DEFAULT true,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS warehouses(
 id SERIAL PRIMARY KEY,name TEXT UNIQUE NOT NULL,address TEXT NOT NULL DEFAULT '',
 open_hour INT NOT NULL DEFAULT 8,close_hour INT NOT NULL DEFAULT 18,active BOOLEAN NOT NULL DEFAULT true);
CREATE TABLE IF NOT EXISTS reservations(
 id SERIAL PRIMARY KEY,client_id INT NOT NULL REFERENCES users(id),warehouse_id INT NOT NULL REFERENCES warehouses(id),
 operation TEXT NOT NULL CHECK(operation IN ('RETIRO','ENTREGA')),reservation_date DATE NOT NULL,
 start_hour INT NOT NULL,end_hour INT NOT NULL,company TEXT NOT NULL,work_name TEXT NOT NULL,
 material_detail TEXT NOT NULL,driver_name TEXT NOT NULL,driver_rut TEXT NOT NULL,
 driver_phone TEXT NOT NULL,vehicle_plate TEXT NOT NULL,file_name TEXT,file_path TEXT,
 status TEXT NOT NULL DEFAULT 'PENDIENTE' CHECK(status IN ('PENDIENTE','ACEPTADA','RECHAZADA','REAGENDADA','CANCELADA')),
 operations_note TEXT NOT NULL DEFAULT '',resolved_by INT REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS idx_reservations_slot ON reservations(warehouse_id,reservation_date,start_hour,end_hour);
CREATE TABLE IF NOT EXISTS reservation_events(
 id SERIAL PRIMARY KEY,reservation_id INT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
 user_id INT REFERENCES users(id),event_type TEXT NOT NULL,detail TEXT NOT NULL DEFAULT '',
 created_at TIMESTAMPTZ NOT NULL DEFAULT now());`);

await migrate(pool);

const adminEmail=(process.env.ADMIN_EMAIL||"admin@atpac.com").toLowerCase();
const exists=await pool.query("SELECT id FROM users WHERE email=$1",[adminEmail]);
if(!exists.rowCount && !(await pool.query("SELECT 1 FROM users WHERE role='ADMIN' AND active=true LIMIT 1")).rowCount){
  if(!process.env.ADMIN_PASSWORD||process.env.ADMIN_PASSWORD.length<8)throw new Error("Configura ADMIN_PASSWORD para el administrador inicial");
  const hash=await bcrypt.hash(process.env.ADMIN_PASSWORD,12);await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,'ADMIN')",["Administrador AT-PAC",adminEmail,hash]);
}
await pool.query("UPDATE warehouses SET name='Bodega Santiago',address='Santiago' WHERE name='Bodega Quilicura' AND NOT EXISTS (SELECT 1 FROM warehouses WHERE name='Bodega Santiago')");
for(const [name,address] of [["Bodega Santiago","Santiago"],["Bodega Antofagasta","Antofagasta"],["Bodega Concepción","Concepción"]]) await pool.query("INSERT INTO warehouses(name,address) VALUES($1,$2) ON CONFLICT(name) DO NOTHING",[name,address]);

const auth=(roles=[])=>async(req,res,next)=>{try{const token=req.headers.authorization?.replace("Bearer ","");const data=jwt.verify(token,process.env.JWT_SECRET);const user=(await pool.query("SELECT id,name,email,role,active FROM users WHERE id=$1",[data.id])).rows[0];if(!user?.active||roles.length&&!roles.includes(user.role))return res.status(403).json({error:"Acceso no autorizado"});req.user=user;next();}catch{return res.status(401).json({error:"Sesión inválida"})}};

const mailer=process.env.SMTP_HOST&&process.env.SMTP_USER&&process.env.SMTP_PASSWORD?nodemailer.createTransport({host:process.env.SMTP_HOST,port:Number(process.env.SMTP_PORT||587),secure:String(process.env.SMTP_SECURE)==="true",auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASSWORD},connectionTimeout:15000,socketTimeout:15000}):null;
const statusText={CREADA:"Solicitud recibida",PENDIENTE:"Solicitud recibida",ACEPTADA:"Reserva aceptada",RECHAZADA:"Reserva rechazada",REAGENDADA:"Reserva reagendada",CANCELADA:"Reserva cancelada",CERRADA:"Reserva cerrada",MENSAJE:"Nuevo mensaje",DOCUMENTO:"Nuevo documento",INSPECCION:"Inspección registrada"};
async function getReservation(id,client=pool,lock=false){return (await client.query(`SELECT r.*,w.name warehouse_name,u.name client_name,u.email client_email FROM reservations r JOIN warehouses w ON w.id=r.warehouse_id JOIN users u ON u.id=r.client_id WHERE r.id=$1 ${lock?"FOR UPDATE OF r":""}`,[id])).rows[0]}
function publicRow(r){const {file_path,client_email,...row}=r;return row;}
const owns=(r,user)=>r&&(STAFF.includes(user.role)||r.client_id===user.id);
async function transaction(fn){const c=await pool.connect();try{await c.query("BEGIN");const value=await fn(c);await c.query("COMMIT");return value}catch(e){await c.query("ROLLBACK");throw e}finally{c.release()}}
function error(message,status=400){return Object.assign(new Error(message),{status});}
async function reservationFor(c,id,user,lock=false){if(!validId(id))throw error("Solicitud no encontrada",404);const r=await getReservation(id,c,lock);if(!owns(r,user))throw error("Solicitud no encontrada",404);return r;}
async function addEvent(c,r,user,type,detail,{notify=true}={}){
  const e=(await c.query("INSERT INTO reservation_events(reservation_id,user_id,event_type,detail) VALUES($1,$2,$3,$4) RETURNING id",[r.id,user.id,type,detail])).rows[0];
  if(notify&&r.client_email){
    const title=statusText[type]||type,subject=`AT-PAC · ${title} · Reserva N° ${r.id}`,body=`${title}
Reserva N° ${r.id}
Bodega: ${r.warehouse_name}
Fecha: ${r.reservation_date} · ${r.start_hour}:00–${r.end_hour}:00
Operación: ${r.operation}
${detail}
Consulta el historial en la Agenda de Bodegas: https://atpac-agenda-web.onrender.com/`;
    await c.query("INSERT INTO reservation_mail_queue(event_id,recipient,subject,body) VALUES($1,$2,$3,$4)",[e.id,r.client_email,subject,body]);
  }
}
let processingMail=false;
async function processMail(){
  if(!mailer||processingMail)return;
  processingMail=true;
  try{
    for(let i=0;i<5;i++){
      const item=await transaction(async c=>{
        const q=(await c.query("SELECT * FROM reservation_mail_queue WHERE sent_at IS NULL AND next_attempt<=now() AND attempts<10 ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED")).rows[0];
        if(!q)return null;
        await c.query("UPDATE reservation_mail_queue SET attempts=attempts+1,next_attempt=now()+interval '5 minutes' WHERE id=$1",[q.id]);
        return q;
      });
      if(!item)break;
      try{await mailer.sendMail({from:process.env.MAIL_FROM||process.env.SMTP_USER,to:item.recipient,subject:item.subject,text:item.body});await pool.query("UPDATE reservation_mail_queue SET sent_at=now() WHERE id=$1",[item.id]);}catch{console.warn("No se pudo entregar correo de agenda; se reintentará",item.id)}
    }
  }catch{console.warn("No se pudo procesar la cola de correo de agenda")}finally{processingMail=false;}
}
setInterval(processMail,30000).unref();
async function saveDocument(c,r,user,file,description){
  const f=fileInput(file);
  const count=(await c.query("SELECT count(*)::int n,COALESCE(sum(size_bytes),0)::bigint bytes FROM reservation_documents WHERE reservation_id=$1",[r.id])).rows[0];
  if(count.n>=30||Number(count.bytes)+f.size>100*1024*1024)throw error("Límite de documentos de la solicitud: 30 archivos y 100 MB");
  return (await c.query("INSERT INTO reservation_documents(reservation_id,author_id,file_name,mime,size_bytes,content,sha256,description) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,file_name,mime,size_bytes,description,created_at",[r.id,user.id,f.name,f.mime,f.size,f.bytes,f.sha,description])).rows[0];
}
app.get("/api/me",auth(),(req,res)=>res.json(req.user));
app.get("/api/health",async(_,res)=>{await pool.query("SELECT 1");res.json({ok:true,version:"2.0.0"});});
app.post("/api/auth/sso",async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
    const identity=await sso.exchange(req.body?.code,req.body?.code_verifier);
    const rows=(await pool.query("SELECT id,name,email,role FROM users WHERE email=$1 AND active=true",[identity.account.toLowerCase()])).rows;
    if(rows.length!==1)return res.status(403).json({error:"Cuenta no vinculada o inactiva. Contacta al administrador del portal."});
    const user=rows[0],token=jwt.sign({id:user.id},process.env.JWT_SECRET,{expiresIn:"8h"});
    res.json({token,user});
  }catch{return res.status(403).json({error:"Acceso único inválido o vencido. Vuelve al portal."});}
});
app.post("/api/auth/login",async(req,res)=>{const email=String(req.body.email||"").toLowerCase().trim();const user=(await pool.query("SELECT * FROM users WHERE email=$1 AND active=true",[email])).rows[0];if(!user||!await bcrypt.compare(req.body.password||"",user.password_hash))return res.status(401).json({error:"Correo o contraseña incorrectos"});const token=jwt.sign({id:user.id},process.env.JWT_SECRET,{expiresIn:"8h"});res.json({token,user:{id:user.id,name:user.name,email:user.email,role:user.role}})});

app.get("/api/users",auth(["ADMIN"]),async(_,res)=>res.json((await pool.query("SELECT id,name,email,role,active,created_at FROM users ORDER BY name")).rows));
app.post("/api/users",auth(["ADMIN"]),async(req,res)=>{try{const {name,email,password,role}=req.body;if(!["ADMIN","CLIENTE"].includes(role))return res.status(400).json({error:"Rol inválido"});if(typeof password!=="string"||password.length<8||password.length>72||!name?.trim()||!/^\S+@\S+\.\S+$/.test(email||""))return res.status(400).json({error:"Nombre, correo y contraseña de 8 a 72 caracteres requeridos"});const hash=await bcrypt.hash(password,12);const row=(await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id,name,email,role,active",[name.trim(),email.toLowerCase().trim(),hash,role])).rows[0];res.status(201).json(row)}catch(e){res.status(400).json({error:e.code==="23505"?"El correo ya existe":"No fue posible crear el usuario"})}});
app.patch("/api/users/:id",auth(["ADMIN"]),async(req,res)=>{try{const {name,email,role,active}=req.body;if(Number(req.params.id)===req.user.id&&(!active||role!=="ADMIN"))return res.status(400).json({error:"No puedes desactivar ni quitar permisos a tu propia cuenta"});if(!["ADMIN","CLIENTE"].includes(role))return res.status(400).json({error:"Rol inválido"});const row=(await pool.query("UPDATE users SET name=$1,email=$2,role=$3,active=$4 WHERE id=$5 RETURNING id,name,email,role,active,created_at",[name,email.toLowerCase().trim(),role,Boolean(active),req.params.id])).rows[0];if(!row)return res.status(404).json({error:"Usuario no encontrado"});res.json(row)}catch(e){res.status(400).json({error:e.code==="23505"?"El correo ya existe":"No fue posible modificar el usuario"})}});
app.patch("/api/users/:id/password",auth(["ADMIN"]),async(req,res)=>{const password=String(req.body.password||"");if(password.length<8||password.length>72)return res.status(400).json({error:"La contraseña debe tener entre 8 y 72 caracteres"});const hash=await bcrypt.hash(password,12);const q=await pool.query("UPDATE users SET password_hash=$1 WHERE id=$2 RETURNING id",[hash,req.params.id]);if(!q.rowCount)return res.status(404).json({error:"Usuario no encontrado"});res.json({ok:true})});
app.delete("/api/users/:id",auth(["ADMIN"]),async(req,res)=>{if(Number(req.params.id)===req.user.id)return res.status(400).json({error:"No puedes eliminar tu propia cuenta"});try{const q=await pool.query("DELETE FROM users WHERE id=$1 RETURNING id",[req.params.id]);if(!q.rowCount)return res.status(404).json({error:"Usuario no encontrado"});res.status(204).end()}catch(e){if(e.code==="23503")return res.status(409).json({error:"El usuario tiene reservas asociadas. Desactívalo para conservar el historial."});throw e}});
app.get("/api/warehouses",auth(),async(_,res)=>res.json((await pool.query("SELECT * FROM warehouses WHERE active=true ORDER BY name")).rows));
app.post("/api/warehouses",auth(["ADMIN"]),async(req,res)=>{const {name,address,openHour=8,closeHour=18}=req.body;const row=(await pool.query("INSERT INTO warehouses(name,address,open_hour,close_hour) VALUES($1,$2,$3,$4) RETURNING *",[name,address,openHour,closeHour])).rows[0];res.status(201).json(row)});

app.get("/api/availability",auth(),async(req,res)=>{
  const {warehouseId,date,excludeReservationId}=req.query;
  if(!validId(warehouseId)||!validDate(date))throw error("Bodega o fecha inválida");
  const wh=(await pool.query("SELECT * FROM warehouses WHERE id=$1 AND active=true",[warehouseId])).rows[0];if(!wh)throw error("Bodega no encontrada",404);
  const exclude=STAFF.includes(req.user.role)&&validId(excludeReservationId)?excludeReservationId:null;
  const rows=(await pool.query("SELECT start_hour,end_hour FROM reservations WHERE warehouse_id=$1 AND reservation_date=$2 AND ($3::int IS NULL OR id<>$3) AND status NOT IN ('RECHAZADA','CANCELADA')",[warehouseId,date,exclude])).rows;
  res.json(slotsFor(wh,rows,date));
});
app.get("/api/reservations",auth(),async(req,res)=>{
  const where=req.user.role==="CLIENTE"?"WHERE r.client_id=$1":"",values=req.user.role==="CLIENTE"?[req.user.id]:[];
  const sql=`SELECT r.*,w.name warehouse_name,u.name client_name FROM reservations r JOIN warehouses w ON w.id=r.warehouse_id JOIN users u ON u.id=r.client_id ${where} ORDER BY r.reservation_date DESC,r.start_hour`;
  res.json((await pool.query(sql,values)).rows.map(publicRow));
});
app.post("/api/reservations",auth(["CLIENTE"]),upload.single("file"),async(req,res)=>{
  try{
    fileInput(req.file);
    const b=req.body,operation=b.operation;
    if(!["RETIRO","ENTREGA"].includes(operation))throw error("Operación inválida");
    const company=requiredText(b.company,"Empresa"),work=requiredText(b.workName,"Obra"),project=requiredText(b.project,"Proyecto"),origin=requiredText(b.originDestination,"Dirección de origen o destino"),material=requiredText(b.materialDetail,"Detalle de material",4000),driver=requiredText(b.driverName,"Conductor"),rut=requiredText(b.driverRut,"RUT",30),phone=requiredText(b.driverPhone,"Teléfono",40),plate=requiredText(b.vehiclePlate,"Patente camión",20),trailer=optionalText(b.trailerPlate,"Patente rampla",20);
    const result=await transaction(async c=>{
      const {start,end}=await validateSlot(c,{warehouseId:b.warehouseId,date:b.date,startHour:b.startHour});
      const row=(await c.query(`INSERT INTO reservations(client_id,warehouse_id,operation,reservation_date,start_hour,end_hour,company,work_name,material_detail,driver_name,driver_rut,driver_phone,vehicle_plate,project,origin_destination,trailer_plate) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,[req.user.id,b.warehouseId,operation,b.date,start,end,company,work,material,driver,rut,phone,plate,project,origin,trailer])).rows[0];
      const r=await getReservation(row.id,c);
      await saveDocument(c,r,req.user,req.file,"Guía / listado de materiales de la solicitud");
      await addEvent(c,r,req.user,"CREADA","Solicitud enviada para revisión");
      return publicRow(r);
    });
    res.status(201).json(result);void processMail();
  }catch(e){if(e.code){throw e;}res.status(e.status||409).json({error:e.message});}
});
app.patch("/api/reservations/:id/resolve",auth(STAFF),async(req,res)=>{
  const {status,startHour,date}=req.body;
  const note=optionalText(req.body.note,"Comentario",2500);
  if(!STATUSES.includes(status)||status==="PENDIENTE")throw error("Estado inválido");
  if(["RECHAZADA","CANCELADA","REAGENDADA"].includes(status)&&!note)throw error("Indica el motivo del cambio");
  const row=await transaction(async c=>{
    const current=await reservationFor(c,req.params.id,req.user,true);
    if(!canTransition(current.status,status))throw error("La solicitud ya está cerrada o no admite ese cambio",409);
    let start=current.start_hour,end=current.end_hour,newDate=current.reservation_date;
    if(status==="REAGENDADA"){
      newDate=date;
      try{({start,end}=await validateSlot(c,{id:current.id,warehouseId:current.warehouse_id,date:newDate,startHour}));}catch(e){throw error(e.message,409);}
    }
    if(status==="CERRADA"&&!(await c.query("SELECT 1 FROM reservation_inspections WHERE reservation_id=$1 LIMIT 1",[current.id])).rowCount&&!note)throw error("Registra una inspección o indica la observación de cierre");
    await c.query("UPDATE reservations SET status=$1,operations_note=$2,reservation_date=$3,start_hour=$4,end_hour=$5,resolved_by=$6,updated_at=now(),closed_at=CASE WHEN $1='CERRADA' THEN now() ELSE closed_at END WHERE id=$7",[status,note,newDate,start,end,req.user.id,current.id]);
    const r=await getReservation(current.id,c);
    const detail=status==="REAGENDADA"?`Horario anterior: ${current.reservation_date} ${current.start_hour}:00–${current.end_hour}:00. Nuevo: ${newDate} ${start}:00–${end}:00. ${note}`:note;
    await addEvent(c,r,req.user,status,detail);
    return publicRow(r);
  });
  res.json(row);void processMail();
});
app.get("/api/reservations/:id/detail",auth(),async(req,res)=>{
  const r=await reservationFor(pool,req.params.id,req.user);
  const id=r.id;
  const [documents,inspections,events]=await Promise.all([
    pool.query("SELECT d.id,d.file_name,d.mime,d.size_bytes,d.description,d.created_at,u.name author FROM reservation_documents d JOIN users u ON u.id=d.author_id WHERE reservation_id=$1 ORDER BY d.id",[id]),
    pool.query("SELECT i.*,u.name author FROM reservation_inspections i JOIN users u ON u.id=i.author_id WHERE reservation_id=$1 ORDER BY i.id",[id]),
    pool.query("SELECT e.*,u.name author FROM reservation_events e LEFT JOIN users u ON u.id=e.user_id WHERE reservation_id=$1 ORDER BY e.id DESC",[id])
  ]);
  const files=documents.rows;
  if(r.file_name&&r.file_path){const safe=path.basename(r.file_path)===r.file_path;files.unshift({id:"legacy",file_name:r.file_name,description:"Documento original (versión anterior)",available:safe&&fs.existsSync(path.join(uploads,r.file_path)),created_at:r.created_at});}
  res.json({reservation:publicRow(r),documents:files,inspections:inspections.rows,events:events.rows});
});
app.post("/api/reservations/:id/messages",auth(),async(req,res)=>{
  const message=requiredText(req.body.message,"Mensaje",2500);
  await transaction(async c=>{const r=await reservationFor(c,req.params.id,req.user,true);await addEvent(c,r,req.user,"MENSAJE",message,{notify:STAFF.includes(req.user.role)});});
  res.status(201).json({ok:true});void processMail();
});
app.post("/api/reservations/:id/documents",auth(STAFF),upload.single("file"),async(req,res)=>{
  const description=requiredText(req.body.description,"Descripción",500);
  const row=await transaction(async c=>{const r=await reservationFor(c,req.params.id,req.user,true);const d=await saveDocument(c,r,req.user,req.file,description);await addEvent(c,r,req.user,"DOCUMENTO",`${d.file_name} — ${description}`);return d;});
  res.status(201).json(row);void processMail();
});
app.get("/api/reservations/:id/documents/:documentId",auth(),async(req,res)=>{
  const r=await reservationFor(pool,req.params.id,req.user);
  res.set("X-Content-Type-Options","nosniff");
  if(req.params.documentId==="legacy"){
    if(!r.file_path||path.basename(r.file_path)!==r.file_path||!fs.existsSync(path.join(uploads,r.file_path)))throw error("El archivo original ya no está disponible",404);
    return res.download(path.join(uploads,r.file_path),r.file_name);
  }
  if(!validId(req.params.documentId))throw error("Documento no encontrado",404);
  const d=(await pool.query("SELECT file_name,mime,content FROM reservation_documents WHERE id=$1 AND reservation_id=$2",[req.params.documentId,r.id])).rows[0];
  if(!d)throw error("Documento no encontrado",404);
  res.attachment(d.file_name).type(d.mime).send(d.content);
});
app.post("/api/reservations/:id/inspections",auth(STAFF),async(req,res)=>{
  const i=inspectionInput(req.body);
  const row=await transaction(async c=>{
    const r=await reservationFor(c,req.params.id,req.user,true);
    if(!["ACEPTADA","REAGENDADA"].includes(r.status))throw error("La reserva debe estar aceptada o reagendada para inspeccionar",409);
    const row=(await c.query("INSERT INTO reservation_inspections(reservation_id,author_id,code,description,quantity,condition,note) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *",[r.id,req.user.id,i.code,i.description,i.quantity,i.condition,i.note])).rows[0];
    await addEvent(c,r,req.user,"INSPECCION",`${i.code} · ${i.description} · ${i.quantity} unidad(es) · ${CONDITION_LABELS[i.condition]}${i.note?" · "+i.note:""}`);return row;
  });
  res.status(201).json(row);void processMail();
});
const notificationFilter="e.user_id IS DISTINCT FROM $1 AND ($2::boolean OR r.client_id=$1)";
app.get("/api/notifications",auth(),async(req,res)=>{
  const args=[req.user.id,STAFF.includes(req.user.role)];
  const [events,count]=await Promise.all([
    pool.query(`SELECT e.id,e.reservation_id,e.event_type,e.detail,e.created_at,u.name author,(n.event_id IS NOT NULL) AS read FROM reservation_events e JOIN reservations r ON r.id=e.reservation_id LEFT JOIN users u ON u.id=e.user_id LEFT JOIN reservation_notification_reads n ON n.event_id=e.id AND n.user_id=$1 WHERE ${notificationFilter} ORDER BY e.id DESC LIMIT 100`,args),
    pool.query(`SELECT count(*)::int unread FROM reservation_events e JOIN reservations r ON r.id=e.reservation_id LEFT JOIN reservation_notification_reads n ON n.event_id=e.id AND n.user_id=$1 WHERE ${notificationFilter} AND n.event_id IS NULL`,args)
  ]);
  res.json({events:events.rows,unread:count.rows[0].unread});
});
app.post("/api/notifications/read",auth(),async(req,res)=>{
  const ids=Array.isArray(req.body.ids)?req.body.ids.filter(validId).map(Number).slice(0,100):[];
  if(!ids.length)return res.json({ok:true});
  await pool.query(`INSERT INTO reservation_notification_reads(user_id,event_id) SELECT $1,e.id FROM reservation_events e JOIN reservations r ON r.id=e.reservation_id WHERE ${notificationFilter} AND e.id=ANY($3::int[]) ON CONFLICT DO NOTHING`,[req.user.id,STAFF.includes(req.user.role),ids]);
  res.json({ok:true});
});

async function exportData(){const [users,warehouses,reservations,events]=await Promise.all([pool.query("SELECT id,name,email,role,active,created_at FROM users ORDER BY id"),pool.query("SELECT * FROM warehouses ORDER BY id"),pool.query(`SELECT r.id,r.reservation_date,r.start_hour,r.end_hour,r.status,r.operation,r.company,r.work_name,r.material_detail,r.driver_name,r.driver_rut,r.driver_phone,r.vehicle_plate,r.trailer_plate,r.project,r.origin_destination,r.closed_at,r.operations_note,w.name warehouse,u.name client,u.email client_email,r.created_at,r.updated_at FROM reservations r JOIN warehouses w ON w.id=r.warehouse_id JOIN users u ON u.id=r.client_id ORDER BY r.id`),pool.query("SELECT * FROM reservation_events ORDER BY id")]);const [inspections,documents]=await Promise.all([pool.query("SELECT id,reservation_id,author_id,code,description,quantity,condition,note,created_at FROM reservation_inspections ORDER BY id"),pool.query("SELECT id,reservation_id,author_id,file_name,size_bytes,description,created_at FROM reservation_documents ORDER BY id")]);return {users:users.rows,warehouses:warehouses.rows,reservations:reservations.rows,events:events.rows,inspections:inspections.rows,documents:documents.rows}}
app.get("/api/admin/export.xlsx",auth(["ADMIN"]),async(_,res)=>{const data=await exportData();const wb=new ExcelJS.Workbook();for(const [name,rows] of Object.entries(data)){const ws=wb.addWorksheet(name);if(rows.length){ws.columns=Object.keys(rows[0]).map(k=>({header:k,key:k,width:Math.min(40,Math.max(12,k.length+2))}));ws.addRows(rows);ws.getRow(1).font={bold:true,color:{argb:"FFFFFFFF"}};ws.getRow(1).fill={type:"pattern",pattern:"solid",fgColor:{argb:"FF184A7C"}};ws.views=[{state:"frozen",ySplit:1}];ws.autoFilter={from:"A1",to:{row:1,column:Object.keys(rows[0]).length}}}}res.setHeader("Content-Type","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");res.setHeader("Content-Disposition",`attachment; filename=ATPAC_base_${new Date().toISOString().slice(0,10)}.xlsx`);await wb.xlsx.write(res);res.end()});
app.get("/api/admin/export.pdf",auth(["ADMIN"]),async(_,res)=>{const data=await exportData();res.setHeader("Content-Type","application/pdf");res.setHeader("Content-Disposition",`attachment; filename=ATPAC_reporte_${new Date().toISOString().slice(0,10)}.pdf`);const doc=new PDFDocument({margin:40,size:"A4"});doc.pipe(res);doc.fontSize(20).text("AT-PAC · Reporte de agenda").fontSize(10).text(`Generado: ${new Date().toLocaleString("es-CL")}`).moveDown();doc.fontSize(14).text("Resumen");doc.fontSize(10).text(`Usuarios: ${data.users.length} | Bodegas: ${data.warehouses.length} | Reservas: ${data.reservations.length}`).moveDown();doc.fontSize(14).text("Reservas").moveDown(.5);for(const r of data.reservations){if(doc.y>730)doc.addPage();doc.fontSize(10).text(`N° ${r.id} · ${String(r.reservation_date).slice(0,10)} · ${r.start_hour}:00–${r.end_hour}:00 · ${r.status}`);doc.fontSize(9).fillColor("#40566b").text(`${r.warehouse} | ${r.client} | ${r.company} / ${r.work_name}`).fillColor("#000000").moveDown(.5)}doc.moveDown().fontSize(14).text("Inspecciones de materiales").moveDown(.5);for(const i of data.inspections){if(doc.y>730)doc.addPage();doc.fontSize(10).text(`Reserva N° ${i.reservation_id} · ${i.code} · ${i.description} · ${i.quantity} · ${CONDITION_LABELS[i.condition]}`);if(i.note)doc.fontSize(9).text(i.note);doc.moveDown(.4)}doc.end()});

app.use((err,req,res,next)=>{if(res.headersSent)return next(err);if(err instanceof multer.MulterError)return res.status(400).json({error:"Archivo o formulario no permitido (máximo 15 MB)"});if(err.status)return res.status(err.status).json({error:err.message});if(!err.code&&!err.stack?.includes("node_modules"))return res.status(400).json({error:err.message});console.error("Error de agenda",err.code||err.name);res.status(500).json({error:"Error interno del servidor"})});
app.listen(process.env.PORT||3001,()=>console.log("AT-PAC API operativa"));

