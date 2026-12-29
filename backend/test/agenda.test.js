import test from "node:test";
import assert from "node:assert/strict";
import {slotsFor,canTransition,isFutureSlot,validDate,fileInput,inspectionInput,chileNow} from "../src/agenda.js";
const wh={open_hour:8,close_hour:18};
const now={date:"2026-12-29",hour:9,minute:30};
test("Bloques fijos de tres horas, sin cruces y sin horas pasadas",()=>{
  assert.deepEqual(slotsFor(wh,[{start_hour:11,end_hour:14}],"2026-12-29",now).map(s=>[s.hour,s.endHour,s.available]),[[8,11,false],[11,14,false],[14,17,true]]);
  assert.deepEqual(slotsFor(wh,[{start_hour:9,end_hour:12}],"2026-12-30",now).map(s=>s.available),[false,false,true]);
  assert.equal(isFutureSlot("2026-12-28",14,now),false);
  assert.equal(validDate("2026-02-30"),false);
  assert.equal(validDate("2026-12-30"),true);
  assert.deepEqual(chileNow(new Date("2026-12-30T01:30:00Z")),{date:"2026-12-29",hour:22,minute:30});
});
test("Estados finales no reabren y solo reservas programadas se cierran",()=>{
  assert.equal(canTransition("PENDIENTE","CERRADA"),false);
  assert.equal(canTransition("ACEPTADA","CERRADA"),true);
  assert.equal(canTransition("CANCELADA","ACEPTADA"),false);
  assert.equal(canTransition("CERRADA","REAGENDADA"),false);
  assert.equal(canTransition("PENDIENTE","REAGENDADA"),true);
});
test("Validación de documento y condición",()=>{
  assert.throws(()=>fileInput({originalname:"x.html",buffer:Buffer.from("<html>")}));
  assert.throws(()=>fileInput({originalname:"x.pdf",buffer:Buffer.from("invalid")}));
  assert.equal(fileInput({originalname:"a.pdf",buffer:Buffer.from("%PDF-1.4")}).mime,"application/pdf");
  assert.throws(()=>inspectionInput({code:"a",description:"b",condition:"FALTANTE",quantity:-1}));
  assert.equal(inspectionInput({code:"a",description:"b",condition:"EXCEDENTE",quantity:"3"}).quantity,3);
});
