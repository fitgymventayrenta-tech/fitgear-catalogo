// Suite unificada de pruebas unitarias, seguridad, cotizaciones, PDF y cabeceras HTTP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { AdminModel } from '../admin/model.js';
import { AdminController } from '../admin/controller.js';
import { CatalogoView, ProductoModel } from '../js/catalogo.js';
import {
  estadoAtencion,
  formatoTotalesMoneda,
  indexarPorCliente,
  metricasComerciales,
  numeroALetras,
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
  const c = doc(); c.items[0].descripcion = 'Máquina profesional de prueba. '.repeat(150);
  const jpg1px = { width: 1, height: 1, bytes: new Uint8Array([255, 216, 255, 217]) };
  const s = Buffer.from(await crearPDF(c, jpg1px, false, { fotos: { 'idx:0': jpg1px }, marcas: { 'idx:0': 'Hammer Strength' }, direccion: 'Zona 10, Guatemala' }).arrayBuffer()).toString('latin1');
  assert.match(s, /^%PDF-1.4/); assert.match(s, /MediaBox \[0 0 612 792\]/); assert.match(s, /\/Count [2-9]/);
  assert.ok(s.includes('Prensa \\(QA\\)')); assert.ok(s.includes('Hammer Strength')); assert.ok(s.includes('Zona 10, Guatemala')); assert.ok(s.includes('/Foto1 Do'));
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
  // 1. pedido con anticipo + método + referencia: pasa p_anticipo=0 a confirmar_venta y registra 1 solo abono idempotente
  const llamadasPedido = [];
  const modeloPed = {
    token: 't-ped',
    obtenerProductos: async () => [],
    obtenerTablaComercial: async () => [],
    accionComercial: async (nombre, params) => {
      llamadasPedido.push([nombre, params]);
      if (nombre === 'confirmar_venta') return 91;
      if (nombre === 'registrar_abono') return 301;
      return null;
    }
  };
  const vistaPed = { comercial: {}, mostrarComercial: () => {}, mostrarProductos: () => {}, notificar: () => {} };
  const ctrlPed = new AdminController(modeloPed, vistaPed);
  const vid = await ctrlPed.accionComercial('pedido', {
    cotizacion: 12, anticipo: 5000, medio: 'Transferencia bancaria', referencia: 'AUT-7788', clave: '11111111-1111-4111-8111-111111111111'
  });
  assert.equal(vid, 91);
  assert.equal(llamadasPedido.length, 2);
  assert.deepEqual(llamadasPedido[0], ['confirmar_venta', { p_cotizacion: 12, p_anticipo: 0 }]);
  assert.equal(llamadasPedido[1][0], 'registrar_abono');
  assert.equal(llamadasPedido[1][1].p_datos.venta_id, 91);
  assert.equal(llamadasPedido[1][1].p_datos.monto, '5000.00');
  assert.equal(llamadasPedido[1][1].p_datos.medio, 'Transferencia bancaria');
  assert.equal(llamadasPedido[1][1].p_datos.referencia, 'AUT-7788');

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

  // 4. PDF incluye las etiquetas obligatorias y valores reales / Sin registrar
  const jpg1px = { width: 1, height: 1, bytes: new Uint8Array([255, 216, 255, 217]) };
  const cot = {
    id: 99, numero: '00000000-0000-4000-8000-000000000099', creado_en: '2026-12-14T12:00:00Z',
    estado: 'aprobada', aprobada_en: '2026-12-14T12:05:00Z', automatica: false, motivo: 'compra',
    cliente_datos: { nombre: 'Cliente Prueba', telefono: '55112233' },
    items: [
      { producto_id: 1, nombre: 'Linear Leg Press', cantidad: 1, precio: 27000 },
      { producto_id: 2, nombre: 'Glute Drive', cantidad: 1, precio: 19000 }
    ],
    total: 46000
  };
  const pdfStr = Buffer.from(await crearPDF(cot, jpg1px, false, {
    productos: {
      '1': { id: 1, nombre: 'Linear Leg Press', marca: 'Hammer Strength', area: 'Cuádriceps y glúteos', modelo: 'Plate Loaded' },
      '2': { id: 2, nombre: 'Glute Drive', marca: 'Hammer Strength', area: '', modelo: '' }
    }
  }).arrayBuffer()).toString('latin1');
  assert.ok(pdfStr.includes('Serie o l'));
  assert.ok(pdfStr.includes('Plate Loaded'));
  assert.ok(pdfStr.includes('Hammer Strength'));
  assert.ok(pdfStr.includes('Sin registrar'));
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
