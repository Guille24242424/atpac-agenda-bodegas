import crypto from "node:crypto";

export const STAFF = ["ADMIN"];
export const STATUSES = ["PENDIENTE", "ACEPTADA", "REAGENDADA", "RECHAZADA", "CANCELADA", "CERRADA"];
export const CONDITIONS = ["PERFECTO", "DANO_REPARABLE", "DANO_IRREPARABLE", "FALTANTE", "EXCEDENTE"];
export const CONDITION_LABELS = {PERFECTO:"Perfecto estado",DANO_REPARABLE:"Daño reparable",DANO_IRREPARABLE:"Daño irreparable",FALTANTE:"Faltante",EXCEDENTE:"Excedente"};
const terminal = new Set(["RECHAZADA","CANCELADA","CERRADA"]);
export const isTerminal = status => terminal.has(status);
export const dateString = d => typeof d === "string" ? d.slice(0,10) : d.toISOString().slice(0,10);
export function chileNow(now=new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"America/Santiago",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now).map(p=>[p.type,p.value]));
  return {date:`${parts.year}-${parts.month}-${parts.day}`,hour:+parts.hour,minute:+parts.minute};
}
export function validDate(date) {
  return typeof date==="string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().slice(0,10)===date;
}
export const isFutureSlot = (date,hour,now=chileNow()) => date>now.date || (date===now.date && (hour>now.hour || (hour===now.hour && now.minute===0)));
export function slotsFor(wh,rows,date,now=chileNow()) {
  const slots=[];
  for(let hour=wh.open_hour;hour+3<=wh.close_hour;hour+=3){
    slots.push({hour,endHour:hour+3,available:isFutureSlot(date,hour,now)&&!rows.some(r=>hour<r.end_hour&&hour+3>r.start_hour)});
  }
  return slots;
}
export const canTransition = (from,to) => !isTerminal(from)&&(["RECHAZADA","CANCELADA","REAGENDADA"].includes(to)||(to==="ACEPTADA"&&["PENDIENTE","REAGENDADA"].includes(from))||(to==="CERRADA"&&["ACEPTADA","REAGENDADA"].includes(from)));
const invalid=message=>Object.assign(new Error(message),{status:400});
export function requiredText(value,label,max=500) {
  if(typeof value!=="string" || !value.trim() || value.trim().length>max) throw invalid(`${label}: campo obligatorio (máximo ${max} caracteres)`);
  return value.trim();
}
export function optionalText(value,label,max=500) {
  if(value===undefined||value===null||value==="")return "";
  if(typeof value!=="string"||value.trim().length>max)throw invalid(`${label}: máximo ${max} caracteres`);
  return value.trim();
}
export function validId(value) {
  return /^\d+$/.test(String(value))&&Number.isSafeInteger(+value)&&+value>0&&+value<=2147483647;
}
export function inspectionInput(body) {
  const condition=body.condition;
  if(!CONDITIONS.includes(condition))throw invalid("Condición inválida");
  const quantity=Number(body.quantity);
  if(!Number.isInteger(quantity)||quantity<1||quantity>10000000)throw invalid("Cantidad: debe ser un entero positivo");
  return {code:requiredText(body.code,"Código",100),description:requiredText(body.description,"Descripción",500),quantity,condition,note:optionalText(body.note,"Observación",2500)};
}
const FILE_TYPES={pdf:"application/pdf",xls:"application/vnd.ms-excel",xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",csv:"text/csv",doc:"application/msword",docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",txt:"text/plain",jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",webp:"image/webp",heic:"image/heic"};
export function fileInput(file){
  if(!file || !file.buffer?.length)throw invalid("Adjunta un archivo válido");
  const name=file.originalname.split(/[\\/]/).pop().replace(/[\x00-\x1f\x7f]/g,"").slice(0,220);
  const ext=name.split(".").pop().toLowerCase(),mime=FILE_TYPES[ext];
  if(!mime)throw invalid("Formato no permitido. Usa PDF, Office, CSV, TXT o imágenes JPG, PNG, WebP o HEIC.");
  const b=file.buffer;
  if(ext==="pdf"&&b.subarray(0,5).toString()!=="%PDF-" || ["jpg","jpeg"].includes(ext)&&!(b[0]===255&&b[1]===216&&b[2]===255) || ext==="png"&&!b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || ext==="webp"&&!(b.subarray(0,4).toString()==="RIFF"&&b.subarray(8,12).toString()==="WEBP") || ["xlsx","docx"].includes(ext)&&b.subarray(0,2).toString()!=="PK")throw invalid("El contenido no coincide con la extensión del archivo");
  return {name,mime,size:b.length,bytes:b,sha:crypto.createHash("sha256").update(b).digest("hex")};
}
export async function validateSlot(c,{id=null,warehouseId,date,startHour}) {
  if(!validId(warehouseId)||!validDate(date))throw new Error("Bodega o fecha inválida");
  const start=Number(startHour),end=start+3;
  if(startHour===null||startHour===undefined||startHour===""||!Number.isInteger(start))throw new Error("Selecciona un bloque horario");
  await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`${warehouseId}:${date}`]);
  const wh=(await c.query("SELECT * FROM warehouses WHERE id=$1 AND active=true",[warehouseId])).rows[0];
  if(!wh||start<wh.open_hour||end>wh.close_hour||(start-wh.open_hour)%3!==0)throw new Error("Horario fuera de los bloques de tres horas");
  if(!isFutureSlot(date,start))throw new Error("El horario ya pasó");
  const clash=await c.query("SELECT id FROM reservations WHERE ($1::int IS NULL OR id<>$1) AND warehouse_id=$2 AND reservation_date=$3 AND status NOT IN ('RECHAZADA','CANCELADA') AND $4<end_hour AND $5>start_hour",[id,warehouseId,date,start,end]);
  if(clash.rowCount)throw new Error("El horario ya no está disponible");
  return {start,end};
}
