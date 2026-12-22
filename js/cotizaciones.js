// Motor de cálculos decimales BigInt (GTQ/USD, descuentos, cargos) y generador de PDF carta sin dependencias externas.

import { contactoConfig } from './supabase.js?v=44';
import { fichaMaquina, moneda, numeroCotizacion, numeroReciboVenta, numeroALetras, resumenFinancieroVenta } from './comercial.js?v=48';

export { numeroCotizacion, fichaMaquina as fichaMaquinaCotizacion };

const redondear = (n, d) => (n + d / 2n) / d;

function decimal(valor, dec = 2) {
  const s = String(valor ?? '0');
  if (!new RegExp(`^\\d{1,12}(\\.\\d{1,${dec}})?$`).test(s)) {
    throw new Error(`Usa importes positivos con hasta ${dec} decimales.`);
  }
  const [a, b = ''] = s.split('.');
  return BigInt(a) * 10n ** BigInt(dec) + BigInt(b.padEnd(dec, '0'));
}

const formatearCentavos = c => `${(c / 100n).toString()}.${(c % 100n).toString().padStart(2, '0')}`;

export function calcularCotizacion(d) {
  const divisa = d.moneda || 'GTQ';
  if (!['GTQ', 'USD'].includes(divisa)) throw new Error('Moneda inválida.');

  const tasa = decimal(d.tipo_cambio || '0', 6);
  const aUsd = c => {
    if (tasa <= 0n) throw new Error('Indica el tipo de cambio GTQ por USD.');
    return redondear(c * 1000000n, tasa);
  };
  const aGtq = (v, m) => {
    const c = decimal(v);
    if (!['GTQ', 'USD'].includes(m || 'GTQ')) throw new Error('Moneda de importe inválida.');
    if (m === 'USD') {
      if (tasa <= 0n) throw new Error('Indica el tipo de cambio GTQ por USD.');
      return redondear(c * tasa, 1000000n);
    }
    return c;
  };
  const calcularDescuento = (obj, base) => {
    const tipo = obj?.tipo || 'ninguno', valor = obj?.valor || '0';
    let rebaja = 0n;
    if (tipo === 'porcentaje') {
      const p = decimal(valor);
      if (p > 10000n) throw new Error('El porcentaje debe estar entre 0 y 100.');
      rebaja = redondear(base * p, 10000n);
    } else if (tipo === 'fijo') {
      rebaja = aGtq(valor, obj.moneda);
    } else if (tipo !== 'ninguno' || decimal(valor) !== 0n) {
      throw new Error('Descuento inválido.');
    }
    if (rebaja > base) throw new Error('El descuento supera el importe disponible.');
    return rebaja;
  };

  if (!Array.isArray(d.items) || d.items.length < 1 || d.items.length > 20) {
    throw new Error('Agrega entre uno y veinte equipos.');
  }

  let subtotal = 0n, individual = 0n;
  const partidas = d.items.map((i, idx) => {
    const etiquetaEq = String(i.nombre || '').trim() || `Equipo #${idx + 1}`;
    if (!/^\d{1,3}$/.test(String(i.cantidad)) || Number(i.cantidad) < 1) {
      throw new Error(`Indica una cantidad válida (1 a 999) para «${etiquetaEq}».`);
    }
    if (i.precio === '' || i.precio == null) {
      throw new Error(`Completa el precio unitario de «${etiquetaEq}».`);
    }
    const bruto = decimal(i.precio) * BigInt(i.cantidad);
    if (bruto <= 0n) throw new Error(`El precio unitario de «${etiquetaEq}» debe ser mayor a cero.`);
    const rebaja = calcularDescuento(i.descuento, bruto);
    subtotal += bruto;
    individual += rebaja;
    return { bruto_gtq: formatearCentavos(bruto), descuento_gtq: formatearCentavos(rebaja), neto_gtq: formatearCentavos(bruto - rebaja) };
  });

  const general = calcularDescuento(d.descuento_general, subtotal - individual);
  const listaCargos = d.cargos || [];
  if (!Array.isArray(listaCargos) || listaCargos.length > 20) throw new Error('Máximo veinte cargos.');

  let cargos = 0n;
  const adicionales = listaCargos.map(c => {
    if (!c.descripcion?.trim() || c.descripcion.length > 200) throw new Error('Describe cada cargo adicional.');
    const v = aGtq(c.importe, c.moneda);
    cargos += v;
    return { descripcion: c.descripcion.trim(), importe_gtq: formatearCentavos(v) };
  });

  const total = subtotal - individual - general + cargos;
  if (total > 99999999999999n) throw new Error('El total excede el máximo permitido.');

  return {
    moneda: divisa,
    tipo_cambio: tasa > 0n ? String(d.tipo_cambio) : null,
    subtotal_gtq: formatearCentavos(subtotal),
    descuento_individual_gtq: formatearCentavos(individual),
    descuento_general_gtq: formatearCentavos(general),
    cargos_gtq: formatearCentavos(cargos),
    total_gtq: formatearCentavos(total),
    total_documento: formatearCentavos(divisa === 'USD' ? aUsd(total) : total),
    partidas,
    cargos: adicionales
  };
}

export const formatoImporte = (valor, divisa = 'GTQ') =>
  `${divisa === 'USD' ? 'USD' : 'Q'} ${Number(valor).toLocaleString('es-GT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function convertirImporteGTQ(valor, tasa) {
  const cambio = decimal(tasa, 6);
  if (cambio <= 0n) throw new Error('Tipo de cambio inválido.');
  return formatearCentavos(redondear(decimal(valor) * 1000000n, cambio));
}

export const estadoCotizacion = c => {
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guatemala', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return c.vence_en && c.vence_en < hoy && !['convertida', 'rechazada'].includes(c.estado) ? 'vencida' : c.estado;
};

export function validarDocumento(c, previa = false) {
  if (!previa && (c.automatica || (c.finanzas && !c.aprobada_en))) {
    throw new Error('La cotización requiere aprobación administrativa.');
  }
  if (!c.cliente_datos?.nombre || !Array.isArray(c.items) || !c.items.length || (!previa && ['pendiente', 'en_revision', 'borrador'].includes(c.estado))) {
    throw new Error('Esta solicitud requiere revisión y emisión de FitGear.');
  }
  let total = 0;
  for (const i of c.items) {
    if (!i.nombre || !Number.isInteger(Number(i.cantidad)) || Number(i.cantidad) < 1 || i.precio == null || !Number.isFinite(Number(i.precio)) || Number(i.precio) <= 0) {
      throw new Error('La cotización contiene precios o cantidades pendientes.');
    }
    total += Math.round(Number(i.precio) * 100) * Number(i.cantidad);
  }
  if (c.finanzas) {
    const calculo = calcularCotizacion({ ...c.ajustes, items: c.items });
    for (const campo of ['subtotal_gtq', 'descuento_individual_gtq', 'descuento_general_gtq', 'cargos_gtq', 'total_gtq', 'total_documento']) {
      if (Number(calculo[campo]) !== Number(c.finanzas[campo])) throw new Error('Los ajustes no coinciden con el documento guardado.');
    }
    total = Math.round(Number(calculo.total_gtq) * 100);
  }
  if (total !== Math.round(Number(c.total) * 100)) {
    throw new Error('El total no coincide con las partidas. Solicita revisión a FitGear.');
  }
}

const normalizarWinAnsi = s => String(s ?? '')
  .replace(/[\r\n\t]/g, ' ')
  .replace(/[\u2013\u2014\u2212]/g, '-')
  .replace(/[\u2018\u2019\u201A]/g, "'")
  .replace(/[\u201C\u201D\u201E]/g, '"')
  .replace(/\u2022/g, '\u00B7')
  .replace(/\u2026/g, '...')
  .replace(/\u00A0/g, ' ');

const literalPdf = s => `(${normalizarWinAnsi(s).replace(/[^\x20-\x7e\xa0-\xff]/g, '?').replace(/[()\\]/g, '\\$&')})`;
const aBytes = s => Uint8Array.from(s, ch => ch.charCodeAt(0) & 255);

const formatearFechaPdf = valor => {
  if (!valor) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(valor).trim())) {
    const [a, m, d] = String(valor).trim().split('-');
    return `${d}/${m}/${a}`;
  }
  const f = new Date(valor);
  if (Number.isNaN(f.getTime())) return String(valor);
  return new Intl.DateTimeFormat('es-GT', { timeZone: 'America/Guatemala', day: '2-digit', month: '2-digit', year: 'numeric' }).format(f);
};

const ETIQUETAS_ESTADO_PDF = {
  pendiente: 'Pendiente de revisión',
  en_revision: 'En revisión (borrador)',
  borrador: 'Borrador',
  aprobada: 'Aprobada',
  emitida: 'Emitida',
  enviada: 'Enviada',
  aceptada: 'Aceptada',
  rechazada: 'Rechazada',
  vencida: 'Vencida',
  convertida: 'Convertida en pedido'
};

// Métricas exactas de glifos Helvetica / Helvetica-Bold (WinAnsi) para alineación derecha y salto de línea preciso
function anchoCaracterHelvetica(ch, negrita = false) {
  if (ch >= '0' && ch <= '9') return 0.556;
  if (ch === ' ' || ch === '.' || ch === ',' || ch === ':' || ch === ';') return 0.278;
  if (ch === 'Q') return 0.778;
  if (ch === '-') return 0.333;
  if ("ilIjft!|'`¡·".includes(ch)) return negrita ? 0.295 : 0.278;
  if ('r()[]/"'.includes(ch)) return negrita ? 0.365 : 0.34;
  if ('sckvxyzJ¿?'.includes(ch)) return negrita ? 0.545 : 0.52;
  if ('mwMWG@%'.includes(ch)) return negrita ? 0.85 : 0.82;
  if (ch >= 'A' && ch <= 'Z') return negrita ? 0.70 : 0.675;
  if (ch >= 'À' && ch <= 'Ý') return negrita ? 0.70 : 0.675;
  return negrita ? 0.612 : 0.556;
}

function anchoTexto(texto, tam = 9, negrita = false) {
  let w = 0;
  for (const ch of normalizarWinAnsi(texto)) w += anchoCaracterHelvetica(ch, negrita);
  return w * tam;
}

function envolverAncho(texto, maxAnchoPt, tam = 9, negrita = false) {
  const out = [];
  const espacio = anchoTexto(' ', tam, negrita);
  for (const parrafo of String(texto || '').split(/\r?\n/)) {
    const limpio = parrafo.trim();
    if (!limpio) { out.push(''); continue; }
    let linea = '', anchoLinea = 0;
    for (let palabra of limpio.split(/\s+/)) {
      let anchoPal = anchoTexto(palabra, tam, negrita);
      while (anchoPal > maxAnchoPt && palabra.length > 1) {
        if (linea) { out.push(linea); linea = ''; anchoLinea = 0; }
        let corte = Math.max(1, Math.floor((palabra.length * maxAnchoPt) / anchoPal));
        while (corte > 1 && anchoTexto(palabra.slice(0, corte), tam, negrita) > maxAnchoPt) corte--;
        out.push(palabra.slice(0, corte));
        palabra = palabra.slice(corte);
        anchoPal = anchoTexto(palabra, tam, negrita);
      }
      const necesario = linea ? anchoLinea + espacio + anchoPal : anchoPal;
      if (necesario > maxAnchoPt && linea) {
        out.push(linea);
        linea = palabra;
        anchoLinea = anchoPal;
      } else {
        linea = linea ? `${linea} ${palabra}` : palabra;
        anchoLinea = necesario;
      }
    }
    if (linea) out.push(linea);
  }
  return out;
}

const fichaMaquinaCotizacion = fichaMaquina;

export function crearPDF(c, logo, previa = false, extras = {}) {
  validarDocumento(c, previa);
  const divisa = c.finanzas?.moneda || 'GTQ';
  const simboloCol = divisa === 'USD' ? 'USD' : 'Q';
  const dineroDoc = v => formatoImporte(divisa === 'USD' ? convertirImporteGTQ(String(v), c.finanzas.tipo_cambio) : v, divisa);
  const descTxt = d => (d?.tipo === 'porcentaje' ? `${d.valor}%` : d?.tipo === 'fijo' ? formatoImporte(d.valor, d.moneda || 'GTQ') : '0');
  const fotosMap = extras?.fotos || {};
  const marcasMap = extras?.marcas || {};
  const imagenesPdf = [];
  const xobjPorClave = new Map();

  const registrarFoto = (clave, img) => {
    if (!img?.bytes?.length || !img.width || !img.height) return null;
    if (xobjPorClave.has(clave)) return xobjPorClave.get(clave);
    const nombre = `Foto${imagenesPdf.length + 1}`;
    imagenesPdf.push({ nombre, img });
    xobjPorClave.set(clave, nombre);
    return nombre;
  };

  // Constantes de maquetación (Carta 612 × 792 pt, márgenes uniformes de 36 pt)
  const PAGE_W = 612, PAGE_H = 792, MX = 36, CONTENT_W = 540, RIGHT_X = MX + CONTENT_W;
  const BOTTOM_LIMIT = 736, FOOTER_LINE_Y = 748, FOOTER_TEXT_Y = 763;

  // Paleta corporativa FitGear optimizada para lectura digital e impresión
  const C_TEAL = '0.082 0.369 0.349';
  const C_TEAL_DARK = '0.055 0.255 0.243';
  const C_GOLD = '0.886 0.769 0.369';
  const C_GOLD_SOFT = '0.988 0.961 0.875';
  const C_INK = '0.11 0.16 0.16';
  const C_MUTED = '0.39 0.46 0.45';
  const C_BORDER = '0.83 0.88 0.87';
  const C_CARD = '0.965 0.978 0.977';
  const C_ZEBRA = '0.984 0.992 0.991';
  const C_PHOTO = '0.957 0.969 0.968';
  const C_WHITE = '1 1 1';

  // Columnas de tabla (exactamente dentro de x = 36 .. 576)
  const COL_TEXT_X = 44;
  const COL_QTY_CX = 353;
  const COL_UNIT_RX = 466;
  const COL_SUB_RX = 568;
  const TABLE_HEADER_H = 26;

  const folio = numeroCotizacion(c);
  const emisor = c.emisor || {};
  const telEmisor = emisor.telefono || contactoConfig.telefonoVisible || '';
  const correoEmisor = emisor.correo || contactoConfig.correo || '';
  const respEmisor = emisor.responsable || contactoConfig.responsable || '';
  const estadoClave = estadoCotizacion(c);
  const estadoLegible = ETIQUETAS_ESTADO_PDF[estadoClave] || estadoClave;
  const fechaEmision = formatearFechaPdf(c.aprobada_en || c.creado_en);
  const fechaVigencia = c.vence_en ? formatearFechaPdf(c.vence_en) : 'Pendiente de confirmación';

  const paginas = [];
  let comandos = [], y = 0;

  const py = topY => (PAGE_H - topY).toFixed(2);
  const rect = (x, topY, w, h, color) => {
    comandos.push(`${color} rg ${x.toFixed(2)} ${(PAGE_H - topY - h).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  };
  const rectBorde = (x, topY, w, h, fillColor, strokeColor, lw = 0.7) => {
    comandos.push(`q ${lw} w ${fillColor} rg ${strokeColor} RG ${x.toFixed(2)} ${(PAGE_H - topY - h).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re B Q`);
  };
  const linea = (x1, y1, x2, y2, color = C_BORDER, lw = 0.65) => {
    comandos.push(`q ${lw} w ${color} RG ${x1.toFixed(2)} ${py(y1)} m ${x2.toFixed(2)} ${py(y2)} l S Q`);
  };
  const textoIzq = (s, x, yBase, tam = 9, negrita = false, color = C_INK) => {
    comandos.push(`BT /${negrita ? 'F2' : 'F1'} ${tam} Tf ${color} rg 1 0 0 1 ${x.toFixed(2)} ${py(yBase)} Tm ${literalPdf(s)} Tj ET`);
  };
  const textoDer = (s, xDer, yBase, tam = 9, negrita = false, color = C_INK) => {
    textoIzq(s, xDer - anchoTexto(s, tam, negrita), yBase, tam, negrita, color);
  };
  const textoCentro = (s, xCentro, yBase, tam = 9, negrita = false, color = C_INK) => {
    textoIzq(s, xCentro - anchoTexto(s, tam, negrita) / 2, yBase, tam, negrita, color);
  };
  const dibujarLogo = (x, topY, maxW, maxH) => {
    const escala = Math.min(maxW / logo.width, maxH / logo.height);
    const w = logo.width * escala, h = logo.height * escala;
    comandos.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${(PAGE_H - topY - h).toFixed(2)} cm /Logo Do Q`);
    return { w, h };
  };

  const nuevaPagina = (primera = false) => {
    if (comandos.length) paginas.push(comandos.join('\n'));
    comandos = [];
    rect(0, 0, PAGE_W, 8, C_TEAL);

    if (primera) {
      const { h: logoH } = dibujarLogo(MX, 22, 132, 46);
      const yInfo = Math.max(78, 22 + logoH + 12);
      textoIzq(contactoConfig.nombreEmpresa, MX, yInfo, 9.5, true, C_TEAL_DARK);
      const lineaContacto = [telEmisor ? `Tel. ${telEmisor}` : '', correoEmisor].filter(Boolean).join('  ·  ');
      if (lineaContacto) textoIzq(lineaContacto, MX, yInfo + 12, 8, false, C_MUTED);

      textoDer('COTIZACIÓN', RIGHT_X, 40, 19, true, C_TEAL);
      textoDer(`${folio}  ·  ${divisa}`, RIGHT_X, 55, 9.5, true, C_INK);

      const badgeTxt = previa ? 'VISTA PREVIA · SIN APROBACIÓN NI VALIDEZ' : 'APROBADA POR FITGEAR';
      const badgeW = anchoTexto(badgeTxt, 7.8, true) + 16;
      rect(RIGHT_X - badgeW, 63, badgeW, 18, previa ? C_GOLD_SOFT : C_TEAL);
      if (previa) rectBorde(RIGHT_X - badgeW, 63, badgeW, 18, C_GOLD_SOFT, C_GOLD, 0.8);
      textoCentro(badgeTxt, RIGHT_X - badgeW / 2, 74.8, 7.8, true, previa ? C_INK : C_WHITE);

      const yRule = Math.max(yInfo + 20, 94);
      rect(MX, yRule, CONTENT_W, 2, C_GOLD);
      y = yRule + 12;
    } else {
      const { w: logoW } = dibujarLogo(MX, 16, 84, 26);
      textoIzq(contactoConfig.nombreEmpresa, MX + logoW + 10, 32, 9, true, C_TEAL_DARK);
      textoDer(`COTIZACIÓN · ${folio} · ${divisa}`, RIGHT_X, 27, 8.5, true, C_INK);
      textoDer(previa ? 'VISTA PREVIA · SIN APROBACIÓN' : 'APROBADA POR FITGEAR', RIGHT_X, 39, 7.5, false, C_MUTED);
      rect(MX, 50, CONTENT_W, 1.5, C_GOLD);
      y = 64;
    }
  };

  const asegurar = altura => {
    if (y + altura > BOTTOM_LIMIT) {
      nuevaPagina(false);
      return true;
    }
    return false;
  };

  const dibujarEncabezadoTabla = () => {
    asegurar(TABLE_HEADER_H + 40);
    rect(MX, y, CONTENT_W, TABLE_HEADER_H, C_TEAL);
    const yTxt = y + 16.5;
    textoIzq('Equipo y especificaciones', COL_TEXT_X, yTxt, 9, true, C_WHITE);
    textoCentro('Cant.', COL_QTY_CX, yTxt, 9, true, C_WHITE);
    textoDer(`Unitario (${simboloCol})`, COL_UNIT_RX, yTxt, 9, true, C_WHITE);
    textoDer(`Subtotal (${simboloCol})`, COL_SUB_RX, yTxt, 9, true, C_WHITE);
    y += TABLE_HEADER_H;
  };

  // === PÁGINA 1: ENCABEZADO Y TARJETAS DE CLIENTE / DETALLES ===
  nuevaPagina(true);

  const d = c.cliente_datos;
  const direccion = d.direccion || d.ubicacion_original || extras?.direccion || '';
  let nitCliente = String(d.nit || '').trim();
  let notasLimpias = String(c.notas || '');
  const matchNitNota = notasLimpias.match(/^\s*NIT:\s*([^\n]+)\n?/i);
  if (matchNitNota) {
    if (!nitCliente) nitCliente = matchNitNota[1].trim();
    notasLimpias = notasLimpias.slice(matchNitNota[0].length).replace(/^\n+/, '');
  }
  if (/^c\/?f$/i.test(nitCliente)) nitCliente = 'CF';
  const leftW = 294, rightW = 234, gapCards = 12;
  const leftX = MX, rightX = MX + leftW + gapCards;

  const prepararBloque = (items, maxW) => {
    const out = [];
    for (const { et, val, bold } of items) {
      if (!val) continue;
      const texto = et ? `${et}: ${val}` : val;
      const tam = bold ? 9.5 : 8.5;
      const lines = envolverAncho(texto, maxW, tam, Boolean(bold));
      for (const l of lines) out.push({ texto: l, tam, bold: Boolean(bold), leading: bold ? 13 : 11.8 });
    }
    return out;
  };

  const lineasCliente = prepararBloque([
    { et: '', val: d.nombre, bold: true },
    { et: 'Empresa / gimnasio', val: d.empresa },
    { et: 'NIT', val: nitCliente },
    { et: 'Teléfono', val: d.telefono || 'Sin registrar' },
    { et: 'Correo', val: d.correo || 'Sin registrar' },
    { et: 'Dirección', val: direccion }
  ], leftW - 24);

  const lineasDetalle = prepararBloque([
    { et: 'Fecha de emisión', val: fechaEmision },
    { et: 'Vigencia', val: fechaVigencia },
    { et: 'Motivo', val: c.motivo === 'credito' ? 'Trámite de crédito' : 'Compra directa' },
    { et: 'Estado', val: estadoLegible },
    { et: 'Moneda', val: divisa === 'USD' ? 'Dólares (USD)' : 'Quetzales (GTQ)' },
    ...(c.finanzas?.tipo_cambio ? [{ et: 'Tipo de cambio', val: `Q ${c.finanzas.tipo_cambio} / USD 1.00` }] : [])
  ], rightW - 24);

  const alturaLineas = arr => arr.reduce((acc, l) => acc + l.leading, 0);
  const cardPadTop = 24, cardPadBot = 8;
  const cardH = Math.max(alturaLineas(lineasCliente), alturaLineas(lineasDetalle)) + cardPadTop + cardPadBot;

  const dibujarTarjetaInfo = (x, w, titulo, accentColor, filas) => {
    rectBorde(x, y, w, cardH, C_CARD, C_BORDER, 0.7);
    rect(x, y, w, 2.5, accentColor);
    textoIzq(titulo, x + 12, y + 15, 7.8, true, C_TEAL_DARK);
    let cy = y + cardPadTop + 7;
    for (const f of filas) {
      textoIzq(f.texto, x + 12, cy, f.tam, f.bold, f.bold ? C_INK : C_MUTED);
      cy += f.leading;
    }
  };

  dibujarTarjetaInfo(leftX, leftW, 'DATOS DEL CLIENTE', C_TEAL, lineasCliente);
  dibujarTarjetaInfo(rightX, rightW, 'DETALLES DE LA COTIZACIÓN', C_GOLD, lineasDetalle);
  y += cardH + 14;

  // === TABLA DE MAQUINARIA CON ALTURA DINÁMICA Y PAGINACIÓN LIMPIA ===
  dibujarEncabezadoTabla();

  const PHOTO_BOX = 44, PHOTO_FRAME = 48, ROW_PAD_Y = 8;
  const MAX_ATOMIC_ROW_H = BOTTOM_LIMIT - (64 + TABLE_HEADER_H + 16);

  for (const [idx, i] of c.items.entries()) {
    const det = c.finanzas?.partidas?.[idx];
    const claveProd = i.producto_id != null ? String(i.producto_id) : `idx:${idx}`;
    const foto = fotosMap[claveProd];
    const xobj = foto ? registrarFoto(claveProd, foto) : null;
    const xTexto = xobj ? COL_TEXT_X + PHOTO_FRAME + 10 : COL_TEXT_X;
    const maxWTexto = (COL_QTY_CX - 26) - xTexto;
    const ficha = fichaMaquinaCotizacion(i, extras?.productos?.[claveProd], marcasMap[claveProd]);

    const lineasItem = [];
    for (const l of envolverAncho(ficha.nombre || 'Nombre sin registrar', maxWTexto, 9.5, true)) {
      lineasItem.push({ texto: l, tam: 9.5, bold: true, color: C_INK, leading: 13 });
    }
    if (ficha.valores.marca) {
      const prefijo = 'Marca: ';
      const prefijoW = anchoTexto(prefijo, 8.2, true) + 2;
      const primera = envolverAncho(ficha.valores.marca, maxWTexto - prefijoW, 8.2, false);
      lineasItem.push({
        etiqueta: prefijo,
        etiquetaW: prefijoW,
        texto: primera[0] || ficha.valores.marca,
        tam: 8.2,
        bold: false,
        color: C_INK,
        leading: 11.4
      });
      for (const extra of primera.slice(1)) {
        lineasItem.push({ texto: extra, tam: 8.2, bold: false, color: C_INK, leading: 11.2 });
      }
    }
    if (divisa === 'USD') {
      for (const l of envolverAncho(`Base unitaria: ${moneda(i.precio)}`, maxWTexto, 7.8, false)) {
        lineasItem.push({ texto: l, tam: 7.8, bold: false, color: C_MUTED, leading: 11 });
      }
    }
    if (det && Number(det.descuento_gtq) > 0) {
      const txtDesc = `Descuento (${descTxt(i.descuento)}): -${dineroDoc(det.descuento_gtq)}  ·  Neto: ${dineroDoc(det.neto_gtq)}`;
      for (const l of envolverAncho(txtDesc, maxWTexto, 8.2, true)) {
        lineasItem.push({ texto: l, tam: 8.2, bold: true, color: C_TEAL, leading: 11.5 });
      }
    }

    const cap0 = lineasItem.length ? lineasItem[0].tam * 0.72 : 0;
    const descUlt = lineasItem.length ? lineasItem[lineasItem.length - 1].tam * 0.22 : 0;
    const pasosTexto = lineasItem.slice(0, -1).reduce((s, l) => s + l.leading, 0);
    const textoVisualH = lineasItem.length ? cap0 + pasosTexto + descUlt : 0;

    const precioTxt = dineroDoc(i.precio);
    const brutoVal = det?.bruto_gtq ?? (Math.round(Number(i.precio) * 100) * Number(i.cantidad)) / 100;
    const subtotalTxt = dineroDoc(det && Number(det.descuento_gtq) > 0 ? det.neto_gtq : brutoVal);
    const tieneDesc = Boolean(det && Number(det.descuento_gtq) > 0);

    const numVisualH = tieneDesc ? 20 : 12;
    const fotoH = xobj ? PHOTO_FRAME : 0;
    const rowH = Math.max(textoVisualH, fotoH, numVisualH) + ROW_PAD_Y * 2;

    const dibujarFotoFila = (rowTop, alturaFila) => {
      if (!xobj) return;
      const fx = COL_TEXT_X;
      const fy = alturaFila ? rowTop + (alturaFila - PHOTO_FRAME) / 2 : rowTop + ROW_PAD_Y;
      rectBorde(fx, fy, PHOTO_FRAME, PHOTO_FRAME, C_PHOTO, C_BORDER, 0.5);
      const escala = Math.min(PHOTO_BOX / foto.width, PHOTO_BOX / foto.height);
      const w = foto.width * escala, h = foto.height * escala;
      const dx = fx + (PHOTO_FRAME - w) / 2;
      const dy = fy + (PHOTO_FRAME - h) / 2;
      comandos.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${dx.toFixed(2)} ${(PAGE_H - dy - h).toFixed(2)} cm /${xobj} Do Q`);
    };

    if (rowH <= MAX_ATOMIC_ROW_H) {
      // Fila atómica: altura dinámica real + centrado vertical de foto, texto y valores + línea divisoria estrictamente al cierre
      if (y + rowH > BOTTOM_LIMIT) {
        nuevaPagina(false);
        dibujarEncabezadoTabla();
      }
      const rowTop = y;
      const rowMid = rowTop + rowH / 2;
      if (idx % 2 === 1) rect(MX, rowTop, CONTENT_W, rowH, C_ZEBRA);
      dibujarFotoFila(rowTop, rowH);

      const yNum = rowMid + 3.2;
      textoCentro(String(i.cantidad), COL_QTY_CX, yNum, 9.2, true, C_INK);
      textoDer(precioTxt, COL_UNIT_RX, yNum, 9, false, C_INK);
      if (tieneDesc) {
        const subCap = 9.2 * 0.72, subStep = 11.5, subDesc = 7.4 * 0.22;
        const subH = subCap + subStep + subDesc;
        const ySub = rowTop + (rowH - subH) / 2 + subCap;
        textoDer(subtotalTxt, COL_SUB_RX, ySub, 9.2, true, C_INK);
        textoDer(`Bruto: ${dineroDoc(brutoVal)}`, COL_SUB_RX, ySub + subStep, 7.4, false, C_MUTED);
      } else {
        textoDer(subtotalTxt, COL_SUB_RX, yNum, 9.2, true, C_INK);
      }

      let ty = rowTop + (rowH - textoVisualH) / 2 + cap0;
      for (const l of lineasItem) {
        if (l.etiqueta) {
          textoIzq(l.etiqueta, xTexto, ty, l.tam, true, C_TEAL_DARK);
          textoIzq(l.texto, xTexto + l.etiquetaW, ty, l.tam, false, l.color);
        } else {
          textoIzq(l.texto, xTexto, ty, l.tam, l.bold, l.color);
        }
        ty += l.leading;
      }

      y = rowTop + rowH;
      linea(MX, y, RIGHT_X, y, C_BORDER, 0.5);
    } else {
      // Fila con descripción excepcionalmente extensa: fluye entre páginas repitiendo encabezado y trazando divisoria solo al finalizar todo el contenido
      if (y + Math.max(PHOTO_FRAME, 32) + ROW_PAD_Y * 2 > BOTTOM_LIMIT) {
        nuevaPagina(false);
        dibujarEncabezadoTabla();
      }
      const rowTop = y;
      dibujarFotoFila(rowTop, 0);

      const yNum = rowTop + ROW_PAD_Y + cap0;
      textoCentro(String(i.cantidad), COL_QTY_CX, yNum, 9.2, true, C_INK);
      textoDer(precioTxt, COL_UNIT_RX, yNum, 9, false, C_INK);
      textoDer(subtotalTxt, COL_SUB_RX, yNum, 9.2, true, C_INK);
      if (tieneDesc) textoDer(`Bruto: ${dineroDoc(brutoVal)}`, COL_SUB_RX, yNum + 11.5, 7.4, false, C_MUTED);

      let ty = rowTop + ROW_PAD_Y + cap0;
      let ultBase = ty;
      let paginaFoto = true;
      for (const l of lineasItem) {
        if (ty + l.tam * 0.25 > BOTTOM_LIMIT - ROW_PAD_Y) {
          nuevaPagina(false);
          dibujarEncabezadoTabla();
          ty = y + ROW_PAD_Y + l.tam * 0.72;
          paginaFoto = false;
        }
        if (l.etiqueta) {
          textoIzq(l.etiqueta, xTexto, ty, l.tam, true, C_TEAL_DARK);
          textoIzq(l.texto, xTexto + l.etiquetaW, ty, l.tam, false, l.color);
        } else {
          textoIzq(l.texto, xTexto, ty, l.tam, l.bold, l.color);
        }
        ultBase = ty;
        ty += l.leading;
      }
      const finTexto = ultBase + descUlt + ROW_PAD_Y;
      const finFoto = paginaFoto && xobj ? rowTop + ROW_PAD_Y + PHOTO_FRAME + ROW_PAD_Y : 0;
      y = Math.max(finTexto, finFoto);
      linea(MX, y, RIGHT_X, y, C_BORDER, 0.5);
    }
  }

  // === RESUMEN FINANCIERO ATÓMICO (NUNCA SE PARTE ENTRE PÁGINAS) ===
  y += 12;
  const f = c.finanzas;
  const sumX = 276, sumW = RIGHT_X - sumX; // 300 pt derecha
  const filasResumen = [];
  const agregarFilaResumen = (et, val, bold = false, color = C_INK) => {
    const maxEtW = Math.max(100, sumW - 28 - anchoTexto(val, 9, bold) - 12);
    const lineasEt = envolverAncho(et, maxEtW, 8.6, bold);
    filasResumen.push({ lineasEt: lineasEt.length ? lineasEt : [et], val, bold, color, h: Math.max(16, lineasEt.length * 11.4 + 5) });
  };
  if (f) {
    agregarFilaResumen('Subtotal de maquinaria', moneda(f.subtotal_gtq), false, C_INK);
    if (Number(f.descuento_individual_gtq)) {
      agregarFilaResumen('Descuentos individuales', `-${moneda(f.descuento_individual_gtq)}`, false, C_TEAL);
    }
    if (Number(f.descuento_general_gtq)) {
      agregarFilaResumen(`Descuento general (${descTxt(c.ajustes?.descuento_general)})`, `-${moneda(f.descuento_general_gtq)}`, false, C_TEAL);
    }
    for (const cargo of f.cargos || []) {
      agregarFilaResumen(cargo.descripcion, moneda(cargo.importe_gtq), false, C_INK);
    }
    filasResumen.push({ separador: true, h: 10 });
    agregarFilaResumen('Total base en quetzales', moneda(f.total_gtq), true, C_INK);
    if (f.tipo_cambio) {
      agregarFilaResumen('Tipo de cambio aplicado', `Q ${f.tipo_cambio} / USD`, false, C_MUTED);
    }
  } else {
    agregarFilaResumen('Subtotal de maquinaria', moneda(c.total), false, C_INK);
  }

  const TOTAL_BAR_H = 32;
  const sumRowsH = filasResumen.reduce((acc, r) => acc + r.h, 0);
  const sumCardH = 24 + sumRowsH + 6 + TOTAL_BAR_H;

  // Bloque informativo izquierdo (resumen de partidas + nota de conversión USD si aplica)
  const totalUnidades = c.items.reduce((acc, it) => acc + Number(it.cantidad || 0), 0);
  const notaW = sumX - MX - 14;
  const notaLineas = f?.moneda === 'USD'
    ? envolverAncho(
        'Las equivalencias por línea en USD se muestran redondeadas como referencia. El resumen conserva los importes base en GTQ y la conversión definitiva se aplica una sola vez al total neto con el tipo de cambio indicado.',
        notaW - 20, 7.8, false
      )
    : [];
  const leftSummaryH = f?.moneda === 'USD'
    ? 52 + notaLineas.length * 10.8 + 10
    : 40;
  const blockSummaryH = Math.max(sumCardH, leftSummaryH);

  asegurar(blockSummaryH + 8);
  const sumTop = y;

  // Tarjeta izquierda: resumen de partidas (+ nota USD si corresponde)
  rectBorde(MX, sumTop, notaW, leftSummaryH, C_CARD, C_BORDER, 0.65);
  rect(MX, sumTop, notaW, 2, C_TEAL);
  textoIzq('RESUMEN DE PARTIDAS', MX + 10, sumTop + 14, 7.5, true, C_TEAL_DARK);
  textoIzq(
    `${c.items.length} ${c.items.length === 1 ? 'equipo cotizado' : 'equipos cotizados'}  ·  ${totalUnidades} ${totalUnidades === 1 ? 'unidad' : 'unidades'}`,
    MX + 10, sumTop + 28, 8.5, true, C_INK
  );
  if (f?.moneda === 'USD') {
    linea(MX + 10, sumTop + 36, MX + notaW - 10, sumTop + 36, C_BORDER, 0.55);
    textoIzq('CONVERSIÓN DE MONEDA', MX + 10, sumTop + 47, 7.3, true, C_TEAL_DARK);
    let ny = sumTop + 58;
    for (const nl of notaLineas) {
      textoIzq(nl, MX + 10, ny, 7.8, false, C_MUTED);
      ny += 10.8;
    }
  }

  // Tarjeta derecha: resumen financiero + barra Total General
  rectBorde(sumX, sumTop, sumW, sumCardH, C_CARD, C_BORDER, 0.75);
  textoIzq(f ? 'RESUMEN FINANCIERO · BASE GTQ' : 'RESUMEN FINANCIERO', sumX + 14, sumTop + 15, 7.8, true, C_TEAL_DARK);

  let sy = sumTop + 30;
  for (const r of filasResumen) {
    if (r.separador) {
      linea(sumX + 14, sy - 6, RIGHT_X - 14, sy - 6, C_BORDER, 0.65);
      sy += r.h;
    } else {
      textoDer(r.val, RIGHT_X - 14, sy, 9, r.bold, r.color);
      let ly = sy;
      for (const lEt of r.lineasEt) {
        textoIzq(lEt, sumX + 14, ly, 8.6, r.bold, r.bold ? C_INK : C_MUTED);
        ly += 11.4;
      }
      sy += r.h;
    }
  }

  // Barra protagonista de Total General
  const totalBarY = sumTop + sumCardH - TOTAL_BAR_H;
  rect(sumX, totalBarY, sumW, TOTAL_BAR_H, C_GOLD);
  textoIzq(`TOTAL (${divisa})`, sumX + 14, totalBarY + 20.5, 11, true, C_INK);
  textoDer(formatoImporte(f?.total_documento ?? c.total, divisa), RIGHT_X - 14, totalBarY + 21, 13.5, true, C_INK);

  y = sumTop + blockSummaryH + 14;

  // === CONDICIONES COMERCIALES Y OBSERVACIONES ===
  asegurar(42);
  rect(MX, y, 3, 13, C_TEAL);
  textoIzq('Condiciones comerciales y observaciones', MX + 10, y + 10.5, 10.2, true, C_TEAL_DARK);
  linea(MX, y + 17, RIGHT_X, y + 17, C_BORDER, 0.65);
  y += 27;

  const textoNotas = notasLimpias.trim() || 'Condiciones comerciales y vigencia pendientes de confirmación por FitGear.';
  for (const lineaNota of envolverAncho(textoNotas, CONTENT_W - 4, 8.8, false)) {
    if (!lineaNota) { y += 5; continue; }
    asegurar(13);
    textoIzq(lineaNota, MX + 2, y, 8.8, false, C_INK);
    y += 12.6;
  }

  // === AVISO LEGAL + TARJETA DE CONTACTO FITGEAR (ATÓMICOS JUNTOS) ===
  const lineasLegal = envolverAncho('Esta cotización no es factura ni comprobante de pago, aprobación crediticia o garantía de disponibilidad.', CONTENT_W, 8, false);
  const lineasContacto = [
    `Responsable: ${respEmisor}`,
    [telEmisor ? `Teléfono: ${telEmisor}` : '', correoEmisor ? `Correo: ${correoEmisor}` : ''].filter(Boolean).join('    ·    '),
    ...(c.revision_de ? [`Versión de la cotización interna #${c.revision_de}.`] : [])
  ].filter(Boolean);
  const boxContactoH = 14 + lineasContacto.length * 12.5 + 7;
  const pieBloqueH = 6 + lineasLegal.length * 11 + 8 + boxContactoH;

  asegurar(pieBloqueH);
  y += 6;
  for (const lLegal of lineasLegal) {
    textoIzq(lLegal, MX, y, 8, false, C_MUTED);
    y += 11;
  }

  y += 8;
  rectBorde(MX, y, CONTENT_W, boxContactoH, C_CARD, C_BORDER, 0.65);
  rect(MX, y, 3, boxContactoH, C_GOLD);
  let cy = y + 15.5;
  for (const [k, lc] of lineasContacto.entries()) {
    textoIzq(lc, MX + 12, cy, k === 0 ? 8.8 : 8.3, k === 0, k === 0 ? C_INK : C_MUTED);
    cy += 12.5;
  }

  paginas.push(comandos.join('\n'));

  // === ENSAMBLAJE PDF-1.4 CON XREF EXACTO Y PIE DE PÁGINA EN TODAS LAS PÁGINAS ===
  const objetos = [null];
  const agregar = s => (objetos.push(s), objetos.length - 1);
  const catalogo = agregar(''), arbol = agregar('');
  const f1 = agregar('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = agregar('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const agregarJpeg = img => {
    const jpg = Array.from(img.bytes, b => String.fromCharCode(b)).join('');
    return agregar(`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n${jpg}\nendstream`);
  };
  const im = agregarJpeg(logo);
  const xobjs = [`/Logo ${im} 0 R`, ...imagenesPdf.map(({ nombre, img }) => `/${nombre} ${agregarJpeg(img)} 0 R`)].join(' ');

  const hijos = paginas.map((contenido, n) => {
    const pieIzq = `${contactoConfig.nombreEmpresa}  ·  ${folio}`;
    const pieDer = `Página ${n + 1} de ${paginas.length}`;
    const pieDerX = RIGHT_X - anchoTexto(pieDer, 8, false);
    const pie = [
      `q 0.6 w ${C_BORDER} RG ${MX} ${(PAGE_H - FOOTER_LINE_Y).toFixed(2)} m ${RIGHT_X} ${(PAGE_H - FOOTER_LINE_Y).toFixed(2)} l S Q`,
      `BT /F1 8 Tf ${C_MUTED} rg 1 0 0 1 ${MX} ${(PAGE_H - FOOTER_TEXT_Y).toFixed(2)} Tm ${literalPdf(pieIzq)} Tj ET`,
      `BT /F1 8 Tf ${C_MUTED} rg 1 0 0 1 ${pieDerX.toFixed(2)} ${(PAGE_H - FOOTER_TEXT_Y).toFixed(2)} Tm ${literalPdf(pieDer)} Tj ET`
    ].join('\n');
    const cuerpo = `${contenido}\n${pie}`;
    const stream = agregar(`<< /Length ${cuerpo.length} >>\nstream\n${cuerpo}\nendstream`);
    return agregar(`<< /Type /Page /Parent ${arbol} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> /XObject << ${xobjs} >> >> /Contents ${stream} 0 R >>`);
  });

  objetos[catalogo] = `<< /Type /Catalog /Pages ${arbol} 0 R >>`;
  objetos[arbol] = `<< /Type /Pages /Kids [${hijos.map(id => `${id} 0 R`).join(' ')}] /Count ${hijos.length} >>`;

  let salida = '%PDF-1.4\n%\xff\xff\xff\xff\n';
  const offsets = [0];
  for (let n = 1; n < objetos.length; n++) { offsets.push(salida.length); salida += `${n} 0 obj\n${objetos[n]}\nendobj\n`; }
  const inicio = salida.length;
  salida += `xref\n0 ${objetos.length}\n0000000000 65535 f \n`;
  for (const pos of offsets.slice(1)) salida += `${String(pos).padStart(10, '0')} 00000 n \n`;
  salida += `trailer\n<< /Size ${objetos.length} /Root ${catalogo} 0 R >>\nstartxref\n${inicio}\n%%EOF\n`;
  return new Blob([aBytes(salida)], { type: 'application/pdf' });
}

let logoPromesa;
export async function cargarLogo() {
  if (!logoPromesa) {
    logoPromesa = (async () => {
      const img = new Image();
      img.src = new URL('../Logo Fit Gear.png', import.meta.url).href;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.95));
      if (!blob) throw new Error('No se pudo preparar el logotipo.');
      return { bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
    })().catch(e => { logoPromesa = null; throw e; });
  }
  return logoPromesa;
}

async function cargarMiniaturaJpeg(url, maxLado = 120) {
  if (!url || typeof document === 'undefined') return null;
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = url;
    await Promise.race([
      img.decode(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000))
    ]);
    if (!img.naturalWidth || !img.naturalHeight) return null;
    const escala = Math.min(1, maxLado / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * escala));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * escala));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.78));
    if (!blob) return null;
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
  } catch {
    return null;
  }
}

export async function cargarExtrasPDF(c, productos = [], clientes = []) {
  const porId = new Map((productos || []).map(p => [String(p.id), p]));
  const productosCotizados = {};
  const tareas = [];
  for (const i of c.items || []) {
    if (i.producto_id == null) continue;
    const k = String(i.producto_id);
    const p = porId.get(k);
    if (!p) continue;
    productosCotizados[k] = p;
    const src = p.imagen_url || (Array.isArray(p.imagenes) ? p.imagenes[0] : '');
    if (src) tareas.push(cargarMiniaturaJpeg(src).then(img => [k, img]));
  }
  const fotos = {};
  for (const [k, img] of await Promise.all(tareas)) if (img) fotos[k] = img;
  const cli = (clientes || []).find(x => String(x.id) === String(c.cliente_id));
  const direccion = cli?.ubicacion_original || [cli?.departamento, cli?.municipio].filter(Boolean).join(', ') || '';
  return { fotos, productos: productosCotizados, direccion };
}

export async function crearVistaPrevia(c, extras = {}) {
  return crearPDF({ ...c, vista_previa: true }, await cargarLogo(), true, extras);
}

export async function blobBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}

export function descargarPDFGuardado(c, base64) {
  descargarBase64Pdf(`${numeroCotizacion(c)}.pdf`, base64);
}

export function descargarBase64Pdf(nombreArchivo, base64) {
  const contenido = Uint8Array.from(atob(base64), x => x.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([contenido], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = nombreArchivo.endsWith('.pdf') ? nombreArchivo : `${nombreArchivo}.pdf`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function prepararEstadoRecibo(venta, pagos = [], opciones = {}) {
  if (!venta || !Array.isArray(venta.items) || !venta.items.length) {
    throw new Error('La compra no tiene maquinaria registrada para emitir recibo.');
  }
  const tipo = opciones.tipo === 'individual' ? 'individual' : 'acumulativo';
  const res = resumenFinancieroVenta(venta, pagos);
  const divisa = res.moneda;
  const folioBase = numeroReciboVenta(venta);
  const version = Math.max(1, Number(opciones.version || 1));

  let pagosValidos = res.historial.filter(p => !p.anulado);
  const pagosAnuladosCount = res.historial.filter(p => p.anulado).length;
  let pagoObjetivo = res.ultimo_pago;
  let abonosAnteriores = res.abonos_anteriores;
  let montoAbono = res.nuevo_abono;
  let totalAcumulado = res.abonado;
  let saldoPendiente = res.saldo;
  let ordenObjetivo = res.abonos_validos;

  if (tipo === 'individual' && opciones.pagoId != null) {
    const encontrado = pagosValidos.find(p => String(p.id) === String(opciones.pagoId));
    if (!encontrado) throw new Error('No se encontró el abono válido para emitir el recibo individual.');
    pagoObjetivo = encontrado;
    ordenObjetivo = encontrado.orden;
    const previos = pagosValidos.filter(p => p.orden < encontrado.orden);
    pagosValidos = pagosValidos.filter(p => p.orden <= encontrado.orden);
    const antCent = previos.reduce((s, p) => s + Math.round(Number(p.monto || 0) * 100), 0);
    const monCent = Math.round(Number(encontrado.monto || 0) * 100);
    const acumCent = antCent + monCent;
    const totCent = Math.round(res.total * 100);
    abonosAnteriores = antCent / 100;
    montoAbono = monCent / 100;
    totalAcumulado = acumCent / 100;
    saldoPendiente = Math.max(0, totCent - acumCent) / 100;
  }

  const numeroAbonoObjetivo = pagoObjetivo?.numero_abono != null
    ? Number(pagoObjetivo.numero_abono)
    : Number(ordenObjetivo || 1);
  const numAbonoTxt = String(numeroAbonoObjetivo);
  const sufijoPago = numAbonoTxt.length < 2 ? numAbonoTxt.padStart(2, '0') : numAbonoTxt;
  const sufijoRev = tipo === 'individual' && version > 1 ? `-r${version}` : '';
  const folio = opciones.folio || (tipo === 'individual'
    ? `${folioBase}-P${sufijoPago}${sufijoRev}`
    : `${folioBase}-v${version}`);

  const snapshot = {
    total: Number(res.total.toFixed(2)),
    moneda: divisa,
    abonos_anteriores: Number(abonosAnteriores.toFixed(2)),
    monto_abono: Number(montoAbono.toFixed(2)),
    total_acumulado: Number(totalAcumulado.toFixed(2)),
    saldo_pendiente: Number(saldoPendiente.toFixed(2)),
    pagos_count: res.abonos_validos,
    pagos_anulados_count: pagosAnuladosCount,
    ultimo_pago_id: res.ultimo_pago?.id ?? null,
    folio_previsto: folio,
    items: venta.items
  };

  return {
    tipo, res, divisa, folioBase, version, folio,
    pagosValidos, pagoObjetivo, ordenObjetivo, numeroAbonoObjetivo,
    abonosAnteriores, montoAbono, totalAcumulado, saldoPendiente,
    snapshot
  };
}

export function crearReciboPDF(venta, pagos = [], logo, opciones = {}) {
  const estado = prepararEstadoRecibo(venta, pagos, opciones);
  const {
    tipo, res, divisa, folioBase, folio,
    pagosValidos, pagoObjetivo, ordenObjetivo, numeroAbonoObjetivo,
    abonosAnteriores, montoAbono, totalAcumulado, saldoPendiente
  } = estado;
  const fmt = v => formatoImporte(v, divisa);
  const etiquetaNumObjetivo = tipo === 'individual' ? numeroAbonoObjetivo : ordenObjetivo;

  const estadoPagoTexto = res.total > 0 && saldoPendiente === 0
    ? 'Liquidado'
    : totalAcumulado > 0
      ? 'Pago parcial'
      : 'Pendiente de pago';

  const PAGE_W = 612, PAGE_H = 792, MX = 36, CONTENT_W = 540, RIGHT_X = MX + CONTENT_W;
  const BOTTOM_LIMIT = 736, FOOTER_LINE_Y = 748, FOOTER_TEXT_Y = 763;

  const C_TEAL = '0.082 0.369 0.349';
  const C_TEAL_DARK = '0.055 0.255 0.243';
  const C_GOLD = '0.886 0.769 0.369';
  const C_GOLD_SOFT = '0.988 0.961 0.875';
  const C_INK = '0.11 0.16 0.16';
  const C_MUTED = '0.39 0.46 0.45';
  const C_BORDER = '0.83 0.88 0.87';
  const C_CARD = '0.965 0.978 0.977';
  const C_ZEBRA = '0.984 0.992 0.991';
  const C_WHITE = '1 1 1';

  const telEmisor = contactoConfig.telefonoVisible || '';
  const correoEmisor = contactoConfig.correo || '';
  const respEmisor = contactoConfig.responsable || '';
  const fechaCompra = formatearFechaPdf(venta.fecha_compra || venta.creado_en);
  const fechaActualizacion = formatearFechaPdf(opciones.fechaEmision || new Date().toISOString());

  const paginas = [];
  let comandos = [], y = 0;

  const py = topY => (PAGE_H - topY).toFixed(2);
  const rect = (x, topY, w, h, color) => {
    comandos.push(`${color} rg ${x.toFixed(2)} ${(PAGE_H - topY - h).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  };
  const rectBorde = (x, topY, w, h, fillColor, strokeColor, lw = 0.7) => {
    comandos.push(`q ${lw} w ${fillColor} rg ${strokeColor} RG ${x.toFixed(2)} ${(PAGE_H - topY - h).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re B Q`);
  };
  const linea = (x1, y1, x2, y2, color = C_BORDER, lw = 0.5) => {
    comandos.push(`q ${lw} w ${color} RG ${x1.toFixed(2)} ${py(y1)} m ${x2.toFixed(2)} ${py(y2)} l S Q`);
  };
  const textoIzq = (s, x, yBase, tam = 9, negrita = false, color = C_INK) => {
    comandos.push(`BT /${negrita ? 'F2' : 'F1'} ${tam} Tf ${color} rg 1 0 0 1 ${x.toFixed(2)} ${py(yBase)} Tm ${literalPdf(s)} Tj ET`);
  };
  const textoDer = (s, xDer, yBase, tam = 9, negrita = false, color = C_INK) => {
    textoIzq(s, xDer - anchoTexto(s, tam, negrita), yBase, tam, negrita, color);
  };
  const textoCentro = (s, xCentro, yBase, tam = 9, negrita = false, color = C_INK) => {
    textoIzq(s, xCentro - anchoTexto(s, tam, negrita) / 2, yBase, tam, negrita, color);
  };
  const dibujarLogo = (x, topY, maxW, maxH) => {
    const escala = Math.min(maxW / logo.width, maxH / logo.height);
    const w = logo.width * escala, h = logo.height * escala;
    comandos.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${(PAGE_H - topY - h).toFixed(2)} cm /Logo Do Q`);
    return { w, h };
  };

  const badgeTxt = tipo === 'individual'
    ? `RECIBO INDIVIDUAL · ABONO #${etiquetaNumObjetivo}`
    : estadoPagoTexto === 'Liquidado'
      ? 'COMPRA LIQUIDADA · 100 % PAGADA'
      : estadoPagoTexto === 'Pago parcial'
        ? 'PAGO PARCIAL · RECIBO ACUMULATIVO'
        : 'PENDIENTE DE PAGO';
  const badgeEsTeal = estadoPagoTexto === 'Liquidado' && tipo !== 'individual';

  const nuevaPagina = (primera = false) => {
    if (comandos.length) paginas.push(comandos.join('\n'));
    comandos = [];
    rect(0, 0, PAGE_W, 8, C_TEAL);

    if (primera) {
      const { h: logoH } = dibujarLogo(MX, 22, 132, 46);
      const yInfo = Math.max(78, 22 + logoH + 12);
      textoIzq(contactoConfig.nombreEmpresa, MX, yInfo, 9.5, true, C_TEAL_DARK);
      const lineaContacto = [telEmisor ? `Tel. ${telEmisor}` : '', correoEmisor].filter(Boolean).join('  ·  ');
      if (lineaContacto) textoIzq(lineaContacto, MX, yInfo + 12, 8, false, C_MUTED);

      textoDer('RECIBO DE PAGO', RIGHT_X, 40, 18.5, true, C_TEAL);
      textoDer(`${folio}  ·  ${divisa}`, RIGHT_X, 55, 9.5, true, C_INK);

      const badgeW = anchoTexto(badgeTxt, 7.6, true) + 16;
      rect(RIGHT_X - badgeW, 63, badgeW, 18, badgeEsTeal ? C_TEAL : C_GOLD_SOFT);
      if (!badgeEsTeal) rectBorde(RIGHT_X - badgeW, 63, badgeW, 18, C_GOLD_SOFT, C_GOLD, 0.8);
      textoCentro(badgeTxt, RIGHT_X - badgeW / 2, 74.8, 7.6, true, badgeEsTeal ? C_WHITE : C_INK);

      const yRule = Math.max(yInfo + 20, 94);
      rect(MX, yRule, CONTENT_W, 2, C_GOLD);
      y = yRule + 12;
    } else {
      const { w: logoW } = dibujarLogo(MX, 16, 84, 26);
      textoIzq(contactoConfig.nombreEmpresa, MX + logoW + 10, 32, 9, true, C_TEAL_DARK);
      textoDer(`RECIBO DE PAGO · ${folio} · ${divisa}`, RIGHT_X, 27, 8.5, true, C_INK);
      textoDer(badgeTxt, RIGHT_X, 39, 7.3, false, C_MUTED);
      rect(MX, 50, CONTENT_W, 1.5, C_GOLD);
      y = 64;
    }
  };

  const asegurar = altura => {
    if (y + altura > BOTTOM_LIMIT) {
      nuevaPagina(false);
      return true;
    }
    return false;
  };

  const dibujarTituloSeccion = titulo => {
    asegurar(44);
    rect(MX, y, 3, 12.5, C_TEAL);
    textoIzq(titulo, MX + 9, y + 9.8, 9.6, true, C_TEAL_DARK);
    y += 18;
  };

  // === PÁGINA 1: ENCABEZADO Y TARJETAS DE CLIENTE / DETALLES ===
  nuevaPagina(true);

  const cli = venta.cliente_datos || opciones.cliente || {};
  const direccion = cli.direccion || cli.ubicacion_original || opciones.direccion || '';
  const leftW = 286, rightW = 242, gapCards = 12;
  const leftX = MX, rightX = MX + leftW + gapCards;

  const prepararBloque = (items, maxW) => {
    const out = [];
    for (const { et, val, bold } of items) {
      if (!val) continue;
      const texto = et ? `${et}: ${val}` : val;
      const tam = bold ? 9.5 : 8.3;
      for (const l of envolverAncho(texto, maxW, tam, Boolean(bold))) {
        out.push({ texto: l, tam, bold: Boolean(bold), leading: bold ? 12.8 : 11.4 });
      }
    }
    return out;
  };

  const lineasCliente = prepararBloque([
    { et: '', val: cli.nombre || 'Cliente registrado', bold: true },
    { et: 'Empresa / gimnasio', val: cli.empresa },
    { et: 'NIT', val: cli.nit },
    { et: 'Teléfono', val: cli.telefono },
    { et: 'Correo', val: cli.correo },
    { et: 'Dirección', val: direccion }
  ], leftW - 22);

  const lineasDetalle = prepararBloque([
    { et: 'Expediente de compra', val: folioBase },
    { et: 'Fecha de compra', val: fechaCompra },
    { et: 'Fecha de actualización', val: fechaActualizacion },
    ...(opciones.cotizacionFolio ? [{ et: 'Cotización origen', val: opciones.cotizacionFolio }] : []),
    { et: 'Estado de pago', val: estadoPagoTexto },
    { et: 'Estado de entrega', val: res.estado_entrega_texto },
    { et: 'Moneda', val: divisa === 'USD' ? 'Dólares (USD)' : 'Quetzales (GTQ)' },
    ...(venta.tipo_cambio ? [{ et: 'Tipo de cambio', val: `Q ${venta.tipo_cambio} / USD 1.00` }] : [])
  ], rightW - 22);

  const altLineas = arr => arr.reduce((a, l) => a + l.leading, 0);
  const cardPadTop = 23, cardPadBot = 8;
  const cardH = Math.max(altLineas(lineasCliente), altLineas(lineasDetalle)) + cardPadTop + cardPadBot;

  const dibujarTarjeta = (x, w, titulo, accentColor, filas) => {
    rectBorde(x, y, w, cardH, C_CARD, C_BORDER, 0.65);
    rect(x, y, w, 2.5, accentColor);
    textoIzq(titulo, x + 11, y + 14.5, 7.6, true, C_TEAL_DARK);
    let cy = y + cardPadTop + 6.5;
    for (const f of filas) {
      textoIzq(f.texto, x + 11, cy, f.tam, f.bold, f.bold ? C_INK : C_MUTED);
      cy += f.leading;
    }
  };
  dibujarTarjeta(leftX, leftW, 'DATOS DEL CLIENTE', C_TEAL, lineasCliente);
  dibujarTarjeta(rightX, rightW, 'DETALLES DEL RECIBO', C_GOLD, lineasDetalle);
  y += cardH + 11;

  // === SECCIÓN 1: DETALLE DE MAQUINARIA ADQUIRIDA ===
  dibujarTituloSeccion('Detalle de maquinaria adquirida');
  const TH_H = 23, PAD_Y = 6;
  const M_QTY_CX = 56, M_TXT_X = 82, M_UNIT_RX = 468, M_TOT_RX = 568;
  const M_TXT_W = 304;

  const dibujarHeadMaq = () => {
    asegurar(TH_H + 28);
    rect(MX, y, CONTENT_W, TH_H, C_TEAL);
    const yt = y + 15.2;
    textoCentro('Cant.', M_QTY_CX, yt, 8.6, true, C_WHITE);
    textoIzq('Maquinaria y marca', M_TXT_X, yt, 8.6, true, C_WHITE);
    textoDer(`Unitario (${divisa === 'USD' ? 'USD' : 'Q'})`, M_UNIT_RX, yt, 8.6, true, C_WHITE);
    textoDer(`Total (${divisa === 'USD' ? 'USD' : 'Q'})`, M_TOT_RX, yt, 8.6, true, C_WHITE);
    y += TH_H;
  };
  dibujarHeadMaq();

  const marcasMap = opciones.marcas || {};
  let sumaItemsCent = 0;
  for (const [idx, item] of venta.items.entries()) {
    const qty = Number(item.cantidad || 1);
    const unit = Number(item.precio || 0);
    const brutoCent = Math.round(unit * 100) * qty;
    let descCent = 0;
    if (item.descuento?.tipo === 'porcentaje') descCent = Math.round((brutoCent * Number(item.descuento.valor || 0)) / 100);
    else if (item.descuento?.tipo === 'fijo') descCent = Math.round(Number(item.descuento.valor || 0) * 100);
    const netoCent = Math.max(0, brutoCent - descCent);
    sumaItemsCent += netoCent;

    const claveProd = item.producto_id != null ? String(item.producto_id) : '';
    const marca = item.marca || marcasMap[claveProd] || '';
    const lineas = [];
    for (const l of envolverAncho(item.nombre || 'Equipo', M_TXT_W, 9, true)) {
      lineas.push({ texto: l, tam: 9, bold: true, color: C_INK, leading: 12.2 });
    }
    if (marca) {
      for (const l of envolverAncho(`Marca: ${marca}`, M_TXT_W, 8, false)) {
        lineas.push({ texto: l, tam: 8, bold: false, color: C_MUTED, leading: 10.8 });
      }
    }
    if (descCent > 0) {
      const descTxt = item.descuento?.tipo === 'porcentaje' ? `${item.descuento.valor}%` : fmt(descCent / 100);
      lineas.push({ texto: `Descuento aplicado (${descTxt}): -${fmt(descCent / 100)}`, tam: 7.8, bold: true, color: C_TEAL, leading: 10.8 });
    }
    if (item.agregado_en) {
      lineas.push({ texto: `Agregado posteriormente (${formatearFechaPdf(item.agregado_en)})`, tam: 7.6, bold: false, color: C_TEAL_DARK, leading: 10.4 });
    }

    const cap0 = lineas[0].tam * 0.72;
    const descUlt = lineas[lineas.length - 1].tam * 0.22;
    const txtH = cap0 + lineas.slice(0, -1).reduce((s, l) => s + l.leading, 0) + descUlt;
    const rowH = Math.max(txtH, 14) + PAD_Y * 2;

    if (y + rowH > BOTTOM_LIMIT) {
      nuevaPagina(false);
      dibujarHeadMaq();
    }
    const rowTop = y, rowMid = rowTop + rowH / 2;
    if (idx % 2 === 1) rect(MX, rowTop, CONTENT_W, rowH, C_ZEBRA);

    const yNum = rowMid + 3.0;
    textoCentro(String(qty), M_QTY_CX, yNum, 9, true, C_INK);
    textoDer(fmt(unit), M_UNIT_RX, yNum, 8.8, false, C_INK);
    textoDer(fmt(netoCent / 100), M_TOT_RX, yNum, 9, true, C_INK);

    let ty = rowTop + (rowH - txtH) / 2 + cap0;
    for (const l of lineas) {
      textoIzq(l.texto, M_TXT_X, ty, l.tam, l.bold, l.color);
      ty += l.leading;
    }
    y = rowTop + rowH;
    linea(MX, y, RIGHT_X, y, C_BORDER, 0.5);
  }

  // Ajustes de compra (descuento general o cargos adicionales) respetando estrictamente la moneda de la venta
  const fin = venta.finanzas;
  const ajustesCompra = [];
  const convertirAjuste = v => (
    divisa === 'USD' && fin && !fin.precios_en_moneda_documento && fin.tipo_cambio
      ? Number(convertirImporteGTQ(String(v), fin.tipo_cambio))
      : Number(v)
  );
  const descGenDoc = fin ? (fin.descuento_general_documento ?? fin.descuento_general_gtq) : 0;
  if (fin && Number(descGenDoc) > 0) {
    ajustesCompra.push({ et: 'Descuento general aplicado a la compra', val: `-${fmt(convertirAjuste(descGenDoc))}`, color: C_TEAL });
  }
  for (const cg of fin?.cargos || []) {
    ajustesCompra.push({ et: `Cargo adicional: ${cg.descripcion}`, val: fmt(convertirAjuste(cg.importe_gtq)), color: C_INK });
  }
  const diffAjuste = Math.round(res.total * 100) - sumaItemsCent;
  if (!ajustesCompra.length && Math.abs(diffAjuste) > 1) {
    ajustesCompra.push({
      et: diffAjuste > 0 ? 'Costos adicionales / ajustes comerciales' : 'Descuentos comerciales aplicados',
      val: `${diffAjuste < 0 ? '-' : ''}${fmt(Math.abs(diffAjuste) / 100)}`,
      color: diffAjuste < 0 ? C_TEAL : C_INK
    });
  }
  for (const aj of ajustesCompra) {
    const lAj = envolverAncho(aj.et, 360, 8.3, false);
    const hAj = Math.max(14, lAj.length * 11) + 10;
    if (y + hAj > BOTTOM_LIMIT) { nuevaPagina(false); dibujarHeadMaq(); }
    rect(MX, y, CONTENT_W, hAj, C_CARD);
    let ty = y + (hAj - lAj.length * 10.5) / 2 + 7;
    for (const l of lAj) { textoIzq(l, M_TXT_X, ty, 8.3, false, C_MUTED); ty += 10.8; }
    textoDer(aj.val, M_TOT_RX, y + hAj / 2 + 2.8, 8.6, true, aj.color);
    y += hAj;
    linea(MX, y, RIGHT_X, y, C_BORDER, 0.5);
  }

  // Fila de Total general de compra al pie de Tabla 1
  if (y + 24 > BOTTOM_LIMIT) nuevaPagina(false);
  rect(MX, y, CONTENT_W, 23, C_CARD);
  textoIzq('TOTAL GENERAL DE COMPRA', M_TXT_X, y + 14.5, 8.6, true, C_TEAL_DARK);
  textoDer(fmt(res.total), M_TOT_RX, y + 15, 9.5, true, C_INK);
  y += 23;
  linea(MX, y, RIGHT_X, y, C_TEAL, 0.8);
  y += 14;

  // === SECCIÓN 2: HISTORIAL ACUMULATIVO DE PAGOS RECIBIDOS ===
  dibujarTituloSeccion(tipo === 'individual' ? 'Detalle de pagos aplicados hasta este abono' : 'Historial acumulativo de pagos recibidos');
  const P_NUM_CX = 49, P_FEC_X = 66, P_MET_X = 128, P_REF_X = 292, P_ABO_RX = 472, P_SAL_RX = 568;
  const P_MET_W = 154, P_REF_W = 104;

  const dibujarHeadPagos = () => {
    asegurar(TH_H + 26);
    rect(MX, y, CONTENT_W, TH_H, C_TEAL);
    const yt = y + 15.2;
    textoCentro('#', P_NUM_CX, yt, 8.3, true, C_WHITE);
    textoIzq('Fecha', P_FEC_X, yt, 8.3, true, C_WHITE);
    textoIzq('Método y banco', P_MET_X, yt, 8.3, true, C_WHITE);
    textoIzq('Referencia', P_REF_X, yt, 8.3, true, C_WHITE);
    textoDer('Abono', P_ABO_RX, yt, 8.3, true, C_WHITE);
    textoDer('Saldo resultante', P_SAL_RX, yt, 8.3, true, C_WHITE);
    y += TH_H;
  };
  dibujarHeadPagos();

  if (!pagosValidos.length) {
    asegurar(28);
    rect(MX, y, CONTENT_W, 26, C_CARD);
    textoIzq('Aún no se han registrado abonos aplicados a esta operación comercial.', MX + 12, y + 16, 8.4, false, C_MUTED);
    y += 26;
    linea(MX, y, RIGHT_X, y, C_BORDER, 0.5);
  } else {
    for (const [idx, p] of pagosValidos.entries()) {
      const esActual = pagoObjetivo && String(p.id) === String(pagoObjetivo.id);
      const bancos = [p.banco_origen, p.banco_destino].filter(Boolean).join(' -> ');
      const descMetodo = bancos ? `${p.medio} (${bancos})` : (p.medio || 'Pago');
      const lMet = envolverAncho(descMetodo, P_MET_W, 8.2, esActual);
      const lRef = envolverAncho(p.referencia || 'Sin referencia', P_REF_W, 8.0, false);

      const hMet = lMet.length * 10.8;
      const hRef = lRef.length * 10.6;
      const rowH = Math.max(hMet, hRef, 13) + PAD_Y * 2;

      if (y + rowH > BOTTOM_LIMIT) {
        nuevaPagina(false);
        dibujarHeadPagos();
      }
      const rowTop = y, rowMid = rowTop + rowH / 2;
      if (esActual) rect(MX, rowTop, CONTENT_W, rowH, C_GOLD_SOFT);
      else if (idx % 2 === 1) rect(MX, rowTop, CONTENT_W, rowH, C_ZEBRA);

      const yNum = rowMid + 2.8;
      textoCentro(String(p.numero_abono ?? p.orden), P_NUM_CX, yNum, 8.4, true, esActual ? C_TEAL_DARK : C_INK);
      textoIzq(formatearFechaPdf(p.fecha), P_FEC_X, yNum, 8.2, esActual, C_INK);
      textoDer(fmt(p.monto), P_ABO_RX, yNum, 8.6, true, esActual ? C_TEAL_DARK : C_INK);
      textoDer(fmt(p.saldo_posterior), P_SAL_RX, yNum, 8.5, esActual, C_INK);

      let my = rowTop + (rowH - hMet) / 2 + 7.2;
      for (const lm of lMet) { textoIzq(lm, P_MET_X, my, 8.2, esActual, C_INK); my += 10.8; }
      let ry = rowTop + (rowH - hRef) / 2 + 7.2;
      for (const lr of lRef) { textoIzq(lr, P_REF_X, ry, 8.0, false, C_MUTED); ry += 10.6; }

      y = rowTop + rowH;
      linea(MX, y, RIGHT_X, y, C_BORDER, 0.5);
    }
  }

  // === SECCIÓN 3: RESUMEN FINANCIERO + CANTIDAD EN LETRAS (ATÓMICO) ===
  y += 14;
  const sumX = 282, sumW = RIGHT_X - sumX; // 294 pt derecha
  const leftSumW = sumX - MX - 14; // 232 pt izquierda
  const montoLetras = montoAbono > 0 ? montoAbono : res.total;
  const tituloLetras = montoAbono > 0
    ? (tipo === 'individual' ? `ABONO #${etiquetaNumObjetivo} EN LETRAS` : 'NUEVO ABONO RECIBIDO EN LETRAS')
    : 'TOTAL DE COMPRA EN LETRAS';
  const lineasLetras = envolverAncho(numeroALetras(montoLetras, divisa), leftSumW - 22, 8.3, true);
  const pctCubierto = res.total > 0 ? Math.min(100, Math.round((totalAcumulado / res.total) * 1000) / 10) : 0;
  const leftCardH = 22 + lineasLetras.length * 11.2 + 12 + 34;

  const filasRes = [
    { et: 'Total de compra', val: fmt(res.total), bold: false, color: C_INK },
    { et: `Abonos anteriores (${Math.max(0, pagosValidos.length - (montoAbono > 0 ? 1 : 0))})`, val: `-${fmt(abonosAnteriores)}`, bold: false, color: C_MUTED },
    ...(montoAbono > 0 ? [{ et: `Nuevo abono recibido (#${etiquetaNumObjetivo})`, val: `-${fmt(montoAbono)}`, bold: true, color: C_TEAL }] : []),
    { sep: true },
    { et: 'Total acumulado de pagos', val: fmt(totalAcumulado), bold: true, color: C_INK }
  ];
  const BAR_H = 32;
  const rightCardH = 22 + filasRes.reduce((s, r) => s + (r.sep ? 9 : 16.5), 0) + 6 + BAR_H;
  const bloqueResH = Math.max(leftCardH, rightCardH);

  asegurar(bloqueResH + 6);
  const sumTop = y;

  // Tarjeta izquierda: monto en letras + estado de pago
  rectBorde(MX, sumTop, leftSumW, bloqueResH, C_CARD, C_BORDER, 0.65);
  rect(MX, sumTop, 3, bloqueResH, C_GOLD);
  textoIzq(tituloLetras, MX + 11, sumTop + 14.5, 7.4, true, C_TEAL_DARK);
  let ly = sumTop + 27;
  for (const ll of lineasLetras) {
    textoIzq(ll, MX + 11, ly, 8.3, true, C_INK);
    ly += 11.2;
  }
  const sepLeftY = Math.max(ly + 4, sumTop + bloqueResH - 36);
  linea(MX + 11, sepLeftY, MX + leftSumW - 10, sepLeftY, C_BORDER, 0.55);
  textoIzq(`Estado de pago: ${estadoPagoTexto}`, MX + 11, sepLeftY + 13, 8.2, true, saldoPendiente === 0 ? C_TEAL_DARK : C_INK);
  textoIzq(`Avance cubierto: ${pctCubierto.toFixed(1)} %  ·  ${pagosValidos.length} ${pagosValidos.length === 1 ? 'abono' : 'abonos'}`, MX + 11, sepLeftY + 25, 7.8, false, C_MUTED);

  // Tarjeta derecha: resumen numérico + barra de saldo pendiente
  rectBorde(sumX, sumTop, sumW, bloqueResH, C_CARD, C_BORDER, 0.75);
  textoIzq(`RESUMEN FINANCIERO · ${divisa}`, sumX + 13, sumTop + 14.5, 7.6, true, C_TEAL_DARK);
  let sy = sumTop + 29;
  for (const r of filasRes) {
    if (r.sep) {
      linea(sumX + 13, sy - 6, RIGHT_X - 13, sy - 6, C_BORDER, 0.6);
      sy += 9;
    } else {
      textoIzq(r.et, sumX + 13, sy, 8.5, r.bold, r.bold ? C_INK : C_MUTED);
      textoDer(r.val, RIGHT_X - 13, sy, 8.8, r.bold, r.color);
      sy += 16.5;
    }
  }
  const barY = sumTop + bloqueResH - BAR_H;
  const liquidado = saldoPendiente === 0 && res.total > 0;
  rect(sumX, barY, sumW, BAR_H, liquidado ? C_TEAL : C_GOLD);
  textoIzq(liquidado ? 'SALDO LIQUIDADO' : 'SALDO PENDIENTE', sumX + 13, barY + 20, 10.5, true, liquidado ? C_WHITE : C_INK);
  textoDer(fmt(saldoPendiente), RIGHT_X - 13, barY + 20.5, 13, true, liquidado ? C_WHITE : C_INK);

  y = sumTop + bloqueResH + 14;

  // === SECCIÓN 4: OBSERVACIONES, CONDICIONES Y CONTACTO (ATÓMICO) ===
  const bloquesObs = [];
  if (pagoObjetivo?.observaciones?.trim()) {
    bloquesObs.push(`Observaciones del abono #${etiquetaNumObjetivo}: ${pagoObjetivo.observaciones.trim()}`);
  }
  if (Array.isArray(opciones.modificaciones) && opciones.modificaciones.length) {
    for (const m of opciones.modificaciones) {
      bloquesObs.push(`Ampliación de compra (${formatearFechaPdf(m.fecha)}): +${fmt(m.monto_agregado)} - ${m.motivo}`);
    }
  }
  if (venta.condiciones?.trim()) {
    bloquesObs.push(`Condiciones comerciales: ${venta.condiciones.trim()}`);
  }
  if (venta.fecha_pago_acordada && saldoPendiente > 0) {
    bloquesObs.push(`Fecha de pago acordada para seguimiento: ${formatearFechaPdf(venta.fecha_pago_acordada)}.`);
  }

  if (bloquesObs.length) {
    dibujarTituloSeccion('Observaciones y condiciones comerciales');
    linea(MX, y - 3, RIGHT_X, y - 3, C_BORDER, 0.55);
    y += 9;
    for (const b of bloquesObs) {
      for (const l of envolverAncho(b, CONTENT_W - 4, 8.5, false)) {
        asegurar(13);
        textoIzq(l, MX + 2, y, 8.5, false, C_INK);
        y += 12;
      }
      y += 2;
    }
  }

  const lLegal = envolverAncho('Este recibo es constancia administrativa de abonos acumulados emitida por FitGear Venta y Renta y no sustituye factura fiscal.', CONTENT_W, 7.8, false);
  const lineasContacto = [
    `Emitido por: ${respEmisor}  ·  ${contactoConfig.nombreEmpresa}`,
    [telEmisor ? `Teléfono: ${telEmisor}` : '', correoEmisor ? `Correo: ${correoEmisor}` : ''].filter(Boolean).join('    ·    ')
  ].filter(Boolean);
  const boxH = 13 + lineasContacto.length * 12 + 7;
  asegurar(lLegal.length * 10.5 + 12 + boxH);
  y += 4;
  for (const ll of lLegal) { textoIzq(ll, MX, y, 7.8, false, C_MUTED); y += 10.5; }
  y += 6;
  rectBorde(MX, y, CONTENT_W, boxH, C_CARD, C_BORDER, 0.6);
  rect(MX, y, 3, boxH, C_GOLD);
  let cy = y + 14.5;
  for (const [k, lc] of lineasContacto.entries()) {
    textoIzq(lc, MX + 11, cy, k === 0 ? 8.6 : 8.1, k === 0, k === 0 ? C_INK : C_MUTED);
    cy += 12;
  }

  paginas.push(comandos.join('\n'));

  const objetos = [null];
  const agregar = s => (objetos.push(s), objetos.length - 1);
  const catalogo = agregar(''), arbol = agregar('');
  const f1 = agregar('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = agregar('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const jpg = Array.from(logo.bytes, b => String.fromCharCode(b)).join('');
  const im = agregar(`<< /Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n${jpg}\nendstream`);

  const hijos = paginas.map((contenido, n) => {
    const pieIzq = `${contactoConfig.nombreEmpresa}  ·  ${folio}`;
    const pieDer = `Página ${n + 1} de ${paginas.length}`;
    const pieDerX = RIGHT_X - anchoTexto(pieDer, 8, false);
    const pie = [
      `q 0.55 w ${C_BORDER} RG ${MX} ${(PAGE_H - FOOTER_LINE_Y).toFixed(2)} m ${RIGHT_X} ${(PAGE_H - FOOTER_LINE_Y).toFixed(2)} l S Q`,
      `BT /F1 8 Tf ${C_MUTED} rg 1 0 0 1 ${MX} ${(PAGE_H - FOOTER_TEXT_Y).toFixed(2)} Tm ${literalPdf(pieIzq)} Tj ET`,
      `BT /F1 8 Tf ${C_MUTED} rg 1 0 0 1 ${pieDerX.toFixed(2)} ${(PAGE_H - FOOTER_TEXT_Y).toFixed(2)} Tm ${literalPdf(pieDer)} Tj ET`
    ].join('\n');
    const cuerpo = `${contenido}\n${pie}`;
    const stream = agregar(`<< /Length ${cuerpo.length} >>\nstream\n${cuerpo}\nendstream`);
    return agregar(`<< /Type /Page /Parent ${arbol} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> /XObject << /Logo ${im} 0 R >> >> /Contents ${stream} 0 R >>`);
  });

  objetos[catalogo] = `<< /Type /Catalog /Pages ${arbol} 0 R >>`;
  objetos[arbol] = `<< /Type /Pages /Kids [${hijos.map(id => `${id} 0 R`).join(' ')}] /Count ${hijos.length} >>`;

  let salida = '%PDF-1.4\n%\xff\xff\xff\xff\n';
  const offsets = [0];
  for (let n = 1; n < objetos.length; n++) { offsets.push(salida.length); salida += `${n} 0 obj\n${objetos[n]}\nendobj\n`; }
  const inicio = salida.length;
  salida += `xref\n0 ${objetos.length}\n0000000000 65535 f \n`;
  for (const pos of offsets.slice(1)) salida += `${String(pos).padStart(10, '0')} 00000 n \n`;
  salida += `trailer\n<< /Size ${objetos.length} /Root ${catalogo} 0 R >>\nstartxref\n${inicio}\n%%EOF\n`;
  return new Blob([aBytes(salida)], { type: 'application/pdf' });
}
