-- SOLO diagnóstico de solo lectura. Ejecutar en SQL Editor tras las migraciones de seguridad.
-- No devuelve filas de clientes, usuarios, productos ni valores privados.

-- 1. Estado de RLS y políticas permisivas/restrictivas en las 16 tablas del sistema.
SELECT
  c.relname AS tabla,
  c.relrowsecurity AS rls,
  count(p.polname) AS politicas,
  count(p.polname) FILTER (WHERE NOT p.polpermissive) AS restrictivas
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_policy p ON p.polrelid = c.oid
WHERE n.nspname = 'public'
  AND c.relname IN (
    'administradores',
    'auditoria_operaciones',
    'clientes',
    'clientes_fuentes',
    'cotizacion_documentos',
    'cotizacion_eventos',
    'cotizacion_reintentos',
    'cotizaciones',
    'pagos',
    'productos',
    'seguimientos',
    'solicitud_productos',
    'solicitudes',
    'venta_modificaciones',
    'venta_recibos',
    'ventas'
  )
GROUP BY c.relname, c.relrowsecurity
ORDER BY c.relname;

-- 2. Funciones SECURITY DEFINER y ejecución anónima.
SELECT
  n.nspname AS esquema,
  p.proname AS funcion,
  p.prosecdef AS security_definer,
  p.proconfig AS configuracion,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS ejecutable_anon
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.prosecdef
ORDER BY p.proname;

-- 3. Vistas públicas expuestas (revisar SECURITY INVOKER / RLS).
SELECT table_schema, table_name
FROM information_schema.views
WHERE table_schema = 'public'
ORDER BY table_name;

-- 4. Detalle de políticas RLS en public y storage.
SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname IN ('public', 'storage')
ORDER BY schemaname, tablename, policyname;

-- 5. Privilegios sobre tablas, columnas y funciones.
SELECT table_schema, table_name, grantee, privilege_type
FROM information_schema.table_privileges
WHERE table_schema IN ('public', 'storage')
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
ORDER BY table_schema, table_name, grantee, privilege_type;

SELECT table_schema, table_name, column_name, grantee, privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
ORDER BY table_name, column_name, grantee, privilege_type;

SELECT routine_schema, routine_name, grantee, privilege_type
FROM information_schema.routine_privileges
WHERE routine_schema = 'public'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
ORDER BY routine_name, grantee;

-- 6. Inventario de índices activos en el esquema public.
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
ORDER BY tablename, indexname;
