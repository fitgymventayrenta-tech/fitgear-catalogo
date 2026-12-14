# FitGear Venta y Renta

Catálogo público y panel administrativo en JavaScript nativo (sin frameworks ni dependencias externas), conectados a una única base de datos PostgreSQL en Supabase y publicados en dos proyectos estáticos de Vercel.

## Estructura del proyecto

```text
index.html                  Catálogo público (ruta /)
Logo Fit Gear.png           Logotipo corporativo
package.json                Manifiesto ESM y scripts de prueba/build (0 dependencias)
vercel.json                 Cabeceras HTTP y Content-Security-Policy
css/
  style.css                 Estilos del catálogo público y vista previa
  admin.css                 Estilos del panel administrativo
js/
  supabase.js               Configuración única de Supabase, contacto oficial y cliente HTTP/RPC
  comercial.js              Precios, ofertas/preventas, búsquedas, validaciones, métricas y helpers DOM
  catalogo.js               Catálogo público completo (modelo, vista, controlador y vista previa embebida)
  cotizaciones.js           Motor decimal BigInt (GTQ/USD, descuentos, cargos) y generador PDF carta
admin/
  index.html                Panel administrativo (ruta /admin/)
  vista-catalogo.html       Vista previa embebida del catálogo
  model.js                  Sesión ADMIN, inventario, Storage y operaciones CRM
  view.js                   Interfaz de dashboard, inventario, clientes, cotizaciones y ventas
  controller.js             Controlador administrativo y arranque
supabase/
  esquema_fitgear.sql       Esquema unificado, idempotente y no destructivo (14 tablas, RLS, RPCs e índices)
  verificar_seguridad.sql   Diagnóstico de solo lectura de RLS, funciones, privilegios e índices
scripts/
  build-static.mjs          Compila dist/catalogo y dist/admin aislando recursos privados
  check-security.mjs        Escáner de secretos, historial Git, sintaxis JS y sumideros DOM
  preview-local.mjs         Servidor local con PostgreSQL aislado (no escribe en Supabase)
tests/
  unit.test.mjs             Pruebas unitarias de inventario, catálogo, CRM, PDF y seguridad
  db.fixture.sql            Fixture vacío para PostgreSQL local de pruebas (no usar en producción)
  db.integration.sql        Pruebas de integración SQL (RLS, membresía, CRM, cotizaciones y auditoría)
  browser.e2e.mjs           Pruebas E2E en navegador (requiere Chrome y playwright-core)
```

## Ejecución y publicación

- **Servidor estático local:** `python3 -m http.server 8000` (catálogo en `/` y panel en `/admin/`).
- **Vista local con PostgreSQL aislado:** `npm run preview` (`http://127.0.0.1:8000`, importa solo catálogo publicado y no escribe en Supabase).
- **Despliegue en Vercel** (Framework Preset **Other**, Root Directory en raíz):

| Proyecto | Build Command | Output Directory |
| --- | --- | --- |
| Catálogo | `node scripts/build-static.mjs catalogo` | `dist/catalogo` |
| Administrador | `
 | `dist/admin` |

`dist/` se genera al compilar y está excluido de Git. `dist/catalogo` excluye `admin/` y `js/cotizaciones.js`.

## Flujos comerciales conservados

- **Precios:** normal (`precio`), preventa (`precio_especial`) y oferta (`precio_oferta`) independientes; si coinciden preventa y oferta, prevalece la oferta y debe ser inferior a ambos.
- **Atención y clientes:** directorio con estados `Pendiente` / `Atendido` independientes de ventas, ficha de cliente con solicitudes, notas (`clientes.observaciones`) y detección automática de recurrencia por ventas confirmadas.
- **Cotizaciones con aprobación ADMIN:** el catálogo público solo envía solicitudes y recibe acuse sin PDF. ADMIN revisa precios, descuentos individuales/generales, cargos y moneda GTQ/USD con tipo de cambio manual, valida vista previa en PostgreSQL, aprueba y archiva el PDF definitivo de forma inmutable en `cotizacion_documentos`. Confirmar pedido descuenta inventario y conserva base GTQ.

## Base de datos y seguridad

1. **Antes de aplicar cambios en Supabase:** crea y verifica un respaldo completo, ejecuta `supabase/verificar_seguridad.sql` (solo lectura) y confirma que los usuarios administrativos existan en `public.administradores`.
2. **Aplicación:** `supabase/esquema_fitgear.sql` unifica las 14 tablas con RLS + políticas `RESTRICTIVE`, triggers de validación/auditoría, funciones RPC, bucket `maquinas` y 18 índices de rendimiento de forma idempotente y sin borrar datos comerciales.
3. **Nunca** ejecutar `tests/db.fixture.sql` ni `tests/db.integration.sql` sobre producción.
4. **Pendientes coordinados en plataforma:** deshabilitar altas públicas en Supabase Auth / configurar MFA y protección de ramas en GitHub; evaluar proyección de columnas públicas de `productos` y rate limiting por IP / CAPTCHA servidor para formularios públicos.

## Verificación

```sh
npm run test:security
npm test
npm run build
```
