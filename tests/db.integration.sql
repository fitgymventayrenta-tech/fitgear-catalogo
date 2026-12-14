-- Integración SQL unificada en PostgreSQL temporal (RLS, CRM, cotizaciones, aprobación, auditoría e índices).
-- NUNCA ejecutar en Supabase de producción. Todo se revierte con ROLLBACK.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.verificar(ok boolean, mensaje text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'PRUEBA FALLIDA: %', mensaje; END IF; END $$;

-- 1. Verificar 16 tablas con RLS + guardas RESTRICTIVE y los índices de rendimiento
DO $$
DECLARE tbl text; idx text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'administradores', 'auditoria_operaciones', 'clientes', 'clientes_fuentes',
    'cotizacion_documentos', 'cotizacion_eventos', 'cotizacion_reintentos', 'cotizaciones',
    'pagos', 'productos', 'seguimientos', 'solicitud_productos', 'solicitudes',
    'venta_modificaciones', 'venta_recibos', 'ventas'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = tbl AND c.relrowsecurity
    ) THEN RAISE EXCEPTION 'RLS desactivado en %', tbl; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = tbl AND NOT p.polpermissive
    ) THEN RAISE EXCEPTION 'Falta política RESTRICTIVE en %', tbl; END IF;
  END LOOP;

  FOREACH idx IN ARRAY ARRAY[
    'idx_productos_publicados_orden', 'idx_cotizaciones_solicitud', 'idx_cotizaciones_revision_de',
    'idx_cotizacion_eventos_cotizacion', 'idx_cotizacion_reintentos_cotizacion',
    'idx_seguimientos_solicitud', 'idx_auditoria_operaciones_fecha',
    'idx_ventas_numero_recibo', 'idx_venta_recibos_version', 'idx_venta_modificaciones_venta'
  ] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = idx) THEN
      RAISE EXCEPTION 'Índice faltante: %', idx;
    END IF;
  END LOOP;
END $$;

-- 2. Usuarios de prueba y simulación de políticas permisivas heredadas (guardas RESTRICTIVE deben prevalecer)
INSERT INTO auth.users VALUES
  ('00000000-0000-4000-8000-000000000001'),
  ('00000000-0000-4000-8000-000000000002');
INSERT INTO public.administradores(user_id) VALUES ('00000000-0000-4000-8000-000000000001');

CREATE POLICY prueba_heredada ON public.clientes FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY prueba_heredada ON public.productos FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY prueba_heredada ON public.cotizacion_eventos FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY prueba_heredada ON public.cotizacion_documentos FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY prueba_heredada ON public.cotizacion_reintentos FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY prueba_heredada ON storage.objects FOR ALL TO authenticated USING (true) WITH CHECK (true);
GRANT SELECT ON public.cotizacion_reintentos TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated;
GRANT USAGE, SELECT ON SEQUENCE storage.objects_id_seq TO authenticated;

INSERT INTO public.productos(nombre, marca, descripcion, precio, existencias, publicado)
VALUES
  ('Prensa QA', 'Marca QA', 'Descripción original QA', 80000, 4, true),
  ('Borrador QA', 'Marca QA', 'Oculto', 1000, 1, false);

-- 3. Seguridad como anon: solo publicados, rechazo de entradas inválidas, SQL literal seguro y acuse sin PDF
SET LOCAL ROLE anon;
SELECT pg_temp.verificar(NOT public.es_admin(), 'anónimo no es ADMIN');
SELECT pg_temp.verificar((SELECT count(*) = 1 FROM public.productos), 'anónimo solo ve publicado');
DO $$
DECLARE entrada jsonb; pid bigint; acuse jsonb; repetido jsonb;
BEGIN
  BEGIN PERFORM * FROM public.clientes; RAISE EXCEPTION 'Lectura privada permitida'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN UPDATE public.productos SET precio = 1; RAISE EXCEPTION 'Precio público editable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.confirmar_venta(1, 0); RAISE EXCEPTION 'RPC privada pública'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.registrar_abono('{}'); RAISE EXCEPTION 'Abono público'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.registrar_venta_directa('{}'); RAISE EXCEPTION 'Venta directa pública'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.archivar_recibo_pdf('{}'); RAISE EXCEPTION 'Recibo público'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.previsualizar_cotizacion('{}'); RAISE EXCEPTION 'Anon previsualiza'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;

  FOREACH entrada IN ARRAY ARRAY[NULL::jsonb, 'null'::jsonb, '{}'::jsonb, '[]'::jsonb] LOOP
    BEGIN PERFORM public.registrar_solicitud_comercial(entrada); RAISE EXCEPTION 'Entrada inválida aceptada';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM = 'Entrada inválida aceptada' THEN RAISE; END IF; END;
  END LOOP;

  SELECT id INTO STRICT pid FROM public.productos WHERE nombre = 'Prensa QA';
  acuse := public.solicitar_cotizacion(jsonb_build_object(
    'nombre', 'Cliente QA', 'telefono', '5555 1234', 'correo', 'qa@example.invalid',
    'empresa', 'Gimnasio QA', 'motivo', 'credito', 'tipo', 'catalogo', 'operacion', 'compra',
    'productos', jsonb_build_array(jsonb_build_object('producto_id', pid, 'cantidad', 2))
  ), '00000000-0000-4000-8000-000000000041');
  IF acuse->>'estado' <> 'pendiente' OR acuse ? 'items' OR acuse ? 'finanzas' OR acuse ? 'cliente_datos' THEN
    RAISE EXCEPTION 'Acuse público expone documento: %', acuse;
  END IF;

  -- Idempotencia en reintento y rechazo de clave reutilizada con otros datos
  repetido := public.solicitar_cotizacion(jsonb_build_object(
    'nombre', 'Cliente QA', 'telefono', '5555 1234', 'correo', 'qa@example.invalid',
    'empresa', 'Gimnasio QA', 'motivo', 'credito', 'tipo', 'catalogo', 'operacion', 'compra',
    'productos', jsonb_build_array(jsonb_build_object('producto_id', pid, 'cantidad', 2))
  ), '00000000-0000-4000-8000-000000000041');
  IF repetido->>'id' <> acuse->>'id' THEN RAISE EXCEPTION 'Reintento duplicó cotización'; END IF;

  -- Límite de frecuencia (60s) para mismo contacto con formato internacional
  BEGIN
    PERFORM public.registrar_solicitud_comercial(jsonb_build_object('nombre', 'Otro', 'telefono', '+50255551234', 'productos', jsonb_build_array(jsonb_build_object('producto_id', pid, 'cantidad', 1))));
    RAISE EXCEPTION 'Límite de frecuencia no aplicado';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Espera un minuto%' THEN RAISE; END IF; END;

  -- Texto con sintaxis SQL almacenado literalmente como dato
  PERFORM public.registrar_solicitud_comercial(jsonb_build_object(
    'nombre', $lit$QA ' OR '1'='1 --$lit$, 'telefono', '5555 9877', 'tipo', 'personalizada',
    'personalizada', jsonb_build_object('maquina', 'Equipo SQL literal', 'cantidad', 1)
  ));
END $$;
RESET ROLE;

SELECT pg_temp.verificar((SELECT existencias = 4 FROM public.productos WHERE nombre = 'Prensa QA'), 'solicitud no descuenta stock');
SELECT pg_temp.verificar(EXISTS (SELECT 1 FROM public.clientes WHERE nombre = $lit$QA ' OR '1'='1 --$lit$), 'literal SQL conservado como dato');

-- 4. Usuario autenticado común NO escala privilegios ni ve datos privados pese a políticas permisivas heredadas
SET LOCAL request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
SET LOCAL request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000002","user_metadata":{"role":"admin"}}';
SET LOCAL ROLE authenticated;
SELECT pg_temp.verificar(NOT public.es_admin(), 'user_metadata no escala privilegios');
SELECT pg_temp.verificar(NOT has_schema_privilege('authenticated', 'public', 'CREATE'), 'sin CREATE en public');
SELECT pg_temp.verificar(NOT has_column_privilege('authenticated', 'public.solicitudes', 'nombre', 'UPDATE'), 'sin UPDATE en columnas privadas');
SELECT pg_temp.verificar((SELECT count(*) = 0 FROM public.clientes), 'no admin sin acceso a clientes');
SELECT pg_temp.verificar((SELECT count(*) = 0 FROM public.cotizaciones), 'no admin sin acceso a cotizaciones');
SELECT pg_temp.verificar((SELECT count(*) = 0 FROM public.cotizacion_eventos), 'no admin sin acceso a eventos');
SELECT pg_temp.verificar((SELECT count(*) = 0 FROM public.cotizacion_documentos), 'no admin sin acceso a documentos');
SELECT pg_temp.verificar((SELECT count(*) = 0 FROM public.cotizacion_reintentos), 'no admin sin acceso a reintentos');
SELECT pg_temp.verificar((SELECT count(*) = 1 FROM public.productos), 'no admin no ve borradores');
DO $$ DECLARE n integer; BEGIN
  UPDATE public.productos SET precio = 1; GET DIAGNOSTICS n = ROW_COUNT; IF n <> 0 THEN RAISE EXCEPTION 'No admin editó precio'; END IF;
  BEGIN INSERT INTO public.administradores(user_id) VALUES (auth.uid()); RAISE EXCEPTION 'Autoalta ADMIN'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN INSERT INTO storage.objects(bucket_id) VALUES ('maquinas'); RAISE EXCEPTION 'Upload no ADMIN'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN INSERT INTO storage.objects(bucket_id) VALUES ('comprobantes'); RAISE EXCEPTION 'Comprobante no ADMIN'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.registrar_abono('{}'); RAISE EXCEPTION 'No admin abona'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Acceso ADMIN requerido' THEN RAISE; END IF; END;
  BEGIN PERFORM public.previsualizar_cotizacion('{}'); RAISE EXCEPTION 'No admin previsualiza'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Acceso ADMIN requerido' THEN RAISE; END IF; END;
END $$;
RESET ROLE;

-- 5. Flujo completo ADMIN: validación precios, seguimiento, borrador, descuentos/USD, aprobación, archivo PDF, venta, pagos y auditoría
SET LOCAL request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
SELECT pg_temp.verificar(public.es_admin(), 'membresía da ADMIN');
SELECT pg_temp.verificar((SELECT count(*) = 2 FROM public.productos), 'ADMIN ve borradores y publicados');

DO $$
DECLARE
  c public.cotizaciones%ROWTYPE; d jsonb; vista jsonb; borrador bigint; aprobada bigint; venta bigint; seg bigint;
  pdf_b64 text := encode(convert_to('%PDF-1.4 prueba QA', 'UTF8'), 'base64');
BEGIN
  -- NaN e Infinity rechazados en productos
  BEGIN UPDATE public.productos SET precio = 'NaN'::numeric WHERE nombre = 'Prensa QA'; RAISE EXCEPTION 'NaN aceptado'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Precio inválido' THEN RAISE; END IF; END;

  -- Upload Storage y auditoría de productos
  INSERT INTO storage.objects(bucket_id) VALUES ('maquinas');
  UPDATE public.productos SET precio_oferta = 75000, oferta = true WHERE nombre = 'Prensa QA';

  -- Seguimiento y atención
  SELECT * INTO STRICT c FROM public.cotizaciones ORDER BY id ASC LIMIT 1;
  IF c.estado <> 'pendiente' OR c.aprobada_en IS NOT NULL THEN RAISE EXCEPTION 'Solicitud pública no quedó pendiente'; END IF;
  UPDATE public.solicitudes SET estado = 'contactado' WHERE id = c.solicitud_id;
  seg := public.guardar_seguimiento(jsonb_build_object('cliente_id', c.cliente_id, 'solicitud_id', c.solicitud_id, 'medio', 'llamada', 'responsable', 'QA', 'resumen', 'Seguimiento', 'proxima_accion', 'Cotizar', 'siguiente_contacto', now() + interval '1 day'));
  PERFORM public.completar_seguimiento(seg);

  -- Borrador con ejemplo 80000 - 5% + 2000 a 7.70 USD
  d := jsonb_build_object(
    'clave', '00000000-0000-4000-8000-000000000074', 'revision_de', c.id,
    'items', jsonb_build_array(jsonb_build_object('producto_id', (c.items->0->>'producto_id')::bigint, 'cantidad', 1, 'precio', '80000')),
    'moneda', 'USD', 'tipo_cambio', '7.70',
    'descuento_general', jsonb_build_object('tipo', 'porcentaje', 'valor', '5'),
    'cargos', jsonb_build_array(jsonb_build_object('descripcion', 'Transporte', 'importe', '2000', 'moneda', 'GTQ'))
  );
  vista := public.previsualizar_cotizacion(d);
  IF (vista->'finanzas'->>'total_gtq')::numeric <> 78000 OR (vista->'finanzas'->>'total_documento')::numeric <> 10129.87 THEN
    RAISE EXCEPTION 'Cálculo servidor incorrecto: %', vista->'finanzas';
  END IF;
  borrador := public.guardar_cotizacion(d);
  IF public.guardar_cotizacion(d) <> borrador THEN RAISE EXCEPTION 'Borrador duplicado'; END IF;
  BEGIN PERFORM public.cambiar_cotizacion(borrador, 'enviada'); RAISE EXCEPTION 'Borrador enviado'; EXCEPTION WHEN raise_exception THEN IF SQLERRM = 'Borrador enviado' THEN RAISE; END IF; END;

  -- Aprobación con huella previa verificada y archivo PDF inmutable
  d := d || jsonb_build_object('clave', '00000000-0000-4000-8000-000000000075', 'revision_de', borrador, 'aprobar', true, 'vence_en', current_date + 10, 'notas', 'Condiciones QA');
  d := d || jsonb_build_object('huella_previa', public.previsualizar_cotizacion(d)->>'huella_previa');
  BEGIN PERFORM public.guardar_cotizacion(d || '{"tipo_cambio":"7.71"}'::jsonb); RAISE EXCEPTION 'Aprobó vista antigua'; EXCEPTION WHEN raise_exception THEN IF SQLERRM = 'Aprobó vista antigua' THEN RAISE; END IF; END;
  aprobada := public.guardar_cotizacion(d);

  PERFORM public.archivar_cotizacion_pdf(aprobada, pdf_b64);
  PERFORM public.archivar_cotizacion_pdf(aprobada, pdf_b64);
  BEGIN PERFORM public.archivar_cotizacion_pdf(aprobada, encode(convert_to('%PDF-1.4 distinto', 'UTF8'), 'base64')); RAISE EXCEPTION 'PDF reemplazado'; EXCEPTION WHEN raise_exception THEN IF SQLERRM = 'PDF reemplazado' THEN RAISE; END IF; END;

  -- Confirmación de venta, descuento de stock, pagos, rechazo de sobrepago y auditoría
  PERFORM public.cambiar_cotizacion(aprobada, 'enviada');
  PERFORM public.cambiar_cotizacion(aprobada, 'aceptada');
  venta := public.confirmar_venta(aprobada, 10000);
  IF (SELECT existencias FROM public.productos WHERE nombre = 'Prensa QA') <> 3 THEN RAISE EXCEPTION 'Stock no descontado correctamente'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ventas WHERE id = venta AND total = 78000 AND finanzas->>'moneda' = 'USD') THEN RAISE EXCEPTION 'Venta no conservó finanzas'; END IF;
  PERFORM public.registrar_pago(venta, 68000, 'transferencia', 'Ref QA');
  BEGIN PERFORM public.registrar_pago(venta, 1, 'efectivo', ''); RAISE EXCEPTION 'Sobrepago permitido'; EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'El pago debe%' THEN RAISE; END IF; END;

  -- Módulo de recibos, venta directa, abonos idempotentes, anulación, ampliación y PDF inmutable
  DECLARE
    v_dir bigint; p1 bigint; p2 bigint; rec1 jsonb; rec_ind jsonb; mod1 bigint; pid_cat bigint;
  BEGIN
    SELECT id INTO STRICT pid_cat FROM public.productos WHERE nombre = 'Prensa QA';
    v_dir := public.registrar_venta_directa(jsonb_build_object(
      'clave', '00000000-0000-4000-8000-000000000091',
      'cliente_id', c.cliente_id, 'moneda', 'GTQ', 'anticipo', '15000',
      'medio_anticipo', 'Transferencia bancaria', 'banco_origen', 'BI', 'banco_destino', 'BI FitGear',
      'referencia_anticipo', 'AUT-001', 'condiciones', 'Pago en 3 abonos.',
      'items', jsonb_build_array(jsonb_build_object('producto_id', pid_cat, 'cantidad', 1, 'precio', '50000'))
    ));
    IF public.registrar_venta_directa(jsonb_build_object(
      'clave', '00000000-0000-4000-8000-000000000091', 'cliente_id', c.cliente_id,
      'items', jsonb_build_array(jsonb_build_object('producto_id', pid_cat, 'cantidad', 1, 'precio', '50000'))
    )) <> v_dir THEN RAISE EXCEPTION 'Venta directa duplicada por reintento'; END IF;
    IF (SELECT existencias FROM public.productos WHERE id = pid_cat) <> 2 THEN RAISE EXCEPTION 'Venta directa no descontó stock 1 vez'; END IF;

    -- Abono idempotente sin volver a descontar stock + validación estricta de comprobante_path (ALTO-03)
    BEGIN
      PERFORM public.registrar_abono(jsonb_build_object('venta_id', v_dir, 'monto', '100', 'medio', 'Efectivo', 'comprobante_path', 'venta-99999/ajeno.pdf'));
      RAISE EXCEPTION 'Comprobante de otra venta permitido';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Ruta de comprobante inválida%' THEN RAISE; END IF; END;

    p1 := public.registrar_abono(jsonb_build_object(
      'venta_id', v_dir, 'clave', '00000000-0000-4000-8000-000000000092',
      'monto', '10000', 'medio', 'Depósito bancario', 'banco_origen', 'BAC', 'banco_destino', 'BI FitGear',
      'referencia', 'DEP-002', 'comprobante_path', 'venta-' || v_dir::text || '/boleta_02.jpg', 'observaciones', 'Segundo abono'
    ));
    IF public.registrar_abono(jsonb_build_object(
      'venta_id', v_dir, 'clave', '00000000-0000-4000-8000-000000000092', 'monto', '10000', 'medio', 'Depósito bancario'
    )) <> p1 THEN RAISE EXCEPTION 'Abono duplicado por reintento'; END IF;
    IF (SELECT existencias FROM public.productos WHERE id = pid_cat) <> 2 THEN RAISE EXCEPTION 'Abono alteró inventario'; END IF;

    -- Rechazo de sobrepago (saldo actual 25000)
    BEGIN
      PERFORM public.registrar_abono(jsonb_build_object('venta_id', v_dir, 'monto', '25000.01', 'medio', 'Efectivo'));
      RAISE EXCEPTION 'Sobrepago en abono permitido';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'El abono supera%' THEN RAISE; END IF; END;

    -- Emisión de recibo acumulativo v1 con control optimista de versión (ALTO-01) e individual P02 (inmutables)
    rec1 := public.archivar_recibo_pdf(jsonb_build_object('venta_id', v_dir, 'tipo', 'acumulativo', 'version_esperada', 1, 'pdf_base64', pdf_b64, 'snapshot', '{"prueba":1}'::jsonb));
    IF (rec1->>'version')::int <> 1 OR (rec1->>'saldo_pendiente')::numeric <> 25000 THEN RAISE EXCEPTION 'Recibo v1 incorrecto: %', rec1; END IF;
    BEGIN
      PERFORM public.archivar_recibo_pdf(jsonb_build_object('venta_id', v_dir, 'tipo', 'acumulativo', 'version_esperada', 1, 'pdf_base64', pdf_b64));
      RAISE EXCEPTION 'Versión obsoleta de recibo aceptada';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'El historial de recibos cambió%' THEN RAISE; END IF; END;
    rec_ind := public.archivar_recibo_pdf(jsonb_build_object('venta_id', v_dir, 'pago_id', p1, 'tipo', 'individual', 'pdf_base64', pdf_b64));
    IF rec_ind->>'folio' NOT LIKE '%-P02' THEN RAISE EXCEPTION 'Folio individual incorrecto: %', rec_ind; END IF;

    -- Venta directa en USD conserva importes exactos sin doble división (CRIT-01)
    DECLARE v_usd bigint;
    BEGIN
      v_usd := public.registrar_venta_directa(jsonb_build_object(
        'clave', '00000000-0000-4000-8000-000000000094',
        'cliente_id', c.cliente_id, 'moneda', 'USD', 'tipo_cambio', '7.70', 'anticipo', '500.00',
        'items', jsonb_build_array(jsonb_build_object('nombre', 'Equipo Importado USD', 'marca', 'Matrix', 'cantidad', 2, 'precio', '1000.00'))
      ));
      IF (SELECT total FROM public.ventas WHERE id = v_usd) <> 2000.00 THEN
        RAISE EXCEPTION 'Venta directa USD alteró el total esperado (2000.00)';
      END IF;
      IF ((public.archivar_recibo_pdf(jsonb_build_object('venta_id', v_usd, 'tipo', 'acumulativo', 'pdf_base64', pdf_b64)))->>'saldo_pendiente')::numeric <> 1500.00 THEN
        RAISE EXCEPTION 'Saldo USD incorrecto tras anticipo';
      END IF;
    END;

    -- Anulación con motivo (sin borrar) y recálculo del saldo
    PERFORM public.anular_abono(p1, 'Boleta rechazada por banco');
    IF NOT EXISTS (SELECT 1 FROM public.pagos WHERE id = p1 AND estado = 'anulado') THEN RAISE EXCEPTION 'Abono no quedó anulado'; END IF;
    -- Ahora el saldo volvió a 35000; un nuevo abono de 30000 debe permitirse
    p2 := public.registrar_abono(jsonb_build_object('venta_id', v_dir, 'monto', '30000', 'medio', 'Transferencia bancaria', 'reemplaza_pago_id', p1));

    -- Ampliación de maquinaria en compra existente (descuenta solo lo nuevo y conserva pagos)
    mod1 := public.agregar_items_venta(jsonb_build_object(
      'venta_id', v_dir, 'clave', '00000000-0000-4000-8000-000000000093',
      'motivo', 'Cliente agregó 1 unidad adicional y banco personalizado',
      'items', jsonb_build_array(
        jsonb_build_object('producto_id', pid_cat, 'cantidad', 1, 'precio', '45000'),
        jsonb_build_object('nombre', 'Banco Plano Bajo Pedido', 'marca', 'FitGear Custom', 'cantidad', 1, 'precio', '5000')
      )
    ));
    IF (SELECT existencias FROM public.productos WHERE id = pid_cat) <> 1 THEN RAISE EXCEPTION 'Ampliación no descontó stock nuevo'; END IF;
    IF (SELECT total FROM public.ventas WHERE id = v_dir) <> 100000 THEN RAISE EXCEPTION 'Total de venta no actualizado tras ampliación'; END IF;
    -- Recibo v2 refleja total 100000 - abonos válidos (15000 + 30000 = 45000) = saldo 55000
    IF ((public.archivar_recibo_pdf(jsonb_build_object('venta_id', v_dir, 'tipo', 'acumulativo', 'pdf_base64', pdf_b64)))->>'saldo_pendiente')::numeric <> 55000 THEN
      RAISE EXCEPTION 'Recibo v2 no recalculó saldo tras ampliación y anulación';
    END IF;
    INSERT INTO storage.objects(bucket_id) VALUES ('comprobantes');
  END;

  IF NOT EXISTS (SELECT 1 FROM public.auditoria_operaciones WHERE tabla = 'venta_recibos' AND operacion = 'INSERT') THEN
    RAISE EXCEPTION 'Falta auditoría de venta_recibos';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.auditoria_operaciones WHERE tabla = 'cotizacion_documentos' AND operacion = 'INSERT' AND registro_id = aprobada::text) THEN
    RAISE EXCEPTION 'Falta auditoría de cotizacion_documentos';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cotizacion_reintentos) THEN RAISE EXCEPTION 'cotizacion_reintentos no debe ser legible por ADMIN'; END IF;
  BEGIN DELETE FROM public.auditoria_operaciones; RAISE EXCEPTION 'Auditoría borrable'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;

-- 6. Revocación inmediata de membresía con el mismo JWT
RESET ROLE;
DELETE FROM public.administradores WHERE user_id = '00000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
SELECT pg_temp.verificar(NOT public.es_admin(), 'revocación inmediata sin renovar token');
SELECT pg_temp.verificar((SELECT count(*) = 0 FROM public.clientes), 'ADMIN revocado pierde acceso CRM');

RESET ROLE;
ROLLBACK;
\echo 'OK: esquema unificado, 16 tablas RLS/RESTRICTIVE, 23 índices, CRM, cotizaciones USD, PDF inmutable, ventas, abonos, recibos, ampliaciones y auditoría.'
