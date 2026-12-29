# AT-PAC Agenda de Bodegas v2

Agenda de retiros y entregas con React, API Node.js y PostgreSQL.

## Funciones

- Dos roles: Administrador y Cliente. El inicio de sesión existente (correo y clave o Portal AT-PAC SSO) se conserva.
- Migración de cuentas OPERACIONES a ADMIN autorizada: conserva identificador, correo, contraseña e historial.
- Bloques consecutivos de 3 horas desde la apertura; con la jornada actual 08:00–18:00 se ofrecen 08–11, 11–14 y 14–17. La disponibilidad se valida de nuevo dentro de una transacción con bloqueo por bodega y fecha.
- Calendario, filtros, solicitudes de retiro o entrega con empresa, obra, proyecto, dirección, datos de camión/conductor y documento obligatorio.
- Aceptación, rechazo, reagendamiento, cancelación, cierre y trazabilidad.
- Inspección por código, descripción, cantidad y condición (perfecto estado, daño reparable, daño irreparable, faltante, excedente).
- Mensajes bidireccionales, avisos con lectura por usuario, documentos privados, visualización de PDF e imágenes compatibles, exportaciones Excel y PDF.
- Los archivos nuevos se guardan en PostgreSQL (máximo 15 MB por archivo, 30 archivos / 100 MB por solicitud). No dependen de un disco efímero. Las referencias antiguas se conservan; solo pueden descargarse si el archivo sigue físicamente disponible.
- Cola persistente de correo a clientes con reintentos (requiere SMTP operativo; los avisos internos funcionan sin SMTP). No se garantiza entrega de correo hasta probar la cuenta y conexión productivas.

## Ejecución local

1. Crear una base PostgreSQL y copiar `backend/.env.example` como `backend/.env`.
2. Ejecutar `npm ci` dentro de `backend` y `frontend`.
3. Ejecutar `npm run dev` en ambas carpetas.
4. Configurar `ADMIN_EMAIL`, `ADMIN_PASSWORD` y `JWT_SECRET`. En una base existente no se cambian las claves. En una nueva, el administrador inicial requiere contraseña explícita de al menos 8 caracteres.

## Pruebas

- Backend: `npm test`.
- Integración: crear una base **vacía de prueba local**, por ejemplo `agenda_test`, y ejecutar desde `backend`: `TEST_DATABASE_URL=postgresql://usuario:clave@127.0.0.1:5432/agenda_test npm run test:integration`. Crea un esquema anterior ficticio, prueba migración, permisos, concurrencia, archivos, estados, notificaciones y exportación; nunca usar producción.
- Frontend: `npm run build`.

## Publicación / migración

- Render backend: raíz `backend`, `npm install`, `npm start`. Mantener `DATABASE_URL`, `JWT_SECRET`, configuración SMTP, `FRONTEND_URL` y SSO.
- Render frontend: raíz `frontend`, `npm install && npm run build`, publicación `dist`; mantener `VITE_API_URL`.
- **Antes de integrar en main**: crear export lógico de PostgreSQL y validar que esté disponible. El plan de Render actual despliega automáticamente al integrar. Verificar recuperación y disponibilidad de archivos antiguos: el almacenamiento local anterior del servicio gratuito pudo haberse perdido en reinicios previos.
- Migración transaccional e idempotente: añade columnas y tablas sin borrar reservas/usuarios/eventos. Convierte OPERACIONES en ADMIN y amplía la restricción de estados para CERRADA. Si fuera necesario volver a la versión anterior, no eliminar columnas ni revertir datos sin análisis (puede haber solicitudes CERRADAS y documentos nuevos).
- Tras publicar: revisar despliegues de API y web, /api/health, recuentos de usuarios/reservas/eventos, login y SMTP sin exponer datos ni modificar solicitudes reales.
