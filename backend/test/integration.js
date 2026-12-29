// Run only against an empty disposable PostgreSQL database on localhost.
import assert from "node:assert/strict";
import pg from "pg";
import bcrypt from "bcryptjs";
import {spawn} from "node:child_process";
const dbUrl=process.env.TEST_DATABASE_URL;
if(!dbUrl)throw new Error("Set TEST_DATABASE_URL to an empty local test database");
const url=new URL(dbUrl);
if(!["localhost","127.0.0.1"].includes(url.hostname)||!url.pathname.includes("test"))throw new Error("Only local test DBs are allowed");
const pool=new pg.Pool({connectionString:dbUrl});
if((await pool.query("SELECT to_regclass('public.users') AS existing")).rows[0].existing)throw new Error("Test database must be empty");
let server;
const port=process.env.TEST_API_PORT||4301;
const api="http://127.0.0.1:"+port+"/api";
let logs="";
const pass="PruebaAgenda123!";
const future=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
async function request(path,{token,method="GET",body,status=200,raw=false}={}){
  const r=await fetch(api+path,{method,headers:{...(token?{Authorization:"Bearer "+token}:{}),...(body&&!(body instanceof FormData)?{"Content-Type":"application/json"}:{})},body:body instanceof FormData?body:body?JSON.stringify(body):undefined});
  if(raw){assert.equal(r.status,status,path);return r;}
  const data=await r.json().catch(()=>({}));assert.equal(r.status,status,`${method} ${path}: ${JSON.stringify(data)}`);return data;
}
const login=async email=>request("/auth/login",{method:"POST",body:{email,password:pass}});
const pdf=()=>new Blob(["%PDF-1.4\nArchivo de prueba"],{type:"application/pdf"});
function booking(wh,start,overrides={}){const form=new FormData();for(const [k,v] of Object.entries({warehouseId:wh,date:future,startHour:start,operation:"ENTREGA",company:"Empresa ficticia",workName:"Obra ficticia",project:"Proyecto A",originDestination:"Santiago",materialDetail:"Material de prueba",driverName:"Conductor ficticio",driverRut:"1-9",driverPhone:"12345678",vehiclePlate:"TEST01",trailerPlate:"TEST02",...overrides}))form.append(k,v);form.append("file",pdf(),"guia.pdf");return form;}
try{
  // Seed the previous production schema and one legacy operations account, without real data.
  await pool.query(`
  CREATE TABLE users(id SERIAL PRIMARY KEY,name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('ADMIN','OPERACIONES','CLIENTE')),active BOOLEAN NOT NULL DEFAULT true,created_at TIMESTAMPTZ NOT NULL DEFAULT now());
  CREATE TABLE warehouses(id SERIAL PRIMARY KEY,name TEXT UNIQUE NOT NULL,address TEXT NOT NULL DEFAULT '',open_hour INT NOT NULL DEFAULT 8,close_hour INT NOT NULL DEFAULT 18,active BOOLEAN NOT NULL DEFAULT true);
  CREATE TABLE reservations(id SERIAL PRIMARY KEY,client_id INT NOT NULL REFERENCES users(id),warehouse_id INT NOT NULL REFERENCES warehouses(id),operation TEXT NOT NULL CHECK(operation IN ('RETIRO','ENTREGA')),reservation_date DATE NOT NULL,start_hour INT NOT NULL,end_hour INT NOT NULL,company TEXT NOT NULL,work_name TEXT NOT NULL,material_detail TEXT NOT NULL,driver_name TEXT NOT NULL,driver_rut TEXT NOT NULL,driver_phone TEXT NOT NULL,vehicle_plate TEXT NOT NULL,file_name TEXT,file_path TEXT,status TEXT NOT NULL DEFAULT 'PENDIENTE' CHECK(status IN ('PENDIENTE','ACEPTADA','RECHAZADA','REAGENDADA','CANCELADA')),operations_note TEXT NOT NULL DEFAULT '',resolved_by INT REFERENCES users(id),created_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
  CREATE TABLE reservation_events(id SERIAL PRIMARY KEY,reservation_id INT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,user_id INT REFERENCES users(id),event_type TEXT NOT NULL,detail TEXT NOT NULL DEFAULT '',created_at TIMESTAMPTZ NOT NULL DEFAULT now());`);
  const hash=await bcrypt.hash(pass,12);
  await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES('Operaciones test','staff@test.invalid',$1,'OPERACIONES'),('Cliente test','client@test.invalid',$1,'CLIENTE')",[hash]);
  await pool.query("INSERT INTO warehouses(name) VALUES('Bodega Santiago')");
  await pool.query("INSERT INTO reservations(client_id,warehouse_id,operation,reservation_date,start_hour,end_hour,company,work_name,material_detail,driver_name,driver_rut,driver_phone,vehicle_plate,file_name,file_path,status) VALUES(2,1,'RETIRO','2020-01-01',9,12,'Empresa anterior','Obra anterior','Material','Conductor','1','1','AA','anterior.pdf','archivo_no_disponible','ACEPTADA')");
  await pool.query("INSERT INTO reservation_events(reservation_id,user_id,event_type,detail) VALUES(1,2,'CREADA','Original')");
  server=spawn(process.execPath,["src/server.js"],{env:{...process.env,DATABASE_URL:dbUrl,NODE_ENV:"test",JWT_SECRET:"test-only-secret-not-for-production",PORT:String(port),ADMIN_EMAIL:"admin@test.invalid",ADMIN_PASSWORD:pass,SMTP_HOST:"",SMTP_USER:"",SMTP_PASSWORD:""}});
  server.stdout.on("data",d=>logs+=d);server.stderr.on("data",d=>logs+=d);
  for(let i=0;i<80;i++){try{if((await fetch(api+"/health")).ok)break;}catch{}if(server.exitCode!==null)throw new Error(logs);await new Promise(r=>setTimeout(r,125))}
  const old=await login("staff@test.invalid");assert.equal(old.user.role,"ADMIN");assert.equal(old.user.id,1);
  const admin=old.token,client=(await login("client@test.invalid")).token;
  const legacy=await request("/reservations/1/detail",{token:client});assert.equal(legacy.reservation.work_name,"Obra anterior");assert.equal(legacy.documents[0].available,false);assert.equal(legacy.events[0].detail,"Original");
  await request("/users",{token:client,status:403});
  await request("/users",{method:"POST",token:admin,body:{name:"Otro cliente",email:"other@test.invalid",password:pass,role:"CLIENTE"},status:201});
  await request("/users",{method:"POST",token:admin,body:{name:"No permitido",email:"invalid@test.invalid",password:pass,role:"OPERACIONES"},status:400});
  const other=(await login("other@test.invalid")).token;
  const w=(await request("/warehouses",{token:client})).find(w=>w.name==="Bodega Santiago").id;
  let slots=await request(`/availability?warehouseId=${w}&date=${future}`,{token:client});assert.deepEqual(slots.map(s=>s.hour),[8,11,14]);
  await request("/reservations",{method:"POST",token:client,body:booking(w,9),status:409});
  const attempt=async token=>fetch(api+"/reservations",{method:"POST",headers:{Authorization:"Bearer "+token},body:booking(w,8)});
  const simultaneous=await Promise.all([attempt(client),attempt(client)]);assert.deepEqual(simultaneous.map(r=>r.status).sort(),[201,409]);
  const row=await simultaneous.find(r=>r.status===201).json(),id=row.id;
  assert.equal(row.project,"Proyecto A");assert.equal(row.trailer_plate,"TEST02");
  slots=await request(`/availability?warehouseId=${w}&date=${future}&excludeReservationId=${id}`,{token:other});assert.equal(slots[0].available,false);
  const detail=await request(`/reservations/${id}/detail`,{token:client});const doc=detail.documents[0];assert.equal(doc.file_name,"guia.pdf");
  assert.equal((await request(`/reservations/${id}/documents/${doc.id}`,{token:client,raw:true})).headers.get("content-type"),"application/pdf");
  await request(`/reservations/${id}/detail`,{token:other,status:404});
  await request(`/reservations/${id}/documents/${doc.id}`,{token:other,status:404});
  await request(`/reservations/${id}/documents/${doc.id}`,{status:401});
  await request(`/reservations/${id}/resolve`,{method:"PATCH",token:client,body:{status:"ACEPTADA"},status:403});
  const otherRes=await request("/reservations",{method:"POST",token:other,body:booking(w,11),status:201});
  await request(`/reservations/${id}/resolve`,{token:admin,method:"PATCH",body:{status:"REAGENDADA",date:future,startHour:11,note:"Cambio"},status:409});
  await request(`/reservations/${id}/resolve`,{token:admin,method:"PATCH",body:{status:"REAGENDADA",date:future,startHour:14,note:"Cambio confirmado"}});
  slots=await request(`/availability?warehouseId=${w}&date=${future}`,{token:client});assert.equal(slots[0].available,true);assert.equal(slots[2].available,false);
  await request(`/reservations/${id}/resolve`,{token:admin,method:"PATCH",body:{status:"ACEPTADA",note:"Confirmado"}});
  const insp={code:"MAT-01",description:"Marco",quantity:3,condition:"DANO_REPARABLE",note:"Revisar"};
  await request(`/reservations/${id}/inspections`,{token:admin,method:"POST",body:insp,status:201});
  await request(`/reservations/${id}/inspections`,{token:client,method:"POST",body:insp,status:403});
  const f=new FormData();f.append("file",pdf(),"evidencia.pdf");f.append("description","Evidencia");
  const evidence=await request(`/reservations/${id}/documents`,{token:admin,method:"POST",body:f,status:201});
  assert.equal((await (await request(`/reservations/${id}/documents/${evidence.id}`,{token:client,raw:true})).arrayBuffer()).byteLength,pdf().size);
  await request(`/reservations/${id}/messages`,{token:client,method:"POST",body:{message:"Gracias"},status:201});
  await request(`/reservations/${id}/messages`,{token:admin,method:"POST",body:{message:"Material revisado"},status:201});
  const n=await request("/notifications",{token:client});assert.ok(n.unread>=4);assert.ok(n.events.every(e=>e.reservation_id===id||e.reservation_id===1));
  await request("/notifications/read",{token:other,method:"POST",body:{ids:n.events.map(e=>e.id)}});assert.equal((await request("/notifications",{token:client})).unread,n.unread);
  await request("/notifications/read",{token:client,method:"POST",body:{ids:n.events.map(e=>e.id)}});assert.equal((await request("/notifications",{token:client})).unread,0);
  await request(`/reservations/${id}/resolve`,{token:admin,method:"PATCH",body:{status:"CERRADA",note:"Recepción finalizada"}});
  const closed=await request(`/reservations/${id}/detail`,{token:client});assert.equal(closed.reservation.status,"CERRADA");assert.ok(closed.reservation.closed_at);assert.equal(closed.inspections[0].quantity,3);assert.equal(closed.documents.length,2);
  await request(`/reservations/${id}/resolve`,{token:admin,method:"PATCH",body:{status:"CANCELADA",note:"No procede"},status:409});
  await request(`/reservations/${otherRes.id}/resolve`,{token:admin,method:"PATCH",body:{status:"CANCELADA",note:"Cancelado"}});
  slots=await request(`/availability?warehouseId=${w}&date=${future}`,{token:client});assert.equal(slots[1].available,true);
  assert.equal((await request("/admin/export.xlsx",{token:admin,raw:true})).headers.get("content-type"),"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.match((await request("/admin/export.pdf",{token:admin,raw:true})).headers.get("content-type"),/pdf/);
  assert.ok((await pool.query("SELECT count(*)::int n FROM reservation_mail_queue WHERE sent_at IS NULL")).rows[0].n>=6);
  assert.equal((await pool.query("SELECT count(*)::int n FROM users WHERE role='OPERACIONES'")).rows[0].n,0);
  console.log("PASS: migración y cuenta antigua; agenda y concurrencia; aislamiento de datos/archivos; reprogramación, inspección, mensajes, avisos, cierre, cancelación, exportaciones y cola de correo.");
}finally{server?.kill();await pool.end();if(server?.exitCode!==null&&logs)console.log(logs)}
