// Reglas comerciales, validaciones, formateadores y utilidades DOM seguras compartidas.

export const ESTADOS_ATENCION = { pendiente: 'Pendiente', contactado: 'Atendido' };
export const estadoAtencion = s => (['contactado', 'finalizado'].includes(s.estado) ? 'contactado' : 'pendiente');
export const numeroCotizacion = c => {
  if (c?.numero) return `FG-${String(c.numero).toUpperCase()}`;
  if (c?.id != null && c.id !== '') return `FG-${c.id}`;
  return 'VISTA PREVIA';
};
export const numeroReciboVenta = v => v?.numero_recibo || `REC-${String(v?.id ?? '0').padStart(4, '0')}`;

export const ESTADOS_FINANCIEROS_VENTA = {
  pendiente_pago: 'Pendiente de pago',
  pago_parcial: 'Pago parcial',
  liquidado: 'Liquidado'
};

export const ESTADOS_ENTREGA_VENTA = {
  pendiente: 'Pendiente de entrega',
  entrega_parcial: 'Entrega parcial',
  en_preparacion: 'En preparación',
  enviada: 'Enviada',
  entregada: 'Entregado'
};

export const METODOS_PAGO = [
  'Transferencia bancaria',
  'Depósito bancario',
  'Efectivo',
  'Tarjeta / POS',
  'Cheque',
  'Otro'
];

export const moneda = (valor, divisa = 'GTQ') =>
  `${divisa === 'USD' ? 'USD' : 'Q'} ${Number(valor || 0).toLocaleString('es-GT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function resumenFinancieroVenta(venta, pagosTodos = [], hoyIso = null) {
  const divisa = venta?.moneda === 'USD' ? 'USD' : 'GTQ';
  const totalCent = Math.max(0, Math.round(Number(venta?.total || 0) * 100));
  const pagos = (pagosTodos || [])
    .filter(p => String(p.venta_id) === String(venta?.id))
    .slice()
    .sort((a, b) => {
      const ta = new Date(a.fecha || 0).getTime();
      const tb = new Date(b.fecha || 0).getTime();
      return ta !== tb ? ta - tb : Number(a.id || 0) - Number(b.id || 0);
    });

  let acumCent = 0;
  let orden = 0;
  let ultimoValido = null;
  let abonosAnterioresCent = 0;
  const historial = pagos.map(p => {
    const anulado = p.estado === 'anulado';
    const montoCent = Math.max(0, Math.round(Number(p.monto || 0) * 100));
    const saldoAnteriorCent = Math.max(0, totalCent - acumCent);
    if (!anulado) {
      abonosAnterioresCent = acumCent;
      acumCent += montoCent;
      orden += 1;
      ultimoValido = p;
    }
    const saldoPosteriorCent = Math.max(0, totalCent - acumCent);
    return {
      ...p,
      anulado,
      orden: anulado ? null : orden,
      saldo_anterior: saldoAnteriorCent / 100,
      saldo_posterior: saldoPosteriorCent / 100
    };
  });

  const saldoCent = Math.max(0, totalCent - acumCent);
  const estado_financiero = totalCent > 0 && saldoCent === 0
    ? 'liquidado'
    : acumCent > 0
      ? 'pago_parcial'
      : 'pendiente_pago';

  const hoy = hoyIso || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guatemala', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  let pago_acordado_estado = null;
  if (venta?.fecha_pago_acordada && saldoCent > 0) {
    if (venta.fecha_pago_acordada < hoy) pago_acordado_estado = 'vencido';
    else {
      const diffDias = Math.round((new Date(`${venta.fecha_pago_acordada}T00:00:00Z`) - new Date(`${hoy}T00:00:00Z`)) / 86400000);
      pago_acordado_estado = diffDias <= 7 ? 'proximo' : 'programado';
    }
  }

  return {
    moneda: divisa,
    folio: numeroReciboVenta(venta),
    total: totalCent / 100,
    abonado: acumCent / 100,
    saldo: saldoCent / 100,
    porcentaje: totalCent > 0 ? Math.min(100, Math.round((acumCent / totalCent) * 1000) / 10) : 0,
    estado_financiero,
    estado_financiero_texto: ESTADOS_FINANCIEROS_VENTA[estado_financiero],
    estado_entrega_texto: ESTADOS_ENTREGA_VENTA[venta?.estado_entrega] || 'Pendiente de entrega',
    historial,
    abonos_validos: orden,
    ultimo_pago: ultimoValido,
    abonos_anteriores: ultimoValido ? abonosAnterioresCent / 100 : 0,
    nuevo_abono: ultimoValido ? Math.round(Number(ultimoValido.monto || 0) * 100) / 100 : 0,
    pago_acordado_estado
  };
}

export function resumenCuentasPorCobrar(ventas = [], pagos = []) {
  const porMoneda = () => ({ GTQ: 0, USD: 0 });
  const vendido = porMoneda(), cobrado = porMoneda(), saldo = porMoneda();
  const clientesConSaldo = new Set();
  let liquidadas = 0, porEntregar = 0;

  for (const v of ventas || []) {
    const r = resumenFinancieroVenta(v, pagos);
    const m = r.moneda === 'USD' ? 'USD' : 'GTQ';
    vendido[m] += Math.round(r.total * 100);
    cobrado[m] += Math.round(r.abonado * 100);
    saldo[m] += Math.round(r.saldo * 100);
    if (r.saldo > 0 && v.cliente_id != null) clientesConSaldo.add(String(v.cliente_id));
    if (r.estado_financiero === 'liquidado') liquidadas++;
    if (v.estado_entrega !== 'entregada') porEntregar++;
  }
  const aDec = o => ({ GTQ: o.GTQ / 100, USD: o.USD / 100 });
  return {
    vendido: aDec(vendido),
    cobrado: aDec(cobrado),
    saldo: aDec(saldo),
    clientesConSaldo: clientesConSaldo.size,
    liquidadas,
    porEntregar
  };
}

export function formatoTotalesMoneda(totales = { GTQ: 0, USD: 0 }) {
  const gtq = Number(totales?.GTQ || 0);
  const usd = Number(totales?.USD || 0);
  if (usd > 0 && gtq > 0) return `${moneda(gtq, 'GTQ')} · ${moneda(usd, 'USD')}`;
  if (usd > 0) return moneda(usd, 'USD');
  return moneda(gtq, 'GTQ');
}

export function numeroALetras(monto, divisa = 'GTQ') {
  const centavosTotales = Math.max(0, Math.round(Number(monto || 0) * 100));
  const entero = Math.floor(centavosTotales / 100);
  const centavos = String(centavosTotales % 100).padStart(2, '0');

  const UNIDADES = ['', 'UN', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE'];
  const ESPECIALES = ['DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISÉIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE'];
  const VEINTIS = ['VEINTE', 'VEINTIÚN', 'VEINTIDÓS', 'VEINTITRÉS', 'VEINTICUATRO', 'VEINTICINCO', 'VEINTISÉIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE'];
  const DECENAS = ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
  const CENTENAS = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];

  const menoresMil = n => {
    if (n === 0) return '';
    if (n === 100) return 'CIEN';
    const c = Math.floor(n / 100), r = n % 100;
    const partes = [];
    if (c > 0) partes.push(CENTENAS[c]);
    if (r >= 1 && r <= 9) partes.push(UNIDADES[r]);
    else if (r >= 10 && r <= 19) partes.push(ESPECIALES[r - 10]);
    else if (r >= 20 && r <= 29) partes.push(VEINTIS[r - 20]);
    else if (r >= 30) {
      const d = Math.floor(r / 10), u = r % 10;
      partes.push(u ? `${DECENAS[d]} Y ${UNIDADES[u]}` : DECENAS[d]);
    }
    return partes.join(' ');
  };

  let texto = '';
  if (entero === 0) {
    texto = 'CERO';
  } else {
    const millones = Math.floor(entero / 1000000);
    const miles = Math.floor((entero % 1000000) / 1000);
    const resto = entero % 1000;
    const partes = [];
    if (millones === 1) partes.push('UN MILLÓN');
    else if (millones > 1) partes.push(`${menoresMil(millones)} MILLONES`);
    if (miles === 1) partes.push('MIL');
    else if (miles > 1) partes.push(`${menoresMil(miles)} MIL`);
    if (resto > 0) partes.push(menoresMil(resto));
    texto = partes.join(' ');
  }

  const esMillonExacto = entero >= 1000000 && entero % 1000000 === 0;
  const nombreDivisa = divisa === 'USD'
    ? (entero === 1 ? 'DÓLAR ESTADOUNIDENSE' : esMillonExacto ? 'DE DÓLARES ESTADOUNIDENSES' : 'DÓLARES ESTADOUNIDENSES')
    : (entero === 1 ? 'QUETZAL' : esMillonExacto ? 'DE QUETZALES' : 'QUETZALES');
  return `${texto} ${nombreDivisa} CON ${centavos}/100`;
}

export const fecha = valor =>
  valor ? new Date(valor).toLocaleString('es-GT', { timeZone: 'America/Guatemala' }) : 'Sin programar';

export const telefonoNormalizado = valor => {
  const digitos = String(valor || '').replace(/\D/g, '');
  return digitos.length === 8 ? `502${digitos}` : digitos;
};

export function normalizarProducto(p) {
  return {
    ...p,
    id: p.id,
    nombre: p.nombre ?? '',
    marca: p.marca ?? '',
    categoria: p.categoria ?? '',
    descripcion: p.descripcion ?? '',
    precio: p.precio,
    moneda: 'GTQ',
    existencias: p.existencias ?? 0,
    color: p.color ?? '',
    peso_kg: p.peso_kg,
    dimensiones: p.dimensiones ?? '',
    imagen: p.imagen_url ?? '',
    estado: Number(p.existencias) <= 0 ? 'vendida' : p.estado ?? 'vendida',
    oferta: Boolean(p.oferta),
    preventa: Boolean(p.preventa),
    imagenes: Array.isArray(p.imagenes) ? p.imagenes : []
  };
}

export function resumenCliente(cliente, datos = {}) {
  const pertenece = fila => String(fila.cliente_id) === String(cliente.id);
  const solicitudes = (datos.solicitudes || []).filter(pertenece);
  const ventas = (datos.ventas || []).filter(pertenece);
  const pendientes = solicitudes.filter(s => estadoAtencion(s) === 'pendiente').length;
  return {
    solicitudes,
    ventas,
    pendientes,
    atencion: !solicitudes.length ? 'sin_solicitudes' : pendientes ? 'pendiente' : 'contactado',
    recurrente: ventas.length > 0
  };
}

export function indexarPorCliente(filas = []) {
  const indice = new Map();
  for (const fila of filas) {
    if (fila.cliente_id == null) continue;
    const clave = String(fila.cliente_id);
    const lista = indice.get(clave);
    if (lista) lista.push(fila);
    else indice.set(clave, [fila]);
  }
  return indice;
}

export function metricasComerciales(datos, ahora = Date.now()) {
  const { clientes = [], solicitudes = [], seguimientos = [], cotizaciones = [], ventas = [] } = datos;
  const contactados = new Set(
    solicitudes.filter(s => estadoAtencion(s) === 'contactado' && s.cliente_id != null).map(s => String(s.cliente_id))
  );
  const reemplazadas = new Set(cotizaciones.map(c => c.revision_de).filter(id => id != null).map(String));
  const pendientesCot = new Set(['pendiente', 'borrador', 'en_revision', 'aprobada', 'emitida', 'enviada']);

  let segPend = 0, segProg = 0, segVenc = 0, segComp = 0;
  for (const s of seguimientos) {
    if (s.completado) segComp++;
    else {
      segPend++;
      if (s.siguiente_contacto) {
        if (new Date(s.siguiente_contacto).getTime() >= ahora) segProg++;
        else segVenc++;
      }
    }
  }

  return {
    'total-solicitudes': solicitudes.length,
    'solicitudes-pendientes': solicitudes.filter(s => estadoAtencion(s) === 'pendiente').length,
    'solicitudes-contactadas': contactados.size,
    'total-clientes': clientes.length,
    'seguimientos-pendientes': segPend,
    'seguimientos-programados': segProg,
    'seguimientos-vencidos': segVenc,
    'solicitudes-finalizadas': segComp,
    'cotizaciones-pendientes': cotizaciones.filter(c => pendientesCot.has(c.estado) && !reemplazadas.has(String(c.id))).length,
    'ventas-concretadas': ventas.length
  };
}

export function validarSolicitudComercial(datos, productos = []) {
  const normal = telefonoNormalizado(datos.telefono);
  if (
    typeof datos.nombre !== 'string' ||
    datos.nombre.trim().length < 3 ||
    datos.nombre.trim().length > 120 ||
    !/^\+?[0-9 ()-]{8,22}$/.test(datos.telefono || '') ||
    normal.length < 8 ||
    normal.length > 15
  ) {
    throw new Error('Revisa el nombre y el teléfono o WhatsApp.');
  }
  if (datos.correo && (datos.correo.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(datos.correo))) {
    throw new Error('Revisa el correo electrónico.');
  }
  if ((datos.mensaje || '').length > 2000 || !['compra', 'preventa', 'renta'].includes(datos.operacion || 'compra') || datos.website) {
    throw new Error('Revisa los datos de la solicitud.');
  }

  const cantidadValida = n => Number.isInteger(Number(n)) && Number(n) >= 1 && Number(n) <= 999;
  if (datos.tipo === 'personalizada') {
    const d = datos.personalizada || {};
    const presOk =
      d.presupuesto === '' ||
      d.presupuesto == null ||
      (Number.isFinite(Number(d.presupuesto)) && Number(d.presupuesto) >= 0 && /^\d{1,10}(\.\d{1,2})?$/.test(String(d.presupuesto)));
    if (!d.maquina?.trim() || d.maquina.length > 160 || (d.marca || '').length > 100 || !cantidadValida(d.cantidad) || !presOk) {
      throw new Error('Indica la máquina, una cantidad válida y revisa el presupuesto.');
    }
    return;
  }

  const items = datos.productos;
  const idsCatalogo = new Set(productos.map(p => String(p.id)));
  if (
    !Array.isArray(items) ||
    items.length < 1 ||
    items.length > 20 ||
    new Set(items.map(i => String(i.producto_id))).size !== items.length ||
    !items.every(i => cantidadValida(i.cantidad) && idsCatalogo.has(String(i.producto_id)))
  ) {
    throw new Error('Selecciona entre una y veinte máquinas, con cantidades entre 1 y 999.');
  }
}

export const normalizarBusqueda = valor =>
  String(valor || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const SINONIMOS = [
  ['leg press', 'prensa', 'prensa de piernas'],
  ['piernas', 'legs', 'leg press', 'leg extension', 'leg curl'],
  ['chest', 'pecho', 'pectoral', 'pectorales'],
  ['back', 'espalda'],
  ['row', 'rowing', 'remo'],
  ['shoulder', 'hombro', 'hombros'],
  ['leg extension', 'extension de piernas', 'cuadriceps'],
  ['leg curl', 'curl de piernas', 'femoral', 'femorales'],
  ['treadmill', 'caminadora', 'cinta de correr'],
  ['bike', 'bicicleta'],
  ['elliptical', 'eliptica']
];

export function textoBusquedaProducto(p) {
  let texto = normalizarBusqueda([p.nombre, p.marca, p.modelo, p.categoria, p.area, p.musculos, p.grupo_muscular, p.descripcion].join(' '));
  const original = ` ${texto} `;
  for (const grupo of SINONIMOS) {
    if (grupo.some(alias => original.includes(` ${alias} `))) texto += ` ${grupo.join(' ')}`;
  }
  return texto;
}

const precioValido = v => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null);

export function preciosProducto(p) {
  const normal = precioValido(p.precio);
  const preventa = p.preventa ? precioValido(p.precio_especial) : null;
  const rebaja = precioValido(p.precio_oferta);
  const oferta = p.oferta && normal !== null && rebaja !== null && rebaja < normal && (!p.preventa || (preventa !== null && rebaja < preventa)) ? rebaja : null;
  return { normal, preventa, oferta, vigente: oferta ?? (p.preventa ? preventa : normal) };
}

export const precioProducto = p => preciosProducto(p).vigente;

export function validarPreciosProducto(p) {
  for (const campo of ['precio', 'precio_especial', 'precio_oferta']) {
    const v = p[campo];
    if (v != null && (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 9999999999 || Math.abs(v * 100 - Math.round(v * 100)) > 0.0001)) {
      throw new Error('Los precios deben ser importes válidos con hasta dos decimales.');
    }
  }
  if (p.preventa && p.precio_especial == null) throw new Error('Indica el precio de preventa.');
  if (p.oferta && (p.precio == null || p.precio_oferta == null || p.precio_oferta >= p.precio)) {
    throw new Error('El precio de oferta debe ser inferior al precio normal.');
  }
  if (p.oferta && p.preventa && p.precio_oferta >= p.precio_especial) {
    throw new Error('La oferta también debe ser inferior al precio de preventa.');
  }
}

export function disponibilidadProducto(p) {
  if (p.preventa) return { clave: 'preventa', texto: 'PREVENTA', detalle: 'Consulta plazo de entrega y condiciones de reserva.' };
  if (Number(p.existencias) > 0 && p.estado === 'disponible') {
    return { clave: 'disponible', texto: 'Disponible', detalle: `${p.existencias} ${Number(p.existencias) === 1 ? 'unidad disponible' : 'unidades disponibles'}` };
  }
  if (Number(p.existencias) > 0 && p.estado === 'reservada') {
    return { clave: 'reservada', texto: 'Reservada', detalle: 'Consulta la próxima disponibilidad o equipos similares.' };
  }
  return { clave: 'vendida', texto: 'Sin existencias', detalle: 'Consulta opciones de reposición o equipos similares.' };
}

export function prioridadCatalogo(p) {
  const clave = disponibilidadProducto(p).clave;
  if (clave === 'vendida') return 4;
  if (clave === 'reservada') return 3;
  if (preciosProducto(p).oferta !== null) return 0;
  if (clave === 'preventa') return 1;
  if (clave === 'disponible') return 2;
  return 4;
}

export function fichaMaquina(item = {}, producto = null, marcaAlterna = '') {
  const campos = [
    ['grupo_muscular', 'Músculo o grupo muscular', /^(?:músculo o grupo muscular|grupo muscular|músculos?|área(?: de entrenamiento)?)\s*:\s*(.+)$/iu],
    ['marca', 'Marca', /^marca\s*:\s*(.+)$/iu],
    ['serie', 'Serie o línea', /^(?:serie o línea(?: de fabricación)?|serie|línea(?: de fabricación)?|modelo)\s*:\s*(.+)$/iu]
  ];
  const leer = (...valores) => valores.find(v => typeof v === 'string' && v.trim())?.trim() || '';
  const extraer = descripcion => {
    const datos = {};
    const texto = String(descripcion || '').split(/\r?\n/).filter(linea => {
      for (const [campo, , patron] of campos) {
        const valor = linea.trim().match(patron)?.[1];
        if (!valor?.trim()) continue;
        datos[campo] ||= valor.trim();
        return false;
      }
      return true;
    }).join('\n').trim();
    return { datos, texto };
  };
  const partida = extraer(item.descripcion);
  const catalogo = extraer(producto?.descripcion);
  const valores = {
    grupo_muscular: leer(
      item.grupo_muscular, item.musculos, partida.datos.grupo_muscular, item.area,
      producto?.grupo_muscular, producto?.musculos, catalogo.datos.grupo_muscular, producto?.area
    ),
    marca: leer(item.marca, partida.datos.marca, producto?.marca, marcaAlterna, catalogo.datos.marca),
    serie: leer(
      item.serie, item.linea, partida.datos.serie, item.modelo,
      producto?.serie, producto?.linea, catalogo.datos.serie, producto?.modelo
    )
  };
  return {
    nombre: leer(item.nombre, item.nombre_producto, producto?.nombre),
    valores,
    campos: campos.map(([campo, etiqueta]) => [etiqueta, valores[campo]]),
    descripcion: partida.texto
  };
}

function parseDecimalBigInt(valor, dec) {
  const s = String(valor ?? '').trim();
  if (!new RegExp(`^\\d{1,12}(\\.\\d{1,${dec}})?$`).test(s)) return null;
  const [a, b = ''] = s.split('.');
  return BigInt(a) * 10n ** BigInt(dec) + BigInt(b.padEnd(dec, '0'));
}

export function precioCatalogoEnMoneda(precioGtq, monedaDestino = 'GTQ', tipoCambio = null) {
  if (precioGtq === null || precioGtq === undefined || precioGtq === '') return '';
  const num = Number(precioGtq);
  if (!Number.isFinite(num) || num <= 0) return '';
  const gtqStr = num.toFixed(2);
  if (monedaDestino !== 'USD') return gtqStr;
  const tasa = parseDecimalBigInt(tipoCambio, 6);
  if (tasa === null || tasa <= 0n) return '';
  const centGtq = parseDecimalBigInt(gtqStr, 2);
  if (centGtq === null || centGtq <= 0n) return '';
  const centUsd = (centGtq * 1000000n + tasa / 2n) / tasa;
  return `${(centUsd / 100n).toString()}.${(centUsd % 100n).toString().padStart(2, '0')}`;
}

export function filtrarClientesSelector(clientes = [], consulta = '') {
  const ordenados = (clientes || [])
    .slice()
    .sort((a, b) => String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es', { sensitivity: 'base' }));
  const palabras = normalizarBusqueda(consulta).split(' ').filter(Boolean);
  if (!palabras.length) return { todos: ordenados, filtrados: ordenados, palabras };
  const filtrados = ordenados.filter(c => {
    const contenido = normalizarBusqueda([c.nombre, c.empresa, c.telefono, c.whatsapp, c.correo, c.ubicacion_original].join(' '));
    return palabras.every(pal => contenido.includes(pal));
  });
  return { todos: ordenados, filtrados, palabras };
}

// Utilidades DOM seguras (sin innerHTML)
export function crearElemento(tag, clase = '', texto) {
  const el = document.createElement(tag);
  if (clase) el.className = clase;
  if (texto !== undefined) el.textContent = texto;
  return el;
}

export function crearBoton(texto, clase, accion) {
  const b = crearElemento('button', clase, texto);
  b.type = 'button';
  b.onclick = accion;
  return b;
}

export function crearMetadatos(filas, clase = 'datos-ficha') {
  const dl = crearElemento('dl', clase);
  for (const [etiqueta, valor] of filas) {
    if (valor === null || valor === undefined || valor === '') continue;
    const grupo = crearElemento('div');
    grupo.append(crearElemento('dt', '', etiqueta), crearElemento('dd', '', String(valor)));
    dl.append(grupo);
  }
  return dl;
}

export function agregarEnlacesContacto(contenedor, telefono, correo, clase = 'enlace-admin') {
  if (telefono) {
    const a = crearElemento('a', clase, 'WhatsApp');
    a.href = `https://wa.me/${telefonoNormalizado(telefono)}`;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    contenedor.append(a);
  }
  if (correo) {
    const a = crearElemento('a', clase, 'Enviar correo');
    a.href = `mailto:${encodeURIComponent(correo)}`;
    contenedor.append(a);
  }
}
