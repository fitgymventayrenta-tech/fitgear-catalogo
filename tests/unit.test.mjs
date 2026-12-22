// Suite unificada de pruebas unitarias, seguridad, cotizaciones, PDF y cabeceras HTTP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { AdminModel } from '../admin/model.js';
import { AdminController, CONFIRMACION_VENTA_ATOMICA_ACTIVA, construirPayloadConfirmarVenta } from '../admin/controller.js';
import { AdminView } from '../admin/view.js';
import { CatalogoView, ProductoModel } from '../js/catalogo.js';
import {
  estadoAtencion,
  filtrarClientesSelector,
  formatoTotalesMoneda,
  indexarPorCliente,
  metricasComerciales,
  numeroALetras,
  precioCatalogoEnMoneda,
  precioProducto,
  preciosProducto,
  prioridadCatalogo,
  resumenCliente,
  resumenCuentasPorCobrar,
  resumenFinancieroVenta,
  validarPreciosProducto,
  validarSolicitudComercial
} from '../js/comercial.js';
import { crearClienteSupabase } from '../js/supabase.js';
import {
  calcularCotizacion,
  crearPDF,
  crearReciboPDF,
  estadoCotizacion,
  fichaMaquinaCotizacion,
  numeroCotizacion,
  prepararEstadoRecibo,
  validarDocumento
} from '../js/cotizaciones.js';

const configPrueba = { url: 'https://test.supabase.co', key: 'sb_publishable_test' };
const producto = () => ({ nombre: 'Prensa', marca: 'FitGear', descripcion: 'Equipo profesional', precio: 1500, existencias: 2, estado: 'disponible', oferta: false });
const modeloAdmin = () => { const m = new AdminModel(configPrueba); m.token = 'token'; m.expira = Date.now() + 60000; return m; };
const respuestaJson = (datos, status = 200) => new Response(status === 204 ? null : JSON.stringify(datos), { status, headers: { 'Content-Type': 'application/json' } });

// --- Inventario, validación e imágenes ---
test('inventario: cero unidades fuerza vendida; vender una conserva unidades disponibles', () => {
  const m = modeloAdmin();
  const p = producto(); p.existencias = 0; m.validarProducto(p); assert.equal(p.estado, 'vendida');
  const parcial = producto(); parcial.existencias = 1; m.validarProducto(parcial); assert.equal(parcial.estado, 'disponible');
  assert.throws(() => m.validarProducto({ ...producto(), estado: 'vendida' }), /quedan|establece/);
  m.validarProducto({ ...producto(), estado: 'reservada' });
});

test('valida campos sin aceptar precios inválidos ni existencias fraccionarias', () => {
  const m = modeloAdmin();
  for (const cambio of [{ precio: NaN }, { precio: -1 }, { existencias: 1.5 }, { existencias: -1 }, { marca: '' }, { nombre: ' ' }, { estado: 'otro' }]) {
    assert.throws(() => m.validarProducto({ ...producto(), ...cambio }));
  }
});

test('rechaza código disfrazado de imagen y archivos fuera de tamaño/tipo', async () => {
  const m = modeloAdmin();
  assert.throws(() => m.validarImagen(new Blob(['<svg/>'], { type: 'image/svg+xml' })));
  assert.throws(() => m.validarImagen({ type: 'image/png', size: 5242881 }));
  await assert.rejects(() => m.validarContenidoImagen(new Blob(['<script>alert(1)</script>'], { type: 'image/png' })), /contenido/);
  await m.validarContenidoImagen(new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' }));
});

test('sin sesión no hay escritura de productos ni subida', async () => {
  const m = new AdminModel(configPrueba);
  await assert.rejects(() => m.guardarProducto(producto()), /sesión/);
  await assert.rejects(() => m.subirImagen(new Blob()), /sesión/);
});

test('PATCH y DELETE vacíos nunca se reportan como guardados', async () => {
  const m = modeloAdmin(); m.solicitar = async () => [];
  await assert.rejects(() => m.guardarProducto({ ...producto(), id: 5 }), /no existe/);
  await assert.rejects(() => m.eliminarProducto(5), /no existe/);
  await assert.rejects(() => m.actualizarSolicitud(1, { estado_comercial: 'contactada' }), /no existe/);
});

test('guarda galería persistente y conserva campos antiguos al editar', async () => {
  const m = modeloAdmin(); let llamada;
  m.solicitar = async (ruta, opciones) => { llamada = { ruta, ...opciones }; return [{ ...JSON.parse(opciones.body), id: 5 }]; };
  await m.guardarProducto({ ...producto(), id: 5, moneda: 'GTQ', imagen_url: 'https://test.supabase.co/foto.png', imagenes: ['https://test.supabase.co/foto.png'] });
  assert.match(llamada.ruta, /id=eq.5/);
  assert.equal(llamada.method, 'PATCH');
  const body = JSON.parse(llamada.body);
  assert.equal('categoria' in body, false);
  assert.equal('area' in body, false);
  assert.equal(body.imagenes.length, 1);
});

test('no confirma éxito si la respuesta del servidor conserva la máquina oculta', async () => {
  const m = modeloAdmin(); m.solicitar = async () => [{ ...producto(), id: 5, publicado: false }];
  await assert.rejects(() => m.guardarProducto({ ...producto(), id: 5, publicado: true }), e => e.datosGuardados === true && e.message.includes('publicado'));
});

test('se puede guardar y publicar con precio a consultar sin inventar un valor', () => {
  const m = modeloAdmin();
  m.validarProducto({ ...producto(), precio: null, publicado: false });
  m.validarProducto({ ...producto(), precio: null, publicado: true });
});

// --- Catálogo público y solicitudes ---
test('catálogo transforma inventario agotado y conserva fotos', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify([{ id: 1, existencias: 0, estado: 'disponible', imagenes: ['foto1', 'foto2'] }]), { status: 200 });
    const [p] = await new ProductoModel(configPrueba).obtenerTodos();
    assert.equal(p.estado, 'vendida');
    assert.deepEqual(p.imagenes, ['foto1', 'foto2']);
  } finally { globalThis.fetch = original; }
});

test('catálogo público muestra solo maquinaria publicada disponible con existencias > 0 y marcas con stock', () => {
  const m = new ProductoModel(configPrueba);
  m.productos = [
    { id: 1, nombre: 'Prensa', marca: 'Hammer Strength', publicado: true, estado: 'disponible', existencias: 3 },
    { id: 2, nombre: 'Rack', marca: 'Life Fitness', publicado: true, estado: 'disponible', existencias: 1 },
    { id: 3, nombre: 'Remo agotado', marca: 'Cybex', publicado: true, estado: 'vendida', existencias: 0 },
    { id: 4, nombre: 'Banco reservado', marca: 'Nautilus', publicado: true, estado: 'reservada', existencias: 2 },
    { id: 5, nombre: 'Oculta', marca: 'Matrix', publicado: false, estado: 'disponible', existencias: 4 }
  ];
  const disp = m.obtenerDisponibles();
  assert.deepEqual(disp.map(p => p.id), [1, 2]);
  assert.deepEqual(m.obtenerMarcas(), ['Hammer Strength', 'Life Fitness']);
});

test('solicitudes rechazan datos y máquinas inválidas antes de llamar a Supabase', async () => {
  const m = new ProductoModel(configPrueba); m.productos = [{ id: 1 }, { id: 2 }];
  const base = { nombre: 'Cliente de prueba', telefono: '5555 5555', correo: 'cliente@example.com', mensaje: '', productos: [{ producto_id: 1, cantidad: 2 }, { producto_id: 2, cantidad: 1 }] };
  for (const cambio of [{ correo: 'incorrecto' }, { telefono: 'abc' }, { productos: [] }, { productos: [{ producto_id: 1, cantidad: 1 }, { producto_id: 1, cantidad: 2 }] }, { productos: [{ producto_id: 999, cantidad: 1 }] }]) {
    await assert.rejects(() => m.enviarSolicitud({ ...base, ...cambio }), /Revisa|Selecciona/);
  }
});

test('una solicitud con varias máquinas usa únicamente la RPC pública', async () => {
  const original = globalThis.fetch; let llamada;
  try {
    globalThis.fetch = async (url, opciones) => { llamada = { url, ...opciones }; return new Response('123', { status: 200 }); };
    const m = new ProductoModel(configPrueba); m.productos = [{ id: 1 }, { id: 2 }];
    const id = await m.enviarSolicitud({ nombre: 'Cliente prueba', telefono: '5555 5555', correo: 'cliente@example.com', mensaje: 'Consulta', productos: [{ producto_id: 1, cantidad: 2 }, { producto_id: 2, cantidad: 1 }] });
    assert.equal(id, 123);
    assert.match(llamada.url, /rpc\/registrar_solicitud_comercial$/);
    assert.deepEqual(JSON.parse(llamada.body).p_datos.productos, [{ producto_id: 1, cantidad: 2 }, { producto_id: 2, cantidad: 1 }]);
  } finally { globalThis.fetch = original; }
});

test('búsqueda por uso, idioma, modelo y acentos; filtros y precio desconocido', () => {
  const m = new ProductoModel(configPrueba);
  m.productos = [
    { id: 1, nombre: 'Linear Leg Press', marca: 'Hammer Strength', modelo: 'HS-01', area: 'Piernas', categoria: 'Palanca', precio: 1000, existencias: 1, estado: 'disponible' },
    { id: 2, nombre: 'Bíceps', marca: 'Life Fitness', precio: null, existencias: 0, estado: 'vendida' },
    { id: 3, nombre: 'Otra prensa', marca: 'Otra', precio: 2000, preventa: true, precio_especial: 1500, existencias: 0 }
  ];
  assert.equal(m.filtrar({ busqueda: 'prensa hammer' })[0].id, 1);
  assert.deepEqual(m.filtrar({ busqueda: 'piernas' }).map(p => p.id), [3, 1]);
  assert.equal(m.filtrar({ busqueda: 'HS 01' })[0].id, 1);
  assert.equal(m.filtrar({ busqueda: 'biceps' })[0].id, 2);
  assert.deepEqual(m.filtrar({ precioMinimo: 1100, precioMaximo: 1800 }).map(p => p.id), [3]);
  assert.deepEqual(m.filtrar({ comercial: 'preventa' }).map(p => p.id), [3]);
  assert.deepEqual(m.filtrar({ disponibilidad: 'disponible' }).map(p => p.id), [1]);
  assert.equal(m.filtrar({ orden: 'precio-desc' }).at(-1).id, 2);
});

// --- Controlador ADMIN y limpieza de subidas ---
async function probarGuardado({ fallaSubida = false, fallaGuardado = false } = {}) {
  let guardado, contador = 0, limpio = false;
  const eliminadas = [], control = { disabled: false };
  const vista = { panel: { querySelectorAll: () => [control] }, leerFormulario: () => ({ ...producto(), fotos: [{ url: 'foto-anterior' }, { archivo: 'a' }, { archivo: 'b' }] }), notificar() {}, limpiarFormulario() { limpio = true; } };
  const modelo = {
    validarProducto() {}, async validarContenidoImagen() {},
    async subirImagen() { contador++; if (fallaSubida && contador === 2) throw Error('fallo'); return `foto-${contador}`; },
    async guardarProducto(p) { if (fallaGuardado) { const e = Error('fallo DB'); e.respuestaHttp = 400; throw e; } guardado = p; },
    async eliminarImagen(url) { eliminadas.push(url); }
  };
  const c = new AdminController(modelo, vista); c.cargarProductos = async () => {};
  await c.guardarProducto({ preventDefault() {} });
  assert.equal(control.disabled, false); assert.equal(c.guardando, false);
  return { guardado, eliminadas, limpio };
}

test('controlador conserva portada y todas las imágenes al guardar', async () => {
  const { guardado, limpio } = await probarGuardado();
  assert.deepEqual(guardado.imagenes, ['foto-anterior', 'foto-1', 'foto-2']);
  assert.equal(guardado.imagen_url, 'foto-anterior');
  assert.equal(guardado.moneda, 'GTQ');
  assert.equal(limpio, true);
});

test('fallo de subida limpia nuevas fotos sin tocar ficha ni fotos anteriores', async () => {
  const { guardado, eliminadas, limpio } = await probarGuardado({ fallaSubida: true });
  assert.equal(guardado, undefined); assert.deepEqual(eliminadas, ['foto-1']); assert.equal(limpio, false);
});

test('fallo al persistir limpia las nuevas subidas y conserva el formulario', async () => {
  const { eliminadas, limpio } = await probarGuardado({ fallaGuardado: true });
  assert.deepEqual(eliminadas, ['foto-1', 'foto-2']); assert.equal(limpio, false);
});

test('una caída de red con resultado incierto no borra fotos posiblemente confirmadas', async () => {
  const eliminadas = [];
  const vista = { panel: { querySelectorAll: () => [] }, leerFormulario: () => ({ ...producto(), fotos: [{ archivo: 'a' }] }), notificar() {}, limpiarFormulario() { throw Error('No debe limpiar'); } };
  const modelo = { validarProducto() {}, async validarContenidoImagen() {}, async subirImagen() { return 'nueva'; }, async guardarProducto() { throw Error('Network error'); }, async eliminarImagen(url) { eliminadas.push(url); } };
  await new AdminController(modelo, vista).guardarProducto({ preventDefault() {} });
  assert.deepEqual(eliminadas, []);
});

test('acciones rápidas de inventario sincronizan estado, publicación y conservan precios/fotos', async () => {
  const guardados = [];
  let recargas = 0, avisos = 0;
  const vista = { notificar() { avisos++; } };
  const modelo = { async guardarProducto(p) { guardados.push(p); return [p]; } };
  const c = new AdminController(modelo, vista);
  c.cargarProductos = async () => { recargas++; };

  const base = { ...producto(), id: 9, existencias: 1, estado: 'disponible', publicado: true, precio_especial: 1400, precio_oferta: 1200, oferta: true, preventa: false, imagen_url: 'https://test.supabase.co/f.png', imagenes: ['https://test.supabase.co/f.png'] };
  await c.actualizarRapidoProducto(base, { existencias: 0 });
  assert.equal(guardados[0].existencias, 0);
  assert.equal(guardados[0].estado, 'vendida');
  assert.equal(guardados[0].precio_oferta, 1200);
  assert.equal('imagen_url' in guardados[0], false);
  assert.equal('imagenes' in guardados[0], false);

  await c.actualizarRapidoProducto({ ...base, existencias: 0, estado: 'vendida' }, { existencias: 1 });
  assert.equal(guardados[1].existencias, 1);
  assert.equal(guardados[1].estado, 'disponible');

  await c.actualizarRapidoProducto(base, { publicado: false });
  assert.equal(guardados[2].publicado, false);
  assert.equal(guardados[2].existencias, 1);
  assert.equal(recargas, 3);
  assert.equal(avisos, 3);

  // Concurrencia: dos clics rápidos solo ejecutan un guardado
  let enVuelo = 0;
  const modeloLento = { async guardarProducto(p) { enVuelo++; await new Promise(r => setTimeout(r, 15)); return [p]; } };
  const c2 = new AdminController(modeloLento, vista);
  c2.cargarProductos = async () => {};
  await Promise.all([c2.actualizarRapidoProducto(base, { existencias: 2 }), c2.actualizarRapidoProducto(base, { existencias: 3 })]);
  assert.equal(enVuelo, 1);
  assert.equal(c2.guardando, false);
});

test('limpieza segura de imágenes retiradas al editar y recarga selectiva de tablas comerciales', async () => {
  const eliminadas = [], tablasPedidas = [];
  const vista = {
    panel: { querySelectorAll: () => [] },
    comercial: { clientes: [], solicitudes: [], seguimientos: [], cotizaciones: [], ventas: [], pagos: [] },
    leerFormulario: () => ({ ...producto(), id: 7, fotos: [{ url: 'foto-2' }] }),
    notificar() {}, limpiarFormulario() {},
    mostrarComercial(d) { this.comercial = d; }
  };
  const modelo = {
    token: 'tok',
    validarProducto() {}, async validarContenidoImagen() {},
    async guardarProducto(p) { return [p]; },
    async eliminarImagen(url) { eliminadas.push(url); },
    async actualizarEntrega() {},
    async obtenerTablaComercial(t) { tablasPedidas.push(t); return [{ id: 1 }]; }
  };
  const c = new AdminController(modelo, vista);
  c.productos = [{ id: 7, imagen_url: 'foto-1', imagenes: ['foto-1', 'foto-2'] }];
  c.cargarProductos = async () => {};
  await c.guardarProducto({ preventDefault() {} });
  assert.deepEqual(eliminadas, ['foto-1']);

  await c.accionComercial('entrega', { id: 1, estado: 'entregada' });
  assert.deepEqual(tablasPedidas, ['ventas']);
});

// --- Reglas comerciales, atención, recurrencia y precios ---
test('dashboard distingue solicitudes de clientes únicos y tareas pendientes de vencidas', () => {
  const m = metricasComerciales({
    clientes: [{ id: 1 }, { id: 2 }],
    solicitudes: [{ cliente_id: 1, estado: 'contactado', estado_comercial: 'contactada' }, { cliente_id: 1, estado: 'contactado', estado_comercial: 'cotizada' }, { cliente_id: 2, estado: 'pendiente', estado_comercial: 'nueva' }],
    seguimientos: [{ cliente_id: 1, siguiente_contacto: '2026-01-02', completado: false }, { cliente_id: 1, siguiente_contacto: '2025-12-30', completado: false }, { cliente_id: 1, completado: true }],
    cotizaciones: [{ estado: 'borrador' }, { estado: 'convertida' }],
    ventas: [{ id: 1 }]
  }, Date.parse('2026-01-01'));
  assert.equal(m['total-solicitudes'], 3); assert.equal(m['total-clientes'], 2); assert.equal(m['solicitudes-contactadas'], 1);
  assert.equal(m['seguimientos-pendientes'], 2); assert.equal(m['seguimientos-programados'], 1); assert.equal(m['seguimientos-vencidos'], 1);
  assert.equal(m['solicitudes-finalizadas'], 1); assert.equal(m['ventas-concretadas'], 1);
});

test('consulta personalizada y de catálogo permiten correo opcional y validan cantidades', () => {
  const base = { nombre: 'Cliente local', telefono: '55551234', correo: '', operacion: 'renta', mensaje: '' };
  validarSolicitudComercial({ ...base, tipo: 'personalizada', personalizada: { maquina: 'Equipo solicitado', cantidad: 2, presupuesto: '' } });
  validarSolicitudComercial({ ...base, productos: [{ producto_id: 1, cantidad: 3 }] }, [{ id: 1 }]);
  for (const cantidad of [0, -1, 1.5, 1000]) assert.throws(() => validarSolicitudComercial({ ...base, productos: [{ producto_id: 1, cantidad }] }, [{ id: 1 }]));
  assert.throws(() => validarSolicitudComercial({ ...base, website: 'spam', productos: [{ producto_id: 1, cantidad: 1 }] }, [{ id: 1 }]));
});

test('atención independiente de ventas y etapa comercial; recurrencia solo usa ventas confirmadas', () => {
  assert.equal(estadoAtencion({ estado: 'pendiente', estado_comercial: 'ganada' }), 'pendiente');
  assert.equal(estadoAtencion({ estado: 'contactado', estado_comercial: 'nueva' }), 'contactado');
  assert.equal(estadoAtencion({ estado: 'finalizado' }), 'contactado');
  const r = resumenCliente({ id: 1 }, { solicitudes: [{ cliente_id: 1, estado: 'pendiente' }], ventas: [{ id: 1, cliente_id: 1 }] });
  assert.equal(r.atencion, 'pendiente'); assert.equal(r.recurrente, true);
  assert.equal(resumenCliente({ id: 1, tipo: 'recurrente' }, { cotizaciones: [{ cliente_id: 1, estado: 'aceptada' }], ventas: [{ cliente_id: 2 }] }).recurrente, false);
  assert.equal(indexarPorCliente([{ cliente_id: 1 }, { cliente_id: 1 }, { cliente_id: 2 }]).get('1').length, 2);
});

test('guardar atención envía solo estado legado, sin convertir una solicitud en venta', async () => {
  const m = modeloAdmin(), peticiones = [], anterior = globalThis.fetch;
  try {
    globalThis.fetch = async (url, op) => { peticiones.push(JSON.parse(op.body)); return respuestaJson([{ id: 1, estado: 'contactado' }]); };
    await m.actualizarSolicitud(1, { estado: 'contactado' });
    assert.deepEqual(peticiones, [{ estado: 'contactado' }]);
  } finally { globalThis.fetch = anterior; }
});

test('precios separados: normal, preventa y oferta con prioridad explícita y validación', () => {
  const p = { precio: 1000, precio_especial: 900, precio_oferta: 800, preventa: false, oferta: false };
  assert.equal(precioProducto(p), 1000);
  p.preventa = true; assert.equal(precioProducto(p), 900);
  p.oferta = true; assert.deepEqual(preciosProducto(p), { normal: 1000, preventa: 900, oferta: 800, vigente: 800 });
  p.preventa = false; assert.equal(precioProducto(p), 800); assert.equal(p.precio_especial, 900);
  p.precio_oferta = 1100; assert.equal(precioProducto(p), 1000);
  const v = { precio: 1000, precio_especial: 900, precio_oferta: 800, preventa: true, oferta: true };
  assert.doesNotThrow(() => validarPreciosProducto(v));
  for (const precio_oferta of [1000, 950, -1, NaN, Infinity, 1.001, null]) assert.throws(() => validarPreciosProducto({ ...v, precio_oferta }));
  assert.throws(() => validarPreciosProducto({ ...v, precio_especial: null }));
  assert.doesNotThrow(() => validarPreciosProducto({ precio: null, oferta: false, preventa: false }));
});

// --- Cotizaciones, BigInt GTQ/USD y PDF ---
test('cotizaciones: ejemplo 80000 - 5% + 2000 a 7.70 GTQ/USD, orden de descuentos y redondeo exacto', () => {
  const entrada = { items: [{ cantidad: 1, precio: '80000' }], moneda: 'USD', tipo_cambio: '7.70', descuento_general: { tipo: 'porcentaje', valor: '5' }, cargos: [{ descripcion: 'Transporte', importe: '2000' }] };
  const f = calcularCotizacion(entrada);
  assert.equal(f.subtotal_gtq, '80000.00'); assert.equal(f.descuento_general_gtq, '4000.00');
  assert.equal(f.total_gtq, '78000.00'); assert.equal(f.total_documento, '10129.87');

  const f2 = calcularCotizacion({ items: [{ precio: '1000', cantidad: 2, descuento: { tipo: 'porcentaje', valor: '10' } }], descuento_general: { tipo: 'fijo', valor: '100', moneda: 'USD' }, tipo_cambio: '7.7', cargos: [{ descripcion: 'Instalación', importe: '10', moneda: 'USD' }] });
  assert.equal(f2.descuento_individual_gtq, '200.00'); assert.equal(f2.descuento_general_gtq, '770.00');
  assert.equal(f2.cargos_gtq, '77.00'); assert.equal(f2.total_gtq, '1107.00');
  assert.equal(calcularCotizacion({ items: [{ precio: '0.1', cantidad: 3 }] }).total_gtq, '0.30');

  for (const cambio of [{ tipo_cambio: '0' }, { descuento_general: { tipo: 'porcentaje', valor: '101' } }, { descuento_general: { tipo: 'fijo', valor: '80001' } }, { items: [{ precio: '1', cantidad: 1.5 }] }, { cargos: [{ descripcion: 'QA', importe: '-1' }] }]) {
    assert.throws(() => calcularCotizacion({ ...entrada, ...cambio }));
  }
});

test('PDF valida documento, genera carta multipágina con xref válido y calcula vencimiento sin mutar', async () => {
  const doc = () => ({ id: 1, numero: '00000000-0000-4000-8000-000000000001', creado_en: '2026-11-16T12:00:00Z', estado: 'emitida', automatica: false, motivo: 'credito', cliente_datos: { nombre: 'María Prueba', telefono: '55551234', correo: 'qa@example.invalid' }, items: [{ nombre: 'Prensa (QA)', descripcion: 'Descripción', cantidad: 3, precio: 10.25 }], total: 30.75 });
  for (const cambio of [{ estado: 'pendiente' }, { estado: 'borrador' }, { total: 30.74 }, { items: [{ nombre: 'QA', precio: null, cantidad: 1 }] }, { items: [{ nombre: 'QA', precio: -1, cantidad: 1 }] }, { items: [{ nombre: 'QA', precio: 1, cantidad: 1.5 }] }]) {
    assert.throws(() => validarDocumento({ ...doc(), ...cambio }));
  }
  const c = doc();
  c.items[0].descripcion = 'Especificación técnica extensa que no debe imprimirse en el PDF.';
  c.notas = 'Condición comercial detallada de prueba para paginación. '.repeat(150);
  const jpg1px = { width: 1, height: 1, bytes: new Uint8Array([255, 216, 255, 217]) };
  const s = Buffer.from(await crearPDF(c, jpg1px, false, { fotos: { 'idx:0': jpg1px }, marcas: { 'idx:0': 'Hammer Strength' }, direccion: 'Zona 10, Guatemala' }).arrayBuffer()).toString('latin1');
  assert.match(s, /^%PDF-1.4/); assert.match(s, /MediaBox \[0 0 612 792\]/); assert.match(s, /\/Count [2-9]/);
  assert.ok(s.includes('Prensa \\(QA\\)')); assert.ok(s.includes('Hammer Strength')); assert.ok(s.includes('Zona 10, Guatemala')); assert.ok(s.includes('/Foto1 Do'));
  assert.equal(s.includes('Especificaci'), false);
  assert.ok(s.includes(numeroCotizacion(c))); assert.ok(s.includes('APROBADA POR FITGEAR')); assert.ok(s.includes('no es factura'));
  const xref = Number(s.match(/startxref\n(\d+)/)[1]); assert.equal(s.slice(xref, xref + 4), 'xref');
  for (const m of s.matchAll(/(\d{10}) 00000 n /g)) assert.match(s.slice(Number(m[1]), Number(m[1]) + 20), /^\d+ 0 obj\n/);
  const vencido = { ...doc(), vence_en: '2000-01-01' }; assert.equal(estadoCotizacion(vencido), 'vencida'); assert.equal(vencido.estado, 'emitida');
});

// --- Seguridad de sesión, Storage y cabeceras HTTP ---
test('expiración, 401 (REST y Storage), usuario no ADMIN, logout y mensajes genéricos de Auth', async () => {
  const m = modeloAdmin(); let aviso = 0; m.onSesionCerrada = () => aviso++; m.expira = 0;
  assert.throws(() => m.comprobarSesion(), /expirado/); assert.equal(m.token, null); assert.equal(aviso, 1);

  const antes = globalThis.fetch;
  try {
    globalThis.fetch = async url => respuestaJson(url.includes('/auth/') ? { access_token: 'no-admin', expires_in: 60 } : false);
    const mNoAdmin = new AdminModel(configPrueba);
    await assert.rejects(mNoAdmin.iniciarSesion('qa@example.invalid', 'ficticia'), /permisos ADMIN/);
    assert.equal(mNoAdmin.token, null);

    globalThis.fetch = async () => respuestaJson({ message: 'No autorizado' }, 401);
    const m401 = modeloAdmin(); let limpia = false; m401.onSesionCerrada = () => (limpia = true);
    await assert.rejects(m401.obtenerProductos()); assert.equal(m401.token, null); assert.equal(limpia, true);

    const mStorage401 = modeloAdmin(); let limpiaSt = false; mStorage401.onSesionCerrada = () => (limpiaSt = true);
    await assert.rejects(mStorage401.eliminarImagen(`${mStorage401.url}/storage/v1/object/public/maquinas/foto.png`));
    assert.equal(mStorage401.token, null); assert.equal(limpiaSt, true);

    const mOut = modeloAdmin();
    globalThis.fetch = async url => { assert.match(url, /\/auth\/v1\/logout\?scope=local$/); assert.equal(mOut.token, null); throw Error('Red simulada'); };
    await assert.rejects(mOut.cerrarSesionRemota()); assert.equal(mOut.token, null);

    globalThis.fetch = async () => respuestaJson({ message: 'User does not exist: private detail' }, 400);
    await assert.rejects(new AdminModel(configPrueba).iniciarSesion('qa@example.invalid', 'ficticia'), e => e.message.includes('Revisa tus credenciales') && !e.message.includes('private detail'));
  } finally { globalThis.fetch = antes; }
});

test('ruta Storage rechaza traversal y vercel.json exige CSP estricta sin inline/eval', async () => {
  const m = modeloAdmin();
  for (const ruta of ['../otro.png', 'foto.png?x=1', 'carpeta/foto.png', '%2e%2e/otro.png']) {
    await assert.rejects(m.eliminarImagen(`${m.url}/storage/v1/object/public/maquinas/${ruta}`), /Ruta de imagen/);
  }
  const c = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const csp = c.headers[0].headers.find(h => h.key === 'Content-Security-Policy').value;
  assert.match(csp, /script-src 'self'/); assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  assert.match(csp, /frame-ancestors 'self'/); assert.match(csp, /object-src 'none'/);
});

// --- Módulo de Recibos, Abonos y Cuentas por Cobrar ---
test('resumenFinancieroVenta calcula saldos acumulados, excluye anulados y evalúa estados independientes', () => {
  const venta = { id: 14, numero_recibo: 'REC-2026-0014', total: 95000, moneda: 'GTQ', estado_entrega: 'entrega_parcial', fecha_pago_acordada: '2026-12-12' };
  const pagos = [
    { id: 3, venta_id: 14, fecha: '2026-12-09T10:00:00Z', monto: 20000, medio: 'Transferencia', estado: 'valido' },
    { id: 1, venta_id: 14, fecha: '2026-11-18T10:00:00Z', monto: 25000, medio: 'Anticipo', estado: 'valido' },
    { id: 2, venta_id: 14, fecha: '2026-11-22T10:00:00Z', monto: 9999, medio: 'Depósito', estado: 'anulado', motivo_anulacion: 'Rechazado' },
    { id: 4, venta_id: 99, fecha: '2026-11-25T10:00:00Z', monto: 50000, medio: 'Otro', estado: 'valido' }
  ];
  const r = resumenFinancieroVenta(venta, pagos, '2026-12-09');
  assert.equal(r.total, 95000);
  assert.equal(r.abonado, 45000);
  assert.equal(r.saldo, 50000);
  assert.equal(r.abonos_validos, 2);
  assert.equal(r.abonos_anteriores, 25000);
  assert.equal(r.nuevo_abono, 20000);
  assert.equal(r.estado_financiero, 'pago_parcial');
  assert.equal(r.estado_entrega_texto, 'Entrega parcial');
  assert.equal(r.pago_acordado_estado, 'proximo');
  assert.equal(r.historial[0].saldo_anterior, 95000);
  assert.equal(r.historial[0].saldo_posterior, 70000);
  assert.equal(r.historial[1].anulado, true);
  assert.equal(r.historial[1].saldo_posterior, 70000);
  assert.equal(r.historial[2].saldo_anterior, 70000);
  assert.equal(r.historial[2].saldo_posterior, 50000);

  const liq = resumenFinancieroVenta(venta, [...pagos, { id: 5, venta_id: 14, fecha: '2026-12-10T10:00:00Z', monto: 50000, medio: 'Transferencia', estado: 'valido' }], '2026-12-15');
  assert.equal(liq.saldo, 0);
  assert.equal(liq.estado_financiero, 'liquidado');
  assert.equal(liq.pago_acordado_estado, null);
});

test('numeroALetras convierte importes en GTQ y USD con precisión ortográfica', () => {
  assert.equal(numeroALetras(0, 'GTQ'), 'CERO QUETZALES CON 00/100');
  assert.equal(numeroALetras(1, 'GTQ'), 'UN QUETZAL CON 00/100');
  assert.equal(numeroALetras(20000, 'GTQ'), 'VEINTE MIL QUETZALES CON 00/100');
  assert.equal(numeroALetras(10129.87, 'USD'), 'DIEZ MIL CIENTO VEINTINUEVE DÓLARES ESTADOUNIDENSES CON 87/100');
  assert.equal(numeroALetras(1000000, 'GTQ'), 'UN MILLÓN DE QUETZALES CON 00/100');
});

test('crearReciboPDF genera PDF acumulativo e individual con xref válido y validarComprobante rechaza archivos falsos', async () => {
  const jpg1px = { width: 1, height: 1, bytes: new Uint8Array([255, 216, 255, 217]) };
  const venta = {
    id: 14, numero_recibo: 'REC-2026-0014', fecha_compra: '2026-11-18', total: 95000, moneda: 'GTQ',
    estado_entrega: 'entrega_parcial', condiciones: 'Saldo contra entrega final.',
    cliente_datos: { nombre: 'Carlos Mendoza', empresa: 'Iron Peak Gym', nit: '9845123-7', telefono: '5511-2233' },
    items: [
      { nombre: 'Linear Leg Press', marca: 'Hammer Strength', cantidad: 1, precio: 27000 },
      { nombre: 'Functional Trainer (DAP)', marca: 'Life Fitness', cantidad: 1, precio: 68000 }
    ]
  };
  const pagos = [
    { id: 1, venta_id: 14, fecha: '2026-11-18T12:00:00Z', monto: 25000, medio: 'Transferencia', banco_origen: 'BI', banco_destino: 'BI FitGear', referencia: 'AUT-100', estado: 'valido' },
    { id: 2, venta_id: 14, fecha: '2026-12-09T12:00:00Z', monto: 20000, medio: 'Depósito', banco_origen: 'BAC', banco_destino: 'BI FitGear', referencia: 'DEP-200', estado: 'valido' }
  ];
  const sAcum = Buffer.from(await crearReciboPDF(venta, pagos, jpg1px, { tipo: 'acumulativo', version: 2 }).arrayBuffer()).toString('latin1');
  assert.match(sAcum, /^%PDF-1.4/);
  assert.ok(sAcum.includes('REC-2026-0014-v2'));
  assert.ok(sAcum.includes('VEINTE MIL QUETZALES CON 00/100'));
  assert.ok(sAcum.includes('Q 50,000.00'));
  const xref = Number(sAcum.match(/startxref\n(\d+)/)[1]);
  assert.equal(sAcum.slice(xref, xref + 4), 'xref');
  for (const m of sAcum.matchAll(/(\d{10}) 00000 n /g)) assert.match(sAcum.slice(Number(m[1]), Number(m[1]) + 20), /^\d+ 0 obj\n/);

  const sInd = Buffer.from(await crearReciboPDF(venta, pagos, jpg1px, { tipo: 'individual', pagoId: 1 }).arrayBuffer()).toString('latin1');
  assert.ok(sInd.includes('REC-2026-0014-P01'));
  assert.ok(sInd.includes('VEINTICINCO MIL QUETZALES CON 00/100'));

  const m = modeloAdmin();
  await assert.rejects(m.validarComprobante(new File(['<script>alert(1)</script>'], 'x.pdf', { type: 'application/pdf' })), /no coincide/);
  await assert.rejects(m.descargarComprobante('../secreto.pdf'), /Ruta de comprobante inválida/);
});

test('regresión CRIT-02, ALTO-03 y MED-03: KPIs segregan GTQ/USD, limpieza de comprobante huérfano y timeout HTTP', async () => {
  const cxc = resumenCuentasPorCobrar(
    [
      { id: 1, cliente_id: 10, total: 50000, moneda: 'GTQ', estado_entrega: 'pendiente' },
      { id: 2, cliente_id: 11, total: 5000, moneda: 'USD', estado_entrega: 'entregada' }
    ],
    [
      { id: 1, venta_id: 1, monto: 20000, estado: 'valido' },
      { id: 2, venta_id: 2, monto: 1000, estado: 'valido' }
    ]
  );
  assert.equal(cxc.vendido.GTQ, 50000);
  assert.equal(cxc.vendido.USD, 5000);
  assert.equal(cxc.saldo.GTQ, 30000);
  assert.equal(cxc.saldo.USD, 4000);
  assert.equal(formatoTotalesMoneda(cxc.saldo), 'Q 30,000.00 · USD 4,000.00');

  // ALTO-03: si registrar_abono falla con error determinista HTTP, limpia el comprobante recién subido
  const borrados = [];
  const modeloStub = {
    token: 't1',
    subirComprobante: async () => 'venta-1/temp.pdf',
    accionComercial: async () => { const e = new Error('Supera saldo'); e.respuestaHttp = 400; throw e; },
    eliminarComprobante: async ruta => borrados.push(ruta)
  };
  const ctrl = new AdminController(modeloStub, { notificar: () => {}, comercial: {} });
  await assert.rejects(ctrl.accionComercial('abono', { venta_id: 1, monto: '99999', medio: 'Efectivo', archivoComprobante: {} }), /Supera saldo/);
  assert.deepEqual(borrados, ['venta-1/temp.pdf']);

  // MED-03: timeout limpio con AbortController
  const antes = globalThis.fetch;
  try {
    globalThis.fetch = (_url, opts) => new Promise((_res, rej) => {
      opts.signal.addEventListener('abort', () => { const e = new Error('Aborted'); e.name = 'AbortError'; rej(e); });
    });
    const cli = crearClienteSupabase(configPrueba, { estricto: true });
    await assert.rejects(cli.solicitar('/rest/v1/productos', { timeoutMs: 25 }), /tardó demasiado/);
  } finally { globalThis.fetch = antes; }
});

test('estabilización admin: pedido con método/referencia sin doble pago, venta-directa/ampliación sin recargas triples y folio REC', async () => {
  // 1. pedido con anticipo + método + referencia: 1 sola RPC atómica confirmar_venta sin doble pago
  const llamadasPedido = [];
  const modeloPed = {
    token: 't-ped',
    obtenerProductos: async () => [],
    obtenerTablaComercial: async () => [],
    accionComercial: async (nombre, params) => {
      llamadasPedido.push([nombre, params]);
      if (nombre === 'confirmar_venta') return 91;
      return null;
    }
  };
  const vistaPed = { comercial: {}, mostrarComercial: () => {}, mostrarProductos: () => {}, notificar: () => {} };
  const ctrlPed = new AdminController(modeloPed, vistaPed);
  const vid = await ctrlPed.accionComercial('pedido', {
    cotizacion: 12, anticipo: 5000, medio: 'Transferencia bancaria', referencia: 'AUT-7788', clave: '11111111-1111-4111-8111-111111111111'
  });
  assert.equal(vid, 91);
  assert.equal(llamadasPedido.length, 1);
  assert.deepEqual(llamadasPedido[0], ['confirmar_venta', {
    p_cotizacion: 12,
    p_anticipo: 5000,
    p_medio: 'Transferencia bancaria',
    p_referencia: 'AUT-7788',
    p_clave: '11111111-1111-4111-8111-111111111111'
  }]);

  // 2. venta-directa y agregar-items-venta con emitirRecibo=true: 1 sola escritura, 0 recargas triples y conserva notificación del recibo
  for (const [accion, rpcEsperado, payload] of [
    ['venta-directa', 'registrar_venta_directa', { cliente_id: 1, items: [], emitirRecibo: true }],
    ['agregar-items-venta', 'agregar_items_venta', { venta_id: 55, items: [], motivo: 'Extra', emitirRecibo: true }]
  ]) {
    const rpcs = [], notas = [];
    let recargasCom = 0, recargasProd = 0, emisiones = 0;
    const modeloStub = {
      token: 't-vd',
      obtenerProductos: async () => { recargasProd++; return []; },
      obtenerTablaComercial: async () => { recargasCom++; return []; },
      accionComercial: async nombre => { rpcs.push(nombre); return 55; }
    };
    const vistaStub = {
      comercial: {}, mostrarComercial: () => {}, mostrarProductos: () => {},
      notificar: msg => notas.push(msg)
    };
    const ctrl = new AdminController(modeloStub, vistaStub);
    ctrl.emitirReciboPDF = async ({ ventaId }) => {
      emisiones++;
      vistaStub.notificar(`Recibo REC-2026-00${ventaId}-v1 emitido y archivado correctamente.`);
    };
    await ctrl.accionComercial(accion, payload);
    assert.deepEqual(rpcs, [rpcEsperado]);
    assert.equal(emisiones, 1);
    assert.equal(recargasProd, 1);
    assert.equal(recargasCom, 0);
    assert.equal(notas.at(-1), 'Recibo REC-2026-0055-v1 emitido y archivado correctamente.');
  }

  // 3. Folio REC desde numero_recibo y totales separados GTQ/USD para un mismo cliente
  assert.equal(resumenFinancieroVenta({ id: 7, numero_recibo: 'REC-2026-0007', total: 1000, moneda: 'GTQ' }, []).folio, 'REC-2026-0007');
  assert.equal(formatoTotalesMoneda({ GTQ: 45000, USD: 2500 }), 'Q 45,000.00 · USD 2,500.00');
  assert.equal(formatoTotalesMoneda({ GTQ: 0, USD: 2500 }), 'USD 2,500.00');
});

test('fichaMaquinaCotizacion obtiene nombre, músculo, marca y serie sin inventar datos y los refleja en el PDF', async () => {
  // 1. Desde campos reales del inventario (area -> músculo, modelo -> serie)
  const fCat = fichaMaquinaCotizacion(
    { producto_id: 1, nombre: 'Linear Leg Press', cantidad: 1, precio: 27000 },
    { id: 1, nombre: 'Linear Leg Press', marca: 'Hammer Strength', area: 'Cuádriceps y glúteos', modelo: 'Plate Loaded' }
  );
  assert.equal(fCat.nombre, 'Linear Leg Press');
  assert.deepEqual(fCat.valores, { grupo_muscular: 'Cuádriceps y glúteos', marca: 'Hammer Strength', serie: 'Plate Loaded' });

  // 2. Desde equipo personalizado con líneas estructuradas (extrae sin duplicar en descripcion)
  const fCust = fichaMaquinaCotizacion({
    producto_id: null, nombre: 'Pendulum Squat',
    descripcion: 'Músculo o grupo muscular: Cuádriceps\nMarca: Rogers Athletic\nSerie o línea: Pendulum Pro\nIncluye plataforma antideslizante.'
  });
  assert.deepEqual(fCust.valores, { grupo_muscular: 'Cuádriceps', marca: 'Rogers Athletic', serie: 'Pendulum Pro' });
  assert.equal(fCust.descripcion, 'Incluye plataforma antideslizante.');

  // 3. Si faltan datos en catálogo, no inventa nada
  const fInc = fichaMaquinaCotizacion({ producto_id: 2, nombre: 'Glute Drive' }, { id: 2, nombre: 'Glute Drive', marca: 'Hammer Strength', area: '', modelo: '' });
  assert.deepEqual(fInc.valores, { grupo_muscular: '', marca: 'Hammer Strength', serie: '' });

  // 4. PDF muestra exclusivamente nombre y marca por máquina (sin músculo, serie ni descripciones extensas)
  const jpg1px = { width: 1, height: 1, bytes: new Uint8Array([255, 216, 255, 217]) };
  const cot = {
    id: 99, numero: '00000000-0000-4000-8000-000000000099', creado_en: '2026-12-14T12:00:00Z',
    estado: 'aprobada', aprobada_en: '2026-12-14T12:05:00Z', automatica: false, motivo: 'compra',
    cliente_datos: { nombre: 'Cliente Prueba', telefono: '55112233' },
    items: [
      { producto_id: 1, nombre: 'Linear Leg Press', descripcion: 'Acero calibre 11 con recubrimiento electrostático', cantidad: 1, precio: 27000 },
      { producto_id: 2, nombre: 'Glute Drive', cantidad: 1, precio: 19000 }
    ],
    total: 46000
  };
  const pdfStr = Buffer.from(await crearPDF(cot, jpg1px, false, {
    productos: {
      '1': { id: 1, nombre: 'Linear Leg Press', marca: 'Hammer Strength', area: 'Cuádriceps y glúteos', modelo: 'Plate Loaded', descripcion: 'Descripción larga del catálogo' },
      '2': { id: 2, nombre: 'Glute Drive', marca: 'Hammer Strength', area: '', modelo: '' }
    }
  }).arrayBuffer()).toString('latin1');
  assert.ok(pdfStr.includes('Linear Leg Press'));
  assert.ok(pdfStr.includes('Glute Drive'));
  assert.ok(pdfStr.includes('Marca: '));
  assert.ok(pdfStr.includes('Hammer Strength'));
  assert.equal(pdfStr.includes('Serie o l'), false);
  assert.equal(pdfStr.includes('Plate Loaded'), false);
  assert.equal(pdfStr.includes('grupo muscular'), false);
  assert.equal(pdfStr.includes('Acero calibre 11'), false);
  assert.equal(pdfStr.includes('Descripci'), false);
});

test('catálogo ordena por prioridad 1. En oferta, 2. Preventa, 3. Disponible, 4. Reservada sin estados contradictorios', () => {
  const m = new ProductoModel(configPrueba);
  m.productos = [
    { id: 1, nombre: 'Equipo Disponible', marca: 'Hammer Strength', publicado: true, estado: 'disponible', existencias: 3, precio: 20000, oferta: false, preventa: false },
    { id: 2, nombre: 'Equipo Reservado con bandera vieja', marca: 'Hammer Strength', publicado: true, estado: 'reservada', existencias: 1, precio: 20000, oferta: true, precio_oferta: 18000, preventa: false },
    { id: 3, nombre: 'Equipo Preventa', marca: 'Hammer Strength', publicado: true, estado: 'disponible', existencias: 2, precio: 22000, preventa: true, precio_especial: 19500, oferta: false },
    { id: 4, nombre: 'Equipo En Oferta', marca: 'Hammer Strength', publicado: true, estado: 'disponible', existencias: 1, precio: 25000, oferta: true, precio_oferta: 21000, preventa: false },
    { id: 5, nombre: 'Equipo Sin Existencias', marca: 'Hammer Strength', publicado: true, estado: 'vendida', existencias: 0, precio: 15000, oferta: true, precio_oferta: 12000 }
  ];

  // Prioridades individuales exactas
  assert.equal(prioridadCatalogo(m.productos[3]), 0); // En oferta
  assert.equal(prioridadCatalogo(m.productos[2]), 1); // Preventa
  assert.equal(prioridadCatalogo(m.productos[0]), 2); // Disponible
  assert.equal(prioridadCatalogo(m.productos[1]), 3); // Reservada (no salta a oferta)
  assert.equal(prioridadCatalogo(m.productos[4]), 4); // Vendida (no salta a oferta)

  // En catálogo público (disponibles en stock): En oferta -> Preventa -> Disponible (sin reservadas ni vendidas)
  assert.deepEqual(m.obtenerDisponibles().map(p => p.id), [4, 3, 1]);

  // En filtrado general (todos los estados): En oferta -> Preventa -> Disponible -> Reservada -> Vendida
  assert.deepEqual(m.filtrar().map(p => p.id), [4, 3, 1, 2, 5]);

  // Vista "Todos" ordena globalmente sin agrupar por marca, y al elegir una marca mantiene la misma prioridad
  const mezclado = [
    { id: 10, nombre: 'A Disponible', marca: 'Cybex', publicado: true, estado: 'disponible', existencias: 2, precio: 18000 },
    { id: 11, nombre: 'B Preventa', marca: 'Nautilus', publicado: true, estado: 'disponible', existencias: 1, precio: 22000, preventa: true, precio_especial: 19000 },
    { id: 12, nombre: 'C Oferta', marca: 'Matrix', publicado: true, estado: 'disponible', existencias: 1, precio: 25000, oferta: true, precio_oferta: 20000 },
    { id: 13, nombre: 'D Oferta', marca: 'Cybex', publicado: true, estado: 'disponible', existencias: 1, precio: 24000, oferta: true, precio_oferta: 19500 },
    { id: 14, nombre: 'E Reservada', marca: 'Cybex', publicado: true, estado: 'reservada', existencias: 1, precio: 17000 }
  ];
  const ordenRenderizado = [];
  const nodos = [];
  const fakeEl = (tag, cls = '') => ({
    tag, className: cls, children: [], attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    append(...xs) { this.children.push(...xs); },
    replaceChildren(...xs) { this.children = [...xs]; }
  });
  const vista = Object.create(CatalogoView.prototype);
  vista.lista = fakeEl('div');
  vista.contador = { textContent: '' };
  vista.mensaje = { hidden: false };
  vista.marcaActiva = '';
  vista.crear = (tag, cls = '') => { const el = fakeEl(tag, cls); nodos.push(el); return el; };
  vista.crearTarjeta = p => { ordenRenderizado.push(p.id); return fakeEl('article', 'tarjeta-producto'); };
  vista.actualizarIndicadoresMarcas = () => {};

  vista.mostrarProductos(mezclado);
  assert.deepEqual(ordenRenderizado, [12, 13, 11, 10, 14]);
  assert.equal(vista.lista.children.length, 1);
  assert.equal(vista.lista.children[0].className, 'grid-productos');

  ordenRenderizado.length = 0;
  vista.marcaActiva = 'Cybex';
  vista.mostrarProductos(mezclado);
  assert.deepEqual(ordenRenderizado, [13, 10, 14]);
  assert.equal(vista.lista.children[0].className, 'grupo-marca');
});

test('cotización directa: Cliente seleccionado no se queda pegado al buscar, filtra multipalabra y registra cliente nuevo sin bloquear formulario', async () => {
  const prevDoc = globalThis.document;
  const crearNodo = (tag) => {
    const listeners = new Map();
    const nodo = {
      tagName: tag.toUpperCase(),
      className: '',
      name: '',
      type: '',
      value: '',
      hidden: false,
      disabled: false,
      textContent: '',
      dataset: {},
      children: [],
      parentNode: null,
      classList: { add() {}, remove() {} },
      setAttribute(k, v) { this[k] = v; },
      removeAttribute(k) { delete this[k]; },
      append(...xs) {
        for (const x of xs) {
          if (x && typeof x === 'object') x.parentNode = this;
          this.children.push(x);
        }
      },
      replaceChildren(...xs) {
        this.children = [];
        this.append(...xs);
      },
      addEventListener(ev, fn) {
        const arr = listeners.get(ev) || [];
        arr.push(fn);
        listeners.set(ev, arr);
      },
      dispatch(ev, extra = {}) {
        const e = { target: this, preventDefault() {}, ...extra };
        for (const fn of listeners.get(ev) || []) fn(e);
        if (ev === 'input' && this.oninput) this.oninput(e);
        if (ev === 'change' && this.onchange) this.onchange(e);
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (sel === 'dialog' && cur.tagName === 'DIALOG') return cur;
          if (sel === 'label' && cur.tagName === 'LABEL') return cur;
          if (sel.startsWith('.') && cur.className.split(' ').includes(sel.slice(1))) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const walk = n => {
          if (!n || typeof n !== 'object' || !n.tagName) return;
          const matchClass = sel.startsWith('.') && n.className.split(' ').includes(sel.slice(1));
          const matchName = sel.startsWith('[name="') && n.name === sel.slice(7, -2);
          const matchTag = !sel.startsWith('.') && !sel.startsWith('[') && sel.split(',').map(s => s.trim().toUpperCase()).includes(n.tagName);
          if (matchClass || matchName || matchTag) out.push(n);
          for (const c of n.children || []) walk(c);
        };
        walk(this);
        return out;
      },
      showModal() {},
      close() {},
      remove() {},
      focus() {},
      click() { return this.onclick?.(); }
    };
    return nodo;
  };

  try {
    globalThis.document = {
      createElement: crearNodo,
      createTextNode: t => ({ textContent: t })
    };
    const vista = Object.create(AdminView.prototype);
    vista.panel = crearNodo('div');
    vista.productos = [];
    vista.comercial = {
      clientes: [
        { id: 3, nombre: 'Willy de la cruz', empresa: '', telefono: '35659518', correo: '' },
        { id: 1, nombre: 'Ana Morales', empresa: 'Power Gym', telefono: '55112233', correo: 'ana@power.gt' },
        { id: 2, nombre: 'Carlos Pérez', empresa: 'FitZone', telefono: '44998877', correo: 'carlos@fit.gt' }
      ],
      solicitudes: [], seguimientos: [], cotizaciones: [], ventas: [], pagos: []
    };
    vista.notificar = () => {};
    vista.onComercial = async (accion, datos) => {
      if (accion === 'cliente') {
        const creado = { id: 99, ...datos };
        vista.comercial.clientes = [creado, ...vista.comercial.clientes];
        vista.alActualizarComercial?.();
        return creado;
      }
      return null;
    };

    vista.formCotizacion();
    const dialogo = vista.panel.children[0];
    const buscar = dialogo.querySelector('[name="buscar_cliente_cot"]');
    const sel = dialogo.querySelector('[name="cliente"]');
    const panelNuevo = dialogo.querySelector('.panel-nuevo-cliente');
    const ncCorreo = dialogo.querySelector('[name="nc_correo"]');
    const ncNombre = dialogo.querySelector('[name="nc_nombre"]');
    const ncTel = dialogo.querySelector('[name="nc_telefono"]');

    // 1. No fuerza a Willy de la cruz al abrir cotización directa y ordena alfabéticamente
    assert.equal(sel.value, '');
    assert.deepEqual(sel.children.map(o => o.value), ['', '1', '2', '3']);

    // 2. Inputs del registro inline están deshabilitados cuando el panel está oculto
    assert.equal(panelNuevo.hidden, true);
    assert.equal(ncCorreo.disabled, true);

    // 3. Buscar por nombre filtra y selecciona la coincidencia real (no deja pegado a otro)
    buscar.value = 'carlos';
    buscar.dispatch('input');
    assert.deepEqual(sel.children.map(o => o.value), ['2']);
    assert.equal(sel.value, '2');

    // 4. Limpiar búsqueda mantiene seleccionado a Carlos
    buscar.value = '';
    buscar.dispatch('input');
    assert.equal(sel.value, '2');

    // 5. Búsqueda multipalabra (nombre + teléfono) cambia automáticamente a Willy
    buscar.value = 'willy 3565';
    buscar.dispatch('input');
    assert.deepEqual(sel.children.map(o => o.value), ['3']);
    assert.equal(sel.value, '3');

    // 6. Búsqueda sin coincidencias limpia la selección (no conserva a Willy pegado)
    buscar.value = 'zzzzinexistente';
    buscar.dispatch('input');
    assert.deepEqual(sel.children.map(o => o.value), ['']);
    assert.equal(sel.value, '');

    // 7. Registro rápido inline: habilita inputs, crea cliente y lo selecciona automáticamente
    const btnToggle = dialogo.querySelectorAll('button').find(b => b.textContent.includes('Registrar cliente nuevo'));
    btnToggle.click();
    assert.equal(panelNuevo.hidden, false);
    assert.equal(ncCorreo.disabled, false);

    ncNombre.value = 'Lucía Gómez';
    ncTel.value = '55443322';
    ncCorreo.value = 'lucia@gym.gt';
    const btnGuardarCli = dialogo.querySelectorAll('button').find(b => b.textContent === 'Guardar y seleccionar cliente');
    await btnGuardarCli.click();
    assert.equal(sel.value, '99');
    assert.equal(panelNuevo.hidden, true);
    assert.equal(ncCorreo.disabled, true);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('auditoría cotizador A1-A9: NIT en tarjeta PDF, precio vacío claro, USD guiado, vigencia vencida, buscador inteligente y Bloque 4', async () => {
  // A1: NIT extraído de notas -> aparece en tarjeta cliente del PDF (y cf -> CF) sin duplicar en observaciones
  const jpg1px = { width: 1, height: 1, bytes: new Uint8Array([255, 216, 255, 217]) };
  const cotNit = {
    id: 101, numero: '00000000-0000-4000-8000-000000000101', creado_en: '2026-12-18T12:00:00Z',
    estado: 'aprobada', aprobada_en: '2026-12-18T12:05:00Z', automatica: false, motivo: 'compra',
    cliente_datos: { nombre: 'Cliente NIT', telefono: '55112233' },
    notas: 'NIT: cf\nForma de pago: transferencia bancaria.',
    items: [{ nombre: 'Prensa', cantidad: 1, precio: 10000 }],
    total: 10000
  };
  const pdfNit = Buffer.from(await crearPDF(cotNit, jpg1px, false).arrayBuffer()).toString('latin1');
  assert.ok(pdfNit.includes('NIT: CF'));
  assert.equal(pdfNit.includes('NIT: cf'), false);
  assert.ok(pdfNit.includes('Forma de pago: transferencia bancaria.'));

  // A3: precio vacío indica claramente el nombre del equipo pendiente
  assert.throws(
    () => calcularCotizacion({ items: [{ nombre: 'Hack Squat', cantidad: 1, precio: '' }] }),
    /Completa el precio unitario de «Hack Squat»/
  );

  // A2, A4, A5, A6, A7, A8, A9 en formCotizacion con DOM aislado
  const prevDoc = globalThis.document;
  const crearNodo = (tag) => {
    const listeners = new Map();
    const clases = new Set();
    const nodo = {
      tagName: tag.toUpperCase(),
      get className() { return [...clases].join(' '); },
      set className(v) { clases.clear(); for (const c of String(v || '').split(/\s+/).filter(Boolean)) clases.add(c); },
      name: '', type: '', value: '', hidden: false, disabled: false, open: false, noValidate: false,
      textContent: '', dataset: {}, children: [], parentNode: null,
      classList: { add: c => clases.add(c), remove: c => clases.delete(c), contains: c => clases.has(c) },
      setAttribute(k, v) { this[k] = v; },
      removeAttribute(k) { delete this[k]; },
      append(...xs) { for (const x of xs) { if (x && typeof x === 'object') x.parentNode = this; this.children.push(x); } },
      replaceChildren(...xs) { this.children = []; this.append(...xs); },
      addEventListener(ev, fn) { const arr = listeners.get(ev) || []; arr.push(fn); listeners.set(ev, arr); },
      dispatch(ev, extra = {}) {
        const e = { target: this, preventDefault() {}, ...extra };
        for (const fn of listeners.get(ev) || []) fn(e);
        if (ev === 'input' && this.oninput) this.oninput(e);
        if (ev === 'change' && this.onchange) this.onchange(e);
        if (this.parentNode && ev !== 'focus') this.parentNode.dispatchBubble?.(ev, e);
      },
      dispatchBubble(ev, e) {
        for (const fn of listeners.get(ev) || []) fn(e);
        this.parentNode?.dispatchBubble?.(ev, e);
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (sel === 'dialog' && cur.tagName === 'DIALOG') return cur;
          if (sel === 'details' && cur.tagName === 'DETAILS') return cur;
          if (sel === 'label' && cur.tagName === 'LABEL') return cur;
          if (sel.startsWith('.') && cur.classList.contains(sel.slice(1))) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const walk = n => {
          if (!n || typeof n !== 'object' || !n.tagName) return;
          const matchClass = sel.startsWith('.') && n.classList.contains(sel.slice(1));
          const matchName = sel.startsWith('[name="') && n.name === sel.slice(7, -2);
          const matchTag = !sel.startsWith('.') && !sel.startsWith('[') && sel.split(',').map(s => s.trim().toUpperCase()).includes(n.tagName);
          if (matchClass || matchName || matchTag) out.push(n);
          for (const c of n.children || []) walk(c);
        };
        walk(this);
        return out;
      },
      showModal() {}, close() {}, remove() {}, focus() {}, scrollIntoView() {}, click() { return this.onclick?.(); }
    };
    return nodo;
  };

  try {
    globalThis.document = { createElement: crearNodo, createTextNode: t => ({ textContent: t }) };
    const vista = Object.create(AdminView.prototype);
    vista.panel = crearNodo('div');
    vista.productos = [
      { id: 10, nombre: 'Linear Leg Press', marca: 'Hammer Strength', area: 'Piernas', modelo: 'Plate Loaded', precio: 27000, existencias: 2, estado: 'disponible', publicado: true },
      { id: 11, nombre: 'Iso-Lateral Row', marca: 'Hammer Strength', area: 'Espalda', modelo: 'Plate Loaded', precio: 25000, oferta: true, precio_oferta: 21000, existencias: 1, estado: 'disponible', publicado: true }
    ];
    vista.comercial = {
      clientes: [{ id: 1, nombre: 'Ana Morales', empresa: 'Power Gym', telefono: '55112233', correo: 'ana@power.gt' }],
      solicitudes: [], seguimientos: [], cotizaciones: [], ventas: [], pagos: []
    };
    vista.notificar = () => {};

    // Abrir borrador con fecha vencida para verificar A5 + A2 + A4 + A6 + A8 + A9
    vista.formCotizacion(null, { id: 50, cliente_id: 1, vence_en: '2020-01-01', notas: '', items: [{ producto_id: 10, nombre: 'Linear Leg Press', cantidad: 1, precio: 27000 }], ajustes: {} });
    const dialogo = vista.panel.children[0];
    const form = dialogo.querySelector('form');
    assert.equal(form.noValidate, true); // A2

    // A6: prioridad (En oferta id 11 primero) + búsqueda por sinónimo/músculo ('prensa') + indicador en lista
    const busqMaq = dialogo.querySelector('[name="buscar_maq_cot"]');
    const itemsCatIni = dialogo.querySelectorAll('.catalogo-selector-item');
    assert.equal(itemsCatIni[0].querySelector('.nombre-registro').textContent, 'Iso-Lateral Row');
    assert.ok(itemsCatIni[1].querySelector('button').textContent.includes('en lista: 1'));

    busqMaq.value = 'piernas hammer';
    busqMaq.dispatch('input');
    const itemsFilt = dialogo.querySelectorAll('.catalogo-selector-item');
    assert.equal(itemsFilt.length, 1);
    assert.equal(itemsFilt[0].querySelector('.nombre-registro').textContent, 'Linear Leg Press');

    // A4: en GTQ, tipo_cambio está deshabilitado; al cambiar a USD se habilita y muestra equivalente en partida
    const monedaDoc = dialogo.querySelector('[name="moneda"]');
    const tasa = dialogo.querySelector('[name="tipo_cambio"]');
    assert.equal(tasa.disabled, true);
    monedaDoc.value = 'USD';
    monedaDoc.dispatch('change');
    assert.equal(tasa.disabled, false);
    tasa.value = '7.70';
    tasa.dispatch('input');
    const netoPartida = dialogo.querySelector('.partida-pie').children[0].textContent;
    assert.ok(netoPartida.includes('USD'));

    // A5: vigencia vencida muestra aviso y botón Renovar +15 días
    const btnRenovar = dialogo.querySelectorAll('button').find(b => b.textContent === 'Renovar +15 días');
    assert.ok(btnRenovar);
    btnRenovar.click();
    assert.ok(dialogo.querySelector('[name="vence_en"]').value >= '2026-01-01');

    // A9: descuento general vuelto a 'ninguno' reinicia valor a '0' y actualiza badge Bloque 4
    const genTipo = dialogo.querySelector('[name="general_tipo"]');
    const genVal = dialogo.querySelector('[name="general_valor"]');
    const badgeGen = dialogo.querySelector('.paso-badge-opc');
    genTipo.value = 'porcentaje';
    genTipo.dispatch('change');
    genVal.value = '10';
    genVal.dispatch('input');
    assert.ok(badgeGen.textContent.includes('Descuento general activo'));
    genTipo.value = 'ninguno';
    genTipo.dispatch('change');
    assert.equal(genVal.value, '0');
    assert.ok(badgeGen.textContent.includes('sin ajustes'));

    // A8: existen enlace de apertura PDF en nueva pestaña y barra móvil compacta con total
    assert.ok(dialogo.querySelector('.boton-enlace-previa'));
    assert.ok(dialogo.querySelector('.cotizacion-barra-movil').querySelector('strong').textContent.includes('USD'));
  } finally {
    globalThis.document = prevDoc;
  }
});

// --- Etapa 3: ALTO-01, CRIT-03, ALTO-02, ALTO-06 y preparación CRIT-04 ---
test('ALTO-01: numeroCotizacion devuelve VISTA PREVIA sin id/numero y crearPDF no muestra FG-undefined', async () => {
  assert.equal(numeroCotizacion({ vista_previa: true }), 'VISTA PREVIA');
  assert.equal(numeroCotizacion({}), 'VISTA PREVIA');
  assert.equal(numeroCotizacion({ id: 42 }), 'FG-42');
  assert.equal(numeroCotizacion({ numero: 'abc-123', id: 42 }), 'FG-ABC-123');

  const previa = {
    vista_previa: true,
    estado: 'en_revision',
    motivo: 'compra',
    creado_en: '2026-12-18T12:00:00Z',
    cliente_datos: { nombre: 'Cliente Prueba', telefono: '55112233', correo: 'c@fitgear.test' },
    items: [{ producto_id: 1, nombre: 'Linear Leg Press', cantidad: 1, precio: 27000 }],
    finanzas: calcularCotizacion({ moneda: 'GTQ', tipo_cambio: '0', items: [{ nombre: 'Linear Leg Press', cantidad: 1, precio: '27000' }] }),
    total: 27000,
    notas: 'Condiciones de prueba'
  };
  const jpg1px = { width: 1, height: 1, bytes: new Uint8Array([255, 216, 255, 217]) };
  const blob = crearPDF(previa, jpg1px, true, { marcas: { '1': 'Hammer Strength' } });
  const pdfTxt = Buffer.from(await blob.arrayBuffer()).toString('latin1');
  assert.ok(pdfTxt.includes('VISTA PREVIA'));
  assert.equal(pdfTxt.includes('FG-undefined'), false);
});

test('CRIT-03: precioCatalogoEnMoneda convierte GTQ a USD con exactitud y nunca copia GTQ como USD sin tipo de cambio', () => {
  assert.equal(precioCatalogoEnMoneda(27000, 'GTQ'), '27000.00');
  assert.equal(precioCatalogoEnMoneda(27000, 'USD', '7.70'), '3506.49');
  assert.equal(precioCatalogoEnMoneda(19000, 'USD', '7.75'), '2451.61');
  assert.equal(precioCatalogoEnMoneda(27000, 'USD', ''), '');
  assert.equal(precioCatalogoEnMoneda(27000, 'USD', null), '');
  assert.equal(precioCatalogoEnMoneda(27000, 'USD', '0'), '');
  assert.equal(precioCatalogoEnMoneda(27000, 'USD', '-7.70'), '');
  assert.equal(precioCatalogoEnMoneda(null, 'GTQ'), '');
  assert.equal(precioCatalogoEnMoneda(null, 'USD', '7.70'), '');
});

test('ALTO-02: filtrarClientesSelector filtra multipalabra, ordena y no retiene clientes previos no coincidentes', () => {
  const lista = [
    { id: 3, nombre: 'Willy de la cruz', empresa: '', telefono: '35659518', correo: '' },
    { id: 1, nombre: 'Ana Morales', empresa: 'Power Gym', telefono: '55112233', correo: 'ana@power.gt' },
    { id: 2, nombre: 'Carlos Pérez', empresa: 'Titan Fitness', telefono: '44556677', correo: 'carlos@titan.gt' }
  ];
  const todos = filtrarClientesSelector(lista, '');
  assert.deepEqual(todos.filtrados.map(c => c.id), [1, 2, 3]);

  const busq = filtrarClientesSelector(lista, 'titan carlos');
  assert.deepEqual(busq.filtrados.map(c => c.id), [2]);
  assert.equal(busq.filtrados.some(c => c.id === 3), false);

  const sinMatch = filtrarClientesSelector(lista, 'inexistente');
  assert.equal(sinMatch.filtrados.length, 0);
});

test('CRIT-03 + ALTO-02 + ALTO-06: formVentaDirecta y formAgregarMaquinariaVenta convierten USD, validan y evitan duplicados', async () => {
  const prevDoc = globalThis.document;
  const crearNodo = tag => {
    const listeners = {};
    const clases = new Set();
    const nodo = {
      tagName: String(tag).toUpperCase(),
      children: [],
      childNodes: [],
      dataset: {},
      style: {},
      attributes: {},
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      open: false,
      noValidate: false,
      parentNode: null,
      classList: {
        add(...cs) { cs.forEach(c => c && clases.add(c)); },
        remove(...cs) { cs.forEach(c => clases.delete(c)); },
        toggle(c, f) { if (f === undefined) { clases.has(c) ? clases.delete(c) : clases.add(c); } else if (f) clases.add(c); else clases.delete(c); },
        contains(c) { return clases.has(c); }
      },
      get className() { return [...clases].join(' '); },
      set className(v) { clases.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => clases.add(c)); },
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] ?? null; },
      append(...hijos) {
        for (const h of hijos) {
          if (h && typeof h === 'object') {
            h.parentNode = this;
            this.childNodes.push(h);
            if (h.tagName) this.children.push(h);
          }
        }
      },
      prepend(...hijos) {
        for (const h of [...hijos].reverse()) {
          if (h && typeof h === 'object') {
            h.parentNode = this;
            this.childNodes.unshift(h);
            if (h.tagName) this.children.unshift(h);
          }
        }
      },
      replaceChildren(...hijos) { this.children = []; this.childNodes = []; this.append(...hijos); },
      addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
      dispatch(ev, extra = {}) {
        const evt = { preventDefault() {}, target: this, ...extra };
        if (ev === 'input' && this.oninput) this.oninput(evt);
        if (ev === 'change' && this.onchange) this.onchange(evt);
        if (ev === 'submit' && this.onsubmit) this.onsubmit(evt);
        for (const fn of listeners[ev] || []) fn(evt);
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (sel === 'label' && cur.tagName === 'LABEL') return cur;
          if (sel === 'details' && cur.tagName === 'DETAILS') return cur;
          if (sel.startsWith('.') && cur.classList.contains(sel.slice(1))) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const walk = n => {
          if (!n || typeof n !== 'object' || !n.tagName) return;
          const matchClass = sel.startsWith('.') && n.classList.contains(sel.slice(1));
          const matchName = sel.startsWith('[name="') && n.name === sel.slice(7, -2);
          const matchTag = !sel.startsWith('.') && !sel.startsWith('[') && sel.split(',').map(s => s.trim().toUpperCase()).includes(n.tagName);
          if (matchClass || matchName || matchTag) out.push(n);
          for (const c of n.children || []) walk(c);
        };
        walk(this);
        return out;
      },
      showModal() {}, close() {}, remove() {}, focus() {}, scrollIntoView() {}, click() { return this.onclick?.(); }
    };
    return nodo;
  };

  try {
    globalThis.document = { createElement: crearNodo, createTextNode: t => ({ nodeType: 3, textContent: t }) };
    const vista = Object.create(AdminView.prototype);
    vista.panel = crearNodo('div');
    vista.productos = [
      { id: 10, nombre: 'Linear Leg Press', marca: 'Hammer Strength', precio: 27000, existencias: 2, estado: 'disponible', publicado: true },
      { id: 11, nombre: 'Iso-Lateral Row', marca: 'Hammer Strength', precio: 25000, oferta: true, precio_oferta: 21000, existencias: 1, estado: 'disponible', publicado: true }
    ];
    vista.comercial = {
      clientes: [
        { id: 1, nombre: 'Ana Morales', empresa: 'Power Gym', telefono: '55112233', correo: '' },
        { id: 2, nombre: 'Willy de la cruz', empresa: 'Titan', telefono: '35659518', correo: '' }
      ],
      solicitudes: [], seguimientos: [], cotizaciones: [], ventas: [], pagos: []
    };
    vista.notificar = () => {};
    let enviadoVenta = null;
    vista.onComercial = async (accion, datos) => { enviadoVenta = { accion, datos }; return 99; };

    // 1. Venta directa: ALTO-02 sin cliente pegajoso + CRIT-03 USD con conversión exacta + ALTO-06 noValidate
    vista.formVentaDirecta();
    const dlg = vista.panel.children[0];
    const form = dlg.querySelector('form');
    assert.equal(form.noValidate, true);

    const selCli = dlg.querySelector('[name="cliente_id"]');
    const busqCli = dlg.querySelector('[name="buscar_cliente_venta"]');
    assert.equal(selCli.value, ''); // placeholder inicial sin auto-seleccionar cliente erróneo
    busqCli.value = 'willy';
    busqCli.dispatch('input');
    assert.equal(selCli.value, '2');
    assert.equal(selCli.children.length, 1);

    // Cambiar a USD sin tipo de cambio y agregar producto del catálogo: NO copia 21000 GTQ como USD
    const divisa = dlg.querySelector('[name="moneda"]');
    const tc = dlg.querySelector('[name="tipo_cambio"]');
    assert.equal(tc.disabled, true);
    divisa.value = 'USD';
    divisa.dispatch('change');
    assert.equal(tc.disabled, false);

    // Prioridad catálogo: Iso-Lateral Row (En oferta, Q 21,000) aparece primero
    const btnAddPrimero = dlg.querySelectorAll('.catalogo-selector-item')[0].querySelector('button');
    btnAddPrimero.click();
    assert.equal(dlg.querySelector('[name="p_0"]').value, ''); // vacío hasta indicar tipo de cambio

    // Al ingresar tipo de cambio 7.70 convierte automáticamente Q 21,000 -> USD 2727.27
    tc.value = '7.70';
    tc.dispatch('input');
    assert.equal(dlg.querySelector('[name="p_0"]').value, '2727.27');

    // Campos de equipo personalizado deshabilitados mientras details esté cerrado
    assert.equal(dlg.querySelector('[name="pers_nom"]').disabled, true);

    // Validación de stock y anticipo superior al total bloquea envío con mensaje claro
    const inCant0 = dlg.querySelector('[name="c_0"]');
    inCant0.value = '5';
    inCant0.dispatch('input');
    await form.onsubmit({ preventDefault() {} });
    assert.equal(enviadoVenta, null);
    assert.ok(dlg.querySelector('.aviso-dialogo').textContent.includes('disponibles en stock: 1'));
    inCant0.value = '1';
    inCant0.dispatch('input');

    const inAnt = dlg.querySelector('[name="anticipo"]');
    inAnt.value = '9999';
    inAnt.dispatch('input');
    await form.onsubmit({ preventDefault() {} });
    assert.equal(enviadoVenta, null);
    assert.ok(dlg.querySelector('.aviso-dialogo').textContent.includes('superar el total'));
    inAnt.value = '500';
    inAnt.dispatch('input');

    // Enviar formulario válido y comprobar estabilidad de clave idempotente en reintento idéntico
    const claves = [];
    vista.onComercial = async (accion, datos) => {
      enviadoVenta = { accion, datos };
      claves.push(datos.clave);
      if (claves.length === 1) throw new Error('Error de red simulado');
      return 99;
    };
    await form.onsubmit({ preventDefault() {} });
    await form.onsubmit({ preventDefault() {} });
    assert.equal(claves.length, 2);
    assert.equal(claves[0], claves[1]); // misma clave UUID ante reintento idéntico (evita duplicados)
    assert.equal(enviadoVenta.accion, 'venta-directa');
    assert.equal(enviadoVenta.datos.cliente_id, 2);
    assert.equal(enviadoVenta.datos.moneda, 'USD');
    assert.equal(enviadoVenta.datos.tipo_cambio, '7.70');
    assert.equal(enviadoVenta.datos.anticipo, '500.00');
    assert.equal(enviadoVenta.datos.items[0].precio, '2727.27');

    // 2. Ampliación de compra en USD: convierte catálogo con tipo_cambio de la venta
    vista.panel.replaceChildren();
    enviadoVenta = null;
    vista.onComercial = async (accion, datos) => { enviadoVenta = { accion, datos }; return 100; };
    const ventaUsd = { id: 5, moneda: 'USD', tipo_cambio: 7.7, total: 3000, items: [] };
    const resUsd = { folio: 'REC-2026-0005', moneda: 'USD', total: 3000, abonado: 1000, saldo: 2000 };
    vista.formAgregarMaquinariaVenta(ventaUsd, resUsd);
    const dlgAmp = vista.panel.children[0];
    assert.equal(dlgAmp.querySelector('form').noValidate, true);
    dlgAmp.querySelectorAll('.catalogo-selector-item')[0].querySelector('button').click();
    assert.equal(dlgAmp.querySelector('[name="ap_0"]').value, '2727.27');
    await dlgAmp.querySelector('form').onsubmit({ preventDefault() {} });
    assert.equal(enviadoVenta.accion, 'agregar-items-venta');
    assert.equal(enviadoVenta.datos.items[0].precio, '2727.27');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('CRIT-04 Etapa 4 activa: confirmación de venta usa 1 sola RPC atómica por defecto y conserva modo legado de respaldo', async () => {
  assert.equal(CONFIRMACION_VENTA_ATOMICA_ACTIVA, true);

  // Validación del constructor de payload
  assert.throws(() => construirPayloadConfirmarVenta({ cotizacion: 7, anticipo: -10 }), /Anticipo inválido/);
  const legacy = construirPayloadConfirmarVenta({ cotizacion: 7, anticipo: 2500, medio: 'Transferencia bancaria', referencia: 'BOL-1', clave: '11111111-1111-4111-8111-111111111111' }, { atomico: false });
  assert.deepEqual(legacy, { p_cotizacion: 7, p_anticipo: 0 });

  const atomico = construirPayloadConfirmarVenta({ cotizacion: 7, anticipo: 2500, medio: 'Transferencia bancaria', referencia: 'BOL-1', clave: '11111111-1111-4111-8111-111111111111' });
  assert.deepEqual(atomico, {
    p_cotizacion: 7,
    p_anticipo: 2500,
    p_medio: 'Transferencia bancaria',
    p_referencia: 'BOL-1',
    p_clave: '11111111-1111-4111-8111-111111111111'
  });

  // Controlador en modo por defecto (Etapa 4 activa): 1 sola RPC atómica sin registrar_abono separado
  const llamadasDefault = [];
  const modeloMock = {
    token: 'tok',
    accionComercial: async (fn, args) => { llamadasDefault.push({ fn, args }); return 89; },
    obtenerTablaComercial: async () => [],
    obtenerProductos: async () => []
  };
  const vistaMock = { comercial: {}, mostrarComercial() {}, notificar() {}, mostrarProductos() {} };
  const ctrlDefault = new AdminController(modeloMock, vistaMock);
  ctrlDefault.notificarCambioCatalogo = () => {};
  ctrlDefault.cargarProductos = async () => {};
  await ctrlDefault.accionComercial('pedido', { cotizacion: 7, anticipo: 1000, medio: 'Efectivo', referencia: 'R-1', clave: '33333333-3333-4333-8333-333333333333' });
  assert.deepEqual(llamadasDefault.map(x => x.fn), ['confirmar_venta']);
  assert.deepEqual(llamadasDefault[0].args, {
    p_cotizacion: 7,
    p_anticipo: 1000,
    p_medio: 'Efectivo',
    p_referencia: 'R-1',
    p_clave: '33333333-3333-4333-8333-333333333333'
  });

  // Modo legado explícito (respaldo ante reversión): confirmar_venta(2 args) + registrar_abono
  const llamadasLegado = [];
  const modeloLegado = { ...modeloMock, accionComercial: async (fn, args) => { llamadasLegado.push({ fn, args }); return 88; } };
  const ctrlLegado = new AdminController(modeloLegado, vistaMock, { confirmacionAtomica: false });
  ctrlLegado.notificarCambioCatalogo = () => {};
  ctrlLegado.cargarProductos = async () => {};
  await ctrlLegado.accionComercial('pedido', { cotizacion: 7, anticipo: 1000, medio: 'Efectivo', referencia: 'R-1', clave: '22222222-2222-4222-8222-222222222222' });
  assert.deepEqual(llamadasLegado.map(x => x.fn), ['confirmar_venta', 'registrar_abono']);
  assert.deepEqual(llamadasLegado[0].args, { p_cotizacion: 7, p_anticipo: 0 });
});

test('Etapa 4 snapshot y folios: prepararEstadoRecibo alinea PDF, folio permanente numero_abono y snapshot en acumulativo e individual', async () => {
  const jpg1px = { width: 1, height: 1, bytes: new Uint8Array([255, 216, 255, 217]) };
  const venta = {
    id: 12,
    numero_recibo: 'REC-2026-0012',
    fecha_compra: '2026-12-18',
    total: 20000,
    moneda: 'GTQ',
    items: [{ producto_id: 1, nombre: 'Linear Leg Press', marca: 'Hammer Strength', cantidad: 1, precio: 20000 }]
  };
  const pagos = [
    { id: 101, venta_id: 12, numero_abono: 1, fecha: '2026-12-10T12:00:00Z', monto: 5000, medio: 'Transferencia', estado: 'anulado' },
    { id: 102, venta_id: 12, numero_abono: 2, fecha: '2026-12-01T12:00:00Z', monto: 6000, medio: 'Depósito', estado: 'valido' },
    { id: 103, venta_id: 12, numero_abono: 100, fecha: '2026-12-15T12:00:00Z', monto: 4000, medio: 'Efectivo', estado: 'valido' }
  ];

  // Individual sobre pago #2 (tras anular pago #1 y retrodatar fecha): usa numero_abono=2 -> -P02
  const estInd = prepararEstadoRecibo(venta, pagos, { tipo: 'individual', pagoId: 102, version: 1 });
  assert.equal(estInd.folio, 'REC-2026-0012-P02');
  assert.deepEqual(estInd.snapshot, {
    total: 20000,
    moneda: 'GTQ',
    abonos_anteriores: 0,
    monto_abono: 6000,
    total_acumulado: 6000,
    saldo_pendiente: 14000,
    pagos_count: 2,
    pagos_anulados_count: 1,
    ultimo_pago_id: 103,
    folio_previsto: 'REC-2026-0012-P02',
    items: venta.items
  });

  // Individual sobre pago #100 (sin truncar a 2 dígitos) y revisión 2 -> -P100-r2
  const est100 = prepararEstadoRecibo(venta, pagos, { tipo: 'individual', pagoId: 103, version: 2 });
  assert.equal(est100.folio, 'REC-2026-0012-P100-r2');
  assert.equal(est100.snapshot.abonos_anteriores, 6000);
  assert.equal(est100.snapshot.monto_abono, 4000);
  assert.equal(est100.snapshot.total_acumulado, 10000);
  assert.equal(est100.snapshot.saldo_pendiente, 10000);

  // Acumulativo v3
  const estAcum = prepararEstadoRecibo(venta, pagos, { tipo: 'acumulativo', version: 3 });
  assert.equal(estAcum.folio, 'REC-2026-0012-v3');
  assert.equal(estAcum.snapshot.abonos_anteriores, 6000);
  assert.equal(estAcum.snapshot.monto_abono, 4000);
  assert.equal(estAcum.snapshot.total_acumulado, 10000);
  assert.equal(estAcum.snapshot.saldo_pendiente, 10000);

  // El PDF impreso lleva exactamente el mismo folio permanente (-P02)
  const pdfInd = Buffer.from(await crearReciboPDF(venta, pagos, jpg1px, { tipo: 'individual', pagoId: 102, version: 1 }).arrayBuffer()).toString('latin1');
  assert.ok(pdfInd.includes('REC-2026-0012-P02'));
  assert.equal(pdfInd.includes('REC-2026-0012-P01'), false);
});
