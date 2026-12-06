# Gestión de accesos de cliente

El módulo Usuarios crea accesos de oficina en el GoTrue dedicado de AlCubico, lista clientes, permite cambiar nombre, suministro y estado, y da de baja el acceso sin borrar documentos ni casos. No se pueden crear ni elevar operadores desde esta pantalla. No hay envío automático de credenciales ni invitación por correo: el gestor verifica el titular y el correo antes de confirmar el alta, y entrega la contraseña inicial por un medio apropiado.

Requisitos: `ALCUBICO_USER_ADMIN=1`, `ALCUBICO_GOTRUE_URL` del proveedor dedicado (HTTPS o loopback), `ALCUBICO_AUTH_ADMIN_KEY` como secreto del servidor; no usar la clave anon ni exponer la administrativa al navegador. Habilitar `app_metadata.alcubico.manage_users=true` únicamente en una identidad administrativa personal autorizada, no en la cuenta compartida de la demo. El endpoint revalida los metadatos de aplicación en cada petición. Nunca se confía en `user_metadata`, ni se importan usuarios de Supabase reales al cargar los suministros ficticios.

La baja y la reactivación cambian `app_metadata.alcubico.disabled`; el middleware niega accesos tanto al volver a ingresar como en la petición privada siguiente de una sesión abierta. El cambio de suministro afecta a los permisos; verificar la cuenta antes de hacerlo. No se borran usuarios físicos del directorio de identidad.
