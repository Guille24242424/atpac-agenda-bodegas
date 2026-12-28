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

import ssoLib from './sso.cjs';
const sso=ssoLib.createSso('agenda');
const app=express();
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.NODE_ENV==="production"?{rejectUnauthorized:false}:false});
const uploads=process.env.UPLOAD_DIR||"./uploads"; fs.mkdirSync(uploads,{recursive:true});
const upload=multer({dest:uploads,limits:{fileSize:15*1024*1024}});
app.use(cors({origin:process.env.FRONTEND_URL?.split(",")||true}));
app.use(express.json());
app.use("/uploads",express.static(path.resolve(uploads)));

await pool.query(`
CREATE TABLE IF NOT EXISTS users(
 id SERIAL PRIMARY KEY,name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('ADMIN','OPERACIONES','CLIENTE')),active BOOLEAN NOT NULL DEFAULT true,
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

const adminEmail=(process.env.ADMIN_EMAIL||"admin@atpac.com").toLowerCase();
const exists=await pool.query("SELECT id FROM users WHERE email=$1",[adminEmail]);
if(!exists.rowCount){const hash=await bcrypt.hash(process.env.ADMIN_PASSWORD||"Cambiar123!",12);await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,'ADMIN')",["Administrador AT-PAC",adminEmail,hash]);}
await pool.query("UPDATE warehouses SET name='Bodega Santiago',address='Santiago' WHERE name='Bodega Quilicura'");
for(const [name,address] of [["Bodega Santiago","Santiago"],["Bodega Antofagasta","Antofagasta"],["Bodega Concepción","Concepción"]]) await pool.query("INSERT INTO warehouses(name,address) VALUES($1,$2) ON CONFLICT(name) DO NOTHING",[name,address]);

const auth=(roles=[])=>async(req,res,next)=>{try{const token=req.headers.authorization?.replace("Bearer ","");const data=jwt.verify(token,process.env.JWT_SECRET);const user=(await pool.query("SELECT id,name,email,role,active FROM users WHERE id=$1",[data.id])).rows[0];if(!user?.active||roles.length&&!roles.includes(user.role))return res.status(403).json({error:"Acceso no autorizado"});req.user=user;next();}catch{return res.status(401).json({error:"Sesión inválida"})}};

const mailer=process.env.SMTP_HOST&&process.env.SMTP_USER&&process.env.SMTP_PASSWORD?nodemailer.createTransport({host:process.env.SMTP_HOST,port:Number(process.env.SMTP_PORT||587),secure:String(process.env.SMTP_SECURE)==="true",auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASSWORD}}):null;
const statusText={PENDIENTE:"Solicitud recibida",ACEPTADA:"Reserva aceptada",RECHAZADA:"Reserva rechazada",REAGENDADA:"Reserva reagendada",CANCELADA:"Reserva cancelada"};
async function getReservation(id,client=pool){return (await client.query(`SELECT r.*,w.name warehouse_name,u.name client_name,u.email client_email FROM reservations r JOIN warehouses w ON w.id=r.warehouse_id JOIN users u ON u.id=r.client_id WHERE r.id=$1`,[id])).rows[0]}
async function sendMail(id,event,previous=null){if(!mailer)return {sent:false,reason:"SMTP no configurado"};const r=await getReservation(id);const old=previous?`<p><b>Horario anterior:</b> ${String(previous.reservation_date).slice(0,10)} · ${previous.start_hour}:00–${previous.end_hour}:00</p>`:"";await mailer.sendMail({from:process.env.MAIL_FROM||process.env.SMTP_USER,to:r.client_email,subject:`AT-PAC · ${statusText[event]} · Reserva N° ${r.id}`,html:`<h2>${statusText[event]}</h2><p>Reserva N° ${r.id}</p>${old}<p><b>Bodega:</b> ${r.warehouse_name}</p><p><b>Fecha y horario:</b> ${String(r.reservation_date).slice(0,10)} · ${r.start_hour}:00–${r.end_hour}:00</p><p><b>Empresa / obra:</b> ${r.company} / ${r.work_name}</p><p><b>Operación:</b> ${r.operation}</p><p><b>Material:</b> ${r.material_detail}</p><p><b>Conductor:</b> ${r.driver_name} · ${r.driver_rut} · ${r.driver_phone} · ${r.vehicle_plate}</p><p><b>Comentario:</b> ${r.operations_note||"Sin comentario"}</p>`});return {sent:true}}
async function validateSlot(c,{id=null,warehouseId,date,startHour}){if(!/^\d{4}-\d{2}-\d{2}$/.test(String(date||"")))throw new Error("Fecha inválida");const start=Number(startHour),end=start+3;const wh=(await c.query("SELECT * FROM warehouses WHERE id=$1 AND active=true",[warehouseId])).rows[0];if(!wh||!Number.isInteger(start)||start<wh.open_hour||end>wh.close_hour)throw new Error("Horario fuera de jornada");await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`${warehouseId}:${date}`]);const clash=await c.query("SELECT id FROM reservations WHERE ($1::int IS NULL OR id<>$1) AND warehouse_id=$2 AND reservation_date=$3 AND status NOT IN ('RECHAZADA','CANCELADA') AND $4<end_hour AND $5>start_hour",[id,warehouseId,date,start,end]);if(clash.rowCount)throw new Error("El horario ya no está disponible");return {start,end}}

app.get("/api/health",(_,res)=>res.json({ok:true}));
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
app.post("/api/users",auth(["ADMIN"]),async(req,res)=>{try{const {name,email,password,role}=req.body;if(!["ADMIN","OPERACIONES","CLIENTE"].includes(role))return res.status(400).json({error:"Rol inválido"});const hash=await bcrypt.hash(password,12);const row=(await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id,name,email,role,active",[name,email.toLowerCase(),hash,role])).rows[0];res.status(201).json(row)}catch(e){res.status(400).json({error:e.code==="23505"?"El correo ya existe":"No fue posible crear el usuario"})}});
app.patch("/api/users/:id",auth(["ADMIN"]),async(req,res)=>{try{const {name,email,role,active}=req.body;if(Number(req.params.id)===req.user.id&&!active)return res.status(400).json({error:"No puedes desactivar tu propia cuenta"});if(!["ADMIN","OPERACIONES","CLIENTE"].includes(role))return res.status(400).json({error:"Rol inválido"});const row=(await pool.query("UPDATE users SET name=$1,email=$2,role=$3,active=$4 WHERE id=$5 RETURNING id,name,email,role,active,created_at",[name,email.toLowerCase().trim(),role,Boolean(active),req.params.id])).rows[0];if(!row)return res.status(404).json({error:"Usuario no encontrado"});res.json(row)}catch(e){res.status(400).json({error:e.code==="23505"?"El correo ya existe":"No fue posible modificar el usuario"})}});
app.patch("/api/users/:id/password",auth(["ADMIN"]),async(req,res)=>{const password=String(req.body.password||"");if(password.length<8)return res.status(400).json({error:"La contraseña debe tener al menos 8 caracteres"});const hash=await bcrypt.hash(password,12);const q=await pool.query("UPDATE users SET password_hash=$1 WHERE id=$2 RETURNING id",[hash,req.params.id]);if(!q.rowCount)return res.status(404).json({error:"Usuario no encontrado"});res.json({ok:true})});
app.delete("/api/users/:id",auth(["ADMIN"]),async(req,res)=>{if(Number(req.params.id)===req.user.id)return res.status(400).json({error:"No puedes eliminar tu propia cuenta"});try{const q=await pool.query("DELETE FROM users WHERE id=$1 RETURNING id",[req.params.id]);if(!q.rowCount)return res.status(404).json({error:"Usuario no encontrado"});res.status(204).end()}catch(e){if(e.code==="23503")return res.status(409).json({error:"El usuario tiene reservas asociadas. Desactívalo para conservar el historial."});throw e}});
app.get("/api/warehouses",auth(),async(_,res)=>res.json((await pool.query("SELECT * FROM warehouses WHERE active=true ORDER BY name")).rows));
app.post("/api/warehouses",auth(["ADMIN"]),async(req,res)=>{const {name,address,openHour=8,closeHour=18}=req.body;const row=(await pool.query("INSERT INTO warehouses(name,address,open_hour,close_hour) VALUES($1,$2,$3,$4) RETURNING *",[name,address,openHour,closeHour])).rows[0];res.status(201).json(row)});

app.get("/api/availability",auth(),async(req,res)=>{const {warehouseId,date,excludeReservationId}=req.query;const wh=(await pool.query("SELECT * FROM warehouses WHERE id=$1",[warehouseId])).rows[0];if(!wh)return res.status(404).json({error:"Bodega no encontrada"});const rows=(await pool.query("SELECT start_hour,end_hour FROM reservations WHERE warehouse_id=$1 AND reservation_date=$2 AND ($3::int IS NULL OR id<>$3) AND status NOT IN ('RECHAZADA','CANCELADA')",[warehouseId,date,excludeReservationId||null])).rows;const slots=[];for(let hour=wh.open_hour;hour+3<=wh.close_hour;hour++)slots.push({hour,endHour:hour+3,available:!rows.some(r=>hour<r.end_hour&&hour+3>r.start_hour)});res.json(slots)});
app.get("/api/reservations",auth(),async(req,res)=>{const where=req.user.role==="CLIENTE"?"WHERE r.client_id=$1":"";const values=req.user.role==="CLIENTE"?[req.user.id]:[];const sql=`SELECT r.*,w.name warehouse_name,u.name client_name FROM reservations r JOIN warehouses w ON w.id=r.warehouse_id JOIN users u ON u.id=r.client_id ${where} ORDER BY r.reservation_date DESC,r.start_hour`;res.json((await pool.query(sql,values)).rows)});
app.post("/api/reservations",auth(["CLIENTE"]),upload.single("file"),async(req,res)=>{const c=await pool.connect();let row;try{await c.query("BEGIN");const {warehouseId,date,startHour,operation,company,workName,materialDetail,driverName,driverRut,driverPhone,vehiclePlate}=req.body;const {start,end}=await validateSlot(c,{warehouseId,date,startHour});row=(await c.query(`INSERT INTO reservations(client_id,warehouse_id,operation,reservation_date,start_hour,end_hour,company,work_name,material_detail,driver_name,driver_rut,driver_phone,vehicle_plate,file_name,file_path) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,[req.user.id,warehouseId,operation,date,start,end,company,workName,materialDetail,driverName,driverRut,driverPhone,vehiclePlate,req.file?.originalname||null,req.file?.filename||null])).rows[0];await c.query("INSERT INTO reservation_events(reservation_id,user_id,event_type,detail) VALUES($1,$2,'CREADA','Solicitud enviada a Operaciones')",[row.id,req.user.id]);await c.query("COMMIT")}catch(e){await c.query("ROLLBACK");if(req.file)fs.unlink(req.file.path,()=>{});return res.status(409).json({error:e.message})}finally{c.release()}let email;try{email=await sendMail(row.id,"PENDIENTE")}catch(e){email={sent:false,reason:e.message}}res.status(201).json({...row,email})});
app.patch("/api/reservations/:id/resolve",auth(["OPERACIONES","ADMIN"]),async(req,res)=>{const {status,note,startHour,date}=req.body;if(!["ACEPTADA","RECHAZADA","REAGENDADA","CANCELADA"].includes(status))return res.status(400).json({error:"Estado inválido"});const c=await pool.connect();let current,row;try{await c.query("BEGIN");current=await getReservation(req.params.id,c);if(!current){await c.query("ROLLBACK");return res.status(404).json({error:"Solicitud no encontrada"})}let start=current.start_hour,end=current.end_hour,newDate=String(current.reservation_date).slice(0,10);if(status==="REAGENDADA"){newDate=date;({start,end}=await validateSlot(c,{id:current.id,warehouseId:current.warehouse_id,date:newDate,startHour}))}row=(await c.query("UPDATE reservations SET status=$1,operations_note=$2,reservation_date=$3,start_hour=$4,end_hour=$5,resolved_by=$6,updated_at=now() WHERE id=$7 RETURNING *",[status,note||"",newDate,start,end,req.user.id,current.id])).rows[0];await c.query("INSERT INTO reservation_events(reservation_id,user_id,event_type,detail) VALUES($1,$2,$3,$4)",[current.id,req.user.id,status,note||""]);await c.query("COMMIT")}catch(e){await c.query("ROLLBACK");return res.status(409).json({error:e.message})}finally{c.release()}let email;try{email=await sendMail(row.id,status,status==="REAGENDADA"?current:null)}catch(e){email={sent:false,reason:e.message}}res.json({...row,email})});

async function exportData(){const [users,warehouses,reservations,events]=await Promise.all([pool.query("SELECT id,name,email,role,active,created_at FROM users ORDER BY id"),pool.query("SELECT * FROM warehouses ORDER BY id"),pool.query(`SELECT r.id,r.reservation_date,r.start_hour,r.end_hour,r.status,r.operation,r.company,r.work_name,r.material_detail,r.driver_name,r.driver_rut,r.driver_phone,r.vehicle_plate,r.operations_note,w.name warehouse,u.name client,u.email client_email,r.created_at,r.updated_at FROM reservations r JOIN warehouses w ON w.id=r.warehouse_id JOIN users u ON u.id=r.client_id ORDER BY r.id`),pool.query("SELECT * FROM reservation_events ORDER BY id")]);return {users:users.rows,warehouses:warehouses.rows,reservations:reservations.rows,events:events.rows}}
app.get("/api/admin/export.xlsx",auth(["ADMIN"]),async(_,res)=>{const data=await exportData();const wb=new ExcelJS.Workbook();for(const [name,rows] of Object.entries(data)){const ws=wb.addWorksheet(name);if(rows.length){ws.columns=Object.keys(rows[0]).map(k=>({header:k,key:k,width:Math.min(40,Math.max(12,k.length+2))}));ws.addRows(rows);ws.getRow(1).font={bold:true,color:{argb:"FFFFFFFF"}};ws.getRow(1).fill={type:"pattern",pattern:"solid",fgColor:{argb:"FF184A7C"}};ws.views=[{state:"frozen",ySplit:1}];ws.autoFilter={from:"A1",to:{row:1,column:Object.keys(rows[0]).length}}}}res.setHeader("Content-Type","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");res.setHeader("Content-Disposition",`attachment; filename=ATPAC_base_${new Date().toISOString().slice(0,10)}.xlsx`);await wb.xlsx.write(res);res.end()});
app.get("/api/admin/export.pdf",auth(["ADMIN"]),async(_,res)=>{const data=await exportData();res.setHeader("Content-Type","application/pdf");res.setHeader("Content-Disposition",`attachment; filename=ATPAC_reporte_${new Date().toISOString().slice(0,10)}.pdf`);const doc=new PDFDocument({margin:40,size:"A4"});doc.pipe(res);doc.fontSize(20).text("AT-PAC · Reporte de agenda").fontSize(10).text(`Generado: ${new Date().toLocaleString("es-CL")}`).moveDown();doc.fontSize(14).text("Resumen");doc.fontSize(10).text(`Usuarios: ${data.users.length} | Bodegas: ${data.warehouses.length} | Reservas: ${data.reservations.length}`).moveDown();doc.fontSize(14).text("Reservas").moveDown(.5);for(const r of data.reservations){if(doc.y>730)doc.addPage();doc.fontSize(10).text(`N° ${r.id} · ${String(r.reservation_date).slice(0,10)} · ${r.start_hour}:00–${r.end_hour}:00 · ${r.status}`);doc.fontSize(9).fillColor("#40566b").text(`${r.warehouse} | ${r.client} | ${r.company} / ${r.work_name}`).fillColor("#000000").moveDown(.5)}doc.end()});

app.use((err,req,res,next)=>{console.error(err);res.status(500).json({error:"Error interno del servidor"})});
app.listen(process.env.PORT||3001,()=>console.log("AT-PAC API operativa"));

