# Acceso de AlCubico

El navegador habla con el servidor Node del mismo origen. El servidor usa Supabase Auth autohospedado para verificar correo y contraseña; los datos operacionales siguen en la base de AlCubico. No se crea ninguna cuenta por defecto y no hay una contraseña compartida. Un usuario de otro proyecto o recién registrado no obtiene acceso por tener correo verificado.

## Configuración del servidor

- `SUPABASE_URL`: raíz HTTPS del gateway del proyecto Supabase (sin `/auth/v1`). No usar Studio ni el dominio de Supabase Cloud. HTTP solo se admite en loopback de desarrollo.
- `SUPABASE_ANON_KEY`: clave pública/anon de ese proyecto. No usar una clave `service_role`, un JWT secret ni la contraseña de la base.
- `ALCUBICO_PUBLIC_ORIGIN`: origen HTTPS **dedicado a AlCubico**, sin ruta. Una página no confiable en otra ruta del mismo origen comparte la frontera de seguridad del navegador. Preferir un subdominio propio antes de habilitar cuentas reales. Para desarrollo: `http://localhost:5173`.
- Servir `/api/*` desde `server.cjs` (Node 24); incluir `server.cts` y `auth-gate.mts` junto al lanzador. Un despliegue solo del directorio `dist/` no protege una API existente. El proxy debe conservar `Origin`, `Cookie` y `Set-Cookie`; no registrar cuerpos, cabeceras de autorización ni cookies. Usar los límites de ingreso de GoTrue y del proxy para `/api/auth/login`.

## Usuarios y permisos

La opción «Crear cuenta» llama a `POST /api/auth/register` y solicita el alta a Supabase con correo y contraseña (12–128 caracteres). Para activarla en un entorno, GoTrue debe admitir altas por correo; comprobar la entrega de confirmaciones y los límites de solicitudes antes de abrirla al público. Una solicitud aceptada no inicia sesión ni da acceso a datos. También es posible invitar usuarios. El administrador de Supabase asigna **app_metadata**, no `user_metadata`, mediante la API administrativa en un entorno privado. Preservar las demás claves de metadata. AlCubico no lleva la clave administrativa ni permite al cliente concederse permisos.

- Cliente: `app_metadata.alcubico = {"role":"client","account_id":"WX-000002"}`; reemplazar el ejemplo por la cuenta existente asignada y verificada.
- Operaciones: `app_metadata.alcubico = {"role":"admin"}`; puede leer la bandeja completa y responder. No es el rol administrador de Supabase.
- Sin asignación válida: acceso denegado. El alta pública, si otra aplicación la usa, no concede ninguno de estos roles.

La sesión de AlCubico utiliza un identificador aleatorio en una cookie HttpOnly, SameSite=Strict y Secure en HTTPS. El navegador no recibe tokens de Supabase. Una sesión dura como máximo una hora; al vencer requiere ingresar de nuevo. Se invalida localmente con el cierre de sesión y al reiniciar el proceso. Esta implementación corresponde a **una sola réplica** del servidor Node; antes de escalar, trasladar las sesiones a un almacén compartido. Cada petición privada revalida el usuario y los permisos en GoTrue. Un fallo del proveedor no abre la API.

## Validación antes de habilitar en vivo

En el host de destino: comprobar salud de GoTrue y TLS, crear dos cuentas cliente de prueba asignadas a cuentas de agua distintas y una de operaciones, verificar que cada cliente solo lee/escribe en su cuenta, comprobar que cerrar sesión invalida la cookie y que un usuario sin asignación no entra. Mantener el acceso a la base demo fuera de redes públicas; si se expone por PostgREST, hacen falta sus propias políticas RLS. El login de Node no sustituye esas políticas.
