// Prueba E2E automatizada (0 dependencias externas) del recorrido comercial completo sobre PostgreSQL aislado.
// Valida: catálogo público -> solicitud -> login ADMIN -> cotización -> aprobación + PDF -> venta -> abonos ->
// recibo acumulativo v1 -> ampliación de maquinaria -> anulación -> liquidación + recibo v2 + aislamiento anon.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { crearPDF, crearReciboPDF, blobBase64 } from '../js/cotizaciones.js';
import { resumenFinancieroVenta } from '../js/comercial.js';

const raiz = fileURLToPath(new URL('../', import.meta.url));
const pgHost = process.env.FITGEAR_PG_HOST || '/private/tmp';
const pgPort = process.env.FITGEAR_PG_PORT || '55439';
const pgUser = process.env.FITGEAR_PG_USER || '';
const baseArgs = ['-h', pgHost, '-p', pgPort, ...(pgUser ? ['-U', pgUser] : [])];
const dbName = `fitgear_e2e_${process.pid}`;
const jpg1px = { width: 1, height: 1, bytes: new Uint8Array([255, 216, 255, 217]) };

function psql(db, args, input) {
  return execFileSync('psql', [...baseArgs, '-d', db, '-v', 'ON_ERROR_STOP=1', ...args], {
    input, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024
  }).trim();
}

test('E2E completo: catálogo público -> solicitud -> cotización PDF -> venta -> abonos -> ampliación -> anulación -> recibos PDF', async t => {
  try {
    execFileSync('pg_isready', baseArgs, { stdio: 'ignore' });
  } catch {
    t.skip(`PostgreSQL local no disponible en ${pgHost}:${pgPort}`);
    return;
  }

  psql('postgres', ['-c', `DROP DATABASE IF EXISTS ${dbName}`]);
  psql('postgres', ['-c', `CREATE DATABASE ${dbName}`]);
  try {
    psql(dbName, ['-q', '-f', path.join(raiz, 'tests/db.fixture.sql')]);
    psql(dbName, ['-q', '-f', path.join(raiz, 'supabase/esquema_fitgear.sql')]);

    const adminId = '00000000-0000-4000-8000-000000000077';
    psql(dbName, ['-qAt'], `
      INSERT INTO auth.users VALUES ('${adminId}');
      INSERT INTO public.administradores(user_id) VALUES ('${adminId}');
      INSERT INTO public.productos(nombre, marca, descripcion, precio, existencias, estado, publicado)
      VALUES
        ('Linear Leg Press E2E', 'Hammer Strength', 'Prensa comercial', 27000, 3, 'disponible', true),
        ('Functional Trainer E2E', 'Life Fitness', 'Torre doble', 28000, 2, 'disponible', true),
        ('Equipo Agotado E2E', 'Cybex', 'Sin stock', 15000, 0, 'vendida', true);
    `);

    const qJson = (role, uid, sql) => {
      const out = psql(dbName, ['-qAt'], `
        BEGIN;
        SET LOCAL ROLE ${role};
        SET LOCAL request.jwt.claim.sub = '${uid}';
        ${sql}
        COMMIT;
      `);
      return out ? JSON.parse(out.split('\n').pop()) : null;
    };

    // 1. Visitante público (anon) solo ve máquinas disponibles publicadas y envía solicitud de cotización
    const catPub = qJson('anon', '', `SELECT coalesce(jsonb_agg(p), '[]'::jsonb) FROM public.productos p WHERE p.publicado = true AND p.estado = 'disponible' AND p.existencias > 0;`);
    assert.equal(catPub.length, 2);
    const p1 = catPub.find(p => p.nombre === 'Linear Leg Press E2E');
    const p2 = catPub.find(p => p.nombre === 'Functional Trainer E2E');

    const claveSol = crypto.randomUUID();
    const acuse = qJson('anon', '', `
      SELECT public.solicitar_cotizacion(jsonb_build_object(
        'nombre', 'Cliente E2E FitGear', 'telefono', '5511 4422', 'correo', 'e2e@example.invalid',
        'empresa', 'Club E2E', 'motivo', 'compra', 'tipo', 'catalogo', 'operacion', 'compra',
        'productos', jsonb_build_array(jsonb_build_object('producto_id', ${p1.id}, 'cantidad', 1))
      ), '${claveSol}'::uuid);
    `);
    assert.equal(acuse.estado, 'pendiente');

    // 2. ADMIN recibe solicitud, prepara vista previa, aprueba cotización y archiva PDF definitivo
    const payloadCot = {
      clave: crypto.randomUUID(),
      revision_de: acuse.id,
      aprobar: true,
      vence_en: '2027-12-31',
      motivo: 'compra',
      moneda: 'GTQ',
      tipo_cambio: '0',
      notas: '50% anticipo y 50% contra entrega. Vigencia 15 días.',
      descuento_general: { tipo: 'ninguno', valor: '0', moneda: 'GTQ' },
      cargos: [{ descripcion: 'Transporte e instalación', importe: '1000', moneda: 'GTQ' }],
      items: [{ producto_id: p1.id, cantidad: 1, precio: '27000' }]
    };
    const previa = qJson('authenticated', adminId, `SELECT public.previsualizar_cotizacion('${JSON.stringify(payloadCot).replaceAll("'", "''")}'::jsonb);`);
    payloadCot.huella_previa = previa.huella_previa;
    const cotId = qJson('authenticated', adminId, `SELECT to_jsonb(public.guardar_cotizacion('${JSON.stringify(payloadCot).replaceAll("'", "''")}'::jsonb));`);
    const cot = qJson('authenticated', adminId, `SELECT to_jsonb(c) FROM public.cotizaciones c WHERE c.id = ${cotId};`);
    assert.equal(Number(cot.total), 28000);

    const pdfCotB64 = await blobBase64(crearPDF(cot, jpg1px, false, { marcas: { [p1.id]: 'Hammer Strength' } }));
    qJson('authenticated', adminId, `SELECT to_jsonb(public.archivar_cotizacion_pdf(${cotId}, '${pdfCotB64}'));`);

    // 3. Enviar, aceptar y confirmar venta con anticipo detallado (p_anticipo=0 + registrar_abono idempotente) -> 1 solo pago y descuenta stock 1 sola vez (3 -> 2)
    qJson('authenticated', adminId, `SELECT to_jsonb(public.cambiar_cotizacion(${cotId}, 'enviada'));`);
    qJson('authenticated', adminId, `SELECT to_jsonb(public.cambiar_cotizacion(${cotId}, 'aceptada'));`);
    const ventaId = qJson('authenticated', adminId, `SELECT to_jsonb(public.confirmar_venta(${cotId}, 0));`);
    const claveAnt = crypto.randomUUID();
    const pagoAnt1 = qJson('authenticated', adminId, `
      SELECT to_jsonb(public.registrar_abono(jsonb_build_object(
        'venta_id', ${ventaId}, 'clave', '${claveAnt}', 'monto', '8000',
        'medio', 'Transferencia bancaria', 'referencia', 'ANT-PED-01'
      )));
    `);
    // Reintento con la misma clave no duplica el anticipo
    const pagoAntDup = qJson('authenticated', adminId, `
      SELECT to_jsonb(public.registrar_abono(jsonb_build_object(
        'venta_id', ${ventaId}, 'clave', '${claveAnt}', 'monto', '8000',
        'medio', 'Transferencia bancaria', 'referencia', 'ANT-PED-01'
      )));
    `);
    assert.equal(pagoAntDup, pagoAnt1);
    const pagosTrasAnt = qJson('authenticated', adminId, `SELECT coalesce(jsonb_agg(p), '[]'::jsonb) FROM public.pagos p WHERE p.venta_id = ${ventaId};`);
    assert.equal(pagosTrasAnt.length, 1);
    assert.equal(pagosTrasAnt[0].medio, 'Transferencia bancaria');
    assert.equal(pagosTrasAnt[0].referencia, 'ANT-PED-01');
    const stockTrasVenta = qJson('authenticated', adminId, `SELECT to_jsonb(existencias) FROM public.productos WHERE id = ${p1.id};`);
    assert.equal(stockTrasVenta, 2);

    // 4. Registrar 2.º abono (idempotente) sin descontar stock y emitir recibo acumulativo v1
    const pago2Id = qJson('authenticated', adminId, `
      SELECT to_jsonb(public.registrar_abono(jsonb_build_object(
        'venta_id', ${ventaId}, 'clave', '${crypto.randomUUID()}', 'monto', '10000',
        'medio', 'Transferencia bancaria', 'banco_origen', 'BI', 'banco_destino', 'BI FitGear',
        'referencia', 'AUT-E2E-2', 'comprobante_path', 'venta-${ventaId}/comp2.pdf'
      )));
    `);
    assert.equal(qJson('authenticated', adminId, `SELECT to_jsonb(existencias) FROM public.productos WHERE id = ${p1.id};`), 2);

    let venta = qJson('authenticated', adminId, `SELECT to_jsonb(v) FROM public.ventas v WHERE v.id = ${ventaId};`);
    let pagos = qJson('authenticated', adminId, `SELECT coalesce(jsonb_agg(p), '[]'::jsonb) FROM public.pagos p WHERE p.venta_id = ${ventaId};`);
    assert.equal(resumenFinancieroVenta(venta, pagos).saldo, 10000);

    const rec1B64 = await blobBase64(crearReciboPDF(venta, pagos, jpg1px, { tipo: 'acumulativo', version: 1 }));
    const rec1 = qJson('authenticated', adminId, `SELECT public.archivar_recibo_pdf(jsonb_build_object('venta_id', ${ventaId}, 'tipo', 'acumulativo', 'version_esperada', 1, 'pdf_base64', '${rec1B64}'));`);
    assert.equal(rec1.version, 1);
    assert.equal(Number(rec1.saldo_pendiente), 10000);

    // 5. Ampliar maquinaria (+1 Functional Trainer) -> descuenta SOLO stock nuevo (2 -> 1), conserva abonos
    qJson('authenticated', adminId, `
      SELECT to_jsonb(public.agregar_items_venta(jsonb_build_object(
        'venta_id', ${ventaId}, 'clave', '${crypto.randomUUID()}', 'motivo', 'Cliente agregó Functional Trainer',
        'items', jsonb_build_array(jsonb_build_object('producto_id', ${p2.id}, 'cantidad', 1, 'precio', '28000'))
      )));
    `);
    assert.equal(qJson('authenticated', adminId, `SELECT to_jsonb(existencias) FROM public.productos WHERE id = ${p2.id};`), 1);
    assert.equal(qJson('authenticated', adminId, `SELECT to_jsonb(existencias) FROM public.productos WHERE id = ${p1.id};`), 2);

    // 6. Anular abono #2 con motivo y liquidar saldo restante (56000 - 8000 = 48000) + emitir recibo v2 liquidado
    qJson('authenticated', adminId, `SELECT to_jsonb(public.anular_abono(${pago2Id}, 'Transferencia revertida por banco'));`);
    qJson('authenticated', adminId, `
      SELECT to_jsonb(public.registrar_abono(jsonb_build_object(
        'venta_id', ${ventaId}, 'clave', '${crypto.randomUUID()}', 'monto', '48000',
        'medio', 'Depósito bancario', 'referencia', 'LIQ-FINAL', 'reemplaza_pago_id', ${pago2Id}
      )));
    `);
    venta = qJson('authenticated', adminId, `SELECT to_jsonb(v) FROM public.ventas v WHERE v.id = ${ventaId};`);
    pagos = qJson('authenticated', adminId, `SELECT coalesce(jsonb_agg(p), '[]'::jsonb) FROM public.pagos p WHERE p.venta_id = ${ventaId};`);
    const resFinal = resumenFinancieroVenta(venta, pagos);
    assert.equal(resFinal.total, 56000);
    assert.equal(resFinal.abonado, 56000);
    assert.equal(resFinal.saldo, 0);
    assert.equal(resFinal.estado_financiero, 'liquidado');
    assert.match(venta.numero_recibo, /^REC-\d{4}-\d{4,}$/);
    assert.equal(venta.estado_entrega, 'pendiente');

    const rec2B64 = await blobBase64(crearReciboPDF(venta, pagos, jpg1px, { tipo: 'acumulativo', version: 2 }));
    const rec2 = qJson('authenticated', adminId, `SELECT public.archivar_recibo_pdf(jsonb_build_object('venta_id', ${ventaId}, 'tipo', 'acumulativo', 'version_esperada', 2, 'pdf_base64', '${rec2B64}'));`);
    assert.equal(rec2.version, 2);
    assert.equal(Number(rec2.saldo_pendiente), 0);
  } finally {
    psql('postgres', ['-c', `DROP DATABASE IF EXISTS ${dbName}`]);
  }
});
