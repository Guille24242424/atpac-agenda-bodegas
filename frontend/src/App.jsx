import React, { useEffect, useState } from "react";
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
  const d = r.status === 204 ? {} : await r.json();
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
        localStorage.clear();
        setUser(null);
      }}
    />
  );
}
function Login({ done }) {
  const [email, setEmail] = useState("admin@atpac.com"),
    [password, setPassword] = useState(""),
    [error, setError] = useState("");
  return (
    <main className="login">
      <section>
        <div className="brand">
          <b>AT-PAC</b>
          <span>Agenda de bodegas</span>
        </div>
        <h1>Ingresar</h1>
        <label>
          Correo
          <input value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Contraseña
          <input
            type="password"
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
function Dashboard({ user, logout }) {
  const [rows, setRows] = useState([]),
    [warehouses, setWarehouses] = useState([]),
    [view, setView] = useState("inicio"),
    [selected, setSelected] = useState(null);
  const load = () =>
    Promise.all([api("/reservations"), api("/warehouses")]).then(([r, w]) => {
      setRows(r);
      setWarehouses(w);
    });
  useEffect(() => {
    load();
  }, []);
  return (
    <>
      <header>
        <div className="brand">
          <b>AT-PAC</b>
          <span>Agenda de bodegas</span>
        </div>
        <nav>
          <button onClick={() => setView("inicio")}>Inicio</button>
          {user.role === "CLIENTE" && (
            <button onClick={() => setView("nueva")}>Nueva reserva</button>
          )}
          {user.role === "ADMIN" && (
            <button onClick={() => setView("usuarios")}>Usuarios</button>
          )}
          {user.role === "ADMIN" && (
            <button onClick={() => downloadExport("xlsx")}>
              Exportar Excel
            </button>
          )}
          {user.role === "ADMIN" && (
            <button onClick={() => downloadExport("pdf")}>Exportar PDF</button>
          )}
          <button onClick={logout}>Salir</button>
        </nav>
      </header>
      <main className="page">
        <h1>
          {user.role === "CLIENTE"
            ? "Mis reservas"
            : user.role === "OPERACIONES"
              ? "Gestión de Operaciones"
              : "Administración"}
        </h1>
        <p>
          {user.name} · {user.role}
        </p>
        {view === "nueva" ? (
          <NewBooking
            warehouses={warehouses}
            done={() => {
              setView("inicio");
              load();
            }}
          />
        ) : view === "usuarios" ? (
          <AdminUsers currentUser={user} />
        ) : (
          <>
            <div className="stats">
              <Stat n={rows.length} t="Total" />
              <Stat
                n={rows.filter((x) => x.status === "PENDIENTE").length}
                t="Pendientes"
              />
              <Stat
                n={rows.filter((x) => x.status === "ACEPTADA").length}
                t="Aceptadas"
              />
              <Stat
                n={rows.filter((x) => x.status === "REAGENDADA").length}
                t="Reagendadas"
              />
            </div>
            <section className="card table">
              <h2>Detalle de reservas</h2>
              <table>
                <thead>
                  <tr>
                    <th>N°</th>
                    <th>Fecha</th>
                    <th>Horario</th>
                    <th>Estado</th>
                    <th>Cliente</th>
                    <th>Bodega</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td>{r.id}</td>
                      <td>{String(r.reservation_date).slice(0, 10)}</td>
                      <td>
                        {r.start_hour}:00–{r.end_hour}:00
                      </td>
                      <td>
                        <span className={"badge " + r.status}>{r.status}</span>
                      </td>
                      <td>{r.client_name}</td>
                      <td>{r.warehouse_name}</td>
                      <td>
                        <button className="link" onClick={() => setSelected(r)}>
                          Ver detalle
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </>
        )}
        {selected && (
          <Detail
            row={selected}
            user={user}
            close={() => setSelected(null)}
            saved={() => {
              setSelected(null);
              load();
            }}
          />
        )}
      </main>
    </>
  );
}
function NewBooking({ warehouses, done }) {
  const [w, setW] = useState(""),
    [date, setDate] = useState(""),
    [slots, setSlots] = useState([]),
    [start, setStart] = useState("");
  const [data, setData] = useState({
      operation: "RETIRO",
      company: "",
      workName: "",
      materialDetail: "",
      driverName: "",
      driverRut: "",
      driverPhone: "",
      vehiclePlate: "",
    }),
    [file, setFile] = useState(null),
    [error, setError] = useState("");
  useEffect(() => {
    if (w && date)
      api(`/availability?warehouseId=${w}&date=${date}`).then(setSlots);
  }, [w, date]);
  return (
    <section className="card form">
      <h2>Nueva reserva</h2>
      <div className="grid">
        <label>
          Bodega
          <select value={w} onChange={(e) => setW(e.target.value)}>
            <option value="">Selecciona</option>
            {warehouses.map((x) => (
              <option value={x.id} key={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Fecha
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
      </div>
      <p>
        <b>Hora de inicio (bloque de 3 horas)</b>
      </p>
      <div className="slots">
        {slots.map((s) => (
          <button
            disabled={!s.available}
            className={String(s.hour) === start ? "selected" : ""}
            onClick={() => setStart(String(s.hour))}
          >
            {s.hour}:00
          </button>
        ))}
      </div>
      <div className="grid">
        {Object.entries({
          company: "Empresa",
          workName: "Obra",
          materialDetail: "Material",
          driverName: "Conductor",
          driverRut: "RUT",
          driverPhone: "Teléfono",
          vehiclePlate: "Patente",
        }).map(([k, l]) => (
          <label key={k}>
            {l}
            <input
              value={data[k]}
              onChange={(e) => setData({ ...data, [k]: e.target.value })}
            />
          </label>
        ))}
        <label>
          Operación
          <select
            value={data.operation}
            onChange={(e) => setData({ ...data, operation: e.target.value })}
          >
            <option>RETIRO</option>
            <option>ENTREGA</option>
          </select>
        </label>
        <label>
          Archivo
          <input type="file" onChange={(e) => setFile(e.target.files[0])} />
        </label>
      </div>
      {error && <p className="error">{error}</p>}
      <button
        onClick={async () => {
          try {
            const f = new FormData();
            Object.entries({
              ...data,
              warehouseId: w,
              date,
              startHour: start,
            }).forEach(([k, v]) => f.append(k, v));
            if (file) f.append("file", file);
            await api("/reservations", { method: "POST", body: f });
            done();
          } catch (e) {
            setError(e.message);
          }
        }}
      >
        Enviar solicitud
      </button>
    </section>
  );
}
function Detail({ row, user, close, saved }) {
  const [note, setNote] = useState(row.operations_note || ""),
    [date, setDate] = useState(String(row.reservation_date).slice(0, 10)),
    [start, setStart] = useState(String(row.start_hour)),
    [slots, setSlots] = useState([]),
    [error, setError] = useState("");
  useEffect(() => {
    if (date)
      api(
        `/availability?warehouseId=${row.warehouse_id}&date=${date}&excludeReservationId=${row.id}`,
      )
        .then(setSlots)
        .catch((e) => setError(e.message));
  }, [date, row.id, row.warehouse_id]);
  const resolve = async (status) => {
    try {
      if (status === "REAGENDADA" && !start)
        throw new Error("Selecciona una fecha y hora disponible");
      await api(`/reservations/${row.id}/resolve`, {
        method: "PATCH",
        body: JSON.stringify({ status, note, date, startHour: start }),
      });
      saved();
    } catch (e) {
      setError(e.message);
    }
  };
  return (
    <div className="modal">
      <section>
        <button className="close" onClick={close}>
          ×
        </button>
        <h2>Reserva N° {row.id}</h2>
        <p>
          <b>{row.warehouse_name}</b> ·{" "}
          {String(row.reservation_date).slice(0, 10)} · {row.start_hour}:00–
          {row.end_hour}:00
        </p>
        <p>{row.material_detail}</p>
        <p>
          <b>Conductor:</b> {row.driver_name} · {row.driver_rut} ·{" "}
          {row.vehicle_plate}
        </p>
        <div className="note">
          <b>Respuesta de Operaciones</b>
          <p>{row.operations_note || "Pendiente de revisión."}</p>
        </div>
        {["OPERACIONES", "ADMIN"].includes(user.role) && (
          <>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Comentario visible para el cliente"
            />
            <div className="reschedule">
              <label>
                Nueva fecha
                <input
                  type="date"
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                    setStart("");
                  }}
                />
              </label>
              <p>
                <b>Horas disponibles (bloques de 3 horas)</b>
              </p>
              <div className="slots">
                {slots.map((s) => (
                  <button
                    type="button"
                    key={s.hour}
                    disabled={!s.available}
                    className={String(s.hour) === start ? "selected" : ""}
                    onClick={() => setStart(String(s.hour))}
                  >
                    {s.hour}:00–{s.endHour}:00
                  </button>
                ))}
              </div>
            </div>
            {error && <p className="error">{error}</p>}
            <div className="actions">
              <button onClick={() => resolve("ACEPTADA")}>Aceptar</button>
              <button className="danger" onClick={() => resolve("RECHAZADA")}>
                Rechazar
              </button>
              <button className="warn" onClick={() => resolve("REAGENDADA")}>
                Reagendar
              </button>
              <button className="dark" onClick={() => resolve("CANCELADA")}>
                Cancelar reserva
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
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
        <label>Rol<select value={newUser.role} onChange={(e)=>setNewUser({...newUser,role:e.target.value})}><option>CLIENTE</option><option>OPERACIONES</option><option>ADMIN</option></select></label>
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
                    <option>ADMIN</option>
                    <option>OPERACIONES</option>
                    <option>CLIENTE</option>
                  </select>
                ) : (
                  u.role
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
