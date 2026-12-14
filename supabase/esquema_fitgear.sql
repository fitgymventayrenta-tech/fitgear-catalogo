-- FitGear Venta y Renta — Esquema unificado, idempotente y no destructivo.
-- Fuente única de verdad para tablas, RLS, triggers, funciones RPC, índices y Storage.
-- Respalda producción y verifica membresía en public.administradores antes de ejecutar en Supabase.
-- NO elimina registros comerciales existentes; seguro de ejecutar en base vacía o existente.
BEGIN;

REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 1. MEMBRESÍA ADMINISTRATIVA Y AUTORIZACIÓN
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.administradores (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  creado_en timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.es_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.administradores a WHERE a.user_id = (SELECT auth.uid()))
$$;
REVOKE ALL ON FUNCTION public.es_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.es_admin() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.fitgear_telefono(valor text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN length(regexp_replace(coalesce(valor, ''), '[^0-9]', '', 'g')) = 8
      THEN '502' || regexp_replace(valor, '[^0-9]', '', 'g')
    ELSE regexp_replace(coalesce(valor, ''), '[^0-9]', '', 'g')
  END
$$;

-- ============================================================================
-- 2. TABLAS DEL SISTEMA (14 tablas en public)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.productos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nombre text NOT NULL,
  marca text NOT NULL,
  categoria text,
  area text,
  modelo text,
  descripcion text,
  precio numeric,
  precio_especial numeric,
  precio_oferta numeric,
  moneda text NOT NULL DEFAULT 'GTQ',
  existencias integer NOT NULL DEFAULT 0,
  color text,
  peso_kg numeric,
  dimensiones text,
  imagen_url text,
  imagenes jsonb NOT NULL DEFAULT '[]'::jsonb,
  estado text NOT NULL DEFAULT 'disponible',
  oferta boolean NOT NULL DEFAULT false,
  preventa boolean NOT NULL DEFAULT false,
  publicado boolean NOT NULL DEFAULT true,
  creado_en timestamptz NOT NULL DEFAULT now()
);

-- Compatibilidad con tablas productos heredadas en producción
ALTER TABLE public.productos
  ADD COLUMN IF NOT EXISTS oferta boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS preventa boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS precio_especial numeric,
  ADD COLUMN IF NOT EXISTS precio_oferta numeric,
  ADD COLUMN IF NOT EXISTS imagenes jsonb NOT NULL DEFAULT '[]'::jsonb,
  ALTER COLUMN categoria DROP NOT NULL,
  ALTER COLUMN area DROP NOT NULL,
  ALTER COLUMN estado SET DEFAULT 'disponible';

UPDATE public.productos SET estado = CASE
  WHEN existencias = 0 THEN 'vendida'
  WHEN estado = 'reservada' THEN 'reservada'
  ELSE 'disponible' END
WHERE estado IS DISTINCT FROM CASE
  WHEN existencias = 0 THEN 'vendida'
  WHEN estado = 'reservada' THEN 'reservada'
  ELSE 'disponible' END;

CREATE TABLE IF NOT EXISTS public.clientes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nombre text NOT NULL CHECK (length(btrim(nombre)) BETWEEN 3 AND 120),
  empresa text NOT NULL DEFAULT '',
  telefono text,
  telefono_normalizado text UNIQUE CHECK (telefono_normalizado IS NULL OR length(telefono_normalizado) BETWEEN 8 AND 15),
  whatsapp text NOT NULL DEFAULT '',
  correo text NOT NULL DEFAULT '',
  ubicacion_original text NOT NULL DEFAULT '' CHECK (length(ubicacion_original) <= 500),
  departamento text NOT NULL DEFAULT '',
  municipio text NOT NULL DEFAULT '',
  tipo text NOT NULL DEFAULT 'particular',
  origen text NOT NULL DEFAULT 'manual',
  asesor text NOT NULL DEFAULT '',
  observaciones text NOT NULL DEFAULT '',
  creado_en timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.clientes
  ADD COLUMN IF NOT EXISTS ubicacion_original text NOT NULL DEFAULT '' CHECK (length(ubicacion_original) <= 500),
  ALTER COLUMN telefono DROP NOT NULL,
  ALTER COLUMN telefono_normalizado DROP NOT NULL;

CREATE TABLE IF NOT EXISTS public.clientes_fuentes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  documento text NOT NULL,
  documento_sha256 text NOT NULL CHECK (length(documento_sha256) = 64),
  pagina integer NOT NULL CHECK (pagina > 0),
  fila integer NOT NULL CHECK (fila > 0),
  datos_originales jsonb NOT NULL CHECK (jsonb_typeof(datos_originales) = 'object'),
  cliente_id bigint REFERENCES public.clientes(id),
  estado text NOT NULL CHECK (estado IN ('importado', 'duplicado', 'pendiente')),
  observaciones text NOT NULL DEFAULT '',
  creado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (documento_sha256, pagina, fila)
);

CREATE TABLE IF NOT EXISTS public.solicitudes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nombre text NOT NULL,
  telefono text NOT NULL,
  correo text NOT NULL,
  mensaje text NOT NULL DEFAULT '',
  estado text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'contactado', 'finalizado')),
  cliente_id bigint REFERENCES public.clientes(id),
  estado_comercial text NOT NULL DEFAULT 'nueva' CHECK (estado_comercial IN ('nueva', 'contactada', 'en_seguimiento', 'cotizada', 'en_negociacion', 'ganada', 'perdida')),
  tipo text NOT NULL DEFAULT 'catalogo' CHECK (tipo IN ('catalogo', 'personalizada')),
  operacion text NOT NULL DEFAULT 'compra' CHECK (operacion IN ('compra', 'preventa', 'renta')),
  origen text NOT NULL DEFAULT 'catalogo_web',
  asesor text NOT NULL DEFAULT '' CHECK (length(asesor) <= 120),
  personalizada jsonb,
  creado_en timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.solicitudes
  ADD COLUMN IF NOT EXISTS cliente_id bigint REFERENCES public.clientes(id),
  ADD COLUMN IF NOT EXISTS estado_comercial text CHECK (estado_comercial IN ('nueva', 'contactada', 'en_seguimiento', 'cotizada', 'en_negociacion', 'ganada', 'perdida')),
  ADD COLUMN IF NOT EXISTS tipo text NOT NULL DEFAULT 'catalogo' CHECK (tipo IN ('catalogo', 'personalizada')),
  ADD COLUMN IF NOT EXISTS operacion text NOT NULL DEFAULT 'compra' CHECK (operacion IN ('compra', 'preventa', 'renta')),
  ADD COLUMN IF NOT EXISTS origen text NOT NULL DEFAULT 'catalogo_web',
  ADD COLUMN IF NOT EXISTS asesor text NOT NULL DEFAULT '' CHECK (length(asesor) <= 120),
  ADD COLUMN IF NOT EXISTS personalizada jsonb;

CREATE TABLE IF NOT EXISTS public.solicitud_productos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  solicitud_id bigint NOT NULL REFERENCES public.solicitudes(id) ON DELETE CASCADE,
  producto_id bigint REFERENCES public.productos(id) ON DELETE SET NULL,
  nombre_producto text NOT NULL,
  cantidad integer NOT NULL DEFAULT 1 CHECK (cantidad BETWEEN 1 AND 999),
  marca_producto text NOT NULL DEFAULT '',
  modelo_producto text NOT NULL DEFAULT '',
  imagen_producto text NOT NULL DEFAULT '',
  UNIQUE (solicitud_id, producto_id)
);

ALTER TABLE public.solicitud_productos
  ADD COLUMN IF NOT EXISTS cantidad integer NOT NULL DEFAULT 1 CHECK (cantidad BETWEEN 1 AND 999),
  ADD COLUMN IF NOT EXISTS marca_producto text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS modelo_producto text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS imagen_producto text NOT NULL DEFAULT '';

-- Backfill seguro de solicitudes heredadas
INSERT INTO public.clientes(nombre, telefono, telefono_normalizado, whatsapp, correo, origen)
  SELECT DISTINCT ON (public.fitgear_telefono(telefono))
    btrim(nombre), telefono, public.fitgear_telefono(telefono), telefono, correo, 'catalogo_web'
  FROM public.solicitudes
  WHERE length(public.fitgear_telefono(telefono)) BETWEEN 8 AND 15
  ORDER BY public.fitgear_telefono(telefono), creado_en
ON CONFLICT (telefono_normalizado) DO NOTHING;

UPDATE public.solicitudes s SET cliente_id = c.id
  FROM public.clientes c
  WHERE s.cliente_id IS NULL AND c.telefono_normalizado = public.fitgear_telefono(s.telefono);

UPDATE public.solicitudes SET estado_comercial = CASE estado
  WHEN 'contactado' THEN 'contactada'
  WHEN 'finalizado' THEN 'en_seguimiento'
  ELSE 'nueva' END
WHERE estado_comercial IS NULL;

ALTER TABLE public.solicitudes
  ALTER COLUMN estado_comercial SET DEFAULT 'nueva',
  ALTER COLUMN estado_comercial SET NOT NULL;

UPDATE public.solicitud_productos sp
  SET marca_producto = p.marca,
      modelo_producto = coalesce(to_jsonb(p)->>'modelo', ''),
      imagen_producto = coalesce(p.imagen_url, '')
  FROM public.productos p
  WHERE sp.producto_id = p.id AND sp.marca_producto = '';

CREATE TABLE IF NOT EXISTS public.seguimientos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cliente_id bigint NOT NULL REFERENCES public.clientes(id),
  solicitud_id bigint REFERENCES public.solicitudes(id),
  fecha timestamptz NOT NULL DEFAULT now(),
  medio text NOT NULL CHECK (medio IN ('whatsapp', 'llamada', 'correo', 'visita', 'instagram', 'facebook', 'otro')),
  responsable text NOT NULL CHECK (length(btrim(responsable)) BETWEEN 1 AND 120),
  resumen text NOT NULL CHECK (length(btrim(resumen)) BETWEEN 1 AND 5000),
  respuesta text NOT NULL DEFAULT '' CHECK (length(respuesta) <= 5000),
  acuerdos text NOT NULL DEFAULT '' CHECK (length(acuerdos) <= 5000),
  proxima_accion text NOT NULL DEFAULT '' CHECK (length(proxima_accion) <= 2000),
  siguiente_contacto timestamptz,
  completado boolean NOT NULL DEFAULT false,
  completado_en timestamptz,
  CHECK (siguiente_contacto IS NULL OR length(btrim(proxima_accion)) > 0)
);

CREATE TABLE IF NOT EXISTS public.cotizaciones (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  numero uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  cliente_id bigint NOT NULL REFERENCES public.clientes(id),
  solicitud_id bigint NOT NULL REFERENCES public.solicitudes(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  vence_en date,
  estado text NOT NULL DEFAULT 'borrador',
  motivo text NOT NULL DEFAULT 'compra' CHECK (motivo IN ('compra', 'credito')),
  automatica boolean NOT NULL DEFAULT false,
  revision_de bigint REFERENCES public.cotizaciones(id),
  cliente_datos jsonb,
  emisor jsonb,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  finanzas jsonb,
  ajustes jsonb,
  total numeric(16,2) NOT NULL CHECK (total >= 0),
  notas text NOT NULL DEFAULT '' CHECK (length(notas) <= 5000),
  aprobada_en timestamptz,
  aprobada_por uuid
);

ALTER TABLE public.cotizaciones
  ADD COLUMN IF NOT EXISTS numero uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  ADD COLUMN IF NOT EXISTS cliente_datos jsonb,
  ADD COLUMN IF NOT EXISTS motivo text NOT NULL DEFAULT 'compra' CHECK (motivo IN ('compra', 'credito')),
  ADD COLUMN IF NOT EXISTS automatica boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS revision_de bigint REFERENCES public.cotizaciones(id),
  ADD COLUMN IF NOT EXISTS emisor jsonb,
  ADD COLUMN IF NOT EXISTS finanzas jsonb,
  ADD COLUMN IF NOT EXISTS ajustes jsonb,
  ADD COLUMN IF NOT EXISTS aprobada_en timestamptz,
  ADD COLUMN IF NOT EXISTS aprobada_por uuid;

ALTER TABLE public.cotizaciones DROP CONSTRAINT IF EXISTS cotizaciones_estado_check;
ALTER TABLE public.cotizaciones ADD CONSTRAINT cotizaciones_estado_check CHECK (estado IN (
  'borrador', 'pendiente', 'en_revision', 'emitida', 'aprobada', 'enviada', 'aceptada', 'rechazada', 'vencida', 'convertida'
));

UPDATE public.cotizaciones c
  SET cliente_datos = jsonb_build_object('nombre', s.nombre, 'telefono', s.telefono, 'correo', s.correo, 'empresa', cl.empresa)
  FROM public.solicitudes s, public.clientes cl
  WHERE s.id = c.solicitud_id AND cl.id = c.cliente_id AND c.cliente_datos IS NULL;

UPDATE public.cotizaciones SET estado = 'pendiente' WHERE automatica AND estado = 'emitida';

CREATE TABLE IF NOT EXISTS public.cotizacion_eventos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cotizacion_id bigint NOT NULL REFERENCES public.cotizaciones(id),
  estado text NOT NULL,
  fecha timestamptz NOT NULL DEFAULT now(),
  actor uuid DEFAULT auth.uid(),
  detalle jsonb
);
ALTER TABLE public.cotizacion_eventos ADD COLUMN IF NOT EXISTS detalle jsonb;

CREATE TABLE IF NOT EXISTS public.cotizacion_reintentos (
  clave uuid PRIMARY KEY,
  huella text NOT NULL,
  cotizacion_id bigint NOT NULL REFERENCES public.cotizaciones(id)
);

CREATE TABLE IF NOT EXISTS public.cotizacion_documentos (
  cotizacion_id bigint PRIMARY KEY REFERENCES public.cotizaciones(id),
  pdf_base64 text NOT NULL,
  creado_en timestamptz NOT NULL DEFAULT now(),
  creado_por uuid NOT NULL DEFAULT auth.uid()
);

CREATE SEQUENCE IF NOT EXISTS public.venta_recibo_seq START 1;

CREATE OR REPLACE FUNCTION public.fitgear_siguiente_numero_recibo(p_fecha date DEFAULT current_date)
RETURNS text LANGUAGE sql VOLATILE SET search_path = '' AS $$
  SELECT 'REC-' || to_char(coalesce(p_fecha, current_date), 'YYYY') || '-' || lpad(nextval('public.venta_recibo_seq')::text, 4, '0')
$$;

CREATE TABLE IF NOT EXISTS public.ventas (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cliente_id bigint NOT NULL REFERENCES public.clientes(id),
  solicitud_id bigint REFERENCES public.solicitudes(id),
  cotizacion_id bigint UNIQUE REFERENCES public.cotizaciones(id),
  numero_recibo text UNIQUE,
  fecha_compra date NOT NULL DEFAULT current_date,
  cliente_datos jsonb,
  creado_en timestamptz NOT NULL DEFAULT now(),
  items jsonb NOT NULL,
  finanzas jsonb,
  moneda text NOT NULL DEFAULT 'GTQ' CHECK (moneda IN ('GTQ', 'USD')),
  tipo_cambio numeric(16,6),
  condiciones text NOT NULL DEFAULT '' CHECK (length(condiciones) <= 5000),
  fecha_pago_acordada date,
  clave_idempotencia uuid UNIQUE,
  total numeric(16,2) NOT NULL CHECK (total >= 0),
  estado_entrega text NOT NULL DEFAULT 'pendiente' CHECK (estado_entrega IN ('pendiente', 'entrega_parcial', 'en_preparacion', 'enviada', 'entregada'))
);

ALTER TABLE public.ventas
  ALTER COLUMN solicitud_id DROP NOT NULL,
  ALTER COLUMN cotizacion_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS finanzas jsonb,
  ADD COLUMN IF NOT EXISTS numero_recibo text,
  ADD COLUMN IF NOT EXISTS fecha_compra date NOT NULL DEFAULT current_date,
  ADD COLUMN IF NOT EXISTS cliente_datos jsonb,
  ADD COLUMN IF NOT EXISTS moneda text NOT NULL DEFAULT 'GTQ',
  ADD COLUMN IF NOT EXISTS tipo_cambio numeric(16,6),
  ADD COLUMN IF NOT EXISTS condiciones text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS fecha_pago_acordada date,
  ADD COLUMN IF NOT EXISTS clave_idempotencia uuid;

ALTER TABLE public.ventas DROP CONSTRAINT IF EXISTS ventas_estado_entrega_check;
ALTER TABLE public.ventas ADD CONSTRAINT ventas_estado_entrega_check
  CHECK (estado_entrega IN ('pendiente', 'entrega_parcial', 'en_preparacion', 'enviada', 'entregada'));

ALTER TABLE public.ventas DROP CONSTRAINT IF EXISTS ventas_moneda_check;
ALTER TABLE public.ventas ADD CONSTRAINT ventas_moneda_check CHECK (moneda IN ('GTQ', 'USD'));

-- Backfill seguro y no destructivo para ventas históricas sin folio de recibo o snapshot de cliente
UPDATE public.ventas v
SET numero_recibo = public.fitgear_siguiente_numero_recibo(coalesce(v.fecha_compra, (v.creado_en AT TIME ZONE 'America/Guatemala')::date)),
    fecha_compra = coalesce(v.fecha_compra, (v.creado_en AT TIME ZONE 'America/Guatemala')::date)
WHERE v.numero_recibo IS NULL;

UPDATE public.ventas v
SET cliente_datos = coalesce(
  (SELECT c.cliente_datos FROM public.cotizaciones c WHERE c.id = v.cotizacion_id),
  (SELECT jsonb_build_object('nombre', cl.nombre, 'empresa', cl.empresa, 'telefono', coalesce(cl.telefono, ''), 'correo', cl.correo, 'direccion', cl.ubicacion_original)
   FROM public.clientes cl WHERE cl.id = v.cliente_id)
)
WHERE v.cliente_datos IS NULL;

CREATE TABLE IF NOT EXISTS public.pagos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  venta_id bigint NOT NULL REFERENCES public.ventas(id),
  fecha timestamptz NOT NULL DEFAULT now(),
  monto numeric(16,2) NOT NULL CHECK (monto > 0),
  medio text NOT NULL CHECK (length(btrim(medio)) BETWEEN 1 AND 80),
  referencia text NOT NULL DEFAULT '' CHECK (length(referencia) <= 200),
  banco_origen text NOT NULL DEFAULT '' CHECK (length(banco_origen) <= 120),
  banco_destino text NOT NULL DEFAULT '' CHECK (length(banco_destino) <= 120),
  comprobante_path text CHECK (comprobante_path IS NULL OR length(comprobante_path) <= 400),
  observaciones text NOT NULL DEFAULT '' CHECK (length(observaciones) <= 2000),
  clave_idempotencia uuid UNIQUE,
  estado text NOT NULL DEFAULT 'valido' CHECK (estado IN ('valido', 'anulado')),
  anulado_en timestamptz,
  anulado_por uuid,
  motivo_anulacion text NOT NULL DEFAULT '' CHECK (length(motivo_anulacion) <= 1000),
  reemplaza_pago_id bigint REFERENCES public.pagos(id),
  registrado_por uuid DEFAULT auth.uid()
);

ALTER TABLE public.pagos
  ADD COLUMN IF NOT EXISTS banco_origen text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS banco_destino text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS comprobante_path text,
  ADD COLUMN IF NOT EXISTS observaciones text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS clave_idempotencia uuid,
  ADD COLUMN IF NOT EXISTS estado text NOT NULL DEFAULT 'valido',
  ADD COLUMN IF NOT EXISTS anulado_en timestamptz,
  ADD COLUMN IF NOT EXISTS anulado_por uuid,
  ADD COLUMN IF NOT EXISTS motivo_anulacion text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS reemplaza_pago_id bigint REFERENCES public.pagos(id),
  ADD COLUMN IF NOT EXISTS registrado_por uuid DEFAULT auth.uid();

ALTER TABLE public.pagos DROP CONSTRAINT IF EXISTS pagos_estado_check;
ALTER TABLE public.pagos ADD CONSTRAINT pagos_estado_check CHECK (estado IN ('valido', 'anulado'));

CREATE TABLE IF NOT EXISTS public.venta_recibos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  venta_id bigint NOT NULL REFERENCES public.ventas(id),
  pago_id bigint REFERENCES public.pagos(id),
  tipo text NOT NULL CHECK (tipo IN ('acumulativo', 'individual')),
  version integer NOT NULL CHECK (version >= 1),
  folio text NOT NULL UNIQUE,
  total_compra numeric(16,2) NOT NULL CHECK (total_compra >= 0),
  abonos_anteriores numeric(16,2) NOT NULL DEFAULT 0 CHECK (abonos_anteriores >= 0),
  monto_abono numeric(16,2) NOT NULL DEFAULT 0 CHECK (monto_abono >= 0),
  total_acumulado numeric(16,2) NOT NULL DEFAULT 0 CHECK (total_acumulado >= 0),
  saldo_pendiente numeric(16,2) NOT NULL CHECK (saldo_pendiente >= 0),
  moneda text NOT NULL DEFAULT 'GTQ' CHECK (moneda IN ('GTQ', 'USD')),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  pdf_base64 text NOT NULL,
  creado_en timestamptz NOT NULL DEFAULT now(),
  creado_por uuid NOT NULL DEFAULT auth.uid()
);

CREATE TABLE IF NOT EXISTS public.venta_modificaciones (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  venta_id bigint NOT NULL REFERENCES public.ventas(id),
  fecha timestamptz NOT NULL DEFAULT now(),
  actor uuid DEFAULT auth.uid(),
  items_agregados jsonb NOT NULL CHECK (jsonb_typeof(items_agregados) = 'array'),
  monto_agregado numeric(16,2) NOT NULL CHECK (monto_agregado > 0),
  total_anterior numeric(16,2) NOT NULL CHECK (total_anterior >= 0),
  total_nuevo numeric(16,2) NOT NULL CHECK (total_nuevo > total_anterior),
  motivo text NOT NULL CHECK (length(btrim(motivo)) BETWEEN 3 AND 1000),
  clave_idempotencia uuid UNIQUE
);

CREATE TABLE IF NOT EXISTS public.auditoria_operaciones (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fecha timestamptz NOT NULL DEFAULT now(),
  actor uuid,
  tabla text NOT NULL,
  operacion text NOT NULL CHECK (operacion IN ('INSERT', 'UPDATE', 'DELETE')),
  registro_id text,
  columnas text[] NOT NULL DEFAULT '{}'
);

-- ============================================================================
-- 3. TRIGGERS DE VALIDACIÓN, INTEGRIDAD Y AUDITORÍA
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fitgear_validar_inventario()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.nombre IS NULL OR length(btrim(NEW.nombre)) NOT BETWEEN 1 AND 160 THEN RAISE EXCEPTION 'Nombre inválido'; END IF;
  IF NEW.marca IS NULL OR length(btrim(NEW.marca)) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Marca inválida'; END IF;
  IF length(coalesce(NEW.descripcion, '')) > 5000 THEN RAISE EXCEPTION 'Descripción demasiado larga'; END IF;
  IF NEW.existencias IS NULL OR NEW.existencias < 0 OR NEW.existencias <> trunc(NEW.existencias) THEN RAISE EXCEPTION 'Existencias inválidas'; END IF;
  IF NEW.precio IS NOT NULL AND (NEW.precio::text IN ('NaN', 'Infinity', '-Infinity') OR NEW.precio < 0 OR NEW.precio > 9999999999) THEN RAISE EXCEPTION 'Precio inválido'; END IF;
  IF NEW.estado IS NULL OR NEW.estado NOT IN ('disponible', 'reservada', 'vendida') THEN RAISE EXCEPTION 'Estado inválido'; END IF;
  IF TG_OP = 'UPDATE' AND OLD.existencias = 0 AND NEW.existencias > 0 AND NEW.estado = 'vendida' AND OLD.estado = 'vendida' THEN NEW.estado := 'disponible'; END IF;
  IF NEW.existencias = 0 THEN NEW.estado := 'vendida'; END IF;
  IF NEW.existencias > 0 AND NEW.estado = 'vendida' THEN RAISE EXCEPTION 'Si quedan unidades, reduce las existencias sin marcar toda la máquina como vendida'; END IF;
  NEW.nombre := btrim(NEW.nombre);
  NEW.marca := btrim(NEW.marca);
  NEW.moneda := 'GTQ';
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fitgear_inventario ON public.productos;
CREATE TRIGGER fitgear_inventario BEFORE INSERT OR UPDATE ON public.productos
  FOR EACH ROW EXECUTE FUNCTION public.fitgear_validar_inventario();

CREATE OR REPLACE FUNCTION public.fitgear_validar_precios()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE importe numeric;
BEGIN
  FOREACH importe IN ARRAY ARRAY[NEW.precio, NEW.precio_especial, NEW.precio_oferta] LOOP
    IF importe IS NOT NULL AND (importe::text IN ('NaN', 'Infinity', '-Infinity') OR importe < 0 OR importe > 9999999999 OR importe <> round(importe, 2)) THEN
      RAISE EXCEPTION 'Los precios deben ser importes válidos con hasta dos decimales';
    END IF;
  END LOOP;
  IF NEW.preventa AND NEW.precio_especial IS NULL THEN RAISE EXCEPTION 'Indica el precio de preventa'; END IF;
  IF NEW.oferta AND (NEW.precio IS NULL OR NEW.precio_oferta IS NULL OR NEW.precio_oferta >= NEW.precio) THEN RAISE EXCEPTION 'El precio de oferta debe ser inferior al precio normal'; END IF;
  IF NEW.oferta AND NEW.preventa AND NEW.precio_oferta >= NEW.precio_especial THEN RAISE EXCEPTION 'La oferta también debe ser inferior al precio de preventa'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fitgear_precios ON public.productos;
CREATE TRIGGER fitgear_precios BEFORE INSERT OR UPDATE OF precio, precio_especial, precio_oferta, preventa, oferta ON public.productos
  FOR EACH ROW EXECUTE FUNCTION public.fitgear_validar_precios();

CREATE OR REPLACE FUNCTION public.fitgear_validar_cliente()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.nombre := btrim(NEW.nombre);
  NEW.telefono := nullif(btrim(NEW.telefono), '');
  NEW.telefono_normalizado := CASE WHEN NEW.telefono IS NULL THEN NULL ELSE public.fitgear_telefono(NEW.telefono) END;
  IF NEW.telefono IS NOT NULL AND (NEW.telefono !~ '^\+?[0-9 ()-]{8,22}$' OR length(NEW.telefono_normalizado) NOT BETWEEN 8 AND 15) THEN RAISE EXCEPTION 'Teléfono inválido'; END IF;
  IF NEW.whatsapp <> '' AND (NEW.whatsapp !~ '^\+?[0-9 ()-]{8,22}$' OR length(public.fitgear_telefono(NEW.whatsapp)) NOT BETWEEN 8 AND 15) THEN RAISE EXCEPTION 'WhatsApp inválido'; END IF;
  IF NEW.correo <> '' AND (length(NEW.correo) > 254 OR NEW.correo !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') THEN RAISE EXCEPTION 'Correo inválido'; END IF;
  IF length(NEW.empresa) > 160 OR length(NEW.observaciones) > 5000 OR length(NEW.departamento) > 100 OR length(NEW.municipio) > 100 OR length(NEW.asesor) > 120 OR length(NEW.tipo) > 80 OR length(NEW.origen) > 80 THEN
    RAISE EXCEPTION 'Datos de cliente demasiado largos';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fitgear_cliente_valido ON public.clientes;
CREATE TRIGGER fitgear_cliente_valido BEFORE INSERT OR UPDATE ON public.clientes
  FOR EACH ROW EXECUTE FUNCTION public.fitgear_validar_cliente();

CREATE OR REPLACE FUNCTION public.fitgear_documento_cotizacion()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.solicitudes%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'estado') IS DISTINCT FROM (to_jsonb(OLD) - 'estado') THEN RAISE EXCEPTION 'Documento inmutable: guarda una nueva revisión'; END IF;
    IF NEW.estado IN ('aprobada', 'enviada', 'aceptada') AND OLD.aprobada_en IS NULL AND OLD.estado NOT IN ('emitida', 'enviada', 'aceptada') THEN RAISE EXCEPTION 'Requiere aprobación administrativa'; END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO s FROM public.solicitudes WHERE id = NEW.solicitud_id;
  IF s.cliente_id IS DISTINCT FROM NEW.cliente_id THEN RAISE EXCEPTION 'Cliente y solicitud no coinciden'; END IF;
  NEW.cliente_datos := coalesce(NEW.cliente_datos, jsonb_build_object('nombre', s.nombre, 'telefono', s.telefono, 'correo', s.correo, 'empresa', (SELECT empresa FROM public.clientes WHERE id = NEW.cliente_id)));
  NEW.emisor := jsonb_build_object('nombre', 'FitGear Venta y Renta', 'responsable', 'Jorge Mario Arriola', 'telefono', '+502 4015 0212', 'correo', 'fitgymventayrenta@gmail.com');
  IF NEW.automatica THEN NEW.estado := 'pendiente'; NEW.aprobada_en := NULL; NEW.aprobada_por := NULL; END IF;
  IF NEW.estado = 'aprobada' AND (NOT coalesce(public.es_admin(), false) OR NEW.aprobada_en IS NULL OR NEW.aprobada_por IS DISTINCT FROM auth.uid()) THEN RAISE EXCEPTION 'Aprobación ADMIN requerida'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fitgear_documento_cotizacion ON public.cotizaciones;
CREATE TRIGGER fitgear_documento_cotizacion BEFORE INSERT OR UPDATE ON public.cotizaciones
  FOR EACH ROW EXECUTE FUNCTION public.fitgear_documento_cotizacion();

CREATE OR REPLACE FUNCTION public.fitgear_evento_cotizacion()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.estado IS DISTINCT FROM OLD.estado THEN
    INSERT INTO public.cotizacion_eventos(cotizacion_id, estado, detalle)
    VALUES (NEW.id, NEW.estado, jsonb_build_object('revision_de', NEW.revision_de, 'finanzas', NEW.finanzas, 'ajustes', NEW.ajustes, 'items', NEW.items, 'notas', NEW.notas, 'vence_en', NEW.vence_en));
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fitgear_evento_cotizacion ON public.cotizaciones;
CREATE TRIGGER fitgear_evento_cotizacion AFTER INSERT OR UPDATE ON public.cotizaciones
  FOR EACH ROW EXECUTE FUNCTION public.fitgear_evento_cotizacion();

CREATE OR REPLACE FUNCTION public.fitgear_venta_finanzas()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.numero_recibo IS NULL THEN
    NEW.numero_recibo := public.fitgear_siguiente_numero_recibo(coalesce(NEW.fecha_compra, current_date));
  END IF;
  IF NEW.cotizacion_id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.cotizaciones WHERE revision_de = NEW.cotizacion_id) THEN
      RAISE EXCEPTION 'Existe una revisión posterior. Revisa y acepta la última versión antes de vender.';
    END IF;
    SELECT finanzas INTO NEW.finanzas FROM public.cotizaciones WHERE id = NEW.cotizacion_id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fitgear_venta_finanzas ON public.ventas;
CREATE TRIGGER fitgear_venta_finanzas BEFORE INSERT ON public.ventas
  FOR EACH ROW EXECUTE FUNCTION public.fitgear_venta_finanzas();

CREATE OR REPLACE FUNCTION public.fitgear_pago_inmutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Los abonos registrados no pueden eliminarse; utiliza anulación con motivo.';
  END IF;
  IF OLD.estado = 'anulado' THEN
    RAISE EXCEPTION 'Un abono anulado es inmutable.';
  END IF;
  IF (to_jsonb(NEW) - 'estado' - 'anulado_en' - 'anulado_por' - 'motivo_anulacion')
     IS DISTINCT FROM (to_jsonb(OLD) - 'estado' - 'anulado_en' - 'anulado_por' - 'motivo_anulacion') THEN
    RAISE EXCEPTION 'Los datos financieros del abono son inmutables; anula con motivo y registra el nuevo abono.';
  END IF;
  IF NEW.estado = 'anulado' AND length(btrim(coalesce(NEW.motivo_anulacion, ''))) < 3 THEN
    RAISE EXCEPTION 'Indica el motivo de anulación del abono.';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS fitgear_pago_inmutable ON public.pagos;
CREATE TRIGGER fitgear_pago_inmutable BEFORE UPDATE OR DELETE ON public.pagos
  FOR EACH ROW EXECUTE FUNCTION public.fitgear_pago_inmutable();

CREATE OR REPLACE FUNCTION public.fitgear_registro_inmutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'Los registros históricos de % son inmutables.', TG_TABLE_NAME;
END $$;
DROP TRIGGER IF EXISTS fitgear_recibo_inmutable ON public.venta_recibos;
CREATE TRIGGER fitgear_recibo_inmutable BEFORE UPDATE OR DELETE ON public.venta_recibos
  FOR EACH ROW EXECUTE FUNCTION public.fitgear_registro_inmutable();
DROP TRIGGER IF EXISTS fitgear_modificacion_inmutable ON public.venta_modificaciones;
CREATE TRIGGER fitgear_modificacion_inmutable BEFORE UPDATE OR DELETE ON public.venta_modificaciones
  FOR EACH ROW EXECUTE FUNCTION public.fitgear_registro_inmutable();

CREATE OR REPLACE FUNCTION public.fitgear_auditar_operacion()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE anterior jsonb; nuevo jsonb; campos text[];
BEGIN
  IF TG_OP <> 'INSERT' THEN anterior := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN nuevo := to_jsonb(NEW); END IF;
  SELECT coalesce(array_agg(key ORDER BY key), '{}'::text[]) INTO campos
  FROM jsonb_object_keys(coalesce(nuevo, anterior)) AS k(key)
  WHERE TG_OP <> 'UPDATE' OR nuevo->key IS DISTINCT FROM anterior->key;
  INSERT INTO public.auditoria_operaciones(actor, tabla, operacion, registro_id, columnas)
  VALUES (
    auth.uid(), TG_TABLE_NAME, TG_OP,
    coalesce(nuevo->>'id', anterior->>'id', nuevo->>'user_id', anterior->>'user_id', nuevo->>'cotizacion_id', anterior->>'cotizacion_id'),
    campos
  );
  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;

DO $$
DECLARE tabla text;
BEGIN
  FOREACH tabla IN ARRAY ARRAY['administradores', 'productos', 'clientes', 'solicitudes', 'seguimientos', 'cotizaciones', 'cotizacion_documentos', 'ventas', 'pagos', 'venta_recibos', 'venta_modificaciones'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS fitgear_auditoria ON public.%I', tabla);
    EXECUTE format('CREATE TRIGGER fitgear_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.fitgear_auditar_operacion()', tabla);
  END LOOP;
END $$;

-- ============================================================================
-- 4. FUNCIONES INTERNAS DE CÁLCULO Y RPCs COMERCIALES
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fitgear_descuento(d jsonb, base numeric, tasa numeric)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE tipo text := coalesce(d->>'tipo', 'ninguno'); valor numeric; descuento numeric := 0; moneda text := coalesce(d->>'moneda', 'GTQ');
BEGIN
  IF coalesce(d->>'valor', '0') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$' OR moneda NOT IN ('GTQ', 'USD') THEN RAISE EXCEPTION 'Descuento inválido'; END IF;
  valor := coalesce(d->>'valor', '0')::numeric;
  IF tipo = 'porcentaje' THEN
    IF valor > 100 THEN RAISE EXCEPTION 'Porcentaje mayor a cien'; END IF;
    descuento := round(base * valor / 100, 2);
  ELSIF tipo = 'fijo' THEN
    IF moneda = 'USD' AND coalesce(tasa, 0) <= 0 THEN RAISE EXCEPTION 'Indica tipo de cambio'; END IF;
    descuento := round(valor * CASE WHEN moneda = 'USD' THEN tasa ELSE 1 END, 2);
  ELSIF tipo <> 'ninguno' OR valor <> 0 THEN RAISE EXCEPTION 'Descuento inválido'; END IF;
  IF descuento > base THEN RAISE EXCEPTION 'El descuento supera el importe disponible'; END IF;
  RETURN descuento;
END $$;

CREATE OR REPLACE FUNCTION public.fitgear_calcular_cotizacion(d jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  moneda text := coalesce(d->>'moneda', 'GTQ'); tasa numeric; i jsonb;
  bruto numeric; rebaja numeric; subtotal numeric := 0; individuales numeric := 0;
  general numeric; cargos numeric := 0; total numeric; valor numeric;
  partidas jsonb := '[]'; adicionales jsonb := '[]';
BEGIN
  IF d IS NULL OR jsonb_typeof(d) <> 'object' OR octet_length(d::text) > 200000 OR moneda NOT IN ('GTQ', 'USD') THEN RAISE EXCEPTION 'Documento inválido'; END IF;
  IF coalesce(d->>'tipo_cambio', '0') !~ '^[0-9]{1,12}(\.[0-9]{1,6})?$' THEN RAISE EXCEPTION 'Tipo de cambio inválido'; END IF;
  tasa := coalesce(d->>'tipo_cambio', '0')::numeric;
  IF moneda = 'USD' AND tasa <= 0 THEN RAISE EXCEPTION 'Indica tipo de cambio GTQ por USD'; END IF;
  IF jsonb_typeof(d->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(d->'items') NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'Agrega entre uno y veinte equipos'; END IF;

  FOR i IN SELECT value FROM jsonb_array_elements(d->'items') LOOP
    IF coalesce(i->>'cantidad', '') !~ '^[0-9]{1,3}$' OR (i->>'cantidad')::integer < 1 OR coalesce(i->>'precio', '') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$' OR (i->>'precio')::numeric <= 0 THEN
      RAISE EXCEPTION 'Precio o cantidad inválidos';
    END IF;
    bruto := (i->>'cantidad')::integer * (i->>'precio')::numeric;
    rebaja := public.fitgear_descuento(i->'descuento', bruto, tasa);
    subtotal := subtotal + bruto;
    individuales := individuales + rebaja;
    partidas := partidas || jsonb_build_array(jsonb_build_object('bruto_gtq', bruto, 'descuento_gtq', rebaja, 'neto_gtq', bruto - rebaja));
  END LOOP;

  general := public.fitgear_descuento(d->'descuento_general', subtotal - individuales, tasa);
  IF jsonb_typeof(coalesce(d->'cargos', '[]')) IS DISTINCT FROM 'array' OR jsonb_array_length(coalesce(d->'cargos', '[]')) > 20 THEN RAISE EXCEPTION 'Máximo veinte cargos'; END IF;
  FOR i IN SELECT value FROM jsonb_array_elements(coalesce(d->'cargos', '[]')) LOOP
    IF length(btrim(coalesce(i->>'descripcion', ''))) NOT BETWEEN 1 AND 200 OR coalesce(i->>'importe', '') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$' OR coalesce(i->>'moneda', 'GTQ') NOT IN ('GTQ', 'USD') THEN
      RAISE EXCEPTION 'Cargo inválido';
    END IF;
    IF i->>'moneda' = 'USD' AND tasa <= 0 THEN RAISE EXCEPTION 'Indica tipo de cambio'; END IF;
    valor := round((i->>'importe')::numeric * CASE WHEN i->>'moneda' = 'USD' THEN tasa ELSE 1 END, 2);
    cargos := cargos + valor;
    adicionales := adicionales || jsonb_build_array(jsonb_build_object('descripcion', btrim(i->>'descripcion'), 'importe_gtq', valor));
  END LOOP;

  total := subtotal - individuales - general + cargos;
  IF total > 999999999999.99 THEN RAISE EXCEPTION 'El total excede el máximo permitido'; END IF;
  RETURN jsonb_build_object(
    'moneda', moneda, 'tipo_cambio', nullif(tasa, 0), 'subtotal_gtq', subtotal,
    'descuento_individual_gtq', individuales, 'descuento_general_gtq', general,
    'cargos_gtq', cargos, 'total_gtq', total,
    'total_documento', CASE WHEN moneda = 'USD' THEN round(total / tasa, 2) ELSE total END,
    'partidas', partidas, 'cargos', adicionales
  );
END $$;

CREATE OR REPLACE FUNCTION public.registrar_solicitud_comercial(p_datos jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  nombre text := btrim(coalesce(p_datos->>'nombre', ''));
  telefono text := btrim(coalesce(p_datos->>'telefono', ''));
  correo text := lower(btrim(coalesce(p_datos->>'correo', '')));
  mensaje text := btrim(coalesce(p_datos->>'mensaje', ''));
  tipo text := coalesce(p_datos->>'tipo', 'catalogo');
  operacion text := coalesce(p_datos->>'operacion', 'compra');
  normal text; cid bigint; sid bigint; item jsonb; prod public.productos%ROWTYPE;
  cantidad integer; total integer; detalle jsonb := p_datos->'personalizada';
BEGIN
  IF jsonb_typeof(p_datos) <> 'object' OR octet_length(p_datos::text) > 30000 OR length(nombre) NOT BETWEEN 3 AND 120 OR telefono !~ '^\+?[0-9 ()-]{8,22}$' THEN
    RAISE EXCEPTION 'Revisa nombre y teléfono';
  END IF;
  normal := public.fitgear_telefono(telefono);
  IF length(normal) NOT BETWEEN 8 AND 15 THEN RAISE EXCEPTION 'Teléfono inválido'; END IF;
  IF correo <> '' AND (length(correo) > 254 OR correo !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') THEN RAISE EXCEPTION 'Correo inválido'; END IF;
  IF length(mensaje) > 2000 OR coalesce(p_datos->>'website', '') <> '' OR tipo NOT IN ('catalogo', 'personalizada') OR operacion NOT IN ('compra', 'preventa', 'renta') THEN
    RAISE EXCEPTION 'Solicitud inválida';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(normal, 0));
  IF EXISTS (SELECT 1 FROM public.solicitudes WHERE public.fitgear_telefono(solicitudes.telefono) = normal AND creado_en > now() - interval '60 seconds')
     OR (SELECT count(*) FROM public.solicitudes WHERE public.fitgear_telefono(solicitudes.telefono) = normal AND creado_en > now() - interval '1 day') >= 10 THEN
    RAISE EXCEPTION 'Espera un minuto antes de enviar otra solicitud. Máximo diez solicitudes por contacto al día.';
  END IF;

  IF tipo = 'catalogo' THEN
    IF jsonb_typeof(p_datos->'productos') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Selecciona máquinas'; END IF;
    total := jsonb_array_length(p_datos->'productos');
    IF total NOT BETWEEN 1 AND 20 OR total <> (SELECT count(DISTINCT value->>'producto_id') FROM jsonb_array_elements(p_datos->'productos')) THEN
      RAISE EXCEPTION 'Selecciona entre una y veinte máquinas distintas';
    END IF;
  ELSE
    IF jsonb_typeof(detalle) IS DISTINCT FROM 'object' OR length(btrim(coalesce(detalle->>'maquina', ''))) NOT BETWEEN 1 AND 160
       OR length(coalesce(detalle->>'marca', '')) > 100 OR coalesce(detalle->>'cantidad', '') !~ '^[0-9]{1,3}$'
       OR (detalle->>'cantidad')::integer NOT BETWEEN 1 AND 999 THEN
      RAISE EXCEPTION 'Completa la máquina y cantidad que necesitas';
    END IF;
    IF coalesce(detalle->>'presupuesto', '') <> '' AND NOT (detalle->>'presupuesto' ~ '^[0-9]{1,10}(\.[0-9]{1,2})?$') THEN
      RAISE EXCEPTION 'Presupuesto inválido';
    END IF;
  END IF;

  INSERT INTO public.clientes(nombre, telefono, telefono_normalizado, whatsapp, correo, origen)
  VALUES (nombre, telefono, normal, telefono, correo, 'catalogo_web')
  ON CONFLICT (telefono_normalizado) DO NOTHING;
  SELECT id INTO cid FROM public.clientes WHERE telefono_normalizado = normal;

  INSERT INTO public.solicitudes(nombre, telefono, correo, mensaje, cliente_id, tipo, operacion, origen, personalizada)
  VALUES (nombre, telefono, correo, mensaje, cid, tipo, operacion, 'catalogo_web', CASE WHEN tipo = 'personalizada' THEN detalle ELSE NULL END)
  RETURNING id INTO sid;

  IF tipo = 'catalogo' THEN
    FOR item IN SELECT value FROM jsonb_array_elements(p_datos->'productos') ORDER BY (value->>'producto_id')::bigint LOOP
      IF coalesce(item->>'cantidad', '') !~ '^[0-9]{1,3}$' THEN RAISE EXCEPTION 'Cantidad inválida'; END IF;
      cantidad := (item->>'cantidad')::integer;
      IF cantidad NOT BETWEEN 1 AND 999 THEN RAISE EXCEPTION 'Cantidad inválida'; END IF;
      SELECT * INTO prod FROM public.productos WHERE id = (item->>'producto_id')::bigint AND publicado = true FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Una máquina seleccionada ya no está publicada'; END IF;
      INSERT INTO public.solicitud_productos(solicitud_id, producto_id, nombre_producto, cantidad, marca_producto, modelo_producto, imagen_producto)
      VALUES (sid, prod.id, prod.nombre, cantidad, prod.marca, coalesce(to_jsonb(prod)->>'modelo', ''), coalesce(prod.imagen_url, ''));
    END LOOP;
  END IF;
  RETURN sid;
END $$;

CREATE OR REPLACE FUNCTION public.registrar_solicitud(p_nombre text, p_telefono text, p_correo text, p_mensaje text, p_productos bigint[])
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN public.registrar_solicitud_comercial(jsonb_build_object(
    'nombre', p_nombre, 'telefono', p_telefono, 'correo', p_correo, 'mensaje', p_mensaje,
    'productos', (SELECT jsonb_agg(jsonb_build_object('producto_id', x, 'cantidad', 1)) FROM unnest(p_productos) x)
  ));
END $$;

DROP FUNCTION IF EXISTS public.fitgear_recibir_cotizacion_base(jsonb, uuid);

CREATE OR REPLACE FUNCTION public.solicitar_cotizacion(p_datos jsonb, p_clave uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  sid bigint; cid bigint; q public.cotizaciones%ROWTYPE; prod public.productos%ROWTYPE;
  item jsonb; partidas jsonb := '[]'; precio numeric; cantidad integer; total numeric := 0;
  huella text; anterior public.cotizacion_reintentos%ROWTYPE;
BEGIN
  IF p_clave IS NULL OR p_datos IS NULL OR jsonb_typeof(p_datos) <> 'object' OR octet_length(p_datos::text) > 30000 THEN
    RAISE EXCEPTION 'Solicitud inválida';
  END IF;
  huella := md5(p_datos::text);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_clave::text, 4));
  SELECT * INTO anterior FROM public.cotizacion_reintentos WHERE clave = p_clave;
  IF FOUND THEN
    IF anterior.huella <> huella THEN RAISE EXCEPTION 'Esta referencia ya se utilizó. Inicia una solicitud nueva.'; END IF;
    SELECT * INTO q FROM public.cotizaciones WHERE id = anterior.cotizacion_id;
    RETURN jsonb_build_object('numero', q.numero, 'id', q.id, 'estado', 'pendiente');
  END IF;

  IF coalesce(p_datos->>'motivo', 'compra') NOT IN ('compra', 'credito') OR length(coalesce(p_datos->>'empresa', '')) > 160 OR coalesce(p_datos->>'correo', '') = '' THEN
    RAISE EXCEPTION 'Revisa empresa, motivo y correo electrónico';
  END IF;

  sid := public.registrar_solicitud_comercial(p_datos);
  SELECT cliente_id INTO cid FROM public.solicitudes WHERE id = sid;

  FOR item IN SELECT value FROM jsonb_array_elements(CASE WHEN p_datos->>'tipo' = 'personalizada' THEN '[]'::jsonb ELSE p_datos->'productos' END) ORDER BY (value->>'producto_id')::bigint LOOP
    SELECT * INTO STRICT prod FROM public.productos WHERE id = (item->>'producto_id')::bigint FOR SHARE;
    cantidad := (item->>'cantidad')::integer;
    precio := CASE
      WHEN prod.oferta AND prod.precio_oferta IS NOT NULL AND prod.precio_oferta < prod.precio AND (NOT prod.preventa OR prod.precio_oferta < prod.precio_especial) THEN prod.precio_oferta
      WHEN prod.preventa THEN prod.precio_especial
      ELSE prod.precio END;
    partidas := partidas || jsonb_build_array(jsonb_build_object('producto_id', prod.id, 'nombre', prod.nombre, 'descripcion', coalesce(prod.descripcion, ''), 'cantidad', cantidad, 'precio', precio));
    total := total + coalesce(precio, 0) * cantidad;
  END LOOP;

  INSERT INTO public.cotizaciones(cliente_id, solicitud_id, estado, items, total, automatica, motivo, cliente_datos)
  VALUES (
    cid, sid, 'pendiente', partidas, total, true, coalesce(p_datos->>'motivo', 'compra'),
    jsonb_build_object('nombre', btrim(p_datos->>'nombre'), 'telefono', btrim(p_datos->>'telefono'), 'correo', btrim(p_datos->>'correo'), 'empresa', btrim(coalesce(p_datos->>'empresa', '')))
  ) RETURNING * INTO q;

  INSERT INTO public.cotizacion_reintentos VALUES (p_clave, huella, q.id);
  RETURN jsonb_build_object('numero', q.numero, 'id', q.id, 'estado', 'pendiente');
END $$;

CREATE OR REPLACE FUNCTION public.registrar_solicitud_interna(p_cliente bigint, p_datos jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE cliente public.clientes%ROWTYPE; nuevo bigint;
BEGIN
  IF NOT coalesce(public.es_admin(), false) THEN RAISE EXCEPTION 'Acceso ADMIN requerido'; END IF;
  SELECT * INTO cliente FROM public.clientes WHERE id = p_cliente;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cliente inexistente'; END IF;
  nuevo := public.registrar_solicitud_comercial(p_datos || jsonb_build_object('nombre', cliente.nombre, 'telefono', cliente.telefono, 'correo', cliente.correo));
  UPDATE public.solicitudes SET origen = cliente.origen, asesor = cliente.asesor WHERE id = nuevo;
  RETURN nuevo;
END $$;

CREATE OR REPLACE FUNCTION public.guardar_seguimiento(p_datos jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE nuevo bigint; cid bigint := (p_datos->>'cliente_id')::bigint; sid bigint := nullif(p_datos->>'solicitud_id', '')::bigint;
BEGIN
  IF NOT coalesce(public.es_admin(), false) THEN RAISE EXCEPTION 'Acceso ADMIN requerido'; END IF;
  IF sid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.solicitudes WHERE id = sid AND cliente_id = cid) THEN RAISE EXCEPTION 'La solicitud no pertenece al cliente'; END IF;
  INSERT INTO public.seguimientos(cliente_id, solicitud_id, fecha, medio, responsable, resumen, respuesta, acuerdos, proxima_accion, siguiente_contacto)
  VALUES (
    cid, sid, coalesce(nullif(p_datos->>'fecha', '')::timestamptz, now()), p_datos->>'medio', p_datos->>'responsable',
    p_datos->>'resumen', coalesce(p_datos->>'respuesta', ''), coalesce(p_datos->>'acuerdos', ''),
    coalesce(p_datos->>'proxima_accion', ''), nullif(p_datos->>'siguiente_contacto', '')::timestamptz
  ) RETURNING id INTO nuevo;
  UPDATE public.solicitudes SET estado_comercial = 'en_seguimiento' WHERE id = sid AND estado_comercial IN ('nueva', 'contactada');
  RETURN nuevo;
END $$;

CREATE OR REPLACE FUNCTION public.completar_seguimiento(p_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT coalesce(public.es_admin(), false) THEN RAISE EXCEPTION 'Acceso ADMIN requerido'; END IF;
  UPDATE public.seguimientos SET completado = true, completado_en = now() WHERE id = p_id AND NOT completado;
  IF NOT FOUND THEN RAISE EXCEPTION 'El seguimiento no existe o ya está completado'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.previsualizar_cotizacion(p_datos jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  anterior public.cotizaciones%ROWTYPE; sol public.solicitudes%ROWTYPE; cliente public.clientes%ROWTYPE;
  sid bigint := nullif(p_datos->>'solicitud_id', '')::bigint; cid bigint := nullif(p_datos->>'cliente_id', '')::bigint;
  item jsonb; prod public.productos%ROWTYPE; partidas jsonb := '[]'; origen jsonb; fin jsonb; doc jsonb;
  nombre text; descripcion text; original numeric;
BEGIN
  IF NOT coalesce(public.es_admin(), false) THEN RAISE EXCEPTION 'Acceso ADMIN requerido'; END IF;
  fin := public.fitgear_calcular_cotizacion(p_datos);
  IF nullif(p_datos->>'revision_de', '') IS NOT NULL THEN
    SELECT * INTO STRICT anterior FROM public.cotizaciones WHERE id = (p_datos->>'revision_de')::bigint;
    IF anterior.estado = 'convertida' THEN RAISE EXCEPTION 'La cotización ya tiene un pedido'; END IF;
    sid := anterior.solicitud_id; cid := anterior.cliente_id;
  END IF;
  IF sid IS NOT NULL THEN SELECT * INTO STRICT sol FROM public.solicitudes WHERE id = sid; cid := sol.cliente_id; END IF;
  SELECT * INTO STRICT cliente FROM public.clientes WHERE id = cid;

  FOR item IN SELECT value FROM jsonb_array_elements(p_datos->'items') LOOP
    original := NULL;
    IF nullif(item->>'producto_id', '') IS NOT NULL THEN
      SELECT * INTO STRICT prod FROM public.productos WHERE id = (item->>'producto_id')::bigint;
      nombre := prod.nombre; descripcion := coalesce(prod.descripcion, '');
      SELECT value INTO origen FROM jsonb_array_elements(coalesce(anterior.items, '[]')) WHERE value->>'producto_id' = item->>'producto_id' LIMIT 1;
      original := coalesce(
        nullif(origen->>'precio_original', '')::numeric,
        nullif(origen->>'precio', '')::numeric,
        CASE WHEN prod.oferta AND prod.precio_oferta IS NOT NULL AND prod.precio_oferta < prod.precio AND (NOT prod.preventa OR prod.precio_oferta < prod.precio_especial) THEN prod.precio_oferta WHEN prod.preventa THEN prod.precio_especial ELSE prod.precio END
      );
    ELSE
      nombre := btrim(coalesce(item->>'nombre', '')); descripcion := coalesce(item->>'descripcion', '');
      IF length(nombre) NOT BETWEEN 1 AND 160 OR length(descripcion) > 5000 THEN RAISE EXCEPTION 'Equipo inválido'; END IF;
    END IF;
    partidas := partidas || jsonb_build_array(jsonb_build_object(
      'producto_id', nullif(item->>'producto_id', '')::bigint, 'nombre', nombre, 'descripcion', descripcion,
      'cantidad', (item->>'cantidad')::integer, 'precio', (item->>'precio')::numeric,
      'precio_original', original, 'descuento', coalesce(item->'descuento', '{"tipo":"ninguno","valor":"0","moneda":"GTQ"}'::jsonb)
    ));
  END LOOP;

  IF length(coalesce(p_datos->>'notas', '')) > 5000 OR coalesce(p_datos->>'motivo', 'compra') NOT IN ('compra', 'credito') THEN
    RAISE EXCEPTION 'Condiciones o motivo inválidos';
  END IF;
  doc := jsonb_build_object(
    'cliente_id', cid, 'solicitud_id', sid, 'revision_de', anterior.id,
    'cliente_datos', coalesce(anterior.cliente_datos, CASE WHEN sid IS NOT NULL THEN jsonb_build_object('nombre', sol.nombre, 'telefono', sol.telefono, 'correo', sol.correo, 'empresa', cliente.empresa) ELSE jsonb_build_object('nombre', cliente.nombre, 'telefono', cliente.telefono, 'correo', cliente.correo, 'empresa', cliente.empresa) END),
    'items', partidas, 'finanzas', fin, 'total', fin->'total_gtq', 'notas', coalesce(p_datos->>'notas', ''),
    'vence_en', nullif(p_datos->>'vence_en', '')::date, 'motivo', coalesce(p_datos->>'motivo', 'compra'),
    'creado_en', now(), 'estado', 'en_revision', 'vista_previa', true
  );
  RETURN doc || jsonb_build_object('huella_previa', md5((doc - 'creado_en')::text));
END $$;

CREATE OR REPLACE FUNCTION public.guardar_cotizacion(p_datos jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  doc jsonb; sid bigint; nuevo bigint; aprobar boolean := coalesce((p_datos->>'aprobar')::boolean, false);
  token_envio uuid := (p_datos->>'clave')::uuid; huella text := md5(p_datos::text);
  intento public.cotizacion_reintentos%ROWTYPE; padre bigint := nullif(p_datos->>'revision_de', '')::bigint;
BEGIN
  IF NOT coalesce(public.es_admin(), false) THEN RAISE EXCEPTION 'Acceso ADMIN requerido'; END IF;
  IF token_envio IS NULL THEN RAISE EXCEPTION 'Referencia de guardado requerida'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(token_envio::text, 4));
  SELECT * INTO intento FROM public.cotizacion_reintentos WHERE clave = token_envio;
  IF FOUND THEN
    IF intento.huella <> huella THEN RAISE EXCEPTION 'Referencia de guardado ya utilizada'; END IF;
    RETURN intento.cotizacion_id;
  END IF;

  IF padre IS NOT NULL THEN
    PERFORM id FROM public.cotizaciones WHERE id = padre FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.cotizaciones WHERE revision_de = padre) THEN
      RAISE EXCEPTION 'Existe una revisión posterior. Ábrela antes de guardar.';
    END IF;
  END IF;

  doc := public.previsualizar_cotizacion(p_datos);
  IF aprobar AND (p_datos->>'huella_previa') IS DISTINCT FROM (doc->>'huella_previa') THEN RAISE EXCEPTION 'Actualiza la vista previa: cambiaron los datos del documento'; END IF;
  IF aprobar AND (nullif(doc->>'vence_en', '') IS NULL OR (doc->>'vence_en')::date < (now() AT TIME ZONE 'America/Guatemala')::date OR length(btrim(doc->>'notas')) = 0) THEN
    RAISE EXCEPTION 'Para aprobar indica vigencia y condiciones reales';
  END IF;

  sid := nullif(doc->>'solicitud_id', '')::bigint;
  IF sid IS NULL THEN
    INSERT INTO public.solicitudes(nombre, telefono, correo, mensaje, cliente_id, tipo, operacion, origen)
    SELECT nombre, telefono, correo, 'Cotización creada por ADMIN', id, 'catalogo', 'compra', 'admin'
    FROM public.clientes WHERE id = (doc->>'cliente_id')::bigint RETURNING id INTO sid;
  END IF;

  INSERT INTO public.cotizaciones(cliente_id, solicitud_id, vence_en, items, total, notas, estado, motivo, revision_de, cliente_datos, finanzas, ajustes, aprobada_en, aprobada_por)
  VALUES (
    (doc->>'cliente_id')::bigint, sid, (doc->>'vence_en')::date, doc->'items', (doc->>'total')::numeric, doc->>'notas',
    CASE WHEN aprobar THEN 'aprobada' ELSE 'en_revision' END, doc->>'motivo', padre, doc->'cliente_datos', doc->'finanzas',
    jsonb_build_object('moneda', coalesce(p_datos->>'moneda', 'GTQ'), 'tipo_cambio', coalesce(p_datos->>'tipo_cambio', '0'), 'descuento_general', p_datos->'descuento_general', 'cargos', coalesce(p_datos->'cargos', '[]')),
    CASE WHEN aprobar THEN now() END, CASE WHEN aprobar THEN auth.uid() END
  ) RETURNING id INTO nuevo;

  INSERT INTO public.cotizacion_reintentos VALUES (token_envio, huella, nuevo);
  UPDATE public.solicitudes SET estado_comercial = 'cotizada' WHERE id = sid AND estado_comercial NOT IN ('ganada', 'perdida');
  RETURN nuevo;
END $$;

CREATE OR REPLACE FUNCTION public.cambiar_cotizacion(p_id bigint, p_estado text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c public.cotizaciones%ROWTYPE;
BEGIN
  IF NOT coalesce(public.es_admin(), false) THEN RAISE EXCEPTION 'Acceso ADMIN requerido'; END IF;
  SELECT * INTO c FROM public.cotizaciones WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR c.estado = 'convertida' THEN RAISE EXCEPTION 'La cotización no existe o ya tiene un pedido'; END IF;
  IF p_estado NOT IN ('en_revision', 'enviada', 'aceptada', 'rechazada', 'vencida') THEN RAISE EXCEPTION 'Estado inválido'; END IF;
  IF p_estado = 'en_revision' AND c.aprobada_en IS NOT NULL THEN RAISE EXCEPTION 'Crea una nueva revisión para modificar un documento aprobado'; END IF;
  IF p_estado IN ('enviada', 'aceptada') AND (
    c.automatica OR (c.aprobada_en IS NULL AND c.estado NOT IN ('emitida', 'enviada', 'aceptada'))
    OR c.vence_en IS NULL OR c.vence_en < (now() AT TIME ZONE 'America/Guatemala')::date
    OR EXISTS (SELECT 1 FROM public.cotizaciones WHERE revision_de = c.id)
  ) THEN
    RAISE EXCEPTION 'Primero aprueba la última revisión vigente';
  END IF;
  UPDATE public.cotizaciones SET estado = p_estado WHERE id = p_id;
END $$;

CREATE OR REPLACE FUNCTION public.archivar_cotizacion_pdf(p_id bigint, p_pdf text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c public.cotizaciones%ROWTYPE; contenido bytea; anterior text;
BEGIN
  IF NOT coalesce(public.es_admin(), false) THEN RAISE EXCEPTION 'Acceso ADMIN requerido'; END IF;
  SELECT * INTO STRICT c FROM public.cotizaciones WHERE id = p_id FOR UPDATE;
  IF c.aprobada_en IS NULL OR c.automatica THEN RAISE EXCEPTION 'Primero aprueba la cotización'; END IF;
  IF p_pdf IS NULL OR length(p_pdf) > 7000000 THEN RAISE EXCEPTION 'PDF inválido o demasiado grande'; END IF;
  contenido := decode(p_pdf, 'base64');
  IF substring(contenido FROM 1 FOR 5) <> convert_to('%PDF-', 'UTF8') THEN RAISE EXCEPTION 'El archivo no es PDF'; END IF;
  SELECT pdf_base64 INTO anterior FROM public.cotizacion_documentos WHERE cotizacion_id = p_id;
  IF FOUND THEN
    IF anterior <> p_pdf THEN RAISE EXCEPTION 'El documento definitivo ya está archivado y no se puede reemplazar'; END IF;
    RETURN;
  END IF;
  INSERT INTO public.cotizacion_documentos(cotizacion_id, pdf_base64) VALUES (p_id, p_pdf);
END $$;

CREATE OR REPLACE FUNCTION public.confirmar_venta(p_cotizacion bigint, p_anticipo numeric DEFAULT 0)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE cot public.cotizaciones%ROWTYPE; cl public.clientes%ROWTYPE; item record; disponible integer; nuevo bigint;
BEGIN
  IF NOT coalesce(public.es_admin(), false) THEN RAISE EXCEPTION 'Acceso ADMIN requerido'; END IF;
  SELECT * INTO cot FROM public.cotizaciones WHERE id = p_cotizacion FOR UPDATE;
  IF NOT FOUND OR cot.estado <> 'aceptada' THEN RAISE EXCEPTION 'Primero marca la cotización como aceptada'; END IF;
  PERFORM id FROM public.solicitudes WHERE id = cot.solicitud_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.ventas WHERE solicitud_id = cot.solicitud_id) THEN RAISE EXCEPTION 'Esta solicitud ya tiene un pedido confirmado'; END IF;
  IF cot.vence_en IS NOT NULL AND cot.vence_en < (now() AT TIME ZONE 'America/Guatemala')::date THEN RAISE EXCEPTION 'La cotización está vencida'; END IF;
  IF p_anticipo IS NULL OR p_anticipo < 0 OR p_anticipo > cot.total OR p_anticipo <> round(p_anticipo, 2) THEN RAISE EXCEPTION 'Anticipo inválido'; END IF;

  SELECT * INTO cl FROM public.clientes WHERE id = cot.cliente_id;
  FOR item IN SELECT (value->>'producto_id')::bigint AS pid, sum((value->>'cantidad')::integer)::integer AS cantidad
    FROM jsonb_array_elements(cot.items) WHERE value->>'producto_id' IS NOT NULL GROUP BY 1 ORDER BY 1 LOOP
    SELECT existencias INTO disponible FROM public.productos WHERE id = item.pid FOR UPDATE;
    IF NOT FOUND OR disponible < item.cantidad THEN RAISE EXCEPTION 'Existencias insuficientes para el producto %', item.pid; END IF;
    UPDATE public.productos SET existencias = existencias - item.cantidad,
      estado = CASE WHEN existencias - item.cantidad = 0 THEN 'vendida' ELSE estado END WHERE id = item.pid;
  END LOOP;

  INSERT INTO public.ventas(cliente_id, solicitud_id, cotizacion_id, fecha_compra, cliente_datos, items, total, moneda, tipo_cambio, condiciones)
  VALUES (
    cot.cliente_id, cot.solicitud_id, cot.id, (now() AT TIME ZONE 'America/Guatemala')::date,
    coalesce(cot.cliente_datos, jsonb_build_object('nombre', cl.nombre, 'empresa', cl.empresa, 'telefono', coalesce(cl.telefono, ''), 'correo', cl.correo, 'direccion', cl.ubicacion_original)),
    cot.items, cot.total, 'GTQ', nullif(cot.finanzas->>'tipo_cambio', '')::numeric, coalesce(cot.notas, '')
  ) RETURNING id INTO nuevo;
  IF p_anticipo > 0 THEN
    INSERT INTO public.pagos(venta_id, monto, medio, referencia, observaciones)
    VALUES (nuevo, p_anticipo, 'anticipo', 'Anticipo al confirmar pedido', 'Anticipo inicial registrado al confirmar venta desde cotización.');
  END IF;
  UPDATE public.cotizaciones SET estado = 'convertida' WHERE id = cot.id;
  UPDATE public.solicitudes SET estado_comercial = 'ganada' WHERE id = cot.solicitud_id;
  RETURN nuevo;
END $$;

CREATE OR REPLACE FUNCTION public.registrar_venta_directa(p_datos jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  clave_tx uuid := nullif(p_datos->>'clave', '')::uuid;
  cid bigint := nullif(p_datos->>'cliente_id', '')::bigint;
  cl public.clientes%ROWTYPE; prod public.productos%ROWTYPE;
  fin jsonb; item jsonb; partidas jsonb := '[]';
  divisa text := coalesce(p_datos->>'moneda', 'GTQ');
  tasa numeric := nullif(coalesce(p_datos->>'tipo_cambio', ''), '')::numeric;
  total_venta numeric; anticipo numeric := coalesce(nullif(p_datos->>'anticipo', '')::numeric, 0);
  f_compra date := coalesce(nullif(p_datos->>'fecha_compra', '')::date, (now() AT TIME ZONE 'America/Guatemala')::date);
  f_acordada date := nullif(p_datos->>'fecha_pago_acordada', '')::date;
  cond text := coalesce(p_datos->>'condiciones', '');
  existente bigint; nuevo bigint; stock_req record; disponible integer;
  nombre_it text; marca_it text; desc_it text;
BEGIN
  IF NOT coalesce(public.es_admin(), false) THEN RAISE EXCEPTION 'Acceso ADMIN requerido'; END IF;
  IF clave_tx IS NULL THEN RAISE EXCEPTION 'Referencia de operación requerida'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(clave_tx::text, 7));
  SELECT id INTO existente FROM public.ventas WHERE clave_idempotencia = clave_tx;
  IF FOUND THEN RETURN existente; END IF;

  IF cid IS NULL THEN RAISE EXCEPTION 'Selecciona un cliente'; END IF;
  SELECT * INTO cl FROM public.clientes WHERE id = cid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cliente inexistente'; END IF;
  IF divisa NOT IN ('GTQ', 'USD') THEN RAISE EXCEPTION 'Moneda inválida'; END IF;
  IF divisa = 'USD' AND (tasa IS NULL OR tasa <= 0) THEN RAISE EXCEPTION 'Indica tipo de cambio GTQ por USD'; END IF;
  IF length(cond) > 5000 THEN RAISE EXCEPTION 'Condiciones demasiado largas'; END IF;
  IF nullif(btrim(coalesce(p_datos->>'comprobante_path', '')), '') IS NOT NULL THEN
    RAISE EXCEPTION 'Adjunta el comprobante después de crear el expediente o al registrar el abono.';
  END IF;

  -- Calcula directamente en la moneda elegida (sin dividir precios USD por el tipo de cambio)
  fin := public.fitgear_calcular_cotizacion(jsonb_build_object(
    'moneda', 'GTQ',
    'tipo_cambio', '0',
    'items', p_datos->'items',
    'descuento_general', coalesce(p_datos->'descuento_general', '{"tipo":"ninguno","valor":"0","moneda":"GTQ"}'::jsonb),
    'cargos', coalesce(p_datos->'cargos', '[]'::jsonb)
  ));
  total_venta := (fin->>'total_gtq')::numeric;
  fin := fin || jsonb_build_object(
    'moneda', divisa,
    'tipo_cambio', CASE WHEN divisa = 'USD' THEN tasa ELSE NULL END,
    'total_documento', total_venta,
    'precios_en_moneda_documento', true
  );
  IF anticipo < 0 OR anticipo > total_venta OR anticipo <> round(anticipo, 2) THEN
    RAISE EXCEPTION 'El anticipo no puede ser negativo ni superar el total de compra';
  END IF;

  -- Construye snapshot inmutable de partidas y valida/descuenta stock solo una vez para productos de catálogo
  FOR item IN SELECT value FROM jsonb_array_elements(p_datos->'items') LOOP
    IF nullif(item->>'producto_id', '') IS NOT NULL THEN
      SELECT * INTO STRICT prod FROM public.productos WHERE id = (item->>'producto_id')::bigint;
      nombre_it := prod.nombre; marca_it := prod.marca; desc_it := coalesce(prod.descripcion, '');
    ELSE
      nombre_it := btrim(coalesce(item->>'nombre', ''));
      marca_it := btrim(coalesce(item->>'marca', 'Bajo pedido'));
      desc_it := coalesce(item->>'descripcion', '');
      IF length(nombre_it) NOT BETWEEN 1 AND 160 THEN RAISE EXCEPTION 'Describe cada equipo de la compra'; END IF;
    END IF;
    partidas := partidas || jsonb_build_array(jsonb_build_object(
      'producto_id', nullif(item->>'producto_id', '')::bigint,
      'nombre', nombre_it, 'marca', marca_it, 'descripcion', desc_it,
      'cantidad', (item->>'cantidad')::integer, 'precio', (item->>'precio')::numeric,
      'descuento', coalesce(item->'descuento', '{"tipo":"ninguno","valor":"0","moneda":"GTQ"}'::jsonb)
    ));
  END LOOP;

  FOR stock_req IN
    SELECT (value->>'producto_id')::bigint AS pid, sum((value->>'cantidad')::integer)::integer AS cantidad
    FROM jsonb_array_elements(partidas) WHERE value->>'producto_id' IS NOT NULL GROUP BY 1 ORDER BY 1
  LOOP
    SELECT existencias INTO disponible FROM public.productos WHERE id = stock_req.pid FOR UPDATE;
    IF NOT FOUND OR disponible < stock_req.cantidad THEN RAISE EXCEPTION 'Existencias insuficientes para el producto %', stock_req.pid; END IF;
    UPDATE public.productos SET existencias = existencias - stock_req.cantidad,
      estado = CASE WHEN existencias - stock_req.cantidad = 0 THEN 'vendida' ELSE estado END WHERE id = stock_req.pid;
  END LOOP;

  INSERT INTO public.ventas(
    cliente_id, solicitud_id, cotizacion_id, fecha_compra, cliente_datos, items, finanzas,
    moneda, tipo_cambio, condiciones, fecha_pago_acordada, clave_idempotencia, total
  ) VALUES (
    cid, NULL, NULL, f_compra,
    jsonb_build_object(
      'nombre', cl.nombre, 'empresa', cl.empresa, 'telefono', coalesce(cl.telefono, ''),
      'correo', cl.correo, 'direccion', cl.ubicacion_original,
      'nit', btrim(coalesce(p_datos->>'cliente_nit', ''))
    ),
    partidas, fin, divisa, tasa, cond, f_acordada, clave_tx, total_venta
  ) RETURNING id INTO nuevo;

  IF anticipo > 0 THEN
    INSERT INTO public.pagos(
      venta_id, fecha, monto, medio, referencia, banco_origen, banco_destino, comprobante_path, observaciones
    ) VALUES (
      nuevo, coalesce(nullif(p_datos->>'fecha_anticipo', '')::timestamptz, now()), anticipo,
      coalesce(nullif(btrim(p_datos->>'medio_anticipo'), ''), 'transferencia'),
      btrim(coalesce(p_datos->>'referencia_anticipo', 'Anticipo inicial')),
      btrim(coalesce(p_datos->>'banco_origen', '')),
      btrim(coalesce(p_datos->>'banco_destino', '')),
      nullif(btrim(coalesce(p_datos->>'comprobante_path', '')), ''),
      btrim(coalesce(p_datos->>'observaciones_anticipo', 'Anticipo inicial al registrar compra directa.'))
    );
  END IF;
  RETURN nuevo;
END $$;

CREATE OR REPLACE FUNCTION public.registrar_pago(p_venta bigint, p_monto numeric, p_medio text, p_referencia text DEFAULT '')
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE importe numeric; pagado numeric;
BEGIN
  IF NOT coalesce(public.es_admin(), false) THEN RAISE EXCEPTION 'Acceso ADMIN requerido'; END IF;
  SELECT total INTO importe FROM public.ventas WHERE id = p_venta FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido inexistente'; END IF;
  SELECT coalesce(sum(monto), 0) INTO pagado FROM public.pagos WHERE venta_id = p_venta AND estado = 'valido';
  IF p_monto IS NULL OR p_monto <= 0 OR p_monto <> round(p_monto, 2) OR p_monto > importe - pagado THEN
    RAISE EXCEPTION 'El pago debe ser mayor a cero y no superar el saldo';
  END IF;
  INSERT INTO public.pagos(venta_id, monto, medio, referencia) VALUES (p_venta, p_monto, p_medio, coalesce(p_referencia, ''));
END $$;

CREATE OR REPLACE FUNCTION public.registrar_abono(p_datos jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  vid bigint := nullif(p_datos->>'venta_id', '')::bigint;
  clave_tx uuid := nullif(p_datos->>'clave', '')::uuid;
  monto_v numeric := nullif(p_datos->>'monto', '')::numeric;
  medio_v text := btrim(coalesce(p_datos->>'medio', ''));
  ref_v text := btrim(coalesce(p_datos->>'referencia', ''));
  bo_v text := btrim(coalesce(p_datos->>'banco_origen', ''));
  bd_v text := btrim(coalesce(p_datos->>'banco_destino', ''));
  comp_v text := nullif(btrim(coalesce(p_datos->>'comprobante_path', '')), '');
  obs_v text := btrim(coalesce(p_datos->>'observaciones', ''));
  fecha_v timestamptz := coalesce(nullif(p_datos->>'fecha', '')::timestamptz, now());
  reemp bigint := nullif(p_datos->>'reemplaza_pago_id', '')::bigint;
  importe numeric; pagado numeric; existente bigint; nuevo bigint;
BEGIN
  IF NOT coalesce(public.es_admin(), false) THEN RAISE EXCEPTION 'Acceso ADMIN requerido'; END IF;
  IF vid IS NULL THEN RAISE EXCEPTION 'Selecciona una compra válida'; END IF;
  IF clave_tx IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(clave_tx::text, 8));
    SELECT id INTO existente FROM public.pagos WHERE clave_idempotencia = clave_tx;
    IF FOUND THEN RETURN existente; END IF;
  END IF;

  SELECT total INTO importe FROM public.ventas WHERE id = vid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Compra inexistente'; END IF;
  SELECT coalesce(sum(monto), 0) INTO pagado FROM public.pagos WHERE venta_id = vid AND estado = 'valido';

  IF monto_v IS NULL OR monto_v <= 0 OR monto_v <> round(monto_v, 2) THEN
    RAISE EXCEPTION 'Ingresa un monto de abono válido mayor a cero';
  END IF;
  IF monto_v > importe - pagado THEN
    RAISE EXCEPTION 'El abono supera el saldo pendiente actual (%)', importe - pagado;
  END IF;
  IF length(medio_v) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'Selecciona el método de pago'; END IF;
  IF length(ref_v) > 200 OR length(bo_v) > 120 OR length(bd_v) > 120 OR length(obs_v) > 2000 THEN
    RAISE EXCEPTION 'Los datos del abono exceden el tamaño permitido';
  END IF;
  IF comp_v IS NOT NULL AND (length(comp_v) > 400 OR comp_v LIKE '%..%' OR comp_v !~ ('^venta-' || vid::text || '/[a-zA-Z0-9._-]+$')) THEN
    RAISE EXCEPTION 'Ruta de comprobante inválida para esta compra';
  END IF;
  IF reemp IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.pagos WHERE id = reemp AND venta_id = vid AND estado = 'anulado') THEN
    RAISE EXCEPTION 'El abono reemplazado debe pertenecer a esta compra y estar anulado';
  END IF;

  INSERT INTO public.pagos(
    venta_id, fecha, monto, medio, referencia, banco_origen, banco_destino,
    comprobante_path, observaciones, clave_idempotencia, reemplaza_pago_id, registrado_por
  ) VALUES (
    vid, fecha_v, monto_v, medio_v, ref_v, bo_v, bd_v, comp_v, obs_v, clave_tx, reemp, auth.uid()
  ) RETURNING id INTO nuevo;
  RETURN nuevo;
END $$;

CREATE OR REPLACE FUNCTION public.anular_abono(p_pago_id bigint, p_motivo text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE vid bigint; pg_row public.pagos%ROWTYPE; motivo_limpio text := btrim(coalesce(p_motivo, ''));
BEGIN
  IF NOT coalesce(public.es_admin(), false) THEN RAISE EXCEPTION 'Acceso ADMIN requerido'; END IF;
  IF length(motivo_limpio) NOT BETWEEN 3 AND 1000 THEN RAISE EXCEPTION 'Indica un motivo de anulación (mínimo 3 caracteres)'; END IF;
  SELECT venta_id INTO vid FROM public.pagos WHERE id = p_pago_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Abono inexistente'; END IF;
  -- Orden canónico de bloqueos (ventas -> pagos) para evitar deadlocks con registrar_abono
  PERFORM id FROM public.ventas WHERE id = vid FOR UPDATE;
  SELECT * INTO pg_row FROM public.pagos WHERE id = p_pago_id FOR UPDATE;
  IF pg_row.estado = 'anulado' THEN RAISE EXCEPTION 'Este abono ya fue anulado'; END IF;
  UPDATE public.pagos
  SET estado = 'anulado', anulado_en = now(), anulado_por = auth.uid(), motivo_anulacion = motivo_limpio
  WHERE id = p_pago_id;
END $$;

CREATE OR REPLACE FUNCTION public.agregar_items_venta(p_datos jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  vid bigint := nullif(p_datos->>'venta_id', '')::bigint;
  clave_tx uuid := nullif(p_datos->>'clave', '')::uuid;
  motivo_v text := btrim(coalesce(p_datos->>'motivo', ''));
  v public.ventas%ROWTYPE; prod public.productos%ROWTYPE;
  item jsonb; nuevos_items jsonb := '[]'; fin_extra jsonb;
  monto_extra numeric; nuevo_total numeric; existente bigint; mod_id bigint;
  stock_req record; disponible integer; nombre_it text; marca_it text; desc_it text;
BEGIN
  IF NOT coalesce(public.es_admin(), false) THEN RAISE EXCEPTION 'Acceso ADMIN requerido'; END IF;
  IF vid IS NULL OR clave_tx IS NULL THEN RAISE EXCEPTION 'Compra y clave de operación requeridas'; END IF;
  IF length(motivo_v) NOT BETWEEN 3 AND 1000 THEN RAISE EXCEPTION 'Indica el motivo o detalle de la ampliación'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(clave_tx::text, 9));
  SELECT id INTO existente FROM public.venta_modificaciones WHERE clave_idempotencia = clave_tx;
  IF FOUND THEN RETURN existente; END IF;

  SELECT * INTO v FROM public.ventas WHERE id = vid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Compra inexistente'; END IF;

  fin_extra := public.fitgear_calcular_cotizacion(jsonb_build_object(
    'moneda', 'GTQ', 'tipo_cambio', '0',
    'items', p_datos->'items',
    'descuento_general', coalesce(p_datos->'descuento_general', '{"tipo":"ninguno","valor":"0","moneda":"GTQ"}'::jsonb),
    'cargos', coalesce(p_datos->'cargos', '[]'::jsonb)
  ));
  monto_extra := (fin_extra->>'total_gtq')::numeric;
  IF monto_extra <= 0 THEN RAISE EXCEPTION 'El monto agregado debe ser mayor a cero'; END IF;

  FOR item IN SELECT value FROM jsonb_array_elements(p_datos->'items') LOOP
    IF nullif(item->>'producto_id', '') IS NOT NULL THEN
      SELECT * INTO STRICT prod FROM public.productos WHERE id = (item->>'producto_id')::bigint;
      nombre_it := prod.nombre; marca_it := prod.marca; desc_it := coalesce(prod.descripcion, '');
    ELSE
      nombre_it := btrim(coalesce(item->>'nombre', ''));
      marca_it := btrim(coalesce(item->>'marca', 'Bajo pedido'));
      desc_it := coalesce(item->>'descripcion', '');
      IF length(nombre_it) NOT BETWEEN 1 AND 160 THEN RAISE EXCEPTION 'Describe cada equipo agregado'; END IF;
    END IF;
    nuevos_items := nuevos_items || jsonb_build_array(jsonb_build_object(
      'producto_id', nullif(item->>'producto_id', '')::bigint,
      'nombre', nombre_it, 'marca', marca_it, 'descripcion', desc_it,
      'cantidad', (item->>'cantidad')::integer, 'precio', (item->>'precio')::numeric,
      'descuento', coalesce(item->'descuento', '{"tipo":"ninguno","valor":"0","moneda":"GTQ"}'::jsonb),
      'agregado_en', now()
    ));
  END LOOP;

  -- Descuenta existencias ÚNICAMENTE de los equipos nuevos del catálogo
  FOR stock_req IN
    SELECT (value->>'producto_id')::bigint AS pid, sum((value->>'cantidad')::integer)::integer AS cantidad
    FROM jsonb_array_elements(nuevos_items) WHERE value->>'producto_id' IS NOT NULL GROUP BY 1 ORDER BY 1
  LOOP
    SELECT existencias INTO disponible FROM public.productos WHERE id = stock_req.pid FOR UPDATE;
    IF NOT FOUND OR disponible < stock_req.cantidad THEN RAISE EXCEPTION 'Existencias insuficientes para el producto %', stock_req.pid; END IF;
    UPDATE public.productos SET existencias = existencias - stock_req.cantidad,
      estado = CASE WHEN existencias - stock_req.cantidad = 0 THEN 'vendida' ELSE estado END WHERE id = stock_req.pid;
  END LOOP;

  nuevo_total := v.total + monto_extra;
  UPDATE public.ventas
  SET items = coalesce(v.items, '[]'::jsonb) || nuevos_items,
      total = nuevo_total
  WHERE id = vid;

  INSERT INTO public.venta_modificaciones(
    venta_id, actor, items_agregados, monto_agregado, total_anterior, total_nuevo, motivo, clave_idempotencia
  ) VALUES (
    vid, auth.uid(), nuevos_items, monto_extra, v.total, nuevo_total, motivo_v, clave_tx
  ) RETURNING id INTO mod_id;

  RETURN mod_id;
END $$;

CREATE OR REPLACE FUNCTION public.archivar_recibo_pdf(p_datos jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  vid bigint := nullif(p_datos->>'venta_id', '')::bigint;
  pid bigint := nullif(p_datos->>'pago_id', '')::bigint;
  tipo_v text := coalesce(p_datos->>'tipo', 'acumulativo');
  ver_esperada integer := nullif(p_datos->>'version_esperada', '')::integer;
  pdf_v text := p_datos->>'pdf_base64';
  snap jsonb := coalesce(p_datos->'snapshot', '{}'::jsonb);
  v public.ventas%ROWTYPE; pg_row public.pagos%ROWTYPE;
  contenido bytea; ver integer; folio_v text;
  tot_acum numeric; ab_ant numeric; m_abono numeric; saldo numeric;
  orden_pago integer; rec_id bigint;
BEGIN
  IF NOT coalesce(public.es_admin(), false) THEN RAISE EXCEPTION 'Acceso ADMIN requerido'; END IF;
  IF vid IS NULL OR tipo_v NOT IN ('acumulativo', 'individual') THEN RAISE EXCEPTION 'Datos de recibo inválidos'; END IF;
  IF pdf_v IS NULL OR length(pdf_v) > 7000000 THEN RAISE EXCEPTION 'PDF inválido o demasiado grande'; END IF;
  contenido := decode(pdf_v, 'base64');
  IF substring(contenido FROM 1 FOR 5) <> convert_to('%PDF-', 'UTF8') THEN RAISE EXCEPTION 'El archivo no es PDF'; END IF;

  SELECT * INTO v FROM public.ventas WHERE id = vid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Compra inexistente'; END IF;

  SELECT coalesce(sum(monto), 0) INTO tot_acum FROM public.pagos WHERE venta_id = vid AND estado = 'valido';
  IF tipo_v = 'individual' THEN
    IF pid IS NULL THEN RAISE EXCEPTION 'Selecciona el abono para el recibo individual'; END IF;
    SELECT * INTO pg_row FROM public.pagos WHERE id = pid AND venta_id = vid;
    IF NOT FOUND OR pg_row.estado <> 'valido' THEN RAISE EXCEPTION 'Abono no válido para emitir recibo individual'; END IF;
    SELECT count(*) INTO orden_pago FROM public.pagos
    WHERE venta_id = vid AND estado = 'valido' AND (fecha < pg_row.fecha OR (fecha = pg_row.fecha AND id <= pg_row.id));
    SELECT coalesce(sum(monto), 0) INTO ab_ant FROM public.pagos
    WHERE venta_id = vid AND estado = 'valido' AND (fecha < pg_row.fecha OR (fecha = pg_row.fecha AND id < pg_row.id));
    m_abono := pg_row.monto;
    tot_acum := ab_ant + m_abono;
    saldo := greatest(v.total - tot_acum, 0);
    SELECT coalesce(max(version), 0) + 1 INTO ver FROM public.venta_recibos WHERE venta_id = vid AND pago_id = pid AND tipo = 'individual';
    folio_v := v.numero_recibo || '-P' || lpad(orden_pago::text, 2, '0') || CASE WHEN ver > 1 THEN '-r' || ver::text ELSE '' END;
  ELSE
    SELECT * INTO pg_row FROM public.pagos WHERE venta_id = vid AND estado = 'valido' ORDER BY fecha DESC, id DESC LIMIT 1;
    m_abono := coalesce(pg_row.monto, 0);
    ab_ant := greatest(tot_acum - m_abono, 0);
    saldo := greatest(v.total - tot_acum, 0);
    pid := pg_row.id;
    SELECT coalesce(max(version), 0) + 1 INTO ver FROM public.venta_recibos WHERE venta_id = vid AND tipo = 'acumulativo';
    folio_v := v.numero_recibo || '-v' || ver::text;
  END IF;

  IF ver_esperada IS NOT NULL AND ver <> ver_esperada THEN
    RAISE EXCEPTION 'El historial de recibos cambió mientras se generaba el documento. Vuelve a emitir el recibo para mantener la numeración sincronizada.';
  END IF;

  INSERT INTO public.venta_recibos(
    venta_id, pago_id, tipo, version, folio, total_compra, abonos_anteriores,
    monto_abono, total_acumulado, saldo_pendiente, moneda, snapshot, pdf_base64, creado_por
  ) VALUES (
    vid, pid, tipo_v, ver, folio_v, v.total, ab_ant, m_abono, tot_acum, saldo, v.moneda, snap, pdf_v, auth.uid()
  ) RETURNING id INTO rec_id;

  RETURN jsonb_build_object('id', rec_id, 'folio', folio_v, 'version', ver, 'saldo_pendiente', saldo);
END $$;

-- ============================================================================
-- 5. SEGURIDAD: RLS (PERMISIVAS + RESTRICTIVAS), PRIVILEGIOS Y STORAGE
-- ============================================================================
DO $$
DECLARE tabla text; col record; pol record;
BEGIN
  -- Limpiar privilegios por tabla y columna en las 16 tablas
  FOREACH tabla IN ARRAY ARRAY[
    'administradores', 'productos', 'clientes', 'clientes_fuentes', 'solicitudes', 'solicitud_productos',
    'seguimientos', 'cotizaciones', 'cotizacion_eventos', 'cotizacion_reintentos', 'cotizacion_documentos',
    'ventas', 'pagos', 'venta_recibos', 'venta_modificaciones', 'auditoria_operaciones'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tabla);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', tabla);
    FOR col IN SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = tabla LOOP
      EXECUTE format('REVOKE ALL (%I) ON public.%I FROM PUBLIC, anon, authenticated', col.column_name, tabla);
    END LOOP;
  END LOOP;

  -- Productos: reemplazar políticas heredadas
  FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'productos' LOOP
    EXECUTE format('DROP POLICY %I ON public.productos', pol.policyname);
  END LOOP;
END $$;

-- Productos (lectura pública de publicados, gestión exclusiva ADMIN)
GRANT SELECT ON public.productos TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.productos TO authenticated;
CREATE POLICY fitgear_catalogo_publico ON public.productos FOR SELECT TO anon, authenticated USING (publicado = true);
CREATE POLICY fitgear_productos_admin ON public.productos FOR ALL TO authenticated USING ((SELECT public.es_admin())) WITH CHECK ((SELECT public.es_admin()));
CREATE POLICY fitgear_guardia_lectura ON public.productos AS RESTRICTIVE FOR SELECT TO PUBLIC USING (publicado = true OR (SELECT public.es_admin()));
CREATE POLICY fitgear_guardia_insert ON public.productos AS RESTRICTIVE FOR INSERT TO PUBLIC WITH CHECK ((SELECT public.es_admin()));
CREATE POLICY fitgear_guardia_update ON public.productos AS RESTRICTIVE FOR UPDATE TO PUBLIC USING ((SELECT public.es_admin())) WITH CHECK ((SELECT public.es_admin()));
CREATE POLICY fitgear_guardia_delete ON public.productos AS RESTRICTIVE FOR DELETE TO PUBLIC USING ((SELECT public.es_admin()));

DO $$
DECLARE seq text;
BEGIN
  FOREACH seq IN ARRAY ARRAY[pg_get_serial_sequence('public.productos', 'id'), pg_get_serial_sequence('public.clientes', 'id')] LOOP
    IF seq IS NOT NULL THEN EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO authenticated', seq); END IF;
  END LOOP;
END $$;

-- Tablas internas (sin acceso desde API; solo propietario o RPC SECURITY DEFINER)
DROP POLICY IF EXISTS fitgear_membership_solo_propietario ON public.administradores;
CREATE POLICY fitgear_membership_solo_propietario ON public.administradores AS RESTRICTIVE FOR ALL TO PUBLIC USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS fitgear_solo_interno ON public.cotizacion_reintentos;
CREATE POLICY fitgear_solo_interno ON public.cotizacion_reintentos AS RESTRICTIVE FOR ALL TO PUBLIC USING (false) WITH CHECK (false);

-- Tablas privadas comerciales y auditoría (solo ADMIN con guarda RESTRICTIVE)
DO $$
DECLARE tabla text;
BEGIN
  FOREACH tabla IN ARRAY ARRAY[
    'clientes', 'clientes_fuentes', 'solicitudes', 'solicitud_productos', 'seguimientos',
    'cotizaciones', 'cotizacion_eventos', 'cotizacion_documentos', 'ventas', 'pagos',
    'venta_recibos', 'venta_modificaciones', 'auditoria_operaciones'
  ] LOOP
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', tabla);
    EXECUTE format('DROP POLICY IF EXISTS fitgear_admin ON public.%I', tabla);
    EXECUTE format('CREATE POLICY fitgear_admin ON public.%I FOR ALL TO authenticated USING ((SELECT public.es_admin())) WITH CHECK ((SELECT public.es_admin()))', tabla);
    EXECUTE format('DROP POLICY IF EXISTS fitgear_guardia_admin ON public.%I', tabla);
    EXECUTE format('CREATE POLICY fitgear_guardia_admin ON public.%I AS RESTRICTIVE FOR ALL TO PUBLIC USING ((SELECT public.es_admin())) WITH CHECK ((SELECT public.es_admin()))', tabla);
  END LOOP;
END $$;

GRANT INSERT, UPDATE ON public.clientes TO authenticated;
GRANT UPDATE (estado, estado_comercial, asesor) ON public.solicitudes TO authenticated;
GRANT UPDATE (estado_entrega, fecha_pago_acordada) ON public.ventas TO authenticated;

-- Privilegios de ejecución de funciones
REVOKE ALL ON FUNCTION
  public.fitgear_siguiente_numero_recibo(date),
  public.fitgear_descuento(jsonb, numeric, numeric),
  public.fitgear_calcular_cotizacion(jsonb),
  public.fitgear_documento_cotizacion(),
  public.fitgear_evento_cotizacion(),
  public.fitgear_venta_finanzas(),
  public.fitgear_pago_inmutable(),
  public.fitgear_registro_inmutable(),
  public.fitgear_auditar_operacion()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  public.registrar_solicitud(text, text, text, text, bigint[]),
  public.registrar_solicitud_comercial(jsonb),
  public.solicitar_cotizacion(jsonb, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  public.registrar_solicitud(text, text, text, text, bigint[]),
  public.registrar_solicitud_comercial(jsonb),
  public.solicitar_cotizacion(jsonb, uuid)
TO anon, authenticated;

REVOKE ALL ON FUNCTION
  public.registrar_solicitud_interna(bigint, jsonb),
  public.guardar_seguimiento(jsonb),
  public.completar_seguimiento(bigint),
  public.previsualizar_cotizacion(jsonb),
  public.guardar_cotizacion(jsonb),
  public.cambiar_cotizacion(bigint, text),
  public.archivar_cotizacion_pdf(bigint, text),
  public.confirmar_venta(bigint, numeric),
  public.registrar_venta_directa(jsonb),
  public.registrar_pago(bigint, numeric, text, text),
  public.registrar_abono(jsonb),
  public.anular_abono(bigint, text),
  public.agregar_items_venta(jsonb),
  public.archivar_recibo_pdf(jsonb)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.registrar_solicitud_interna(bigint, jsonb),
  public.guardar_seguimiento(jsonb),
  public.completar_seguimiento(bigint),
  public.previsualizar_cotizacion(jsonb),
  public.guardar_cotizacion(jsonb),
  public.cambiar_cotizacion(bigint, text),
  public.archivar_cotizacion_pdf(bigint, text),
  public.confirmar_venta(bigint, numeric),
  public.registrar_venta_directa(jsonb),
  public.registrar_pago(bigint, numeric, text, text),
  public.registrar_abono(jsonb),
  public.anular_abono(bigint, text),
  public.agregar_items_venta(jsonb),
  public.archivar_recibo_pdf(jsonb)
TO authenticated;

-- Bucket de imágenes públicas (escritura/borrado exclusivo ADMIN) y bucket privado de comprobantes de pago
INSERT INTO storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('maquinas', 'maquinas', true, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']),
  ('comprobantes', 'comprobantes', false, 8388608, ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
ON CONFLICT (id) DO UPDATE SET public = EXCLUDED.public, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS fitgear_admin_storage_insert ON storage.objects;
DROP POLICY IF EXISTS fitgear_admin_storage_delete ON storage.objects;
DROP POLICY IF EXISTS fitgear_admin_comprobantes_select ON storage.objects;
DROP POLICY IF EXISTS fitgear_admin_comprobantes_insert ON storage.objects;
DROP POLICY IF EXISTS fitgear_admin_comprobantes_delete ON storage.objects;
DROP POLICY IF EXISTS fitgear_storage_guardia_select ON storage.objects;
DROP POLICY IF EXISTS fitgear_storage_guardia_insert ON storage.objects;
DROP POLICY IF EXISTS fitgear_storage_guardia_update ON storage.objects;
DROP POLICY IF EXISTS fitgear_storage_guardia_delete ON storage.objects;

CREATE POLICY fitgear_admin_storage_insert ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'maquinas' AND (SELECT public.es_admin()));
CREATE POLICY fitgear_admin_storage_delete ON storage.objects FOR DELETE TO authenticated USING (bucket_id = 'maquinas' AND (SELECT public.es_admin()));
CREATE POLICY fitgear_admin_comprobantes_select ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'comprobantes' AND (SELECT public.es_admin()));
CREATE POLICY fitgear_admin_comprobantes_insert ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'comprobantes' AND (SELECT public.es_admin()));
CREATE POLICY fitgear_admin_comprobantes_delete ON storage.objects FOR DELETE TO authenticated USING (bucket_id = 'comprobantes' AND (SELECT public.es_admin()));
CREATE POLICY fitgear_storage_guardia_select ON storage.objects AS RESTRICTIVE FOR SELECT TO PUBLIC USING (bucket_id <> 'comprobantes' OR (SELECT public.es_admin()));
CREATE POLICY fitgear_storage_guardia_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO PUBLIC WITH CHECK (bucket_id NOT IN ('maquinas', 'comprobantes') OR (SELECT public.es_admin()));
CREATE POLICY fitgear_storage_guardia_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO PUBLIC USING (bucket_id NOT IN ('maquinas', 'comprobantes') OR (SELECT public.es_admin())) WITH CHECK (bucket_id NOT IN ('maquinas', 'comprobantes') OR (SELECT public.es_admin()));
CREATE POLICY fitgear_storage_guardia_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO PUBLIC USING (bucket_id NOT IN ('maquinas', 'comprobantes') OR (SELECT public.es_admin()));

-- ============================================================================
-- 6. ÍNDICES DE RENDIMIENTO (23 índices)
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_productos_publicados_orden ON public.productos (creado_en DESC, id DESC) WHERE publicado = true;
CREATE INDEX IF NOT EXISTS idx_solicitudes_fecha ON public.solicitudes (creado_en DESC);
CREATE INDEX IF NOT EXISTS idx_solicitud_productos_id ON public.solicitud_productos (producto_id);
CREATE INDEX IF NOT EXISTS fitgear_solicitudes_contacto_fecha ON public.solicitudes (public.fitgear_telefono(telefono), creado_en DESC);
CREATE INDEX IF NOT EXISTS fitgear_solicitudes_cliente ON public.solicitudes (cliente_id, creado_en DESC);
CREATE INDEX IF NOT EXISTS fitgear_seguimientos_cliente ON public.seguimientos (cliente_id, fecha DESC);
CREATE INDEX IF NOT EXISTS fitgear_seguimientos_fecha ON public.seguimientos (siguiente_contacto) WHERE NOT completado;
CREATE INDEX IF NOT EXISTS idx_seguimientos_solicitud ON public.seguimientos (solicitud_id) WHERE solicitud_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS fitgear_cotizaciones_cliente ON public.cotizaciones (cliente_id);
CREATE INDEX IF NOT EXISTS idx_cotizaciones_solicitud ON public.cotizaciones (solicitud_id);
CREATE INDEX IF NOT EXISTS idx_cotizaciones_revision_de ON public.cotizaciones (revision_de) WHERE revision_de IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cotizacion_eventos_cotizacion ON public.cotizacion_eventos (cotizacion_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_cotizacion_reintentos_cotizacion ON public.cotizacion_reintentos (cotizacion_id);
DROP INDEX IF EXISTS public.fitgear_un_pedido_por_solicitud;
CREATE UNIQUE INDEX IF NOT EXISTS fitgear_un_pedido_por_solicitud ON public.ventas (solicitud_id) WHERE solicitud_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ventas_numero_recibo ON public.ventas (numero_recibo) WHERE numero_recibo IS NOT NULL;
CREATE INDEX IF NOT EXISTS fitgear_ventas_cliente ON public.ventas (cliente_id);
CREATE INDEX IF NOT EXISTS fitgear_pagos_venta ON public.pagos (venta_id, fecha ASC, id ASC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pagos_clave_idempotencia ON public.pagos (clave_idempotencia) WHERE clave_idempotencia IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_venta_recibos_version ON public.venta_recibos (venta_id, version) WHERE tipo = 'acumulativo';
CREATE INDEX IF NOT EXISTS idx_venta_recibos_venta ON public.venta_recibos (venta_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_venta_modificaciones_venta ON public.venta_modificaciones (venta_id, id DESC);
CREATE INDEX IF NOT EXISTS fitgear_fuentes_cliente ON public.clientes_fuentes (cliente_id);
CREATE INDEX IF NOT EXISTS idx_auditoria_operaciones_fecha ON public.auditoria_operaciones (fecha DESC);

NOTIFY pgrst, 'reload schema';
COMMIT;
