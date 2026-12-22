// Interfaz administrativa Light Studio Executive:
// Dashboard accionable, inventario con tabla/tarjetas y acciones rápidas, CRM en drawer y cotizaciones split-screen.

import {
  ESTADOS_ATENCION,
  ESTADOS_ENTREGA_VENTA,
  METODOS_PAGO,
  agregarEnlacesContacto,
  crearElemento,
  crearMetadatos,
  disponibilidadProducto,
  estadoAtencion,
  fecha,
  filtrarClientesSelector,
  formatoTotalesMoneda,
  indexarPorCliente,
  metricasComerciales,
  moneda,
  normalizarBusqueda,
  numeroCotizacion,
  numeroReciboVenta,
  precioCatalogoEnMoneda,
  precioProducto,
  preciosProducto,
  prioridadCatalogo,
  resumenCliente,
  resumenCuentasPorCobrar,
  resumenFinancieroVenta,
  telefonoNormalizado,
  textoBusquedaProducto
} from '../js/comercial.js?v=49';
import {
  calcularCotizacion,
  cargarExtrasPDF,
  convertirImporteGTQ,
  crearVistaPrevia,
  estadoCotizacion,
  fichaMaquinaCotizacion,
  formatoImporte,
  validarDocumento
} from '../js/cotizaciones.js?v=49';

const SECCIONES = ['dashboard', 'catalogo', 'solicitudes', 'cotizaciones', 'clientes', 'ventas'];
const ESTADOS_COTIZACION = {
  pendiente: 'Pendiente de revisión', en_revision: 'En revisión (borrador)', aprobada: 'Aprobada',
  enviada: 'Enviada', aceptada: 'Aceptada', rechazada: 'Rechazada', vencida: 'Vencida'
};
const ACCIONES_ESTADO_COT = {
  en_revision: 'En revisión', enviada: 'Enviada (confirmar envío realizado)',
  aceptada: 'Aceptada', rechazada: 'Rechazada', vencida: 'Vencida'
};
const BADGE_ESTADO_COT = {
  pendiente: 'b-pend', en_revision: 'b-rev', borrador: 'b-rev', aprobada: 'b-dorado',
  emitida: 'b-dorado', enviada: 'b-res', aceptada: 'b-ok', convertida: 'b-ok', rechazada: 'b-vend', vencida: 'b-pend'
};

export class AdminView {
  constructor() {
    this.login = document.querySelector('#login');
    this.panel = document.querySelector('#administracion');
    this.formLogin = document.querySelector('#form-login');
    this.formProducto = document.querySelector('#form-producto');
    this.lista = document.querySelector('#lista-admin');
    this.mensaje = document.querySelector('#mensaje');
    this.titulo = document.querySelector('#titulo-formulario');
    this.salir = document.querySelector('#cerrar-sesion');
    this.guardar = document.querySelector('#guardar-producto');
    this.modoInventario = 'tabla';
    this.chipInventario = '';
    this.chipAtencion = '';
    this.chipSolicitudes = '';
    this.chipCotizaciones = '';
    this.chipClientes = '';
    this.chipVentas = '';
    this.cachePdfValido = new Map();
    this.productos = [];
    this.comercial = null;
  }

  esVisibleEnCatalogoPublico(p) {
    return Boolean(p?.publicado && p.estado === 'disponible' && Number(p.existencias) > 0);
  }

  cotizacionActivaDeSolicitud(solicitudId) {
    const cots = this.comercial?.cotizaciones || [];
    const reemplazadas = new Set(cots.map(c => c.revision_de).filter(id => id != null).map(String));
    return cots.find(c => String(c.solicitud_id) === String(solicitudId) && !reemplazadas.has(String(c.id))) || null;
  }

  pdfValido(c) {
    const clave = `${c.id}|${c.estado}|${c.aprobada_en || ''}|${c.total}`;
    if (this.cachePdfValido.has(clave)) return this.cachePdfValido.get(clave);
    let ok = false;
    try { validarDocumento(c); ok = true; } catch {}
    this.cachePdfValido.set(clave, ok);
    return ok;
  }

  // --- Helpers UI seguros ---
  elemento(tag, clase = '', texto) { return crearElemento(tag, clase, texto); }
  metadatos(filas, clase = 'datos-ficha') { return crearMetadatos(filas, clase); }
  contactos(caja, telefono, correo) { agregarEnlacesContacto(caja, telefono, correo, 'enlace-admin'); }
  insignia(texto, variante = 'b-rev') { return this.elemento('span', `insignia-estado ${variante}`, texto); }
  cliente(id) { return this.comercial?.clientes.find(c => String(c.id) === String(id)); }
  solicitud(id) { return this.comercial?.solicitudes.find(s => String(s.id) === String(id)); }

  boton(texto, accion, clase = 'secundario') {
    const b = this.elemento('button', clase, texto);
    b.type = 'button';
    b.onclick = async () => {
      b.disabled = true;
      try { await accion(); }
      catch (e) { this.notificar(e.message, true); }
      finally { b.disabled = false; }
    };
    return b;
  }

  confirmarAccion(titulo, mensaje, textoConfirmar = 'Confirmar') {
    return new Promise(resolve => {
      let resuelto = false;
      const finalizar = v => { if (!resuelto) { resuelto = true; resolve(v); } };
      const { dialogo, contenido } = this.abrirDialogo(titulo, { etiqueta: 'CONFIRMACIÓN' });
      contenido.append(this.elemento('p', 'ayuda', mensaje));
      const acc = this.elemento('div', 'acciones');
      acc.append(
        this.boton(textoConfirmar, () => { dialogo.close(); finalizar(true); }, 'peligro'),
        this.boton('Cancelar', () => { dialogo.close(); finalizar(false); }, 'secundario')
      );
      contenido.append(acc);
      dialogo.addEventListener('close', () => finalizar(false), { once: true });
    });
  }

  mostrarPanel(visible) {
    this.login.hidden = visible;
    this.panel.hidden = !visible;
    this.salir.hidden = !visible;
    if (visible) this.mostrarSeccion('dashboard');
    else this.resumirSolicitudes(null);
  }

  mostrarSeccion(nombre) {
    if (!SECCIONES.includes(nombre)) nombre = 'dashboard';
    for (const s of SECCIONES) {
      document.querySelector(`#seccion-${s}`).hidden = s !== nombre;
    }
    for (const b of document.querySelectorAll('[data-seccion]')) {
      if (b.dataset.seccion === nombre) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    this.cerrarMenuMovil();
  }

  cerrarMenuMovil() {
    this.panel.classList.remove('menu-movil-abierto');
    const backdrop = document.querySelector('#sidebar-backdrop');
    if (backdrop) backdrop.hidden = true;
  }

  notificar(texto, error = false) {
    const clase = error ? 'error' : 'correcto';
    this.mensaje.textContent = texto;
    this.mensaje.className = `toast-estado ${clase}`;
    const aviso = document.querySelector('#mensaje-editor');
    if (aviso) { aviso.textContent = texto; aviso.className = clase; }
    const abiertos = [...this.panel.querySelectorAll('dialog[open] .aviso-dialogo')];
    const ultimo = abiertos.at(-1);
    if (ultimo) { ultimo.textContent = texto; ultimo.className = `aviso-dialogo ${clase}`; }
    clearTimeout(this.temporizadorToast);
    if (texto && !error) {
      this.temporizadorToast = setTimeout(() => {
        if (this.mensaje.textContent === texto) this.mensaje.textContent = '';
      }, 4500);
    }
  }

  abrirDialogo(titulo, { clase = 'comercial-modal', etiqueta = '' } = {}) {
    const dialogo = this.elemento('dialog', clase);
    dialogo.dataset.comercialDialogo = '';
    dialogo.setAttribute('aria-label', titulo);
    const cabecera = this.elemento('div', 'cabecera-modal');
    const cabezaTexto = this.elemento('div');
    if (etiqueta) cabezaTexto.append(this.elemento('span', 'admin-etiqueta', etiqueta));
    cabezaTexto.append(this.elemento('h2', '', titulo));
    cabecera.append(cabezaTexto, this.boton('Cerrar', () => dialogo.close(), 'secundario btn-compacto'));
    const contenido = this.elemento('div', 'contenido-comercial');
    dialogo.append(cabecera, contenido);
    dialogo.addEventListener('cancel', e => { if (dialogo.dataset.guardando) e.preventDefault(); });
    dialogo.addEventListener('close', () => dialogo.remove());
    this.panel.append(dialogo);
    dialogo.showModal();
    return { dialogo, contenido };
  }

  campo(caja, nombre, etiqueta, tipo = 'text', valor = '', opciones = []) {
    const label = this.elemento('label', '', etiqueta);
    const input = this.elemento(tipo === 'textarea' ? 'textarea' : tipo === 'select' ? 'select' : 'input');
    if (!['select', 'textarea'].includes(tipo)) input.type = tipo;
    input.name = nombre;
    for (const [v, t] of opciones) {
      const o = this.elemento('option', '', t);
      o.value = v;
      input.append(o);
    }
    input.value = valor ?? '';
    if (tipo === 'textarea') { input.rows = 3; input.maxLength = 5000; }
    else if (tipo === 'text') input.maxLength = 160;
    label.append(input);
    caja.append(label);
    return input;
  }

  formulario(titulo, construir, guardar, opcionesModal = {}) {
    const { dialogo, contenido } = this.abrirDialogo(titulo, opcionesModal);
    const form = this.elemento('form');
    const campos = this.elemento('div', opcionesModal.sinGridCampos ? '' : 'campos');
    const leer = construir(campos, form);
    const boton = this.elemento('button', 'btn-dorado guardar-formulario', opcionesModal.textoGuardar || 'Guardar');
    boton.type = 'submit';
    const aviso = this.elemento('p', 'ayuda aviso-dialogo');
    aviso.setAttribute('role', 'status');
    form.append(campos, boton, aviso);
    contenido.append(form);

    form.onsubmit = async e => {
      e.preventDefault();
      if (dialogo.dataset.guardando) return;
      dialogo.dataset.guardando = 'true';
      const controles = [...dialogo.querySelectorAll('button, input, select, textarea')];
      const estados = controles.map(c => c.disabled);
      try {
        const datos = leer();
        controles.forEach(c => { c.disabled = true; });
        aviso.textContent = 'Guardando...';
        aviso.className = 'ayuda aviso-dialogo';
        await guardar(datos);
        dialogo.close();
      } catch (error) {
        aviso.textContent = error.message;
        aviso.className = 'error aviso-dialogo';
      } finally {
        delete dialogo.dataset.guardando;
        controles.forEach((c, i) => { c.disabled = estados[i]; });
      }
    };
    return dialogo;
  }

  // --- Dashboard ejecutivo, badges y buscador global ---
  resumirSolicitudes(datos) {
    const metricas = metricasComerciales(datos || {});
    for (const [id, valor] of Object.entries(metricas)) {
      const el = document.querySelector(`#${id}`);
      if (el) el.textContent = datos ? valor : '—';
    }
    this.actualizarDashboard();
  }

  actualizarDashboard() {
    const productos = this.productos || [];
    const datos = this.comercial;
    const totalProd = productos.length;
    const visiblesPub = productos.filter(p => this.esVisibleEnCatalogoPublico(p)).length;
    const prev = productos.filter(p => p.preventa).length;
    const res = productos.filter(p => Number(p.existencias) > 0 && p.estado === 'reservada' && !p.preventa).length;
    const vend = productos.filter(p => Number(p.existencias) <= 0 && !p.preventa).length;
    const ocultas = productos.filter(p => !p.publicado).length;

    const elDisp = document.querySelector('#kpi-disponibles');
    if (elDisp) elDisp.textContent = totalProd ? visiblesPub : datos ? 0 : '—';
    const elMeta = document.querySelector('#kpi-inventario-meta');
    if (elMeta) elMeta.textContent = totalProd ? `${totalProd} total · ${res} reservadas · ${vend} agotadas · ${ocultas} ocultas` : 'Sin máquinas registradas';
    const progInv = document.querySelector('#prog-inventario');
    if (progInv) progInv.value = totalProd ? Math.round((visiblesPub / totalProd) * 100) : 0;

    // Gráfica de inventario en barras <progress> (100% CSP-safe)
    const grafica = document.querySelector('#grafica-inventario');
    if (grafica) {
      grafica.replaceChildren();
      for (const [nombre, valor] of [
        ['Visibles en catálogo', visiblesPub], ['En preventa', prev], ['Reservadas', res],
        ['Sin existencias', vend], ['Sin publicar (ADMIN)', ocultas]
      ]) {
        const fila = this.elemento('div', 'barra-fila');
        const et = this.elemento('div', 'barra-etiqueta');
        et.append(this.elemento('span', '', nombre), this.elemento('strong', 'tabular', String(valor)));
        const prog = this.elemento('progress', 'kpi-progreso');
        prog.max = Math.max(totalProd, 1);
        prog.value = valor;
        fila.append(et, prog);
        grafica.append(fila);
      }
    }

    const metricas = metricasComerciales(datos || {});
    const totSol = metricas['total-solicitudes'];
    const pendSol = metricas['solicitudes-pendientes'];
    const pendCot = metricas['cotizaciones-pendientes'];
    const ventas = metricas['ventas-concretadas'];
    const vencSeg = metricas['seguimientos-vencidos'];

    const progSol = document.querySelector('#prog-solicitudes');
    if (progSol) progSol.value = totSol ? Math.round(((totSol - pendSol) / totSol) * 100) : 0;

    const totalCots = datos?.cotizaciones?.length || 0;
    const progCot = document.querySelector('#prog-cotizaciones');
    if (progCot) progCot.value = totalCots ? Math.min(100, Math.round((pendCot / totalCots) * 100)) : 0;

    const listaVentas = datos?.ventas || [];
    const listaPagos = datos?.pagos || [];
    const cxc = resumenCuentasPorCobrar(listaVentas, listaPagos);
    const metaVentas = document.querySelector('#kpi-ventas-meta');
    if (metaVentas) {
      const tieneSaldo = cxc.saldo.GTQ > 0 || cxc.saldo.USD > 0;
      metaVentas.textContent = ventas
        ? `${formatoTotalesMoneda(cxc.vendido)} vendidos${tieneSaldo ? ` · Por cobrar: ${formatoTotalesMoneda(cxc.saldo)}` : ' · Todo cobrado'}`
        : 'Sin pedidos confirmados aún';
    }
    const progVen = document.querySelector('#prog-ventas');
    const baseGtq = cxc.vendido.GTQ > 0 ? cxc.cobrado.GTQ / cxc.vendido.GTQ : cxc.vendido.USD > 0 ? cxc.cobrado.USD / cxc.vendido.USD : 0;
    if (progVen) progVen.value = Math.min(100, Math.round(baseGtq * 100));

    // Badges del sidebar
    const setBadge = (id, n) => {
      const b = document.querySelector(`#${id}`);
      if (!b) return;
      b.textContent = String(n);
      b.hidden = !n;
    };
    setBadge('badge-inventario', totalProd);
    setBadge('badge-solicitudes', pendSol);
    setBadge('badge-cotizaciones', pendCot);
    setBadge('badge-clientes', metricas['total-clientes']);
    setBadge('badge-ventas', ventas);

    // Cola "Requiere tu atención hoy" con filtrado por categoría
    const alertas = [];
    if (datos) {
      for (const s of datos.solicitudes.filter(x => estadoAtencion(x) === 'pendiente').slice(0, 6)) {
        const cotAct = this.cotizacionActivaDeSolicitud(s.id);
        alertas.push({
          cat: 'solicitudes', tag: `Solicitud #${s.id}`, cls: 'b-pend', titulo: s.nombre,
          detalle: `${s.tipo === 'personalizada' ? `Especial: ${s.personalizada?.maquina || ''}` : (s.solicitud_productos || []).map(p => `${p.cantidad}× ${p.nombre_producto}`).join(', ') || 'Consulta'} · ${fecha(s.creado_en)}`,
          btn: cotAct ? 'Revisar cot.' : 'Atender',
          accion: () => {
            if (cotAct) { this.formCotizacion(s, cotAct); return; }
            this.chipSolicitudes = '';
            for (const x of document.querySelectorAll('[data-chip-sol]')) x.setAttribute('aria-pressed', String(x.dataset.chipSol === ''));
            this.mostrarSeccion('solicitudes');
            document.querySelector('#buscar-solicitud').value = String(s.id);
            this.renderSolicitudesFiltradas();
          }
        });
      }
      const reemplazadas = new Set(datos.cotizaciones.map(c => c.revision_de).filter(Boolean).map(String));
      for (const c of datos.cotizaciones.filter(c => ['pendiente', 'en_revision', 'borrador'].includes(c.estado) && !reemplazadas.has(String(c.id))).slice(0, 6)) {
        alertas.push({
          cat: 'cotizaciones', tag: numeroCotizacion(c), cls: 'b-dorado', titulo: c.cliente_datos?.nombre || this.cliente(c.cliente_id)?.nombre || 'Cotización',
          detalle: `${ESTADOS_COTIZACION[c.estado] || c.estado} · ${c.finanzas ? formatoImporte(c.finanzas.total_documento, c.finanzas.moneda) : 'Pendiente de revisión'}`,
          btn: 'Revisar', accion: () => this.formCotizacion(this.solicitud(c.solicitud_id), c)
        });
      }
      const ahora = Date.now();
      for (const f of datos.seguimientos.filter(s => !s.completado && s.siguiente_contacto && new Date(s.siguiente_contacto).getTime() < ahora).slice(0, 5)) {
        alertas.push({
          cat: 'seguimientos', tag: 'Seguimiento vencido', cls: 'b-pend', titulo: this.cliente(f.cliente_id)?.nombre || 'Cliente',
          detalle: `${f.proxima_accion || f.resumen} · ${fecha(f.siguiente_contacto)}`,
          btn: 'Completar', accion: () => this.onComercial('completar', { id: f.id })
        });
      }
    }
    for (const p of productos.filter(x => (Number(x.existencias) === 1 && x.estado === 'disponible') || !x.publicado).slice(0, 5)) {
      alertas.push({
        cat: 'stock', tag: !p.publicado ? 'Sin publicar' : 'Stock bajo (1)', cls: 'b-rev', titulo: p.nombre,
        detalle: `${p.marca} · ${p.existencias} unidad(es)`,
        btn: 'Editar', accion: () => { this.mostrarSeccion('catalogo'); this.editar(p); }
      });
    }

    const totalUrgentes = pendSol + pendCot + vencSeg;
    const btnPend = document.querySelector('#boton-pendientes');
    if (btnPend) {
      btnPend.hidden = totalUrgentes === 0;
      document.querySelector('#contador-pendientes-global').textContent = `${totalUrgentes} pendiente${totalUrgentes === 1 ? '' : 's'}`;
    }

    const visibles = this.chipAtencion ? alertas.filter(a => a.cat === this.chipAtencion) : alertas;
    const badgeAt = document.querySelector('#badge-atencion-hoy');
    if (badgeAt) {
      badgeAt.textContent = alertas.length ? `${alertas.length} prioridad${alertas.length === 1 ? '' : 'es'}` : 'Al día';
      badgeAt.className = `insignia-estado ${alertas.length ? 'b-pend' : 'b-ok'}`;
    }

    const cola = document.querySelector('#lista-atencion-hoy');
    if (cola) {
      cola.replaceChildren();
      if (!visibles.length) {
        cola.append(this.elemento('p', 'ayuda', alertas.length ? 'No hay alertas en esta categoría.' : 'No hay solicitudes, cotizaciones ni alertas pendientes en este momento.'));
      } else {
        for (const a of visibles) {
          const fila = this.elemento('div', 'atencion-item');
          const info = this.elemento('div', 'atencion-info');
          const tit = this.elemento('div', 'atencion-titulo');
          tit.append(this.insignia(a.tag, a.cls), this.elemento('strong', '', a.titulo));
          info.append(tit, this.elemento('span', 'atencion-detalle', a.detalle));
          fila.append(info, this.boton(a.btn, a.accion, 'secundario btn-compacto'));
          cola.append(fila);
        }
      }
    }
  }

  actualizarBuscadorGlobal(consulta) {
    const caja = document.querySelector('#resultados-globales');
    const q = normalizarBusqueda(consulta);
    if (!q || q.length < 2) { caja.hidden = true; caja.replaceChildren(); return; }

    const hallazgos = [];
    for (const p of (this.productos || []).filter(x => normalizarBusqueda([x.nombre, x.marca, x.modelo, x.categoria, x.area].join(' ')).includes(q)).slice(0, 4)) {
      hallazgos.push({
        titulo: p.nombre, meta: `Inventario · ${[p.marca, p.modelo].filter(Boolean).join(' ')}`,
        accion: () => { this.mostrarSeccion('catalogo'); this.editar(p); }
      });
    }
    for (const c of (this.comercial?.clientes || []).filter(x => normalizarBusqueda([x.nombre, x.empresa, x.telefono, x.correo].join(' ')).includes(q)).slice(0, 4)) {
      hallazgos.push({
        titulo: c.nombre, meta: `Cliente · ${c.empresa || c.telefono || 'Sin teléfono'}`,
        accion: () => { this.mostrarSeccion('clientes'); this.fichaCliente(c); }
      });
    }
    for (const cot of (this.comercial?.cotizaciones || []).filter(x => normalizarBusqueda([numeroCotizacion(x), x.cliente_datos?.nombre, x.cliente_datos?.empresa].join(' ')).includes(q)).slice(0, 3)) {
      hallazgos.push({
        titulo: `${numeroCotizacion(cot)} · ${cot.cliente_datos?.nombre || ''}`,
        meta: `Cotización · ${ESTADOS_COTIZACION[estadoCotizacion(cot)] || cot.estado}`,
        accion: () => {
          this.chipCotizaciones = '';
          for (const x of document.querySelectorAll('[data-chip-cot]')) x.setAttribute('aria-pressed', String(x.dataset.chipCot === ''));
          this.mostrarSeccion('cotizaciones');
          document.querySelector('#buscar-cotizacion').value = numeroCotizacion(cot);
          this.renderCotizaciones(document.querySelector('#lista-cotizaciones'), this.comercial.cotizaciones);
        }
      });
    }
    for (const v of (this.comercial?.ventas || []).filter(x => normalizarBusqueda([numeroReciboVenta(x), x.numero_recibo, x.cliente_datos?.nombre, x.cliente_datos?.empresa, this.cliente(x.cliente_id)?.nombre].join(' ')).includes(q)).slice(0, 3)) {
      const cliNom = v.cliente_datos?.nombre || this.cliente(v.cliente_id)?.nombre || 'Cliente';
      hallazgos.push({
        titulo: `${numeroReciboVenta(v)} · ${cliNom}`,
        meta: `Recibo · ${moneda(v.total, v.moneda || 'GTQ')}`,
        accion: () => {
          this.mostrarSeccion('ventas');
          this.abrirExpedienteVenta(v.id);
        }
      });
    }
    for (const s of (this.comercial?.solicitudes || []).filter(x => normalizarBusqueda([`#${x.id}`, x.nombre, x.telefono, x.asesor].join(' ')).includes(q)).slice(0, 3)) {
      hallazgos.push({
        titulo: `Solicitud #${s.id} · ${s.nombre}`, meta: `Solicitud · ${ESTADOS_ATENCION[estadoAtencion(s)]}`,
        accion: () => {
          this.chipSolicitudes = '';
          for (const x of document.querySelectorAll('[data-chip-sol]')) x.setAttribute('aria-pressed', String(x.dataset.chipSol === ''));
          this.mostrarSeccion('solicitudes');
          document.querySelector('#buscar-solicitud').value = String(s.id);
          this.renderSolicitudesFiltradas();
        }
      });
    }

    caja.replaceChildren();
    if (!hallazgos.length) {
      caja.append(this.elemento('p', 'ayuda', 'Sin resultados para esta búsqueda.'));
    } else {
      for (const h of hallazgos) {
        const b = this.elemento('button', 'resultado-global-item');
        b.type = 'button';
        b.append(this.elemento('span', '', h.titulo), this.elemento('span', 'resultado-global-meta', h.meta));
        b.onclick = () => {
          document.querySelector('#buscador-global').value = '';
          caja.hidden = true;
          h.accion();
        };
        caja.append(b);
      }
    }
    caja.hidden = false;
  }

  // --- Inventario, filtros, acciones rápidas y drawer editor ---
  limpiarFormulario() {
    for (const foto of this.fotos || []) if (foto.archivo) URL.revokeObjectURL(foto.url);
    this.mostrarEditor(false);
    this.fotos = [];
    this.formProducto.reset();
    this.formProducto.elements.id.value = '';
    this.renderizarFotos();
    this.titulo.textContent = 'Registrar máquina';
    this.guardar.textContent = 'Guardar y publicar';
    this.sincronizarInventario();
  }

  mostrarEditor(visible) {
    const d = document.querySelector('#editor-producto');
    if (visible) {
      document.querySelector('#mensaje-editor').textContent = '';
      if (!d.open) d.showModal();
      d.scrollTop = 0;
    } else if (d.open) d.close();
    document.querySelector('#nuevo-producto').setAttribute('aria-expanded', String(visible));
  }

  nuevaMaquina() { this.limpiarFormulario(); this.mostrarEditor(true); this.formProducto.elements.nombre.focus(); }
  volverInventario() { this.limpiarFormulario(); document.querySelector('#nuevo-producto').focus(); }

  sincronizarInventario() {
    const f = this.formProducto, n = Number(f.elements.existencias.value);
    if (Number.isInteger(n) && n >= 0) {
      if (n === 0) f.elements.estado.value = 'vendida';
      else if (f.elements.estado.value === 'vendida') f.elements.estado.value = 'disponible';
    }
    document.querySelector('#estado-inventario-ayuda').textContent = n === 0
      ? 'Con cero unidades se mostrará «Sin existencias». Al ingresar unidades, el estado cambia a disponible.'
      : 'Si vendes una unidad, reduce las existencias. Para marcar vendida toda la ficha, las existencias deben quedar en cero.';
  }

  previsualizarArchivo() {
    this.fotos ||= [];
    for (const archivo of this.formProducto.elements.imagen.files) {
      this.fotos.push({ archivo, url: URL.createObjectURL(archivo) });
    }
    this.formProducto.elements.imagen.value = '';
    this.renderizarFotos();
  }

  renderizarFotos() {
    const galeria = document.querySelector('#galeria-admin');
    galeria.replaceChildren();
    (this.fotos || []).forEach((foto, i) => {
      const caja = document.createElement('div');
      const img = document.createElement('img');
      img.src = foto.url; img.alt = `Fotografía ${i + 1}`;
      const portada = document.createElement(i === 0 ? 'span' : 'button');
      if (i !== 0) {
        portada.type = 'button';
        portada.className = 'secundario';
        portada.onclick = () => { this.fotos.splice(i, 1); this.fotos.unshift(foto); this.renderizarFotos(); };
      }
      portada.textContent = i === 0 ? 'Portada' : 'Usar portada';
      const quitar = document.createElement('button');
      quitar.type = 'button'; quitar.className = 'peligro'; quitar.textContent = 'Quitar';
      quitar.onclick = () => { if (foto.archivo) URL.revokeObjectURL(foto.url); this.fotos.splice(i, 1); this.renderizarFotos(); };
      caja.append(img, portada, quitar);
      galeria.append(caja);
    });
  }

  leerFormulario() {
    const f = this.formProducto;
    const val = n => String(f.elements.namedItem(n)?.value || '').trim();
    const datos = {
      id: val('id') ? Number(val('id')) : null,
      existencias: Number(val('existencias')),
      precio: val('precio') === '' ? null : Number(val('precio')),
      peso_kg: val('peso_kg') === '' ? null : Number(val('peso_kg')),
      oferta: f.elements.oferta.checked,
      preventa: f.elements.preventa.checked,
      precio_especial: val('precio_especial') === '' ? null : Number(val('precio_especial')),
      precio_oferta: val('precio_oferta') === '' ? null : Number(val('precio_oferta')),
      fotos: [...(this.fotos || [])]
    };
    for (const n of ['nombre', 'marca', 'categoria', 'area', 'modelo', 'color', 'dimensiones', 'descripcion', 'estado']) datos[n] = val(n);
    return datos;
  }

  editar(p) {
    this.limpiarFormulario();
    for (const n of ['id', 'nombre', 'marca', 'categoria', 'area', 'modelo', 'color', 'peso_kg', 'dimensiones', 'descripcion', 'existencias', 'estado', 'precio', 'precio_especial', 'precio_oferta']) {
      if (this.formProducto.elements[n]) this.formProducto.elements[n].value = p[n] ?? '';
    }
    this.formProducto.elements.preventa.checked = Boolean(p.preventa);
    this.formProducto.elements.oferta.checked = Boolean(p.oferta);
    this.fotos = [...new Set([p.imagen_url, ...(Array.isArray(p.imagenes) ? p.imagenes : [])].filter(u => typeof u === 'string' && u))].map(url => ({ url }));
    this.renderizarFotos();
    this.mostrarEditor(true);
    this.titulo.textContent = 'Editar máquina';
    this.guardar.textContent = 'Guardar y publicar';
    this.sincronizarInventario();
    this.formProducto.elements.nombre.focus();
  }

  mostrarProductos(productos, editar, eliminar) {
    this.productos = productos;
    this.cbEditarProducto = editar;
    this.cbEliminarProducto = eliminar;
    this.poblarFiltrosInventario(productos);
    this.actualizarVistaCatalogo();
    this.actualizarDashboard();

    const vis = productos.filter(p => this.esVisibleEnCatalogoPublico(p)).length;
    const pub = productos.filter(p => p.publicado).length;
    const uds = productos.reduce((t, p) => t + Number(p.existencias || 0), 0);
    document.querySelector('#resumen-inventario').textContent = `${productos.length} máquinas · ${vis} visibles en catálogo · ${pub} publicadas · ${uds} unidades`;
    this.renderInventario();
    if (this.comercial) {
      const porId = new Map(productos.map(p => [String(p.id), p]));
      for (const datos of this.panel.querySelectorAll('[data-producto-cotizado]')) {
        const actualizado = porId.get(datos.dataset.productoCotizado);
        if (datos.alRefrescarProducto) datos.alRefrescarProducto(actualizado);
        else this.datosMaquinaCotizada(datos, datos.partidaCotizada, actualizado);
      }
      this.alActualizarProductos?.();
    }
  }

  poblarFiltrosInventario(productos) {
    const llenar = (id, valores, etiqueta) => {
      const sel = document.querySelector(id);
      if (!sel) return;
      const prev = sel.value;
      sel.replaceChildren();
      const todos = this.elemento('option', '', etiqueta); todos.value = ''; sel.append(todos);
      for (const v of valores) { const o = this.elemento('option', '', v); o.value = v; sel.append(o); }
      if (valores.includes(prev)) sel.value = prev;
    };
    llenar('#filtro-marca-admin', [...new Set(productos.map(p => p.marca).filter(Boolean))].sort(), 'Todas las marcas');
    llenar('#filtro-categoria-admin', [...new Set(productos.map(p => p.categoria).filter(Boolean))].sort(), 'Todas las categorías');
  }

  renderInventario() {
    const productos = this.productos || [];
    const q = normalizarBusqueda(document.querySelector('#buscar-inventario')?.value || '');
    const marca = document.querySelector('#filtro-marca-admin')?.value || '';
    const cat = document.querySelector('#filtro-categoria-admin')?.value || '';
    const chip = this.chipInventario;

    const orden = document.querySelector('#orden-inventario')?.value || 'recientes';
    const filtrados = productos.filter(p => {
      const disp = disponibilidadProducto(p).clave;
      const coincideChip =
        !chip ||
        (chip === 'oferta' && preciosProducto(p).oferta !== null) ||
        (chip === 'ocultas' && !p.publicado) ||
        (chip === 'stock_bajo' && Number(p.existencias) === 1 && p.estado === 'disponible') ||
        disp === chip;
      return (
        coincideChip &&
        (!marca || p.marca === marca) &&
        (!cat || p.categoria === cat) &&
        (!q || normalizarBusqueda([p.nombre, p.marca, p.categoria, p.modelo, p.area].join(' ')).includes(q))
      );
    }).sort((a, b) => {
      if (orden === 'nombre') return String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es');
      if (orden === 'stock-asc') return Number(a.existencias || 0) - Number(b.existencias || 0);
      if (orden === 'precio-desc') return Number(precioProducto(b) ?? -1) - Number(precioProducto(a) ?? -1);
      return Number(b.id || 0) - Number(a.id || 0);
    });

    this.lista.replaceChildren();
    if (!filtrados.length) {
      this.lista.append(this.elemento('p', 'ayuda', productos.length ? 'No hay máquinas que coincidan con estos filtros.' : 'No hay máquinas registradas.'));
      return;
    }

    const agregarBadgesEstado = (contenedor, p) => {
      const d = disponibilidadProducto(p);
      const cls = { disponible: 'b-disp', preventa: 'b-prev', reservada: 'b-res', vendida: 'b-vend' }[d.clave] || 'b-vend';
      if (preciosProducto(p).oferta !== null && (d.clave === 'disponible' || d.clave === 'preventa')) {
        contenedor.append(this.insignia('En oferta', 'b-ofer'));
      }
      contenedor.append(this.insignia(d.texto, cls));
    };

    const crearControlStock = p => {
      const box = this.elemento('span', 'control-stock');
      const menos = this.boton('−', () => this.onAccionRapidaProducto?.(p, { existencias: Math.max(0, Number(p.existencias) - 1) }), 'secundario');
      menos.setAttribute('aria-label', `Reducir existencias de ${p.nombre}`);
      if (Number(p.existencias) <= 0) menos.disabled = true;
      const mas = this.boton('+', () => this.onAccionRapidaProducto?.(p, { existencias: Number(p.existencias) + 1 }), 'secundario');
      mas.setAttribute('aria-label', `Aumentar existencias de ${p.nombre}`);
      box.append(menos, this.elemento('strong', 'tabular', String(p.existencias)), mas);
      return box;
    };

    const crearTogglePub = p => {
      const visible = this.esVisibleEnCatalogoPublico(p);
      const etiqueta = !p.publicado ? 'Oculta' : visible ? 'Visible' : 'Pub. · sin stock';
      const clase = !p.publicado ? 'b-vend' : visible ? 'b-ok' : 'b-dorado';
      return this.boton(
        etiqueta,
        () => this.onAccionRapidaProducto?.(p, { publicado: !p.publicado }),
        `btn-pub-toggle ${clase}`
      );
    };

    if (this.modoInventario === 'tarjetas') {
      const grid = this.elemento('div', 'grid-inventario-cards');
      for (const p of filtrados) {
        const card = this.elemento('article', 'card-equipo-admin');
        const fotoWrap = this.elemento('div', 'card-equipo-foto');
        const src = p.imagen_url || (Array.isArray(p.imagenes) ? p.imagenes[0] : '');
        if (src) {
          const img = this.elemento('img'); img.src = src; img.alt = p.nombre; img.loading = 'lazy';
          img.onerror = () => img.remove();
          fotoWrap.append(img);
        } else {
          fotoWrap.append(this.elemento('span', 'ayuda', 'Sin foto'));
        }
        const cuerpo = this.elemento('div', 'card-equipo-cuerpo');
        const badges = this.elemento('div', 'card-equipo-badges');
        agregarBadgesEstado(badges, p);
        badges.append(crearTogglePub(p));

        const pr = preciosProducto(p);
        const preciosBox = this.elemento('div', 'celda-precios');
        preciosBox.append(this.elemento('span', 'precio-vigente tabular', pr.vigente == null ? 'Precio a consultar' : moneda(pr.vigente)));
        if (pr.oferta !== null && pr.normal !== null) preciosBox.append(this.elemento('span', 'precio-tachado tabular', moneda(pr.normal)));

        const pie = this.elemento('div', 'card-equipo-pie');
        const acc = this.elemento('div', 'acciones');
        acc.append(
          this.boton('Editar', () => this.cbEditarProducto(p), 'secundario btn-compacto'),
          this.boton('Eliminar', () => this.cbEliminarProducto(p), 'peligro btn-compacto')
        );
        pie.append(crearControlStock(p), acc);
        const fCard = fichaMaquinaCotizacion(p, p);
        cuerpo.append(
          badges,
          this.elemento('strong', 'nombre-registro', p.nombre),
          this.elemento('p', 'marca-registro', [fCard.valores.marca, fCard.valores.serie, fCard.valores.grupo_muscular || p.categoria].filter(Boolean).join(' · ')),
          preciosBox,
          pie
        );
        card.append(fotoWrap, cuerpo);
        grid.append(card);
      }
      this.lista.append(grid);
      return;
    }

    // Vista Tabla (predeterminada en escritorio; tarjetas táctiles automáticas en móvil)
    const wrap = this.elemento('div', 'tabla-wrap');
    const tabla = this.elemento('table', 'tabla-admin tabla-responsiva');
    const thead = this.elemento('thead'), trHead = this.elemento('tr');
    for (const h of ['Equipo', 'Estado', 'Precio vigente', 'Existencias', 'Catálogo', 'Acciones']) {
      trHead.append(this.elemento('th', '', h));
    }
    thead.append(trHead);
    const tbody = this.elemento('tbody');

    for (const p of filtrados) {
      const tr = this.elemento('tr');
      const tdEq = this.elemento('td', 'celda-principal');
      tdEq.dataset.label = 'Equipo';
      const celdaEq = this.elemento('div', 'celda-equipo');
      const src = p.imagen_url || (Array.isArray(p.imagenes) ? p.imagenes[0] : '');
      if (src) {
        const img = this.elemento('img', 'inventario-foto'); img.src = src; img.alt = p.nombre; img.loading = 'lazy';
        img.onerror = () => img.remove();
        celdaEq.append(img);
      } else {
        celdaEq.append(this.elemento('span', 'inventario-sin-foto', 'Sin foto'));
      }
      const fRow = fichaMaquinaCotizacion(p, p);
      const txt = this.elemento('div');
      txt.append(
        this.elemento('strong', 'nombre-registro', p.nombre),
        this.elemento('p', 'marca-registro', [fRow.valores.marca, fRow.valores.serie, fRow.valores.grupo_muscular || p.categoria].filter(Boolean).join(' · '))
      );
      celdaEq.append(txt);
      tdEq.append(celdaEq);

      const tdEst = this.elemento('td');
      tdEst.dataset.label = 'Estado';
      const bWrap = this.elemento('div', 'card-equipo-badges');
      agregarBadgesEstado(bWrap, p);
      tdEst.append(bWrap);

      const tdPr = this.elemento('td', 'celda-precios');
      tdPr.dataset.label = 'Precio';
      const pr = preciosProducto(p);
      tdPr.append(this.elemento('span', 'precio-vigente tabular', pr.vigente == null ? 'A consultar' : moneda(pr.vigente)));
      if (pr.oferta !== null && pr.normal !== null) tdPr.append(this.elemento('span', 'precio-tachado tabular', moneda(pr.normal)));

      const tdStock = this.elemento('td');
      tdStock.dataset.label = 'Existencias';
      tdStock.append(crearControlStock(p));

      const tdPub = this.elemento('td');
      tdPub.dataset.label = 'Catálogo';
      tdPub.append(crearTogglePub(p));

      const tdAcc = this.elemento('td', 'celda-acciones');
      tdAcc.dataset.label = 'Acciones';
      const acc = this.elemento('div', 'acciones');
      acc.append(
        this.boton('Editar', () => this.cbEditarProducto(p), 'secundario btn-compacto'),
        this.boton('Eliminar', () => this.cbEliminarProducto(p), 'peligro btn-compacto')
      );
      tdAcc.append(acc);

      tr.append(tdEq, tdEst, tdPr, tdStock, tdPub, tdAcc);
      tbody.append(tr);
    }

    tabla.append(thead, tbody);
    wrap.append(tabla);
    this.lista.append(wrap);
  }

  actualizarVistaCatalogo() {
    const modo = this.vistaCatalogo || 'inventario', previa = modo !== 'inventario';
    document.querySelector('#inventario-productos').hidden = previa;
    document.querySelector('#catalogo-vista-cliente').hidden = !previa;
    const selectorModo = document.querySelector('#selector-modo-inventario');
    if (selectorModo) selectorModo.hidden = previa;
    for (const b of document.querySelectorAll('[data-vista-catalogo]')) {
      if (b.dataset.vistaCatalogo === modo) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    document.querySelector('#titulo-vista-catalogo').textContent = modo === 'publicadas' ? 'Cómo lo ve el cliente hoy' : 'Vista previa de todas las máquinas';
    document.querySelector('#ayuda-vista-catalogo').textContent = modo === 'publicadas'
      ? 'Solo máquinas publicadas, disponibles y con existencias mayores a cero (exactamente las visibles en el catálogo público).'
      : 'Todas las máquinas, incluidas las agotadas o sin publicar. Revisa sus fotos y especificaciones sin hacerlas visibles al cliente.';
    if (previa) {
      const lista = this.productos || [];
      document.querySelector('#vista-cliente-catalogo').contentWindow?.postMessage(
        { tipo: 'fitgear-vista-catalogo', modo, productos: modo === 'publicadas' ? lista.filter(p => this.esVisibleEnCatalogoPublico(p)) : lista },
        location.origin
      );
    }
  }

  // --- Eventos de la interfaz ---
  configurarComercial() {
    // Sidebar retráctil y menú móvil
    document.querySelector('#toggle-sidebar')?.addEventListener('click', () => {
      const colapsada = this.panel.classList.toggle('sidebar-colapsada');
      document.querySelector('#toggle-sidebar').setAttribute('aria-expanded', String(!colapsada));
    });
    document.querySelector('#abrir-menu-movil')?.addEventListener('click', () => {
      this.panel.classList.add('menu-movil-abierto');
      document.querySelector('#sidebar-backdrop').hidden = false;
    });
    document.querySelector('#cerrar-menu-movil')?.addEventListener('click', () => this.cerrarMenuMovil());
    document.querySelector('#sidebar-backdrop')?.addEventListener('click', () => this.cerrarMenuMovil());

    // Buscador global y botón de pendientes
    const buscadorGlobal = document.querySelector('#buscador-global');
    if (buscadorGlobal) {
      buscadorGlobal.oninput = () => this.actualizarBuscadorGlobal(buscadorGlobal.value);
      buscadorGlobal.addEventListener('keydown', e => {
        if (e.key === 'Escape') { buscadorGlobal.value = ''; document.querySelector('#resultados-globales').hidden = true; }
      });
      document.addEventListener('click', e => {
        if (!e.target.closest('.buscador-global-wrap')) document.querySelector('#resultados-globales').hidden = true;
      });
    }
    document.querySelector('#boton-pendientes')?.addEventListener('click', () => {
      this.mostrarSeccion('dashboard');
      document.querySelector('#atencion-hoy')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // Atajo ⌘K / Ctrl+K para enfocar el buscador global
    document.addEventListener('keydown', e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !this.panel.hidden) {
        e.preventDefault();
        buscadorGlobal?.focus();
        buscadorGlobal?.select();
      }
    });

    // Accesos rápidos del Dashboard y KPIs clicables
    const abrirCotizacion = () => {
      try { this.formCotizacion(); }
      catch (e) { this.notificar(e.message, true); }
    };
    document.querySelector('#rapido-maquina')?.addEventListener('click', () => { this.mostrarSeccion('catalogo'); this.nuevaMaquina(); });
    document.querySelector('#rapido-cotizacion')?.addEventListener('click', abrirCotizacion);
    document.querySelector('#rapido-cliente')?.addEventListener('click', () => this.formCliente());
    document.querySelector('#ver-auditoria')?.addEventListener('click', () => this.mostrarAuditoria());

    for (const card of document.querySelectorAll('[data-kpi-ir]')) {
      const ir = () => {
        const dest = card.dataset.kpiIr;
        if (dest === 'catalogo') {
          this.chipInventario = 'disponible';
          for (const x of document.querySelectorAll('[data-chip-inv]')) x.setAttribute('aria-pressed', String(x.dataset.chipInv === 'disponible'));
          this.mostrarSeccion('catalogo');
          this.renderInventario();
        } else if (dest === 'solicitudes') {
          this.chipSolicitudes = 'pendiente';
          for (const x of document.querySelectorAll('[data-chip-sol]')) x.setAttribute('aria-pressed', String(x.dataset.chipSol === 'pendiente'));
          this.mostrarSeccion('solicitudes');
          this.renderSolicitudesFiltradas();
        } else if (dest === 'cotizaciones') {
          this.chipCotizaciones = 'pendiente';
          for (const x of document.querySelectorAll('[data-chip-cot]')) x.setAttribute('aria-pressed', String(x.dataset.chipCot === 'pendiente'));
          this.mostrarSeccion('cotizaciones');
          this.renderCotizaciones(document.querySelector('#lista-cotizaciones'), this.comercial?.cotizaciones || []);
        } else {
          this.mostrarSeccion(dest);
        }
      };
      card.addEventListener('click', ir);
      card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ir(); } });
    }

    for (const b of document.querySelectorAll('[data-chip-atencion]')) {
      b.onclick = () => {
        this.chipAtencion = b.dataset.chipAtencion;
        for (const x of document.querySelectorAll('[data-chip-atencion]')) x.setAttribute('aria-pressed', String(x === b));
        this.actualizarDashboard();
      };
    }

    // Vistas, filtros y orden de inventario
    for (const b of document.querySelectorAll('[data-vista-catalogo]')) {
      b.onclick = () => { this.vistaCatalogo = b.dataset.vistaCatalogo; this.actualizarVistaCatalogo(); };
    }
    for (const b of document.querySelectorAll('[data-modo-lista]')) {
      b.onclick = () => {
        this.modoInventario = b.dataset.modoLista;
        for (const x of document.querySelectorAll('[data-modo-lista]')) x.setAttribute('aria-pressed', String(x === b));
        this.renderInventario();
      };
    }
    for (const b of document.querySelectorAll('[data-chip-inv]')) {
      b.onclick = () => {
        this.chipInventario = b.dataset.chipInv;
        for (const x of document.querySelectorAll('[data-chip-inv]')) x.setAttribute('aria-pressed', String(x === b));
        this.renderInventario();
      };
    }
    document.querySelector('#buscar-inventario')?.addEventListener('input', () => this.renderInventario());
    document.querySelector('#filtro-marca-admin')?.addEventListener('change', () => this.renderInventario());
    document.querySelector('#filtro-categoria-admin')?.addEventListener('change', () => this.renderInventario());
    document.querySelector('#orden-inventario')?.addEventListener('change', () => this.renderInventario());

    document.querySelector('#vista-cliente-catalogo').addEventListener('load', () => this.actualizarVistaCatalogo());
    window.addEventListener('message', e => {
      if (e.origin === location.origin && e.source === document.querySelector('#vista-cliente-catalogo').contentWindow && e.data?.tipo === 'fitgear-vista-lista') {
        this.actualizarVistaCatalogo();
      }
    });

    // Pestañas de Clientes (Directorio / Seguimientos)
    document.querySelectorAll('[data-clientes]').forEach(b => b.addEventListener('click', () => this.mostrarClientes(b.dataset.clientes)));

    // Cotizaciones: buscador, fecha y barra única de chips
    document.querySelector('#nueva-cotizacion').onclick = abrirCotizacion;
    const filtrarCot = () => this.renderCotizaciones(document.querySelector('#lista-cotizaciones'), this.comercial?.cotizaciones || []);
    document.querySelector('#buscar-cotizacion').oninput = filtrarCot;
    document.querySelector('#fecha-cotizacion')?.addEventListener('input', filtrarCot);
    document.querySelector('#fecha-cotizacion')?.addEventListener('change', filtrarCot);
    for (const b of document.querySelectorAll('[data-chip-cot]')) {
      b.onclick = () => {
        this.chipCotizaciones = b.dataset.chipCot;
        for (const x of document.querySelectorAll('[data-chip-cot]')) x.setAttribute('aria-pressed', String(x === b));
        filtrarCot();
      };
    }

    // Clientes, seguimientos, solicitudes y ventas
    document.querySelector('#agregar-cliente').onclick = () => this.formCliente();
    document.querySelector('#buscar-cliente').oninput = () => this.renderDirectorio();
    for (const b of document.querySelectorAll('[data-chip-cli]')) {
      b.onclick = () => {
        this.chipClientes = b.dataset.chipCli;
        for (const x of document.querySelectorAll('[data-chip-cli]')) x.setAttribute('aria-pressed', String(x === b));
        this.renderDirectorio();
      };
    }
    for (const id of ['tipo', 'origen', 'asesor', 'departamento']) {
      document.querySelector(`#${id}-cliente`).onchange = () => this.renderDirectorio();
    }
    document.querySelector('#buscar-solicitud').oninput = () => this.renderSolicitudesFiltradas();
    for (const b of document.querySelectorAll('[data-chip-sol]')) {
      b.onclick = () => {
        this.chipSolicitudes = b.dataset.chipSol;
        for (const x of document.querySelectorAll('[data-chip-sol]')) x.setAttribute('aria-pressed', String(x === b));
        this.renderSolicitudesFiltradas();
      };
    }
    document.querySelector('#filtro-seguimiento').onchange = () => this.renderSeguimientos(document.querySelector('#lista-seguimientos'));
    document.querySelector('#buscar-seguimiento')?.addEventListener('input', () => this.renderSeguimientos(document.querySelector('#lista-seguimientos')));
    document.querySelector('#nuevo-seguimiento')?.addEventListener('click', () => {
      try { this.formSeguimiento(); }
      catch (e) { this.notificar(e.message, true); }
    });
    document.querySelector('#nueva-venta-directa')?.addEventListener('click', () => this.formVentaDirecta());
    document.querySelector('#buscar-venta')?.addEventListener('input', () => this.renderVentas(document.querySelector('#lista-ventas'), this.comercial?.ventas || []));
    for (const b of document.querySelectorAll('[data-chip-venta]')) {
      b.onclick = () => {
        this.chipVentas = b.dataset.chipVenta;
        for (const x of document.querySelectorAll('[data-chip-venta]')) x.setAttribute('aria-pressed', String(x === b));
        this.renderVentas(document.querySelector('#lista-ventas'), this.comercial?.ventas || []);
      };
    }
  }

  async mostrarAuditoria() {
    const { contenido } = this.abrirDialogo('Actividad reciente de administración', { clase: 'drawer-modal', etiqueta: 'AUDITORÍA OPERATIVA' });
    contenido.append(this.elemento('p', 'ayuda', 'Cargando registros de auditoría…'));
    try {
      const filas = await this.onCargarAuditoria?.();
      contenido.replaceChildren();
      if (!filas?.length) {
        contenido.append(this.elemento('p', 'ayuda', 'No hay registros de actividad administrativa recientes.'));
        return;
      }
      for (const r of filas) {
        const art = this.elemento('article', 'registro-comercial');
        const tit = this.elemento('div', 'atencion-titulo');
        tit.append(this.insignia(r.operacion || 'OP', r.operacion === 'DELETE' ? 'b-pend' : r.operacion === 'INSERT' ? 'b-ok' : 'b-rev'), this.elemento('strong', '', `${r.tabla} #${r.registro_id || '—'}`));
        const cols = Array.isArray(r.columnas) && r.columnas.length ? ` · Campos: ${r.columnas.join(', ')}` : '';
        art.append(tit, this.elemento('p', '', `${fecha(r.fecha)}${cols}`));
        contenido.append(art);
      }
    } catch (e) {
      contenido.replaceChildren(this.elemento('p', 'error', e.message));
    }
  }

  mostrarClientes(nombre) {
    for (const b of document.querySelectorAll('[data-clientes]')) {
      const activo = b.dataset.clientes === nombre;
      document.querySelector(`#clientes-${b.dataset.clientes}`).hidden = !activo;
      if (activo) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
  }

  mostrarComercial(datos) {
    this.comercial = datos;
    this.resumirSolicitudes(datos);
    for (const campo of ['tipo', 'origen', 'asesor', 'departamento']) {
      const sel = document.querySelector(`#${campo}-cliente`), previo = sel.value;
      sel.replaceChildren();
      const todos = this.elemento('option', '', 'Todos'); todos.value = ''; sel.append(todos);
      for (const v of [...new Set(datos.clientes.map(c => c[campo]).filter(Boolean))].sort()) {
        const o = this.elemento('option', '', v); o.value = v; sel.append(o);
      }
      sel.value = previo;
    }
    this.renderDirectorio();
    this.renderSolicitudesFiltradas();
    this.renderSeguimientos(document.querySelector('#lista-seguimientos'));
    this.renderCotizaciones(document.querySelector('#lista-cotizaciones'), datos.cotizaciones);
    this.renderVentas(document.querySelector('#lista-ventas'), datos.ventas);
    for (const ficha of this.panel.querySelectorAll('[data-ficha-cliente]')) {
      const c = this.cliente(ficha.dataset.fichaCliente);
      if (c) this.fichaCliente(c, ficha.querySelector('.contenido-comercial'));
    }
    for (const exp of this.panel.querySelectorAll('[data-expediente-venta]')) {
      this.abrirExpedienteVenta(exp.dataset.expedienteVenta, exp.querySelector('.contenido-comercial'));
    }
    this.alActualizarComercial?.();
  }

  // --- Clientes, solicitudes y seguimientos ---
  renderDirectorio() {
    if (!this.comercial) return;
    const lista = document.querySelector('#lista-clientes');
    lista.replaceChildren();
    const texto = document.querySelector('#buscar-cliente').value.trim().toLocaleLowerCase('es');
    const chip = this.chipClientes;
    const extras = ['tipo', 'origen', 'asesor', 'departamento'].map(k => [k, document.querySelector(`#${k}-cliente`).value]);

    const solPorCliente = indexarPorCliente(this.comercial.solicitudes);
    const venPorCliente = indexarPorCliente(this.comercial.ventas);
    const segPorCliente = indexarPorCliente(this.comercial.seguimientos);

    const visibles = [];
    for (const c of this.comercial.clientes) {
      const sols = solPorCliente.get(String(c.id)) || [];
      const vens = venPorCliente.get(String(c.id)) || [];
      const segs = segPorCliente.get(String(c.id)) || [];
      const pend = sols.filter(s => estadoAtencion(s) === 'pendiente').length;
      const totMon = { GTQ: 0, USD: 0 };
      for (const v of vens) {
        const div = String(v.moneda || 'GTQ').toUpperCase() === 'USD' ? 'USD' : 'GTQ';
        totMon[div] += Math.round(Number(v.total || 0) * 100);
      }
      const totalComprado = { GTQ: totMon.GTQ / 100, USD: totMon.USD / 100 };
      const tieneCompras = totalComprado.GTQ > 0 || totalComprado.USD > 0;
      const fechas = [...sols.map(s => s.creado_en), ...segs.map(s => s.fecha), ...vens.map(v => v.creado_en)].filter(Boolean).sort().reverse();
      const resumen = {
        atencion: !sols.length ? 'sin_solicitudes' : pend ? 'pendiente' : 'contactado',
        recurrente: vens.length > 0, ventas: vens, solicitudes: sols, totalComprado, tieneCompras, ultimaActividad: fechas[0] || c.creado_en
      };
      const coincideChip =
        !chip ||
        (chip === 'recurrente' ? resumen.recurrente : resumen.atencion === chip);
      const ok = coincideChip &&
        [c.nombre, c.empresa, c.telefono, c.correo, c.ubicacion_original].join(' ').toLocaleLowerCase('es').includes(texto) &&
        extras.every(([k, v]) => !v || c[k] === v);
      if (ok) visibles.push({ c, resumen });
    }

    if (!visibles.length) lista.append(this.elemento('p', 'ayuda', 'No hay clientes con estos filtros.'));
    for (const { c, resumen } of visibles) {
      const fila = this.elemento('article', 'fila-producto tarjeta-cliente');
      const info = this.elemento('div', 'informacion-registro');
      const cabeza = this.elemento('div', 'atencion-titulo');
      cabeza.append(
        this.elemento('strong', 'nombre-registro', c.nombre),
        resumen.atencion === 'sin_solicitudes'
          ? this.insignia('Sin solicitudes', 'b-vend')
          : this.insignia(ESTADOS_ATENCION[resumen.atencion], resumen.atencion === 'pendiente' ? 'b-pend' : 'b-ok'),
        resumen.recurrente
          ? this.insignia(`Recurrente · ${resumen.ventas.length}`, 'b-rev')
          : this.insignia('Nuevo', 'b-vend')
      );
      info.append(
        cabeza,
        this.metadatos([
          ['Gimnasio / empresa', c.empresa || '—'],
          ['Teléfono', c.telefono || 'Sin teléfono registrado'],
          ['Solicitudes', String(resumen.solicitudes.length)],
          ['Compras', resumen.tieneCompras ? formatoTotalesMoneda(resumen.totalComprado) : 'Sin compras'],
          ['Última actividad', fecha(resumen.ultimaActividad)]
        ], 'datos-registro')
      );
      const acciones = this.elemento('div', 'acciones');
      this.contactos(acciones, c.whatsapp || c.telefono, null);
      acciones.append(
        this.boton('+ Cotizar', () => this.formCotizacion(null, null, c), 'secundario btn-compacto'),
        this.boton('Ver ficha', () => this.fichaCliente(c), 'btn-dorado btn-compacto')
      );
      fila.append(info, acciones);
      lista.append(fila);
    }

    const pendientes = (this.comercial.clientes_fuentes || []).filter(f => f.estado === 'pendiente');
    if (pendientes.length) {
      lista.append(
        this.elemento('h3', '', `Importación: ${pendientes.length} filas pendientes de revisión`),
        this.elemento('p', 'ayuda', 'Estas filas se conservaron sin fusionar contactos. Confirma a quién pertenece cada teléfono antes de crear una ficha.')
      );
      for (const f of pendientes) {
        const r = f.datos_originales || {};
        const fila = this.elemento('article', 'fila-producto'), box = this.elemento('div');
        box.append(
          this.elemento('strong', '', r.nombre || 'Nombre no indicado'),
          this.elemento('p', 'ayuda', [r.telefono, r.gym_proyecto, r.ubicacion].filter(Boolean).join(' · ')),
          this.elemento('p', 'ayuda', `${f.documento}, página ${f.pagina}, fila ${f.fila}. ${f.observaciones}`)
        );
        const acc = this.elemento('div', 'acciones');
        acc.append(this.boton('Crear ficha con estos datos', () => this.formCliente({
          nombre: r.nombre || '', empresa: r.gym_proyecto || '', telefono: r.telefono || '',
          ubicacion_original: r.ubicacion || '', origen: 'importacion', observaciones: f.observaciones || ''
        }), 'secundario btn-compacto'));
        fila.append(box, acc);
        lista.append(fila);
      }
    }
  }

  renderSolicitudesFiltradas() {
    if (!this.comercial) return;
    const texto = document.querySelector('#buscar-solicitud').value.trim().toLocaleLowerCase('es');
    const chip = this.chipSolicitudes;
    this.renderSolicitudes(
      document.querySelector('#lista-solicitudes'),
      this.comercial.solicitudes.filter(s => {
        const coincideChip =
          !chip ||
          (chip === 'personalizada' ? s.tipo === 'personalizada' : estadoAtencion(s) === chip);
        const textoBusq = [
          s.id, s.nombre, s.telefono, s.correo, s.asesor,
          ...(s.solicitud_productos || []).map(p => p.nombre_producto),
          s.personalizada?.maquina, s.mensaje
        ].join(' ').toLocaleLowerCase('es');
        return coincideChip && textoBusq.includes(texto);
      })
    );
  }

  renderSolicitudes(lista, solicitudes, { enFicha = false } = {}) {
    lista.replaceChildren();
    if (!solicitudes.length) { lista.append(this.elemento('p', 'ayuda', 'No hay solicitudes en esta sección.')); return; }
    for (const s of solicitudes) {
      const est = estadoAtencion(s);
      const cotActiva = this.cotizacionActivaDeSolicitud(s.id);
      const resumenEquipo = s.tipo === 'personalizada'
        ? (s.personalizada?.maquina || 'Máquina especial')
        : (s.solicitud_productos || []).map(p => `${p.cantidad}× ${p.nombre_producto}`).join(', ') || 'Consulta';
      const art = this.elemento('details', 'solicitud');
      const sum = this.elemento('summary');
      const sumIzq = this.elemento('span', '', `#${s.id} · ${s.nombre} · ${resumenEquipo.slice(0, 65)}${resumenEquipo.length > 65 ? '…' : ''}`);
      const sumBadges = this.elemento('span', 'summary-badges');
      if (s.tipo === 'personalizada') sumBadges.append(this.insignia('Especial', 'b-rev'));
      if (cotActiva) {
        const estCot = estadoCotizacion(cotActiva);
        sumBadges.append(this.insignia(`${numeroCotizacion(cotActiva)} · ${ESTADOS_COTIZACION[estCot] || estCot}`, BADGE_ESTADO_COT[estCot] || 'b-rev'));
      }
      sumBadges.append(this.insignia(ESTADOS_ATENCION[est], est === 'pendiente' ? 'b-pend' : 'b-ok'));
      sum.append(sumIzq, sumBadges);

      art.append(
        sum,
        this.elemento('p', '', `${fecha(s.creado_en)} · ${s.origen}${s.asesor ? ` · Asesor: ${s.asesor}` : ''}`),
        this.elemento('p', '', `${s.telefono}${s.correo ? ` · ${s.correo}` : ''}`)
      );
      for (const p of s.solicitud_productos || []) {
        const fila = this.elemento('div', 'solicitud-equipo');
        if (p.imagen_producto) { const img = this.elemento('img'); img.src = p.imagen_producto; img.alt = ''; img.loading = 'lazy'; fila.append(img); }
        fila.append(this.elemento('p', '', `${p.cantidad} × ${p.nombre_producto} · ${p.marca_producto || ''} ${p.modelo_producto || ''}`));
        if (p.producto_id) fila.append(this.boton('Ver máquina', () => this.onAbrirProducto(p.producto_id), 'secundario btn-compacto'));
        art.append(fila);
      }
      if (s.tipo === 'personalizada') {
        const d = s.personalizada || {};
        const detalleEsp = [
          `Solicitud especial: ${d.cantidad || 1} × ${d.maquina || 'Sin nombre'}`,
          d.musculo ? `Músculo: ${d.musculo}` : '',
          d.marca ? `Marca: ${d.marca}` : '',
          d.serie ? `Serie: ${d.serie}` : '',
          d.presupuesto !== '' && d.presupuesto != null ? `Presupuesto ${moneda(d.presupuesto)}` : ''
        ].filter(Boolean).join(' · ');
        art.append(this.elemento('p', '', detalleEsp));
      }
      art.append(this.elemento('p', '', s.mensaje || 'Sin comentarios adicionales'));

      const cambios = this.elemento('div', 'campos');
      const estado = this.campo(cambios, 'estado_atencion', 'Estado de atención', 'select', est, Object.entries(ESTADOS_ATENCION));
      const asesor = this.campo(cambios, 'asesor', 'Asesor asignado', 'text', s.asesor || '');
      asesor.maxLength = 120;
      art.append(cambios);

      const acciones = this.elemento('div', 'acciones');
      if (est === 'pendiente') {
        acciones.append(this.boton('✓ Marcar atendida', () => this.onComercial('solicitud', { id: s.id, campos: { estado: 'contactado' } }), 'btn-dorado btn-compacto'));
      }
      acciones.append(
        this.boton('Guardar cambios', () => this.onComercial('solicitud', { id: s.id, campos: { estado: estado.value, asesor: asesor.value.trim() } }), 'secundario btn-compacto'),
        this.boton(
          cotActiva ? `Revisar ${numeroCotizacion(cotActiva)}` : 'Crear cotización',
          () => this.formCotizacion(s, cotActiva),
          cotActiva ? 'btn-dorado btn-compacto' : 'secundario btn-compacto'
        ),
        this.boton('Registrar seguimiento', () => this.formSeguimiento(s), 'secundario btn-compacto')
      );
      if (!enFicha) acciones.append(this.boton('Ver ficha del cliente', () => this.fichaCliente(this.cliente(s.cliente_id)), 'secundario btn-compacto'));
      this.contactos(acciones, s.telefono, s.correo);
      art.append(acciones);

      const segsSol = this.comercial.seguimientos.filter(f => String(f.solicitud_id) === String(s.id));
      if (segsSol.length) {
        art.append(this.elemento('h3', '', `Historial de seguimiento (${segsSol.length})`));
        const hist = this.elemento('div');
        art.append(hist);
        this.renderSeguimientos(hist, segsSol, false);
      }
      lista.append(art);
    }
  }

  formCliente(cliente = {}) {
    this.formulario(cliente.id ? 'Editar cliente' : 'Agregar cliente', caja => {
      const datos = {};
      for (const [n, e] of [
        ['nombre', 'Nombre completo *'], ['empresa', 'Empresa o gimnasio'], ['telefono', 'Teléfono (si está disponible)'],
        ['whatsapp', 'WhatsApp'], ['correo', 'Correo electrónico'], ['ubicacion_original', 'Ubicación original (sin interpretar)'],
        ['departamento', 'Departamento'], ['municipio', 'Municipio'], ['tipo', 'Tipo de cliente'],
        ['origen', 'Origen del contacto'], ['asesor', 'Asesor responsable'], ['observaciones', 'Notas del cliente']
      ]) {
        const tipo = n === 'observaciones' ? 'textarea' : n === 'correo' ? 'email' : (n === 'telefono' || n === 'whatsapp') ? 'tel' : 'text';
        datos[n] = this.campo(caja, n, e, tipo, cliente[n] ?? ({ tipo: 'particular', origen: 'manual' }[n] || ''));
      }
      Object.assign(datos.nombre, { required: true, minLength: 3, maxLength: 120 });
      Object.assign(datos.telefono, { required: false, pattern: '[+0-9 ()-]{8,22}', maxLength: 22 });
      datos.empresa.maxLength = 160; datos.observaciones.maxLength = 5000; datos.ubicacion_original.maxLength = 500;
      datos.correo.maxLength = 254; datos.whatsapp.maxLength = 22; datos.departamento.maxLength = 100;
      datos.municipio.maxLength = 100; datos.tipo.maxLength = 80; datos.origen.maxLength = 80; datos.asesor.maxLength = 120;

      for (const [titulo, nombres] of [
        ['Datos de contacto', ['nombre', 'empresa', 'telefono', 'whatsapp', 'correo']],
        ['Ubicación', ['ubicacion_original', 'departamento', 'municipio']],
        ['Información comercial', ['tipo', 'origen', 'asesor', 'observaciones']]
      ]) {
        const g = this.elemento('fieldset', 'ancho-completo');
        g.append(this.elemento('legend', '', titulo));
        const grid = this.elemento('div', 'campos');
        for (const n of nombres) grid.append(datos[n].closest('label'));
        g.append(grid);
        caja.append(g);
      }
      return () => ({ id: cliente.id, ...Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, v.value.trim()])) });
    }, datos => this.onComercial('cliente', datos), { etiqueta: 'DIRECTORIO CRM' });
  }

  fichaCliente(cliente, existente = null) {
    if (!cliente) throw new Error('La solicitud no tiene una ficha vinculada. Revisa la migración de clientes.');
    const modal = existente ? { contenido: existente } : this.abrirDialogo(cliente.nombre, { clase: 'drawer-modal', etiqueta: 'FICHA DE CLIENTE' });
    const { contenido } = modal;
    const tabActiva = contenido.dataset.tabActiva || 'resumen';
    const nota = contenido.querySelector('[name=notas_cliente]');
    const borrador = nota && nota.value !== nota.defaultValue ? nota.value : null;

    contenido.replaceChildren();
    contenido.dataset.tabActiva = tabActiva;
    if (modal.dialogo) modal.dialogo.dataset.fichaCliente = cliente.id;
    const datos = this.comercial, resumen = resumenCliente(cliente, datos);
    const esCliente = x => String(x.cliente_id) === String(cliente.id);
    const cotsCliente = datos.cotizaciones.filter(esCliente);
    const segsCliente = datos.seguimientos.filter(esCliente);

    contenido.append(this.metadatos([
      ['Teléfono', cliente.telefono || 'Sin teléfono registrado'],
      ['Empresa / gimnasio', cliente.empresa],
      ['Correo', cliente.correo],
      ['Ubicación', cliente.ubicacion_original || [cliente.departamento, cliente.municipio].filter(Boolean).join(', ')],
      ['Atención', resumen.atencion === 'sin_solicitudes' ? 'Sin solicitudes' : ESTADOS_ATENCION[resumen.atencion]],
      ['Compras', resumen.recurrente ? `Cliente recurrente · ${resumen.ventas.length} venta(s)` : 'Sin compras registradas']
    ]));

    const acciones = this.elemento('div', 'acciones');
    acciones.append(this.boton('Editar datos', () => this.formCliente(cliente), 'secundario btn-compacto'));
    this.contactos(acciones, cliente.whatsapp || cliente.telefono, cliente.correo);
    contenido.append(acciones);

    // Pestañas limpias dentro del drawer (evita acordeones apilados)
    const tabsBar = this.elemento('div', 'tabs-ficha');
    tabsBar.setAttribute('role', 'tablist');
    const paneles = {};
    const definicionesTabs = [
      ['resumen', 'Notas y datos'],
      ['solicitudes', `Solicitudes (${resumen.solicitudes.length})`],
      ['cotizaciones', `Cotizaciones (${cotsCliente.length})`],
      ['ventas', `Ventas (${resumen.ventas.length})`],
      ['seguimientos', `Seguimientos (${segsCliente.length})`]
    ];

    const activarTab = id => {
      contenido.dataset.tabActiva = id;
      for (const [k, panel] of Object.entries(paneles)) panel.hidden = k !== id;
      for (const b of tabsBar.querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.tab === id));
    };

    for (const [id, etiqueta] of definicionesTabs) {
      const b = this.elemento('button', '', etiqueta);
      b.type = 'button';
      b.dataset.tab = id;
      b.setAttribute('role', 'tab');
      b.onclick = () => activarTab(id);
      tabsBar.append(b);
      paneles[id] = this.elemento('div');
      paneles[id].dataset.panelFicha = id;
    }
    contenido.append(tabsBar, ...Object.values(paneles));

    // Tab 1: Notas y datos adicionales
    const form = this.elemento('form', 'notas-cliente');
    const texto = this.campo(form, 'notas_cliente', 'Notas del cliente (conversaciones, necesidades y preferencias)', 'textarea', cliente.observaciones || '');
    texto.defaultValue = cliente.observaciones || '';
    if (borrador !== null) texto.value = borrador;
    texto.maxLength = 5000;
    const guardar = this.elemento('button', 'btn-dorado btn-compacto', 'Guardar notas');
    guardar.type = 'submit';
    const aviso = this.elemento('p', 'ayuda');
    aviso.setAttribute('role', 'status');
    form.append(guardar, aviso);
    form.onsubmit = async e => {
      e.preventDefault();
      if (guardar.disabled) return;
      guardar.disabled = true;
      aviso.textContent = 'Guardando notas…';
      try { await this.onComercial('cliente', { id: cliente.id, observaciones: texto.value }); }
      catch (err) { aviso.textContent = err.message; aviso.className = 'error'; }
      finally { guardar.disabled = false; }
    };
    paneles.resumen.append(
      form,
      this.elemento('h3', '', 'Información comercial'),
      this.metadatos([['Tipo', cliente.tipo], ['Origen', cliente.origen], ['Asesor', cliente.asesor]])
    );
    for (const f of datos.clientes_fuentes || []) {
      if (esCliente(f)) paneles.resumen.append(this.elemento('p', 'ayuda', `Fuente: ${f.documento}, página ${f.pagina}, fila ${f.fila}. ${f.observaciones || ''}`));
    }

    // Tab 2: Solicitudes
    this.renderSolicitudes(paneles.solicitudes, resumen.solicitudes, { enFicha: true });
    paneles.solicitudes.append(this.boton('+ Nueva solicitud', () => this.formSolicitudCliente(cliente), 'secundario btn-compacto'));

    // Tab 3: Cotizaciones
    this.renderCotizaciones(paneles.cotizaciones, cotsCliente);
    paneles.cotizaciones.append(this.boton('+ Crear cotización', () => this.formCotizacion(null, null, cliente), 'btn-dorado btn-compacto'));

    // Tab 4: Ventas
    this.renderVentas(paneles.ventas, resumen.ventas);
    const accVentasCli = this.elemento('div', 'acciones');
    accVentasCli.append(
      this.boton('+ Venta directa', () => this.formVentaDirecta(cliente), 'btn-dorado btn-compacto'),
      this.boton('Desde cotización', () => this.formVentaCliente(cliente), 'secundario btn-compacto')
    );
    paneles.ventas.append(accVentasCli);

    // Tab 5: Seguimientos
    this.renderSeguimientos(paneles.seguimientos.appendChild(this.elemento('div')), segsCliente, false);
    paneles.seguimientos.append(this.boton('+ Registrar seguimiento', () => this.formSeguimiento(null, cliente), 'secundario btn-compacto'));

    activarTab(paneles[tabActiva] ? tabActiva : 'resumen');
  }

  formSolicitudCliente(cliente) {
    if (!cliente.telefono) { this.notificar('Agrega un teléfono real en la ficha antes de crear una solicitud.', true); return; }
    this.formulario(`Nueva solicitud de ${cliente.nombre}`, caja => {
      const tipo = this.campo(caja, 'tipo', 'Solicitud', 'select', 'catalogo', [['catalogo', 'Equipos del catálogo'], ['personalizada', 'Equipo personalizado']]);
      const operacion = this.campo(caja, 'operacion', 'Tipo de operación', 'select', 'compra', ['compra', 'preventa', 'renta'].map(v => [v, v]));
      const catalogo = this.elemento('div', 'ancho-completo selector-equipos'), opciones = [];
      for (const p of this.productos || []) {
        if (!p.publicado) continue;
        const fila = this.elemento('div', 'selector-equipo'), label = this.elemento('label'), check = this.elemento('input');
        check.type = 'checkbox';
        label.append(check, document.createTextNode(`${p.nombre} · ${p.marca}`));
        const cant = this.elemento('input');
        Object.assign(cant, { type: 'number', min: 1, max: 999, step: 1, value: 1 });
        cant.setAttribute('aria-label', `Cantidad de ${p.nombre}`);
        fila.append(label, cant);
        catalogo.append(fila);
        opciones.push({ p, check, cantidad: cant });
      }
      caja.append(catalogo);
      const personal = this.elemento('div', 'ancho-completo campos');
      personal.hidden = true;
      const marca = this.campo(personal, 'marca', 'Marca buscada'); marca.maxLength = 100;
      const maquina = this.campo(personal, 'maquina', 'Máquina o modelo'); maquina.maxLength = 160;
      const cantidad = this.campo(personal, 'cantidad', 'Cantidad', 'number', 1); Object.assign(cantidad, { min: 1, max: 999, step: 1 });
      caja.append(personal);
      tipo.onchange = () => { personal.hidden = tipo.value !== 'personalizada'; catalogo.hidden = tipo.value !== 'catalogo'; };
      const mensaje = this.campo(caja, 'mensaje', 'Comentarios', 'textarea'); mensaje.maxLength = 2000;
      return () => ({
        cliente_id: cliente.id,
        solicitud: {
          tipo: tipo.value, operacion: operacion.value, mensaje: mensaje.value,
          productos: opciones.filter(x => x.check.checked).map(x => ({ producto_id: x.p.id, cantidad: Number(x.cantidad.value) })),
          personalizada: { marca: marca.value, maquina: maquina.value, cantidad: Number(cantidad.value), presupuesto: '' }
        }
      });
    }, datos => this.onComercial('solicitud-interna', datos), { etiqueta: 'SOLICITUD INTERNA' });
  }

  formSeguimiento(solicitud = null, cliente = null) {
    cliente ||= this.cliente(solicitud?.cliente_id);
    const clientes = this.comercial?.clientes || [];
    if (!cliente && !clientes.length) throw new Error('Primero agrega un cliente en el directorio.');
    this.formulario('Registrar seguimiento', caja => {
      const datos = {};
      let selCliente = null;
      if (!cliente) {
        selCliente = this.campo(caja, 'cliente_id', 'Cliente *', 'select', String(clientes[0].id), clientes.map(c => [String(c.id), `${c.nombre}${c.empresa ? ` · ${c.empresa}` : ''}`]));
      }
      datos.fecha = this.campo(caja, 'fecha', 'Fecha de contacto', 'datetime-local');
      datos.medio = this.campo(caja, 'medio', 'Medio de contacto', 'select', 'whatsapp', ['whatsapp', 'llamada', 'correo', 'visita', 'instagram', 'facebook', 'otro'].map(v => [v, v]));
      for (const [n, e] of [['responsable', 'Responsable *'], ['resumen', 'Resumen de conversación *'], ['respuesta', 'Respuesta del cliente'], ['acuerdos', 'Acuerdos'], ['proxima_accion', 'Próxima acción']]) {
        datos[n] = this.campo(caja, n, e, n === 'responsable' ? 'text' : 'textarea', n === 'responsable' ? (solicitud?.asesor || cliente?.asesor || '') : '');
      }
      datos.responsable.required = true; datos.resumen.required = true;
      datos.responsable.maxLength = 120; datos.proxima_accion.maxLength = 2000;
      datos.siguiente_contacto = this.campo(caja, 'siguiente_contacto', 'Fecha del siguiente contacto', 'datetime-local');
      return () => {
        const d = Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, v.value]));
        for (const k of ['fecha', 'siguiente_contacto']) d[k] = d[k] ? new Date(d[k]).toISOString() : null;
        return { ...d, cliente_id: cliente ? cliente.id : Number(selCliente.value), solicitud_id: solicitud?.id || null };
      };
    }, datos => this.onComercial('seguimiento', datos), { etiqueta: 'SEGUIMIENTO COMERCIAL' });
  }

  renderSeguimientos(lista, seguimientos = this.comercial?.seguimientos || [], filtrar = true) {
    lista.replaceChildren();
    const filtro = filtrar ? document.querySelector('#filtro-seguimiento').value : 'todos';
    const texto = filtrar ? (document.querySelector('#buscar-seguimiento')?.value || '').trim().toLocaleLowerCase('es') : '';
    const ahora = Date.now();
    const filas = seguimientos
      .filter(s => {
        const cliNombre = this.cliente(s.cliente_id)?.nombre || '';
        const okTexto = !texto || [cliNombre, s.responsable, s.resumen, s.proxima_accion, s.medio].join(' ').toLocaleLowerCase('es').includes(texto);
        const okFiltro =
          filtro === 'todos' ||
          (filtro === 'completados' && s.completado) ||
          (filtro === 'pendientes' && !s.completado && s.siguiente_contacto && new Date(s.siguiente_contacto) >= ahora) ||
          (filtro === 'vencidos' && !s.completado && s.siguiente_contacto && new Date(s.siguiente_contacto) < ahora);
        return okTexto && okFiltro;
      })
      .sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
    if (!filas.length) { lista.append(this.elemento('p', 'ayuda', 'No hay seguimientos en esta sección.')); return; }
    for (const f of filas) {
      const art = this.elemento('article', 'registro-comercial');
      art.append(
        this.elemento('strong', '', `${this.cliente(f.cliente_id)?.nombre || 'Cliente'} · ${f.medio} · ${fecha(f.fecha)}`),
        this.elemento('p', '', `${f.responsable}: ${f.resumen}`)
      );
      for (const [et, val] of [['Respuesta', f.respuesta], ['Acuerdos', f.acuerdos], ['Próxima acción', f.proxima_accion]]) {
        if (val) art.append(this.elemento('p', '', `${et}: ${val}`));
      }
      if (f.siguiente_contacto) {
        art.append(this.elemento('p', !f.completado && new Date(f.siguiente_contacto) < ahora ? 'alerta-comercial' : '', `Próximo contacto: ${fecha(f.siguiente_contacto)}`));
      }
      art.append(this.elemento('p', '', f.completado ? `Completado: ${fecha(f.completado_en)}` : 'Pendiente'));
      if (!f.completado) art.append(this.boton('Completar tarea', () => this.onComercial('completar', { id: f.id }), 'btn-dorado btn-compacto'));
      lista.append(art);
    }
  }

  // --- Cotizaciones: Editor Split-Screen (Modalidad A directa y Modalidad B desde solicitud) ---
  formCotizacion(solicitud = null, documento = null, cliente = null) {
    if (!this.comercial) throw new Error('Primero carga los datos comerciales.');
    let clave = crypto.randomUUID(), ultimaHuella = '', aprobar = false;
    const bloqueado = Boolean(solicitud || documento);
    const tituloModal = documento?.aprobada_en
      ? `Nueva revisión · ${numeroCotizacion(documento)}`
      : solicitud
        ? `Cotización de solicitud #${solicitud.id}`
        : documento
          ? `Editar borrador · ${numeroCotizacion(documento)}`
          : 'Nueva cotización directa';

    // Extraer NIT previo si estaba al inicio de notas para evitar duplicarlo al reabrir borradores
    let nitInicial = '', notasIniciales = documento?.notas || '';
    const matchNit = notasIniciales.match(/^NIT:\s*([^\n]+)\n?/i);
    if (matchNit) {
      nitInicial = matchNit[1].trim();
      notasIniciales = notasIniciales.slice(matchNit[0].length).replace(/^\n+/, '');
    }

    let colDerRef = null;
    const dialogo = this.formulario(
      tituloModal,
      (raiz, form) => {
        form.noValidate = true;
        form.addEventListener('keydown', e => {
          if (e.key === 'Enter' && e.target?.tagName === 'INPUT' && !e.target.closest?.('.panel-nuevo-cliente')) {
            e.preventDefault();
          }
        });
        const enfocarCampo = campo => {
          if (!campo) return;
          const det = campo.closest?.('details');
          if (det) det.open = true;
          campo.classList?.add('campo-error');
          campo.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
          campo.focus?.();
          const limpiar = () => campo.classList?.remove('campo-error');
          campo.addEventListener?.('input', limpiar, { once: true });
          campo.addEventListener?.('change', limpiar, { once: true });
        };
        const hoyGT = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guatemala', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
        const fechaMas15Dias = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guatemala', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + 15 * 86400000));

        const ajustes = documento?.ajustes || {};
        const grid = this.elemento('div', 'cotizacion-editor-grid');
        const colIzq = this.elemento('div', 'cotizacion-col-izq');
        const colDer = this.elemento('aside', 'cotizacion-panel-derecho');
        colDerRef = colDer;
        grid.append(colIzq, colDer);
        raiz.append(grid);

        // === BLOQUE 1: DATOS DEL CLIENTE ===
        const secCli = this.elemento('fieldset');
        secCli.append(this.elemento('legend', '', '1. Datos del cliente'));

        let clienteIdInicial = String(cliente?.id || documento?.cliente_id || solicitud?.cliente_id || '');
        const filaCli = this.elemento('div', 'campos');
        let buscarCli = null;
        if (!bloqueado) {
          buscarCli = this.campo(filaCli, 'buscar_cliente_cot', 'Buscar cliente registrado', 'search', '');
          buscarCli.placeholder = 'Nombre, gimnasio, teléfono o correo…';
          buscarCli.addEventListener('keydown', e => { if (e.key === 'Enter') e.preventDefault(); });
        }
        const elegido = this.campo(filaCli, 'cliente', 'Cliente seleccionado', 'select', clienteIdInicial, []);
        elegido.disabled = bloqueado;
        const estadoBusquedaCli = this.elemento('p', 'ayuda');
        estadoBusquedaCli.hidden = true;
        secCli.append(filaCli, estadoBusquedaCli);

        const fichaResumenCli = this.elemento('div', 'resumen-cliente-cot');
        const alertaTelCli = this.elemento('p', 'alerta-comercial');
        alertaTelCli.hidden = true;
        secCli.append(fichaResumenCli, alertaTelCli);

        // Registro rápido de cliente nuevo inline (solo Modalidad A)
        let panelNuevoCli = null;
        let syncPanelNuevo = () => {};
        if (!bloqueado) {
          const barraCli = this.elemento('div', 'acciones');
          const btnToggleNuevo = this.elemento('button', 'secundario btn-compacto', '+ Registrar cliente nuevo');
          btnToggleNuevo.type = 'button';
          barraCli.append(btnToggleNuevo);
          secCli.append(barraCli);

          panelNuevoCli = this.elemento('div', 'panel-nuevo-cliente');
          panelNuevoCli.append(this.elemento('p', 'ayuda', 'Registra un cliente nuevo sin salir de la cotización. Se verificará que el teléfono no esté duplicado.'));
          const gridNuevo = this.elemento('div', 'campos');
          const ncNombre = this.campo(gridNuevo, 'nc_nombre', 'Nombre completo *'); ncNombre.maxLength = 120;
          const ncEmpresa = this.campo(gridNuevo, 'nc_empresa', 'Empresa o gimnasio'); ncEmpresa.maxLength = 160;
          const ncTel = this.campo(gridNuevo, 'nc_telefono', 'Teléfono *', 'tel'); ncTel.maxLength = 22;
          const ncCorreo = this.campo(gridNuevo, 'nc_correo', 'Correo electrónico', 'email'); ncCorreo.maxLength = 254;
          const ncDir = this.campo(gridNuevo, 'nc_direccion', 'Dirección / ubicación'); ncDir.maxLength = 500;
          const ncObs = this.campo(gridNuevo, 'nc_observaciones', 'Observaciones'); ncObs.maxLength = 1000;
          const inputsNuevoCli = [ncNombre, ncEmpresa, ncTel, ncCorreo, ncDir, ncObs];
          panelNuevoCli.append(gridNuevo);

          const estadoNuevo = this.elemento('p', 'ayuda');
          const accNuevo = this.elemento('div', 'acciones');
          const limpiarNuevoCli = () => {
            for (const inp of inputsNuevoCli) inp.value = '';
            estadoNuevo.replaceChildren();
            estadoNuevo.className = 'ayuda';
          };
          syncPanelNuevo = abierto => {
            panelNuevoCli.hidden = !abierto;
            for (const inp of inputsNuevoCli) inp.disabled = !abierto;
            btnToggleNuevo.textContent = abierto ? 'Ocultar registro de cliente' : '+ Registrar cliente nuevo';
          };

          const btnGuardarCli = this.boton('Guardar y seleccionar cliente', async () => {
            try {
              const nombreVal = ncNombre.value.trim();
              const telVal = ncTel.value.trim();
              const correoVal = ncCorreo.value.trim();
              const telNorm = telefonoNormalizado(telVal);
              if (nombreVal.length < 3) throw new Error('Escribe el nombre completo del cliente (mínimo 3 caracteres).');
              if (!/^\+?[0-9 ()-]{8,22}$/.test(telVal) || telNorm.length < 8 || telNorm.length > 15) {
                throw new Error('Ingresa un número de teléfono válido (8 a 15 dígitos).');
              }
              if (correoVal && (correoVal.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correoVal))) {
                throw new Error('Ingresa un correo electrónico válido o déjalo vacío.');
              }
              const existente = (this.comercial?.clientes || []).find(c =>
                (c.telefono_normalizado && c.telefono_normalizado === telNorm) ||
                (c.telefono && telefonoNormalizado(c.telefono) === telNorm)
              );
              if (existente) {
                estadoNuevo.replaceChildren(
                  document.createTextNode(`Ya existe un cliente registrado con ese teléfono (${existente.nombre}). `),
                  this.boton('Seleccionar cliente existente', () => {
                    limpiarNuevoCli();
                    if (buscarCli) buscarCli.value = '';
                    syncPanelNuevo(false);
                    poblarClientes(String(existente.id), { forzarCalculo: true });
                  }, 'secundario btn-compacto')
                );
                estadoNuevo.className = 'error';
                return;
              }
              estadoNuevo.textContent = 'Guardando cliente…';
              estadoNuevo.className = 'ayuda';
              const creado = await this.onComercial('cliente', {
                nombre: nombreVal, empresa: ncEmpresa.value.trim(), telefono: telVal,
                whatsapp: telVal, correo: correoVal,
                ubicacion_original: ncDir.value.trim(), observaciones: ncObs.value.trim(),
                tipo: 'particular', origen: 'cotizacion_admin'
              });
              if (creado && this.comercial && !this.comercial.clientes.some(c => String(c.id) === String(creado.id))) {
                this.comercial.clientes = [creado, ...this.comercial.clientes];
              }
              limpiarNuevoCli();
              if (buscarCli) buscarCli.value = '';
              syncPanelNuevo(false);
              poblarClientes(creado ? String(creado.id) : '', { forzarCalculo: true });
            } catch (err) {
              estadoNuevo.textContent = err.message;
              estadoNuevo.className = 'error';
            }
          }, 'btn-dorado btn-compacto');
          for (const inp of inputsNuevoCli) {
            inp.addEventListener('keydown', e => {
              if (e.key === 'Enter') { e.preventDefault(); btnGuardarCli.click(); }
            });
          }
          const btnCancelarCli = this.elemento('button', 'secundario btn-compacto', 'Cancelar');
          btnCancelarCli.type = 'button';
          btnCancelarCli.onclick = () => { limpiarNuevoCli(); syncPanelNuevo(false); };
          accNuevo.append(btnGuardarCli, btnCancelarCli);
          panelNuevoCli.append(accNuevo, estadoNuevo);
          secCli.append(panelNuevoCli);

          syncPanelNuevo((this.comercial?.clientes || []).length === 0);
          btnToggleNuevo.onclick = () => {
            syncPanelNuevo(panelNuevoCli.hidden);
            if (!panelNuevoCli.hidden) ncNombre.focus();
          };
        }

        const nitInput = this.campo(secCli, 'nit_cotizacion', 'NIT del cliente (opcional, se incluye en el documento)', 'text', nitInicial);
        nitInput.maxLength = 30;
        nitInput.placeholder = 'Ej. 1234567-8 o CF';

        const actualizarFichaCliente = () => {
          fichaResumenCli.replaceChildren();
          alertaTelCli.hidden = true;
          alertaTelCli.replaceChildren();
          const cli = this.cliente(elegido.value);
          const dest = bloqueado
            ? { ...(cli || {}), ...(documento?.cliente_datos || {}), nombre: documento?.cliente_datos?.nombre || cli?.nombre || solicitud?.nombre || '' }
            : cli;
          if (!dest) {
            fichaResumenCli.append(this.elemento('p', 'ayuda', 'Selecciona un cliente registrado o registra uno nuevo arriba para continuar.'));
            return;
          }
          const dir = dest.ubicacion_original || [dest.departamento, dest.municipio].filter(Boolean).join(', ');
          fichaResumenCli.append(this.metadatos([
            ['Cliente', dest.nombre],
            ['Gimnasio / empresa', dest.empresa || '—'],
            ['Teléfono', dest.telefono || 'Sin teléfono registrado'],
            ['Correo', dest.correo || '—'],
            ...(dir ? [['Dirección', dir]] : []),
            ...(dest.observaciones ? [['Observaciones', dest.observaciones]] : [])
          ], 'datos-ficha'));
          if (!bloqueado && !dest.telefono) {
            alertaTelCli.hidden = false;
            alertaTelCli.append(
              document.createTextNode('Este cliente importado no tiene teléfono registrado (requerido para crear una cotización directa). '),
              this.boton('Completar teléfono', () => this.formCliente(cli), 'secundario btn-compacto')
            );
          }
        };

        let calcularListo = false;
        const poblarClientes = (seleccionarId = elegido.value || clienteIdInicial, { forzarCalculo = false } = {}) => {
          const valorPrevio = elegido.value;
          const textoRaw = buscarCli?.value?.trim() || '';
          const palabras = normalizarBusqueda(textoRaw).split(' ').filter(Boolean);
          const todos = (this.comercial?.clientes || [])
            .slice()
            .sort((a, b) => String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es', { sensitivity: 'base' }));

          elegido.replaceChildren();

          if (bloqueado) {
            const actual = todos.find(c => String(c.id) === String(clienteIdInicial));
            const nombreBloq = actual
              ? `${actual.nombre}${actual.empresa ? ` · ${actual.empresa}` : ''}${actual.telefono ? ` · ${actual.telefono}` : ' · Sin teléfono'}`
              : (documento?.cliente_datos?.nombre || solicitud?.nombre || 'Cliente');
            const o = this.elemento('option', '', nombreBloq);
            o.value = String(clienteIdInicial);
            elegido.append(o);
            elegido.value = String(clienteIdInicial);
            estadoBusquedaCli.hidden = true;
            actualizarFichaCliente();
            if (calcularListo && (forzarCalculo || valorPrevio !== elegido.value)) calcular();
            return;
          }

          const filtrados = palabras.length
            ? todos.filter(c => {
                const contenido = normalizarBusqueda([c.nombre, c.empresa, c.telefono, c.whatsapp, c.correo, c.ubicacion_original].join(' '));
                return palabras.every(pal => contenido.includes(pal));
              })
            : todos;

          if (palabras.length) {
            estadoBusquedaCli.hidden = false;
            estadoBusquedaCli.textContent = filtrados.length === 0
              ? `Sin coincidencias para «${textoRaw}».`
              : filtrados.length === 1
                ? `1 coincidencia de ${todos.length} clientes.`
                : `${filtrados.length} coincidencias de ${todos.length} clientes.`;
          } else {
            estadoBusquedaCli.hidden = true;
            estadoBusquedaCli.textContent = '';
          }

          if (!filtrados.length) {
            const vacio = this.elemento('option', '', todos.length ? 'Sin coincidencias para esta búsqueda' : 'Sin clientes registrados');
            vacio.value = '';
            elegido.append(vacio);
            elegido.value = '';
          } else {
            if (!palabras.length) {
              const placeholder = this.elemento('option', '', '— Selecciona un cliente registrado —');
              placeholder.value = '';
              elegido.append(placeholder);
            }
            for (const c of filtrados) {
              const o = this.elemento('option', '', `${c.nombre}${c.empresa ? ` · ${c.empresa}` : ''}${c.telefono ? ` · ${c.telefono}` : ' · Sin teléfono'}`);
              o.value = String(c.id);
              elegido.append(o);
            }
            if (seleccionarId && filtrados.some(c => String(c.id) === String(seleccionarId))) {
              elegido.value = String(seleccionarId);
            } else if (palabras.length) {
              elegido.value = String(filtrados[0].id);
            } else {
              elegido.value = '';
            }
          }
          actualizarFichaCliente();
          if (calcularListo && (forzarCalculo || valorPrevio !== elegido.value)) calcular();
        };

        poblarClientes(clienteIdInicial);
        if (buscarCli) buscarCli.oninput = () => poblarClientes(elegido.value);
        elegido.addEventListener('change', () => { actualizarFichaCliente(); });
        colIzq.append(secCli);

        // === BLOQUE 2: SELECCIÓN DE MAQUINARIA (CATÁLOGO + BAJO PEDIDO) ===
        const secCat = this.elemento('fieldset');
        secCat.append(this.elemento('legend', '', '2. Selección de maquinaria del catálogo o bajo pedido'));
        const filtrosCat = this.elemento('div', 'filtros-linea');
        const busqMaq = this.campo(filtrosCat, 'buscar_maq_cot', 'Buscar maquinaria', 'search', '');
        busqMaq.placeholder = 'Nombre, marca, músculo o serie…';
        const filtroMarca = this.campo(filtrosCat, 'marca_maq_cot', 'Marca', 'select', '', [
          ['', 'Todas las marcas'],
          ...[...new Set((this.productos || []).map(p => p.marca).filter(Boolean))].sort().map(m => [m, m])
        ]);
        const filtroCat = this.campo(filtrosCat, 'cat_maq_cot', 'Categoría', 'select', '', [
          ['', 'Todas las categorías'],
          ...[...new Set((this.productos || []).map(p => p.categoria).filter(Boolean))].sort().map(c => [c, c])
        ]);
        const listaCatalogo = this.elemento('div', 'catalogo-selector-lista');
        secCat.append(filtrosCat, listaCatalogo);

        const barraCustom = this.elemento('div', 'acciones');
        barraCustom.append(
          this.boton('+ Agregar equipo personalizado (bajo pedido)', () => {
            agregar({ producto_id: null, nombre: '', descripcion: '', cantidad: 1, precio: '' });
            calcular();
          }, 'secundario btn-compacto')
        );
        secCat.append(barraCustom);
        colIzq.append(secCat);

        // === BLOQUE 3: PRODUCTOS AGREGADOS (PARTIDAS) ===
        const secPartidas = this.elemento('fieldset');
        const leyendaPartidas = this.elemento('legend', '', '3. Equipos incluidos en la cotización');
        secPartidas.append(
          leyendaPartidas,
          this.elemento('p', 'ayuda', 'Orden de cálculo: precio × cantidad → descuento individual → descuento general → cargos → conversión final. Cambiar precios aquí no altera el catálogo ni descuenta inventario.')
        );
        const lineas = [], contenedor = this.elemento('div', 'lista-partidas-cot');
        const vacioPartidas = this.elemento('p', 'ayuda', 'Aún no hay equipos agregados. Selecciona máquinas del catálogo arriba o agrega un equipo bajo pedido.');
        secPartidas.append(vacioPartidas, contenedor);
        colIzq.append(secPartidas);

        const descuentoUI = (grupo, pref, init = {}) => {
          const tipo = this.campo(grupo, `${pref}_tipo`, 'Descuento', 'select', init.tipo || 'ninguno', [['ninguno', 'Sin descuento'], ['porcentaje', 'Porcentaje (%)'], ['fijo', 'Importe fijo']]);
          const valor = this.campo(grupo, `${pref}_valor`, 'Valor', 'number', init.valor || '0');
          valor.min = 0; valor.step = '.01';
          const mon = this.campo(grupo, `${pref}_moneda`, 'Moneda desc.', 'select', init.moneda || 'GTQ', [['GTQ', 'GTQ'], ['USD', 'USD']]);
          const sync = () => {
            const ninguno = tipo.value === 'ninguno';
            valor.disabled = ninguno;
            if (ninguno) valor.value = '0';
            mon.disabled = tipo.value !== 'fijo';
            valor.max = tipo.value === 'porcentaje' ? '100' : '999999999999';
          };
          tipo.addEventListener('change', sync);
          sync();
          const leer = () => ({ tipo: tipo.value, valor: tipo.value === 'ninguno' ? '0' : (valor.value || '0'), moneda: tipo.value === 'fijo' ? mon.value : 'GTQ' });
          leer.campos = { tipo, valor, mon };
          return leer;
        };

        let renderSelectorCatalogo = () => {};

        const agregar = p => {
          if (lineas.filter(l => !l.quitada).length >= 20) throw new Error('Máximo veinte equipos por cotización.');
          const grupo = this.elemento('fieldset', 'partida-cotizacion');
          const actual = p.producto_id != null ? this.productos.find(x => String(x.id) === String(p.producto_id)) : null;
          const esCustom = p.producto_id == null;
          const nombreBase = p.nombre_producto || p.nombre || '';
          const ficha = fichaMaquinaCotizacion(p, actual);
          const leyenda = this.elemento('legend', '', esCustom ? 'Equipo personalizado (bajo pedido)' : ficha.nombre);
          grupo.append(leyenda);
          const datosMaquina = this.elemento('div', 'ancho-completo');
          grupo.append(datosMaquina);

          let cabProd = null;
          const renderCabeceraProducto = prod => {
            if (!prod || !cabProd) return;
            cabProd.replaceChildren();
            const src = prod.imagen_url || (Array.isArray(prod.imagenes) ? prod.imagenes[0] : '');
            if (src) {
              const img = this.elemento('img', 'inventario-foto'); img.src = src; img.alt = prod.nombre; img.loading = 'lazy';
              img.onerror = () => img.remove();
              cabProd.append(img);
            }
            const infoProd = this.elemento('div');
            const pr = preciosProducto(prod);
            const refTxt = p.precio_original != null ? moneda(p.precio_original) : pr.vigente != null ? moneda(pr.vigente) : 'A consultar';
            const disp = disponibilidadProducto(prod);
            const chipsPr = this.elemento('div', 'chips-rapidos');
            for (const [et, val] of [
              ['Normal', pr.normal],
              ['Preventa', prod.precio_especial],
              ['Oferta', prod.precio_oferta]
            ]) {
              if (val == null || Number(val) <= 0) continue;
              const ch = this.elemento('button', 'secundario btn-compacto', `${et}: ${moneda(val)}`);
              ch.type = 'button';
              ch.onclick = () => { precio.value = String(val); calcular(); };
              chipsPr.append(ch);
            }
            infoProd.append(
              this.elemento('p', 'ayuda', `Ref. catálogo: ${refTxt} · ${disp.texto} · Existencias actuales: ${prod.existencias ?? 0}`),
              chipsPr
            );
            cabProd.append(infoProd);
          };

          if (actual) {
            cabProd = this.elemento('div', 'partida-cabecera ancho-completo');
            grupo.append(cabProd);
          }

          let campoNombre = null, leerDescripcion = null;
          if (esCustom) {
            campoNombre = this.campo(grupo, 'nombre_custom', 'Nombre de la máquina *', 'text', nombreBase);
            campoNombre.required = true; campoNombre.maxLength = 160;
            const campoMusculo = this.campo(grupo, 'musculo_custom', 'Músculo o grupo muscular', 'text', ficha.valores.grupo_muscular);
            campoMusculo.maxLength = 160; campoMusculo.placeholder = 'Ej. Cuádriceps, glúteos, pectoral…';
            const campoMarca = this.campo(grupo, 'marca_custom', 'Marca', 'text', ficha.valores.marca);
            campoMarca.maxLength = 100; campoMarca.placeholder = 'Ej. Hammer Strength, Life Fitness…';
            const campoSerie = this.campo(grupo, 'serie_custom', 'Serie o línea de fabricación', 'text', ficha.valores.serie);
            campoSerie.maxLength = 120; campoSerie.placeholder = 'Ej. Plate Loaded, Signature Series…';
            const campoDescExtra = this.campo(grupo, 'desc_custom', 'Especificaciones adicionales (opcional)', 'textarea', ficha.descripcion || '');
            campoDescExtra.maxLength = 500; campoDescExtra.rows = 2;
            campoDescExtra.closest('label').classList.add('ancho-completo');

            leerDescripcion = () => [
              campoMusculo.value.trim() ? `Músculo o grupo muscular: ${campoMusculo.value.trim()}` : '',
              campoMarca.value.trim() ? `Marca: ${campoMarca.value.trim()}` : '',
              campoSerie.value.trim() ? `Serie o línea: ${campoSerie.value.trim()}` : '',
              campoDescExtra.value.trim()
            ].filter(Boolean).join('\n');

            const mostrarDatos = () => this.datosMaquinaCotizada(datosMaquina, {
              ...p,
              nombre: campoNombre.value,
              descripcion: leerDescripcion()
            });
            for (const inp of [campoNombre, campoMusculo, campoMarca, campoSerie, campoDescExtra]) {
              inp.addEventListener('input', mostrarDatos);
            }
            mostrarDatos();
          } else {
            const renderDatosCatalogo = prod => {
              const fAct = this.datosMaquinaCotizada(datosMaquina, p, prod);
              if (prod && fAct.nombre) leyenda.textContent = fAct.nombre;
              if (prod && fAct.campos.some(([, valor]) => !valor)) {
                const pieFalt = this.elemento('div', 'ficha-maquina-aviso');
                pieFalt.append(
                  this.elemento('p', 'ayuda', 'Faltan datos en el catálogo (músculo o serie). Complétalos en inventario usando «Músculo o grupo muscular» y «Serie o línea de fabricación».'),
                  this.boton('Completar en inventario', () => this.onAbrirProducto(prod.id), 'secundario btn-compacto')
                );
                datosMaquina.append(pieFalt);
              }
            };
            if (actual) {
              datosMaquina.dataset.productoCotizado = String(actual.id);
              datosMaquina.partidaCotizada = p;
              datosMaquina.alRefrescarProducto = prod => {
                linea.actual = prod || linea.actual;
                if (prod) renderCabeceraProducto(prod);
                renderDatosCatalogo(prod);
                renderSelectorCatalogo();
              };
            }
            renderDatosCatalogo(actual);
          }

          const cantidad = this.campo(grupo, 'cantidad', 'Cantidad', 'number', p.cantidad || 1);
          Object.assign(cantidad, { min: 1, max: 999, step: 1, required: true });
          const precioInicial = p.precio != null && p.precio !== '' ? p.precio : (actual && precioProducto(actual) != null ? precioProducto(actual) : '');
          const precio = this.campo(grupo, 'precio', 'Precio unitario ofrecido (GTQ)', 'number', precioInicial);
          Object.assign(precio, { min: '.01', max: 9999999999, step: '.01', required: true });
          if (actual) renderCabeceraProducto(actual);

          const leerDesc = descuentoUI(grupo, 'individual', p.descuento);
          const pieLinea = this.elemento('div', 'partida-pie ancho-completo');
          const netoLabel = this.elemento('span', 'ayuda tabular', '');
          const btnQuitar = this.boton('Quitar equipo', () => {
            linea.quitada = true;
            grupo.remove();
            vacioPartidas.hidden = lineas.some(l => !l.quitada);
            renderSelectorCatalogo();
            calcular();
          }, 'peligro btn-compacto');
          pieLinea.append(netoLabel, btnQuitar);
          grupo.append(pieLinea);

          const linea = { p, actual, campoNombre, leerDescripcion, cantidad, precio, leerDesc, netoLabel };
          lineas.push(linea);
          vacioPartidas.hidden = true;
          contenedor.append(grupo);
        };

        renderSelectorCatalogo = () => {
          const palabras = normalizarBusqueda(busqMaq.value).split(' ').filter(Boolean);
          const m = filtroMarca.value;
          const cat = filtroCat.value;
          const cantPorProd = new Map();
          for (const l of lineas) {
            if (!l.quitada && l.p.producto_id != null) {
              const k = String(l.p.producto_id);
              cantPorProd.set(k, (cantPorProd.get(k) || 0) + (Number(l.cantidad.value) || 1));
            }
          }
          const items = (this.productos || [])
            .filter(p =>
              (!m || p.marca === m) &&
              (!cat || p.categoria === cat) &&
              (!palabras.length || (() => {
                const contenido = textoBusquedaProducto(p);
                return palabras.every(pal => contenido.includes(pal));
              })())
            )
            .slice()
            .sort((a, b) => prioridadCatalogo(a) - prioridadCatalogo(b));
          listaCatalogo.replaceChildren();
          if (!items.length) {
            listaCatalogo.append(this.elemento('p', 'ayuda', 'No hay máquinas en el catálogo con estos filtros.'));
            return;
          }
          for (const p of items) {
            const fila = this.elemento('div', 'catalogo-selector-item');
            const src = p.imagen_url || (Array.isArray(p.imagenes) ? p.imagenes[0] : '');
            if (src) {
              const img = this.elemento('img', 'inventario-foto'); img.src = src; img.alt = p.nombre; img.loading = 'lazy';
              img.onerror = () => img.remove();
              fila.append(img);
            } else {
              fila.append(this.elemento('span', 'inventario-sin-foto', 'Sin foto'));
            }
            const info = this.elemento('div', 'catalogo-selector-info');
            const disp = disponibilidadProducto(p);
            const pr = preciosProducto(p);
            const clsBadge = { disponible: 'b-disp', preventa: 'b-prev', reservada: 'b-res', vendida: 'b-vend' }[disp.clave] || 'b-vend';
            const meta = this.elemento('div', 'atencion-titulo');
            meta.append(this.elemento('strong', 'nombre-registro', p.nombre));
            if (pr.oferta !== null && (disp.clave === 'disponible' || disp.clave === 'preventa')) {
              meta.append(this.insignia('En oferta', 'b-ofer'));
            }
            meta.append(this.insignia(`${disp.texto} (${p.existencias ?? 0})`, clsBadge));
            const fSel = fichaMaquinaCotizacion(p, p);
            info.append(
              meta,
              this.elemento('span', 'marca-registro', [
                fSel.valores.marca,
                fSel.valores.grupo_muscular,
                fSel.valores.serie,
                pr.vigente == null ? 'Precio a consultar' : moneda(pr.vigente)
              ].filter(Boolean).join(' · '))
            );
            const cantEnLista = cantPorProd.get(String(p.id)) || 0;
            const btnAgregar = this.elemento(
              'button',
              cantEnLista ? 'secundario btn-compacto en-lista' : 'secundario btn-compacto',
              cantEnLista ? `+1 (en lista: ${cantEnLista})` : '+ Agregar'
            );
            btnAgregar.type = 'button';
            btnAgregar.onclick = () => {
              try {
                const existente = lineas.find(l => !l.quitada && l.p.producto_id != null && String(l.p.producto_id) === String(p.id));
                if (existente) {
                  const nuevaCant = Math.min(999, (Number(existente.cantidad.value) || 0) + 1);
                  existente.cantidad.value = String(nuevaCant);
                  this.notificar(`Cantidad de ${p.nombre} actualizada a ${nuevaCant}.`);
                } else {
                  agregar({ producto_id: p.id, nombre: p.nombre, descripcion: p.descripcion || '', cantidad: 1 });
                }
                renderSelectorCatalogo();
                calcular();
              } catch (err) { this.notificar(err.message, true); }
            };
            fila.append(info, btnAgregar);
            listaCatalogo.append(fila);
          }
        };
        busqMaq.oninput = renderSelectorCatalogo;
        filtroMarca.onchange = renderSelectorCatalogo;
        filtroCat.onchange = renderSelectorCatalogo;

        const fuentes = documento?.items?.length
          ? documento.items
          : solicitud?.tipo === 'personalizada'
            ? [{
                producto_id: null,
                nombre: solicitud.personalizada?.maquina || '',
                descripcion: [
                  solicitud.personalizada?.musculo?.trim() ? `Músculo o grupo muscular: ${solicitud.personalizada.musculo.trim()}` : '',
                  solicitud.personalizada?.marca?.trim() ? `Marca: ${solicitud.personalizada.marca.trim()}` : '',
                  solicitud.personalizada?.serie?.trim() ? `Serie o línea: ${solicitud.personalizada.serie.trim()}` : '',
                  solicitud.mensaje || ''
                ].filter(Boolean).join('\n'),
                cantidad: solicitud.personalizada?.cantidad || 1
              }]
            : solicitud?.solicitud_productos || [];
        fuentes.forEach(agregar);
        renderSelectorCatalogo();

        // === BLOQUE 4: DESCUENTO GENERAL Y COSTOS ADICIONALES (OPCIONAL DESPLEGABLE) ===
        const tieneOpcionales = Boolean(
          (ajustes.descuento_general?.tipo && ajustes.descuento_general.tipo !== 'ninguno') ||
          (ajustes.cargos || []).length > 0
        );
        const detGeneral = this.elemento('details', 'paso-desplegable');
        detGeneral.open = tieneOpcionales;
        const sumGen = this.elemento('summary');
        const badgeOpcGen = this.elemento('span', 'paso-badge-opc', tieneOpcionales ? 'Con ajustes activos' : 'Opcional · abrir si aplica');
        sumGen.append(
          this.elemento('span', '', '4. Descuento general y costos adicionales'),
          badgeOpcGen
        );
        const cuerpoGen = this.elemento('div', 'paso-desplegable-cuerpo');
        const gridGen = this.elemento('div', 'campos');
        const leerGeneral = descuentoUI(gridGen, 'general', ajustes.descuento_general || {});
        cuerpoGen.append(gridGen);

        const cargos = [], cajaCargos = this.elemento('div');
        const agregarCargo = c => {
          if (cargos.filter(x => !x.quitado).length >= 20) throw new Error('Máximo veinte cargos adicionales.');
          const fila = this.elemento('div', 'cargo-cotizacion');
          const desc = this.campo(fila, 'cargo_descripcion', 'Concepto adicional', 'text', c.descripcion || ''); desc.maxLength = 200;
          const imp = this.campo(fila, 'cargo_importe', 'Importe', 'number', c.importe || '0'); imp.min = 0; imp.step = '.01';
          const mon = this.campo(fila, 'cargo_moneda', 'Moneda', 'select', c.moneda || 'GTQ', [['GTQ', 'GTQ'], ['USD', 'USD']]);
          const cargo = { desc, imp, mon };
          cargos.push(cargo);
          fila.append(this.boton('Quitar', () => { cargo.quitado = true; fila.remove(); calcular(); }, 'peligro btn-compacto'));
          cajaCargos.append(fila);
        };
        (ajustes.cargos || []).forEach(agregarCargo);

        const chipsCargos = this.elemento('div', 'chips-rapidos');
        for (const concepto of ['Transporte', 'Envío', 'Instalación', 'Montaje', 'Servicio adicional', 'Otro costo']) {
          const ch = this.elemento('button', 'secundario btn-compacto', `+ ${concepto}`);
          ch.type = 'button';
          ch.onclick = () => {
            try { agregarCargo({ descripcion: concepto === 'Otro costo' ? '' : concepto, importe: '0', moneda: monedaDoc.value }); calcular(); }
            catch (err) { this.notificar(err.message, true); }
          };
          chipsCargos.append(ch);
        }
        cuerpoGen.append(cajaCargos, chipsCargos);
        detGeneral.append(sumGen, cuerpoGen);
        colIzq.append(detGeneral);

        // === BLOQUE 5: MONEDA, VIGENCIA Y CONDICIONES COMERCIALES ===
        const cond = this.elemento('fieldset');
        cond.append(this.elemento('legend', '', '5. Moneda, vigencia y condiciones comerciales'));
        const gridCond = this.elemento('div', 'campos');
        const monedaDoc = this.campo(gridCond, 'moneda', 'Moneda del documento', 'select', ajustes.moneda || 'GTQ', [['GTQ', 'Quetzales (GTQ)'], ['USD', 'Dólares estadounidenses (USD)']]);
        const tasa = this.campo(gridCond, 'tipo_cambio', 'Tipo de cambio manual (GTQ por USD 1.00)', 'number', ajustes.tipo_cambio && Number(ajustes.tipo_cambio) > 0 ? ajustes.tipo_cambio : '');
        tasa.min = '.000001'; tasa.step = '.000001'; tasa.placeholder = 'Ej. 7.70';
        const barraTasaSug = this.elemento('div', 'chips-rapidos');
        barraTasaSug.hidden = true;
        tasa.closest?.('label')?.append(barraTasaSug);

        const motivo = this.campo(gridCond, 'motivo', 'Motivo de la cotización', 'select', documento?.motivo || 'compra', [['compra', 'Compra directa'], ['credito', 'Trámite de crédito']]);
        const vigenciaSugerida = documento?.vence_en || fechaMas15Dias();
        const vence = this.campo(gridCond, 'vence_en', 'Válida hasta (obligatoria para aprobar)', 'date', vigenciaSugerida);
        const notas = this.campo(gridCond, 'notas', 'Condiciones comerciales y observaciones (obligatorias para aprobar)', 'textarea', notasIniciales);
        notas.maxLength = 5000; notas.rows = 4;
        notas.placeholder = 'Incluye forma de pago, anticipo y saldo, tiempo de entrega, disponibilidad o condiciones de preventa…';
        const avisoVence = this.elemento('p', 'alerta-comercial');
        avisoVence.hidden = true;
        const ayudaMoneda = this.elemento('p', 'ayuda', 'Los precios por equipo se ingresan en GTQ. El tipo de cambio solo se solicita si cotizas o aplicas ajustes en USD.');
        cond.append(gridCond, avisoVence, ayudaMoneda);

        const chipsCond = this.elemento('div', 'chips-rapidos');
        for (const [et, textoPlantilla] of [
          ['+ Forma de pago', 'Forma de pago: transferencia bancaria o depósito a cuenta FitGear.'],
          ['+ Anticipo y saldo', 'Anticipo y saldo: 50% de anticipo al confirmar pedido y 50% contra entrega.'],
          ['+ Entrega', 'Entrega: coordinada con el cliente; sujeta a disponibilidad confirmada al momento del pedido.'],
          ['+ Preventa', 'Condiciones de preventa: reserva con anticipo y fecha estimada de ingreso acordada por escrito.']
        ]) {
          const ch = this.elemento('button', 'secundario btn-compacto', et);
          ch.type = 'button';
          ch.onclick = () => {
            notas.value = notas.value.trim() ? `${notas.value.trim()}\n${textoPlantilla}` : textoPlantilla;
            calcular();
            notas.focus();
          };
          chipsCond.append(ch);
        }
        cond.append(chipsCond);
        colIzq.append(cond);

        const requiereTipoCambio = () => {
          if (monedaDoc.value === 'USD') return true;
          const dg = leerGeneral();
          if (dg.tipo === 'fijo' && dg.moneda === 'USD') return true;
          if (lineas.some(l => !l.quitada && (() => { const d = l.leerDesc(); return d.tipo === 'fijo' && d.moneda === 'USD'; })())) return true;
          if (cargos.some(c => !c.quitado && c.mon.value === 'USD')) return true;
          return false;
        };

        const leerUltimaTasaSesion = () => {
          try {
            const v = sessionStorage.getItem('fitgear.ultimo_tipo_cambio') || '';
            return /^\d{1,6}(\.\d{1,6})?$/.test(v) && Number(v) > 0 ? v : '';
          } catch { return ''; }
        };
        const guardarUltimaTasaSesion = v => {
          try { if (/^\d{1,6}(\.\d{1,6})?$/.test(v) && Number(v) > 0) sessionStorage.setItem('fitgear.ultimo_tipo_cambio', v); } catch {}
        };

        const syncTipoCambioUI = () => {
          const nec = requiereTipoCambio();
          tasa.disabled = !nec;
          barraTasaSug.replaceChildren();
          const ult = leerUltimaTasaSesion();
          if (nec && !tasa.value.trim() && ult) {
            barraTasaSug.hidden = false;
            const chTasa = this.elemento('button', 'secundario btn-compacto', `Usar último: Q ${ult}`);
            chTasa.type = 'button';
            chTasa.onclick = () => { tasa.value = ult; calcular(); };
            barraTasaSug.append(chTasa);
          } else {
            barraTasaSug.hidden = true;
          }
          if (nec && tasa.value.trim()) guardarUltimaTasaSesion(tasa.value.trim());
        };
        monedaDoc.addEventListener('change', () => {
          syncTipoCambioUI();
          if (monedaDoc.value === 'USD' && !tasa.value.trim()) tasa.focus?.();
        });

        // === BLOQUE 7 (COLUMNA DERECHA FIJA): RESUMEN EN VIVO + CHECKLIST + PDF + ACCIONES ===
        colDer.append(this.elemento('span', 'admin-etiqueta', 'RESUMEN EN TIEMPO REAL'));
        const resumen = this.elemento('div', 'resumen-financiero');
        resumen.setAttribute('aria-live', 'polite');
        const checklistAprob = this.elemento('div', 'cotizacion-checklist');
        const frame = this.elemento('iframe', 'pdf-cotizacion');
        frame.title = 'Vista previa de cotización sin aprobación';
        frame.hidden = true;
        const btnAbrirPrevia = this.elemento('a', 'boton-enlace-previa', 'Abrir vista previa en nueva pestaña');
        btnAbrirPrevia.target = '_blank';
        btnAbrirPrevia.rel = 'noopener noreferrer';
        btnAbrirPrevia.hidden = true;

        let urlPrevia = null, vistaConfirmada = '', selloVista = '';
        const componerNotas = () => {
          const nit = nitInput.value.trim();
          const cuerpo = notas.value.trim();
          if (!nit) return notas.value;
          return cuerpo ? `NIT: ${nit}\n${cuerpo}` : `NIT: ${nit}`;
        };

        const leer = () => {
          const cid = Number(elegido.value);
          if (!cid) throw new Error('Selecciona un cliente existente o registra uno nuevo primero.');
          const usaUsd = requiereTipoCambio();
          return {
            cliente_id: cid,
            solicitud_id: solicitud?.id ?? documento?.solicitud_id ?? null,
            revision_de: documento?.id ?? null,
            motivo: motivo.value,
            vence_en: vence.value,
            notas: componerNotas(),
            moneda: monedaDoc.value,
            tipo_cambio: usaUsd ? (String(tasa.value ?? '').trim() || '0') : '0',
            descuento_general: leerGeneral(),
            cargos: cargos.filter(x => !x.quitado).map(x => ({ descripcion: x.desc.value, importe: String(x.imp.value ?? '').trim() || '0', moneda: x.mon.value })),
            items: lineas.filter(l => !l.quitada).map(l => ({
              producto_id: l.p.producto_id ?? null,
              nombre: l.campoNombre ? l.campoNombre.value.trim() : (l.p.nombre_producto || l.p.nombre),
              descripcion: l.leerDescripcion ? l.leerDescripcion() : (l.p.descripcion || ''),
              cantidad: Number(l.cantidad.value),
              precio: String(l.precio.value ?? '').trim(),
              descuento: l.leerDesc()
            }))
          };
        };

        const validarEntradaConFoco = ({ exigirAprobacion = false } = {}) => {
          if (!Number(elegido.value)) {
            enfocarCampo(elegido);
            throw new Error('Selecciona un cliente existente o registra uno nuevo primero.');
          }
          if (!bloqueado && !this.cliente(elegido.value)?.telefono) {
            enfocarCampo(elegido);
            throw new Error('El cliente seleccionado no tiene teléfono registrado. Complétalo antes de guardar la cotización.');
          }
          const activas = lineas.filter(l => !l.quitada);
          if (!activas.length) {
            enfocarCampo(busqMaq);
            throw new Error('Agrega al menos un equipo del catálogo o bajo pedido.');
          }
          for (const [idx, l] of activas.entries()) {
            const nombreEq = l.campoNombre ? l.campoNombre.value.trim() : (l.p.nombre_producto || l.p.nombre || `Equipo #${idx + 1}`);
            if (l.campoNombre && !nombreEq) {
              enfocarCampo(l.campoNombre);
              throw new Error(`Indica el nombre del equipo personalizado #${idx + 1}.`);
            }
            if (!/^\d{1,3}$/.test(String(l.cantidad.value)) || Number(l.cantidad.value) < 1) {
              enfocarCampo(l.cantidad);
              throw new Error(`Indica una cantidad válida (1 a 999) para «${nombreEq}».`);
            }
            const precioTxt = String(l.precio.value ?? '').trim();
            if (!precioTxt || !/^\d{1,12}(\.\d{1,2})?$/.test(precioTxt) || Number(precioTxt) <= 0) {
              enfocarCampo(l.precio);
              throw new Error(`Completa un precio unitario válido (GTQ) para «${nombreEq}».`);
            }
          }
          for (const c of cargos.filter(x => !x.quitado)) {
            if (!c.desc.value.trim()) {
              enfocarCampo(c.desc);
              throw new Error('Describe cada cargo adicional o quita los vacíos.');
            }
            if (!/^\d{1,12}(\.\d{1,2})?$/.test(String(c.imp.value ?? '').trim() || '0')) {
              enfocarCampo(c.imp);
              throw new Error(`Revisa el importe del cargo «${c.desc.value.trim()}».`);
            }
          }
          if (requiereTipoCambio() && (!String(tasa.value ?? '').trim() || Number(tasa.value) <= 0)) {
            enfocarCampo(tasa);
            throw new Error('Indica el tipo de cambio manual (GTQ por USD 1.00) para cotizar en USD.');
          }
          const entrada = leer();
          try {
            calcularCotizacion(entrada);
          } catch (err) {
            if (/descuento/i.test(err.message)) enfocarCampo(detGeneral);
            throw err;
          }
          if (exigirAprobacion) {
            const hoy = hoyGT();
            if (!vence.value || vence.value < hoy) {
              enfocarCampo(vence);
              throw new Error('Indica una fecha de vigencia igual o posterior a hoy antes de aprobar.');
            }
            if (!notas.value.trim()) {
              enfocarCampo(notas);
              throw new Error('Escribe las condiciones comerciales antes de aprobar la cotización.');
            }
          }
          return entrada;
        };

        const ayudaAprob = this.elemento('p', 'ayuda ayuda-aprobacion', 'Genera primero la vista previa (paso 1) para habilitar la aprobación.');

        const btnPrevia = this.boton('1. Vista previa del PDF', async () => {
          const entrada = validarEntradaConFoco({ exigirAprobacion: false });
          const huella = JSON.stringify(entrada);
          const doc = await this.onComercial('previa-cotizacion', entrada);
          if (huella !== JSON.stringify(leer())) throw new Error('Los datos cambiaron. Actualiza la vista previa.');
          const extras = await cargarExtrasPDF(doc, this.productos, this.comercial?.clientes);
          const blob = await crearVistaPrevia({ ...doc, ajustes: entrada }, extras);
          if (urlPrevia) URL.revokeObjectURL(urlPrevia);
          urlPrevia = URL.createObjectURL(blob);
          frame.src = urlPrevia;
          frame.hidden = false;
          btnAbrirPrevia.href = urlPrevia;
          btnAbrirPrevia.hidden = false;
          vistaConfirmada = huella;
          selloVista = doc.huella_previa;
          const listoAprobar = Boolean(vence.value && vence.value >= hoyGT() && notas.value.trim());
          btnAprobar.disabled = false;
          ayudaAprob.textContent = listoAprobar
            ? 'Vista previa lista. Ya puedes aprobar y generar el PDF oficial.'
            : 'Vista previa lista. Para aprobar necesitarás vigencia válida y condiciones comerciales.';
          this.notificar('Vista previa generada. Revisa el documento antes de aprobar.');
        }, 'secundario ancho-btn');

        const btnAprobar = this.elemento('button', 'btn-dorado ancho-btn', '2. Aprobar y generar cotización');
        btnAprobar.type = 'button';
        btnAprobar.disabled = true;
        btnAprobar.onclick = () => {
          try {
            const entrada = validarEntradaConFoco({ exigirAprobacion: true });
            if (vistaConfirmada !== JSON.stringify(entrada)) {
              this.notificar('Actualiza la vista previa antes de aprobar.', true);
              return;
            }
          } catch (err) {
            this.notificar(err.message, true);
            return;
          }
          aprobar = true;
          form.requestSubmit();
        };

        // Barra compacta móvil de total en vivo (visible <= 1024px)
        const barraMovilCot = this.elemento('div', 'cotizacion-barra-movil');
        const infoMovilCot = this.elemento('div', 'cotizacion-barra-movil-info');
        const totalMovilCot = this.elemento('strong', 'tabular', 'Pendiente');
        const metaMovilCot = this.elemento('span', 'ayuda', '0 equipos');
        infoMovilCot.append(metaMovilCot, totalMovilCot);
        const btnIrResumen = this.elemento('button', 'btn-dorado btn-compacto', 'Ver resumen');
        btnIrResumen.type = 'button';
        btnIrResumen.onclick = () => colDer.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        barraMovilCot.append(infoMovilCot, btnIrResumen);
        raiz.append(barraMovilCot);

        const actualizarEstadoBloques = (activas, f = null) => {
          leyendaPartidas.textContent = activas.length
            ? `3. Equipos incluidos en la cotización (${activas.length})`
            : '3. Equipos incluidos en la cotización';

          // Badge dinámico de Bloque 4 (A9)
          const dg = leerGeneral();
          const tieneDescGen = dg.tipo !== 'ninguno' && Number(dg.valor || 0) > 0;
          const nCargos = cargos.filter(x => !x.quitado).length;
          if (tieneDescGen && nCargos) badgeOpcGen.textContent = `Descuento y ${nCargos} cargo${nCargos === 1 ? '' : 's'} activo${nCargos === 1 ? '' : 's'}`;
          else if (tieneDescGen) badgeOpcGen.textContent = 'Descuento general activo';
          else if (nCargos) badgeOpcGen.textContent = `${nCargos} cargo${nCargos === 1 ? '' : 's'} adicional${nCargos === 1 ? '' : 'es'}`;
          else badgeOpcGen.textContent = 'Opcional · sin ajustes';

          // Aviso de vigencia vencida (A5)
          const hoy = hoyGT();
          const vencida = Boolean(vence.value && vence.value < hoy);
          avisoVence.replaceChildren();
          if (vencida) {
            avisoVence.hidden = false;
            const btnRenovar = this.elemento('button', 'secundario btn-compacto', 'Renovar +15 días');
            btnRenovar.type = 'button';
            btnRenovar.onclick = () => { vence.value = fechaMas15Dias(); calcular(); };
            avisoVence.append(
              document.createTextNode('La fecha de vigencia ya está vencida; no se podrá aprobar hasta actualizarla. '),
              btnRenovar
            );
          } else {
            avisoVence.hidden = true;
          }

          // Checklist de requisitos en el panel derecho (A5)
          const cliOk = Boolean(Number(elegido.value) && (bloqueado || this.cliente(elegido.value)?.telefono));
          const eqOk = Boolean(f && activas.length);
          const condOk = Boolean(vence.value && vence.value >= hoy && notas.value.trim());
          checklistAprob.replaceChildren();
          for (const [ok, texto] of [
            [cliOk, 'Cliente listo'],
            [eqOk, 'Equipos y totales'],
            [condOk, 'Vigencia y condiciones']
          ]) {
            const chip = this.elemento('span', `cot-check-item ${ok ? 'ok' : 'pend'}`, `${ok ? '✓' : '•'} ${texto}`);
            checklistAprob.append(chip);
          }

          // Barra móvil compacta (A8)
          const unidades = activas.reduce((s, l) => s + (Number(l.cantidad.value) || 0), 0);
          metaMovilCot.textContent = `${activas.length} equipo${activas.length === 1 ? '' : 's'} · ${unidades} ud.`;
          totalMovilCot.textContent = f ? formatoImporte(f.total_documento, f.moneda) : 'Completa datos';
        };

        const calcular = () => {
          aprobar = false; vistaConfirmada = ''; selloVista = ''; btnAprobar.disabled = true;
          frame.hidden = true; btnAbrirPrevia.hidden = true; btnAbrirPrevia.removeAttribute('href');
          ayudaAprob.textContent = 'Genera primero la vista previa (paso 1) para habilitar la aprobación.';
          if (urlPrevia) { URL.revokeObjectURL(urlPrevia); urlPrevia = null; frame.removeAttribute('src'); }
          syncTipoCambioUI();
          const activas = lineas.filter(l => !l.quitada);
          try {
            const entrada = leer();
            const f = calcularCotizacion(entrada);
            const unidades = activas.reduce((s, l) => s + (Number(l.cantidad.value) || 0), 0);
            activas.forEach((l, i) => {
              const det = f.partidas[i];
              if (!det) { l.netoLabel.textContent = ''; return; }
              const eqUsd = f.moneda === 'USD' && f.tipo_cambio
                ? ` (≈ ${formatoImporte(convertirImporteGTQ(det.neto_gtq, f.tipo_cambio), 'USD')})`
                : '';
              l.netoLabel.textContent = `Neto partida: ${formatoImporte(det.neto_gtq)}${eqUsd}`;
            });
            this.resumenFinanciero(resumen, f, { productos: activas.length, unidades });
            actualizarEstadoBloques(activas, f);
          } catch (err) {
            activas.forEach(l => { l.netoLabel.textContent = ''; });
            resumen.textContent = err.message;
            actualizarEstadoBloques(activas, null);
          }
        };

        colDer.append(resumen, checklistAprob, btnPrevia, frame, btnAbrirPrevia, btnAprobar, ayudaAprob);
        const esAuxiliar = e => Boolean(
          e.target.closest('.panel-nuevo-cliente') ||
          ['buscar_cliente_cot', 'buscar_maq_cot', 'marca_maq_cot', 'cat_maq_cot'].includes(e.target.name)
        );
        form.addEventListener('input', e => {
          if (esAuxiliar(e)) return;
          if (e.target.name === 'cantidad') renderSelectorCatalogo();
          calcular();
        });
        form.addEventListener('change', e => {
          if (esAuxiliar(e)) return;
          if (e.target.name === 'cantidad') renderSelectorCatalogo();
          calcular();
        });
        calcularListo = true;
        calcular();
        const refrescarClientes = () => poblarClientes(elegido.value || clienteIdInicial, { forzarCalculo: true });
        const refrescarCatalogo = () => renderSelectorCatalogo();
        this.alActualizarComercial = refrescarClientes;
        this.alActualizarProductos = refrescarCatalogo;
        queueMicrotask(() => form.closest('dialog')?.addEventListener('close', () => {
          if (urlPrevia) URL.revokeObjectURL(urlPrevia);
          if (this.alActualizarComercial === refrescarClientes) this.alActualizarComercial = null;
          if (this.alActualizarProductos === refrescarCatalogo) this.alActualizarProductos = null;
        }));

        return () => {
          const d = validarEntradaConFoco({ exigirAprobacion: aprobar });
          const huella = JSON.stringify({ ...d, aprobar });
          if (ultimaHuella !== huella) { clave = crypto.randomUUID(); ultimaHuella = huella; }
          return { ...d, clave, aprobar, ...(aprobar ? { huella_previa: selloVista } : {}) };
        };
      },
      datos => this.onComercial('cotizacion', datos),
      { clase: 'comercial-modal modal-cotizacion', etiqueta: 'COTIZACIÓN COMERCIAL', sinGridCampos: true }
    );

    // Mover Guardar borrador y el aviso de estado al panel derecho para mantener todo visible
    const btnGuardar = dialogo.querySelector('.guardar-formulario');
    const avisoForm = dialogo.querySelector('.aviso-dialogo');
    btnGuardar.className = 'secundario ancho-btn guardar-formulario';
    btnGuardar.textContent = 'Guardar borrador';
    btnGuardar.onclick = () => { aprobar = false; };
    if (colDerRef) colDerRef.append(btnGuardar, avisoForm);
  }

  resumenFinanciero(caja, f, conteo = null) {
    caja.replaceChildren();
    const filas = [];
    if (conteo) {
      filas.push(['Equipos / unidades', `${conteo.productos} equipo(s) · ${conteo.unidades} ud.`]);
    }
    for (const [et, val] of [
      ['Subtotal maquinaria', f.subtotal_gtq], ['Descuentos individuales', f.descuento_individual_gtq],
      ['Descuento general', f.descuento_general_gtq], ['Costos adicionales', f.cargos_gtq], ['Total GTQ', f.total_gtq]
    ]) {
      filas.push([et, formatoImporte(val)]);
    }
    if (f.tipo_cambio) filas.push(['Tipo de cambio', `Q ${f.tipo_cambio} / USD`]);
    for (const [et, textoVal] of filas) {
      const p = this.elemento('p');
      p.append(this.elemento('span', '', et), this.elemento('span', 'tabular', textoVal));
      caja.append(p);
    }
    const tot = this.elemento('strong');
    tot.append(this.elemento('span', '', 'Total definitivo'), this.elemento('span', 'tabular', formatoImporte(f.total_documento, f.moneda)));
    caja.append(tot);
  }

  renderCotizaciones(lista, cotizaciones) {
    lista.replaceChildren();
    const principal = lista.id === 'lista-cotizaciones';
    const busq = document.querySelector('#buscar-cotizacion').value.trim().toLowerCase();
    const filtro = this.chipCotizaciones;
    const fechaFiltro = document.querySelector('#fecha-cotizacion')?.value || '';
    const fechaGT = iso => iso ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guatemala', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso)) : '';
    const conteosEstado = new Map();
    if (principal) {
      for (const c of cotizaciones) {
        const e = estadoCotizacion(c);
        conteosEstado.set(e, (conteosEstado.get(e) || 0) + 1);
      }
      for (const b of document.querySelectorAll('[data-chip-cot]')) {
        const k = b.dataset.chipCot;
        const baseTexto = b.dataset.baseLabel || (b.dataset.baseLabel = b.textContent.replace(/\s*\(\d+\)$/, ''));
        const n = k === '' ? cotizaciones.length : (conteosEstado.get(k) || 0);
        b.textContent = n ? `${baseTexto} (${n})` : baseTexto;
      }
    }
    const visibles = cotizaciones.filter(c =>
      !principal || (
        (!filtro || estadoCotizacion(c) === filtro) &&
        (!fechaFiltro || fechaGT(c.creado_en) === fechaFiltro || fechaGT(c.aprobada_en) === fechaFiltro) &&
        [numeroCotizacion(c), c.cliente_datos?.nombre, this.cliente(c.cliente_id)?.nombre].join(' ').toLowerCase().includes(busq)
      )
    );
    if (principal) {
      const resumenCot = document.querySelector('#resumen-cotizaciones');
      if (resumenCot) {
        const totalVista = visibles.reduce((s, c) => s + Number(c.total || 0), 0);
        resumenCot.textContent = `${visibles.length} cotización${visibles.length === 1 ? '' : 'es'} en vista · ${moneda(totalVista)} base GTQ · Para enviar al cliente, descarga el PDF archivado y marca «Enviada».`;
      }
    }
    if (!visibles.length) { lista.append(this.elemento('p', 'ayuda', 'No hay cotizaciones con estos filtros.')); return; }

    const reemplazadas = new Set((this.comercial?.cotizaciones || []).map(x => x.revision_de).filter(id => id != null).map(String));
    const eventosPorCot = new Map();
    for (const ev of this.comercial?.cotizacion_eventos || []) {
      const k = String(ev.cotizacion_id);
      const arr = eventosPorCot.get(k);
      if (arr) arr.push(ev); else eventosPorCot.set(k, [ev]);
    }

    for (const c of visibles) {
      const estActual = estadoCotizacion(c);
      const art = this.elemento('details', 'solicitud');
      const totalTxt = ['pendiente', 'en_revision'].includes(c.estado)
        ? 'Requiere revisión'
        : formatoImporte(c.finanzas?.total_documento ?? c.total, c.finanzas?.moneda || 'GTQ');
      const sum = this.elemento('summary');
      sum.append(
        this.elemento('span', '', `${numeroCotizacion(c)} · ${c.cliente_datos?.nombre || this.cliente(c.cliente_id)?.nombre || ''} · ${totalTxt}`),
        this.insignia(ESTADOS_COTIZACION[estActual] || estActual, BADGE_ESTADO_COT[estActual] || 'b-rev')
      );
      art.append(
        sum,
        this.elemento('p', '', `Solicitud #${c.solicitud_id} · ${fecha(c.creado_en)}${c.vence_en ? ` · Válida hasta ${c.vence_en}` : ''}${c.revision_de ? ` · Versión de #${c.revision_de}` : ''}`)
      );
      this.partidas(art, c.items);
      if (c.finanzas) { const r = this.elemento('div', 'resumen-financiero'); this.resumenFinanciero(r, c.finanzas); art.append(r); }
      if (c.aprobada_en) art.append(this.elemento('p', 'ayuda', `Aprobada el ${fecha(c.aprobada_en)}`));
      if (c.notas) art.append(this.elemento('p', '', c.notas));

      const acciones = this.elemento('div', 'acciones');
      if (this.pdfValido(c)) {
        acciones.append(this.boton('Descargar PDF', () => this.onComercial('pdf-cotizacion', c), 'btn-acento-dorado btn-compacto'));
      }
      if (c.estado !== 'convertida' && !reemplazadas.has(String(c.id))) {
        acciones.append(this.boton(c.aprobada_en ? 'Crear nueva revisión' : 'Revisar / editar borrador', () => this.formCotizacion(this.solicitud(c.solicitud_id), c), 'secundario btn-compacto'));
        const permitidos = c.aprobada_en || (!c.automatica && ['emitida', 'enviada', 'aceptada'].includes(c.estado))
          ? ['enviada', 'aceptada', 'rechazada', 'vencida'] : ['en_revision', 'rechazada', 'vencida'];
        const sel = this.campo(art, 'estado', 'Actualizar estado', 'select', permitidos[0], permitidos.map(x => [x, ACCIONES_ESTADO_COT[x]]));
        acciones.append(this.boton('Guardar estado', () => this.onComercial('estado-cotizacion', { id: c.id, estado: sel.value }), 'secundario btn-compacto'));
        if (c.estado === 'aceptada' && estActual !== 'vencida') acciones.append(this.boton('Convertir en pedido', () => this.formPedido(c), 'btn-dorado btn-compacto'));
      }
      const dest = c.cliente_datos || this.cliente(c.cliente_id) || {};
      this.contactos(acciones, dest.telefono, dest.correo);
      art.append(acciones);
      for (const ev of eventosPorCot.get(String(c.id)) || []) art.append(this.elemento('p', 'ayuda', `${fecha(ev.fecha)} · ${ev.estado}`));
      lista.append(art);
    }
  }

  datosMaquinaCotizada(caja, item, producto) {
    const ficha = fichaMaquinaCotizacion(item, producto);
    const lista = this.elemento('dl', 'ficha-maquina-cot');
    for (const [etiqueta, valor] of ficha.campos) {
      const grupo = this.elemento('div');
      grupo.append(
        this.elemento('dt', '', etiqueta),
        this.elemento('dd', valor ? '' : 'dato-pendiente', valor || 'Sin registrar')
      );
      lista.append(grupo);
    }
    caja.replaceChildren(lista);
    return ficha;
  }

  partidas(caja, items) {
    const productos = new Map((this.productos || []).map(p => [String(p.id), p]));
    for (const i of items || []) {
      const partida = this.elemento('div');
      const datos = this.elemento('div');
      if (i.producto_id != null) {
        datos.dataset.productoCotizado = String(i.producto_id);
        datos.partidaCotizada = i;
      }
      const ficha = this.datosMaquinaCotizada(datos, i, productos.get(String(i.producto_id)));
      partida.append(
        this.elemento('p', '', `${i.cantidad} × ${ficha.nombre || 'Nombre sin registrar'} · ${i.precio == null ? 'Precio por confirmar' : `${moneda(i.precio)} c/u · ${moneda(i.cantidad * i.precio)}`}`),
        datos
      );
      caja.append(partida);
    }
  }

  // --- Ventas y pedidos ---
  formVentaCliente(cliente) {
    const resumen = resumenCliente(cliente, this.comercial);
    const vendidas = new Set(resumen.ventas.map(v => String(v.solicitud_id)));
    const aceptadas = this.comercial.cotizaciones.filter(c => String(c.cliente_id) === String(cliente.id) && c.estado === 'aceptada' && !vendidas.has(String(c.solicitud_id)));
    if (aceptadas.length === 1) { this.formPedido(aceptadas[0]); return; }
    if (aceptadas.length > 1) {
      const d = this.formulario('Elegir cotización aceptada', caja => {
        const s = this.campo(caja, 'cotizacion', 'Cotización', 'select', String(aceptadas[0].id), aceptadas.map(c => [String(c.id), `#${c.id} · ${moneda(c.total)}`]));
        return () => aceptadas.find(c => String(c.id) === s.value);
      }, c => this.formPedido(c));
      d.querySelector('.guardar-formulario').textContent = 'Continuar';
      return;
    }
    const existentes = this.comercial.cotizaciones.filter(c => String(c.cliente_id) === String(cliente.id) && c.estado !== 'convertida' && !vendidas.has(String(c.solicitud_id)));
    if (existentes.length) {
      const ficha = [...this.panel.querySelectorAll('[data-ficha-cliente]')].find(d => String(d.dataset.fichaCliente) === String(cliente.id));
      const tab = ficha?.querySelector('.tabs-ficha [data-tab=cotizaciones]');
      if (tab) { tab.click(); return; }
    }
    const pendientes = resumen.solicitudes.filter(s => !vendidas.has(String(s.id)));
    if (!pendientes.length) { this.formSolicitudCliente(cliente); return; }
    const d = this.formulario('Preparar venta', caja => {
      caja.append(this.elemento('p', 'ancho-completo ayuda', 'Primero prepara una cotización y márcala como aceptada. Después podrás confirmar la venta; solo entonces se descontarán existencias y aparecerá en el historial.'));
      const s = this.campo(caja, 'solicitud', 'Solicitud del cliente', 'select', String(pendientes[0].id), pendientes.map(x => [String(x.id), `#${x.id} · ${x.tipo === 'personalizada' ? x.personalizada?.maquina : (x.solicitud_productos || []).map(p => p.nombre_producto).join(', ') || 'Equipos solicitados'}`]));
      return () => pendientes.find(x => String(x.id) === s.value);
    }, s => this.formCotizacion(s));
    d.querySelector('.guardar-formulario').textContent = 'Preparar cotización';
  }

  formPedido(cotizacion) {
    let clave = crypto.randomUUID();
    let ultimaHuella = null;
    const totalPedido = Number(cotizacion.total || 0);
    const totalCent = Math.round(totalPedido * 100);
    this.formulario(`Confirmar pedido de cotización #${cotizacion.id}`, (caja, form) => {
      form.noValidate = true;
      caja.append(this.elemento('p', 'ancho-completo ayuda', `Total ${moneda(totalPedido)}. Al confirmar se descuentan las cantidades de las máquinas del inventario. Los equipos personalizados sin producto asociado se registran sin descuento de inventario.`));
      if (cotizacion.finanzas?.moneda === 'USD') {
        caja.append(this.elemento('p', 'ayuda ancho-completo', `Documento aprobado en ${formatoImporte(cotizacion.finanzas.total_documento, 'USD')}. La venta y sus pagos se registran sobre la base GTQ congelada de esta cotización.`));
      }
      const anticipo = this.campo(caja, 'anticipo', 'Anticipo inicial (Q)', 'number', 0);
      Object.assign(anticipo, { min: 0, max: totalPedido, step: '.01', required: true });
      const medio = this.campo(caja, 'medio', 'Método de pago del anticipo', 'select', METODOS_PAGO[0], METODOS_PAGO.map(x => [x, x]));
      const referencia = this.campo(caja, 'referencia', 'No. referencia / boleta del anticipo', 'text', '');
      referencia.maxLength = 200;
      referencia.placeholder = 'Ej. Boleta, autorización o transferencia';
      referencia.closest('label').classList.add('ancho-completo');

      const resumenPed = this.elemento('div', 'resumen-financiero ancho-completo');
      resumenPed.setAttribute('aria-live', 'polite');
      const actualizarPedido = () => {
        const val = Number(anticipo.value || 0);
        const antCent = Math.round(val * 100);
        const hayAnt = Number.isFinite(val) && antCent > 0;
        medio.disabled = !hayAnt;
        referencia.disabled = !hayAnt;
        resumenPed.replaceChildren();
        const pTot = this.elemento('p');
        pTot.append(this.elemento('span', '', 'Total del pedido'), this.elemento('span', 'tabular', moneda(totalPedido)));
        const pAnt = this.elemento('p');
        pAnt.append(this.elemento('span', '', 'Anticipo inicial'), this.elemento('span', 'tabular texto-exito', hayAnt ? moneda(val) : moneda(0)));
        resumenPed.append(pTot, pAnt);
        if (antCent < 0 || antCent > totalCent) {
          resumenPed.append(this.elemento('p', 'texto-error', `El anticipo debe estar entre Q 0.00 y ${moneda(totalPedido)}.`));
          return;
        }
        const saldo = Math.max(0, totalCent - Math.max(0, antCent)) / 100;
        const st = this.elemento('strong');
        st.append(this.elemento('span', '', saldo === 0 && hayAnt ? 'Saldo · LIQUIDADO' : 'Saldo pendiente'), this.elemento('span', 'tabular', moneda(saldo)));
        resumenPed.append(st);
      };
      anticipo.addEventListener('input', actualizarPedido);
      actualizarPedido();
      caja.append(resumenPed);

      return () => {
        const rawAnt = String(anticipo.value ?? '').trim() || '0';
        if (!/^\d{1,10}(\.\d{1,2})?$/.test(rawAnt)) {
          anticipo.focus();
          throw new Error('Ingresa un anticipo válido con hasta dos decimales.');
        }
        const val = Number(rawAnt);
        const antCent = Math.round(val * 100);
        if (!Number.isFinite(val) || antCent < 0 || antCent > totalCent) {
          anticipo.focus();
          throw new Error(`El anticipo debe estar entre Q 0.00 y ${moneda(totalPedido)}.`);
        }
        const base = {
          cotizacion: cotizacion.id,
          anticipo: antCent / 100,
          ...(antCent > 0 ? { medio: medio.value, referencia: referencia.value.trim() } : {})
        };
        const huella = JSON.stringify(base);
        if (ultimaHuella !== huella) { clave = crypto.randomUUID(); ultimaHuella = huella; }
        return { ...base, clave };
      };
    }, datos => this.onComercial('pedido', datos), { etiqueta: 'CONFIRMACIÓN DE PEDIDO', textoGuardar: 'Confirmar pedido' });
  }

  formAbono(venta, res) {
    const clave = crypto.randomUUID();
    const hoyIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guatemala', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const sim = res.moneda === 'USD' ? 'USD' : 'Q';
    let archivoComprobante = null;

    this.formulario(`Registrar abono · ${res.folio}`, caja => {
      const cli = venta.cliente_datos?.nombre || this.cliente(venta.cliente_id)?.nombre || 'Cliente';
      const cliEmp = venta.cliente_datos?.empresa || this.cliente(venta.cliente_id)?.empresa || '';
      const cabeceraCtx = this.elemento('div', 'expediente-cifras ancho-completo');
      cabeceraCtx.append(
        this.elemento('span', '', `${cli}${cliEmp ? ` (${cliEmp})` : ''}`),
        this.elemento('span', '', `Total compra: ${moneda(res.total, res.moneda)}`),
        this.elemento('span', 'texto-dorado', `Saldo actual: ${moneda(res.saldo, res.moneda)}`)
      );
      caja.append(cabeceraCtx);

      const monto = this.campo(caja, 'monto', `Monto recibido (${sim}) *`, 'number', '');
      Object.assign(monto, { min: '.01', max: res.saldo, step: '.01', required: true, placeholder: `Máx. ${res.saldo.toFixed(2)}` });
      const fechaPago = this.campo(caja, 'fecha', 'Fecha de pago *', 'date', hoyIso);
      fechaPago.required = true;
      const medio = this.campo(caja, 'medio', 'Método de pago *', 'select', METODOS_PAGO[0], METODOS_PAGO.map(x => [x, x]));
      const ref = this.campo(caja, 'referencia', 'No. referencia o boleta', 'text', '');
      ref.maxLength = 200; ref.placeholder = 'Ej. Boleta, autorización o transferencia';
      const bancoOrigen = this.campo(caja, 'banco_origen', 'Banco de origen', 'text', '');
      bancoOrigen.maxLength = 120; bancoOrigen.placeholder = 'Ej. Banco Industrial, BAC, G&T';
      const bancoDestino = this.campo(caja, 'banco_destino', 'Banco destino (FitGear)', 'text', '');
      bancoDestino.maxLength = 120; bancoDestino.placeholder = 'Cuenta receptora FitGear';

      const wrapComp = this.elemento('label', 'ancho-completo', 'Comprobante del depósito (imagen o PDF, máx. 8 MB · opcional)');
      const inputComp = this.elemento('input');
      inputComp.type = 'file';
      inputComp.accept = 'image/jpeg,image/png,image/webp,application/pdf';
      inputComp.onchange = () => { archivoComprobante = inputComp.files?.[0] || null; };
      wrapComp.append(inputComp);
      caja.append(wrapComp);

      const obs = this.campo(caja, 'observaciones', 'Observaciones opcionales', 'textarea', '');
      obs.maxLength = 2000; obs.rows = 2; obs.placeholder = 'Notas adicionales del depósito o acuerdo…';
      obs.closest('label').classList.add('ancho-completo');

      const preview = this.elemento('div', 'resumen-financiero ancho-completo');
      preview.setAttribute('aria-live', 'polite');
      const actualizarPreview = () => {
        preview.replaceChildren();
        const val = Number(monto.value || 0);
        const valCent = Math.round(val * 100);
        const saldoCent = Math.round(res.saldo * 100);
        const abonadoCent = Math.round(res.abonado * 100);
        const pAnt = this.elemento('p');
        pAnt.append(this.elemento('span', '', 'Saldo pendiente anterior'), this.elemento('span', 'tabular', moneda(res.saldo, res.moneda)));
        const pNuevo = this.elemento('p');
        pNuevo.append(this.elemento('span', '', 'Nuevo abono'), this.elemento('span', 'tabular texto-exito', valCent > 0 ? `+${moneda(val, res.moneda)}` : moneda(0, res.moneda)));
        preview.append(pAnt, pNuevo);
        if (valCent > saldoCent) {
          preview.append(this.elemento('p', 'texto-error', `El abono (${moneda(val, res.moneda)}) supera el saldo pendiente (${moneda(res.saldo, res.moneda)}).`));
          return;
        }
        const nuevoAcum = (abonadoCent + Math.max(0, valCent)) / 100;
        const nuevoSaldo = Math.max(0, saldoCent - Math.max(0, valCent)) / 100;
        const pAcum = this.elemento('p');
        pAcum.append(this.elemento('span', '', 'Total acumulado de pagos'), this.elemento('span', 'tabular', moneda(nuevoAcum, res.moneda)));
        const tot = this.elemento('strong');
        tot.append(
          this.elemento('span', '', nuevoSaldo === 0 && valCent > 0 ? 'Nuevo saldo · LIQUIDADO' : 'Nuevo saldo pendiente'),
          this.elemento('span', 'tabular', moneda(nuevoSaldo, res.moneda))
        );
        preview.append(pAcum, tot);
      };
      monto.addEventListener('input', actualizarPreview);
      actualizarPreview();
      caja.append(preview);

      const lblPdf = this.elemento('label', 'check-label ancho-completo');
      const chkPdf = this.elemento('input'); chkPdf.type = 'checkbox'; chkPdf.checked = true;
      lblPdf.append(chkPdf, document.createTextNode(' Emitir y descargar recibo PDF actualizado inmediatamente'));
      caja.append(lblPdf);

      return () => {
        const val = Number(monto.value);
        if (!Number.isFinite(val) || val <= 0) throw new Error('Ingresa un monto de abono válido mayor a cero.');
        if (Math.round(val * 100) > Math.round(res.saldo * 100)) throw new Error('El abono no puede superar el saldo pendiente.');
        return {
          venta_id: venta.id,
          clave,
          monto: val.toFixed(2),
          fecha: `${fechaPago.value}T12:00:00-06:00`,
          medio: medio.value,
          referencia: ref.value.trim(),
          banco_origen: bancoOrigen.value.trim(),
          banco_destino: bancoDestino.value.trim(),
          observaciones: obs.value.trim(),
          archivoComprobante,
          emitirRecibo: chkPdf.checked
        };
      };
    }, datos => this.onComercial('abono', datos), { clase: 'drawer-modal', etiqueta: 'REGISTRO RÁPIDO DE ABONO', textoGuardar: 'Confirmar abono' });
  }

  formAnularAbono(pago, res) {
    this.formulario(`Anular abono #${pago.orden || pago.id} · ${res.folio}`, caja => {
      caja.append(this.elemento('p', 'ancho-completo ayuda', `Abono de ${moneda(pago.monto, res.moneda)} (${pago.medio}${pago.referencia ? ` · ${pago.referencia}` : ''}). El registro NO se elimina: quedará marcado como anulado con su motivo y el saldo pendiente se recalculará automáticamente.`));
      const motivo = this.campo(caja, 'motivo', 'Motivo de anulación o corrección *', 'textarea', '');
      motivo.required = true; motivo.maxLength = 1000; motivo.rows = 3;
      motivo.placeholder = 'Ej. Depósito rechazado por banco, monto duplicado o error de digitación…';
      motivo.closest('label').classList.add('ancho-completo');
      return () => {
        if (motivo.value.trim().length < 3) throw new Error('Indica el motivo de anulación (mínimo 3 caracteres).');
        return { id: pago.id, motivo: motivo.value.trim() };
      };
    }, datos => this.onComercial('anular-abono', datos), { etiqueta: 'ANULACIÓN CONTROLADA', textoGuardar: 'Confirmar anulación' });
  }

  formVentaDirecta(clienteInicial = null) {
    let clave = crypto.randomUUID();
    let ultimaHuella = null;
    const hoyIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guatemala', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const clientes = (this.comercial?.clientes || []).slice();
    if (!clientes.length) {
      this.notificar('Primero registra al menos un cliente en el directorio de Clientes.', true);
      return;
    }

    const partidas = [];
    const esTasaValida = v => /^\d{1,12}(\.\d{1,6})?$/.test(String(v ?? '').trim()) && Number(v) > 0;
    const esImporteValido = v => /^\d{1,10}(\.\d{1,2})?$/.test(String(v ?? '').trim()) && Number(v) > 0;

    this.formulario('Registrar venta directa', (caja, form) => {
      form.noValidate = true;
      form.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target?.tagName === 'INPUT' && !e.target.closest?.('.form-item-personalizado')) {
          e.preventDefault();
        }
      });
      const enfocarCampo = campo => {
        if (!campo) return;
        const det = campo.closest?.('details');
        if (det) det.open = true;
        campo.classList?.add('campo-error');
        campo.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        campo.focus?.();
        const limpiar = () => campo.classList?.remove('campo-error');
        campo.addEventListener?.('input', limpiar, { once: true });
        campo.addEventListener?.('change', limpiar, { once: true });
      };

      const clienteIdInicial = clienteInicial ? String(clienteInicial.id) : '';
      const buscarCli = this.campo(caja, 'buscar_cliente_venta', 'Buscar cliente registrado', 'search', '');
      buscarCli.placeholder = 'Nombre, gimnasio, teléfono o correo…';
      const selCli = this.campo(caja, 'cliente_id', 'Cliente seleccionado *', 'select', clienteIdInicial, []);
      const estadoBusquedaCli = this.elemento('p', 'ayuda ancho-completo');
      estadoBusquedaCli.hidden = true;
      const resumenCliVenta = this.elemento('p', 'ayuda ancho-completo');
      caja.append(estadoBusquedaCli, resumenCliVenta);

      const actualizarResumenCli = () => {
        const c = clientes.find(x => String(x.id) === String(selCli.value));
        resumenCliVenta.textContent = c
          ? `Cliente seleccionado: ${c.nombre}${c.empresa ? ` · ${c.empresa}` : ''}${c.telefono ? ` · ${c.telefono}` : ' · Sin teléfono'}${c.correo ? ` · ${c.correo}` : ''}`
          : 'Selecciona un cliente registrado para vincular la venta y su recibo.';
      };

      const poblarClientesVenta = (seleccionarId = selCli.value || clienteIdInicial) => {
        const textoRaw = buscarCli.value.trim();
        const { todos, filtrados, palabras } = filtrarClientesSelector(clientes, textoRaw);
        selCli.replaceChildren();

        if (palabras.length) {
          estadoBusquedaCli.hidden = false;
          estadoBusquedaCli.textContent = filtrados.length === 0
            ? `Sin coincidencias para «${textoRaw}».`
            : filtrados.length === 1
              ? `1 coincidencia de ${todos.length} clientes.`
              : `${filtrados.length} coincidencias de ${todos.length} clientes.`;
        } else {
          estadoBusquedaCli.hidden = true;
          estadoBusquedaCli.textContent = '';
        }

        if (!filtrados.length) {
          const vacio = this.elemento('option', '', 'Sin coincidencias para esta búsqueda');
          vacio.value = '';
          selCli.append(vacio);
          selCli.value = '';
          actualizarResumenCli();
          return;
        }
        if (!palabras.length) {
          const ph = this.elemento('option', '', '— Selecciona un cliente registrado —');
          ph.value = '';
          selCli.append(ph);
        }
        for (const c of filtrados) {
          const o = this.elemento('option', '', `${c.nombre}${c.empresa ? ` · ${c.empresa}` : ''}${c.telefono ? ` · ${c.telefono}` : ' · Sin teléfono'}`);
          o.value = String(c.id);
          selCli.append(o);
        }
        if (seleccionarId && filtrados.some(c => String(c.id) === String(seleccionarId))) {
          selCli.value = String(seleccionarId);
        } else if (palabras.length) {
          selCli.value = String(filtrados[0].id);
        } else {
          selCli.value = '';
        }
        actualizarResumenCli();
      };
      poblarClientesVenta(clienteIdInicial);
      buscarCli.oninput = () => poblarClientesVenta(selCli.value);
      selCli.addEventListener('change', actualizarResumenCli);

      const fechaCompra = this.campo(caja, 'fecha_compra', 'Fecha de compra *', 'date', hoyIso);
      fechaCompra.required = true;
      const nit = this.campo(caja, 'cliente_nit', 'NIT del cliente (opcional)', 'text', '');
      nit.maxLength = 40;
      const divisa = this.campo(caja, 'moneda', 'Moneda *', 'select', 'GTQ', [['GTQ', 'Quetzales (GTQ)'], ['USD', 'Dólares (USD)']]);
      const tipoCambio = this.campo(caja, 'tipo_cambio', 'Tipo de cambio GTQ por USD', 'number', '');
      Object.assign(tipoCambio, { min: '0.01', step: '0.0001', placeholder: 'Ej. 7.70', disabled: true });
      const fechaAcordada = this.campo(caja, 'fecha_pago_acordada', 'Fecha acordada de pago (opcional)', 'date', '');

      const avisoMoneda = this.elemento('p', 'alerta-comercial ancho-completo');
      avisoMoneda.hidden = true;
      caja.append(avisoMoneda);

      // Selector rápido de maquinaria del catálogo + concepto personalizado
      const bloqueMaq = this.elemento('div', 'ancho-completo panel-nuevo-cliente');
      bloqueMaq.append(this.elemento('strong', '', 'Maquinaria de la compra'));
      const buscarMaq = this.elemento('input');
      buscarMaq.type = 'search'; buscarMaq.placeholder = 'Buscar máquina del catálogo por nombre, marca, músculo o serie…';
      const listaCat = this.elemento('div', 'catalogo-selector-lista');
      const listaSel = this.elemento('div', 'partidas-venta-directa');
      const resumenBox = this.elemento('div', 'resumen-financiero');
      resumenBox.setAttribute('aria-live', 'polite');

      let anticipo = null;
      let medioAnt = null;
      let refAnt = null;
      let boAnt = null;
      let bdAnt = null;
      let pPrePers = null;

      const totalCentavos = () => partidas.reduce((s, it) => {
        const precioNum = Number(it.precio);
        const cantNum = Number(it.cantidad);
        if (!Number.isFinite(precioNum) || precioNum <= 0 || !Number.isFinite(cantNum) || cantNum <= 0) return s;
        return s + Math.round(precioNum * 100) * Math.trunc(cantNum);
      }, 0);

      const actualizarEtiquetaCampo = (input, texto) => {
        const lbl = input?.closest?.('label');
        const nodoTexto = lbl && [...lbl.childNodes].find(n => n.nodeType === 3 && n.textContent.trim());
        if (nodoTexto) nodoTexto.textContent = texto;
      };

      const mostrarAvisoMoneda = texto => {
        avisoMoneda.textContent = texto || '';
        avisoMoneda.hidden = !texto;
      };

      const sincronizarCamposAnticipo = () => {
        if (!anticipo || !medioAnt) return;
        const val = Number(anticipo.value || 0);
        const hayAnt = Number.isFinite(val) && Math.round(val * 100) > 0;
        for (const el of [medioAnt, refAnt, boAnt, bdAnt]) if (el) el.disabled = !hayAnt;
      };

      const recalcular = () => {
        sincronizarCamposAnticipo();
        resumenBox.replaceChildren();
        const totCent = totalCentavos();
        const tot = totCent / 100;
        const rawAnt = String(anticipo?.value ?? '').trim();
        const valAnt = rawAnt === '' ? 0 : Number(rawAnt);
        const antCent = Number.isFinite(valAnt) ? Math.round(valAnt * 100) : NaN;
        const p1 = this.elemento('p'); p1.append(this.elemento('span', '', `Equipos agregados: ${partidas.length}`), this.elemento('span', 'tabular', `${partidas.reduce((s, i) => s + Math.max(0, Number(i.cantidad || 0)), 0)} uds.`));
        const pTot = this.elemento('p'); pTot.append(this.elemento('span', '', 'Total de compra'), this.elemento('span', 'tabular', moneda(tot, divisa.value)));
        resumenBox.append(p1, pTot);
        if (divisa.value === 'USD' && esTasaValida(tipoCambio.value)) {
          const pTc = this.elemento('p');
          pTc.append(this.elemento('span', '', 'Tipo de cambio aplicado'), this.elemento('span', 'tabular', `Q ${tipoCambio.value.trim()} / USD`));
          resumenBox.append(pTc);
        }
        const pendientesPrecio = partidas.filter(it => !esImporteValido(it.precio)).length;
        if (pendientesPrecio > 0) {
          resumenBox.append(this.elemento('p', 'texto-error', `${pendientesPrecio} equipo(s) sin precio válido en ${divisa.value}.`));
        }
        if (!Number.isFinite(antCent) || antCent < 0) {
          resumenBox.append(this.elemento('p', 'texto-error', 'El anticipo no puede ser negativo.'));
          return;
        }
        if (totCent > 0 && antCent > totCent) {
          resumenBox.append(this.elemento('p', 'texto-error', `El anticipo (${moneda(valAnt, divisa.value)}) supera el total de compra (${moneda(tot, divisa.value)}).`));
          return;
        }
        if (antCent > 0) {
          const pAnt = this.elemento('p');
          pAnt.append(this.elemento('span', '', 'Anticipo inicial'), this.elemento('span', 'tabular texto-exito', moneda(antCent / 100, divisa.value)));
          resumenBox.append(pAnt);
        }
        const saldo = Math.max(0, totCent - Math.max(0, antCent)) / 100;
        const st = this.elemento('strong');
        st.append(
          this.elemento('span', '', totCent > 0 && saldo === 0 ? 'Saldo pendiente · LIQUIDADO' : 'Saldo pendiente'),
          this.elemento('span', 'tabular', moneda(saldo, divisa.value))
        );
        resumenBox.append(st);
      };

      const renderPartidas = () => {
        listaSel.replaceChildren();
        if (!partidas.length) {
          listaSel.append(this.elemento('p', 'ayuda', 'Agrega al menos una máquina del catálogo o un concepto personalizado.'));
        }
        partidas.forEach((it, idx) => {
          const fila = this.elemento('div', 'partida-cotizacion');
          const pNom = this.elemento('p');
          const refGtq = divisa.value === 'USD' && it.precioGtqCatalogo != null
            ? ` · Ref. catálogo: ${moneda(it.precioGtqCatalogo, 'GTQ')}`
            : '';
          pNom.append(
            this.elemento('strong', '', it.nombre),
            this.elemento('span', 'ayuda', `${it.marca ? ` · ${it.marca}` : ''}${refGtq}`)
          );
          const inCant = this.campo(fila, `c_${idx}`, 'Cantidad', 'number', it.cantidad);
          Object.assign(inCant, { min: 1, max: it.stockMax || 999, step: 1 });
          inCant.oninput = () => { it.cantidad = inCant.value; recalcular(); };
          const inPrecio = this.campo(fila, `p_${idx}`, `Precio unitario (${divisa.value === 'USD' ? 'USD' : 'Q'})`, 'number', it.precio);
          Object.assign(inPrecio, { min: '0.01', step: '0.01', placeholder: divisa.value === 'USD' ? 'Precio en USD' : 'Precio en Q' });
          inPrecio.oninput = () => {
            it.precio = inPrecio.value.trim();
            it.precioEditadoManual = true;
            recalcular();
          };
          it._inCant = inCant;
          it._inPrecio = inPrecio;
          const btnQ = this.boton('Quitar', () => { partidas.splice(idx, 1); renderPartidas(); }, 'secundario btn-compacto');
          fila.prepend(pNom);
          fila.append(btnQ);
          listaSel.append(fila);
        });
        recalcular();
      };

      const renderCatalogo = () => {
        listaCat.replaceChildren();
        const palabras = normalizarBusqueda(buscarMaq.value).split(' ').filter(Boolean);
        const disponiblesTodos = (this.productos || [])
          .filter(p => Number(p.existencias) > 0 && (!palabras.length || (() => {
            const contenido = textoBusquedaProducto(p);
            return palabras.every(pal => contenido.includes(pal));
          })()))
          .slice()
          .sort((a, b) => prioridadCatalogo(a) - prioridadCatalogo(b));
        const disponibles = disponiblesTodos.slice(0, 20);
        if (!disponibles.length) {
          listaCat.append(this.elemento('p', 'ayuda', 'No se encontraron máquinas con existencias para esa búsqueda.'));
          return;
        }
        for (const p of disponibles) {
          const item = this.elemento('div', 'catalogo-selector-item');
          const info = this.elemento('div', 'catalogo-selector-info');
          const pv = precioProducto(p);
          info.append(
            this.elemento('strong', '', p.nombre),
            this.elemento('span', 'ayuda', `${p.marca} · ${p.existencias} disp. · ${pv != null ? moneda(pv) : 'Precio a definir'}`)
          );
          item.append(info, this.boton('+ Agregar', () => {
            const ya = partidas.find(x => x.producto_id != null && String(x.producto_id) === String(p.id));
            if (ya) {
              ya.cantidad = String(Math.min(Number(p.existencias), Math.max(1, Number(ya.cantidad) || 0) + 1));
            } else {
              const precioConvertido = precioCatalogoEnMoneda(pv, divisa.value, tipoCambio.value);
              partidas.push({
                producto_id: p.id,
                nombre: p.nombre,
                marca: p.marca,
                cantidad: '1',
                precio: precioConvertido,
                precioGtqCatalogo: pv != null ? Number(pv) : null,
                precioEditadoManual: false,
                stockMax: Number(p.existencias)
              });
              if (divisa.value === 'USD' && pv != null && !precioConvertido) {
                mostrarAvisoMoneda('Indica el tipo de cambio GTQ por USD para convertir automáticamente los precios del catálogo, o escribe el precio en USD manualmente.');
                enfocarCampo(tipoCambio);
              }
            }
            renderPartidas();
          }, 'secundario btn-compacto'));
          listaCat.append(item);
        }
        if (disponiblesTodos.length > 20) {
          listaCat.append(this.elemento('p', 'ayuda', `Mostrando 20 de ${disponiblesTodos.length} máquinas con existencias · usa el buscador para encontrar otras.`));
        }
      };

      const aplicarCambioMoneda = () => {
        const esUsd = divisa.value === 'USD';
        tipoCambio.disabled = !esUsd;
        actualizarEtiquetaCampo(pPrePers, `Precio unitario (${esUsd ? 'USD' : 'Q'})`);
        actualizarEtiquetaCampo(anticipo, `Anticipo inicial (${esUsd ? 'USD' : 'Q'}, opcional)`);
        if (!esUsd) {
          tipoCambio.value = '';
          let hayPersonalizados = false;
          for (const it of partidas) {
            if (!it.precioEditadoManual && it.precioGtqCatalogo != null) {
              it.precio = precioCatalogoEnMoneda(it.precioGtqCatalogo, 'GTQ');
            } else {
              hayPersonalizados = true;
            }
          }
          mostrarAvisoMoneda(hayPersonalizados ? 'Cambiaste la moneda a GTQ: revisa los precios personalizados y el anticipo antes de confirmar.' : '');
        } else {
          const hayTasa = esTasaValida(tipoCambio.value);
          let hayPersonalizados = false;
          let faltanPrecios = false;
          for (const it of partidas) {
            if (!it.precioEditadoManual && it.precioGtqCatalogo != null) {
              it.precio = hayTasa ? precioCatalogoEnMoneda(it.precioGtqCatalogo, 'USD', tipoCambio.value) : '';
              if (!hayTasa) faltanPrecios = true;
            } else {
              hayPersonalizados = true;
            }
          }
          if (!hayTasa) {
            mostrarAvisoMoneda(faltanPrecios
              ? 'Indica el tipo de cambio GTQ por USD para convertir los precios del catálogo (no se usarán valores en quetzales como dólares).'
              : 'Indica el tipo de cambio GTQ por USD para registrar la venta en dólares.');
            enfocarCampo(tipoCambio);
          } else if (hayPersonalizados) {
            mostrarAvisoMoneda('Moneda USD activa: verifica que los precios personalizados y el anticipo estén expresados en USD.');
          } else {
            mostrarAvisoMoneda('');
          }
        }
        renderPartidas();
      };

      buscarMaq.oninput = renderCatalogo;
      divisa.onchange = aplicarCambioMoneda;
      tipoCambio.oninput = () => {
        if (divisa.value !== 'USD') return;
        const hayTasa = esTasaValida(tipoCambio.value);
        for (const it of partidas) {
          if (!it.precioEditadoManual && it.precioGtqCatalogo != null) {
            it.precio = hayTasa ? precioCatalogoEnMoneda(it.precioGtqCatalogo, 'USD', tipoCambio.value) : '';
          }
        }
        mostrarAvisoMoneda(hayTasa ? '' : 'Indica un tipo de cambio válido GTQ por USD (ej. 7.70).');
        renderPartidas();
      };

      const detPers = this.elemento('details', 'filtros-adicionales');
      detPers.append(this.elemento('summary', '', '+ Agregar equipo bajo pedido (concepto personalizado)'));
      const boxPers = this.elemento('div', 'form-item-personalizado');
      const pNomPers = this.campo(boxPers, 'pers_nom', 'Nombre de la máquina', 'text', ''); pNomPers.maxLength = 160;
      const pMarPers = this.campo(boxPers, 'pers_mar', 'Marca', 'text', 'Bajo pedido'); pMarPers.maxLength = 100;
      pPrePers = this.campo(boxPers, 'pers_pre', 'Precio unitario (Q)', 'number', ''); Object.assign(pPrePers, { min: '0.01', step: '0.01' });
      const inputsPers = [pNomPers, pMarPers, pPrePers];
      const syncPers = () => { for (const inp of inputsPers) inp.disabled = !detPers.open; };
      detPers.addEventListener('toggle', syncPers);
      syncPers();

      const btnAddPers = this.boton('Agregar a la compra', () => {
        const nom = pNomPers.value.trim();
        const preRaw = pPrePers.value.trim();
        if (!nom) { this.notificar('Indica el nombre del equipo personalizado.', true); enfocarCampo(pNomPers); return; }
        if (!esImporteValido(preRaw)) { this.notificar('Indica un precio válido mayor a cero (hasta dos decimales).', true); enfocarCampo(pPrePers); return; }
        partidas.push({
          producto_id: null,
          nombre: nom,
          marca: pMarPers.value.trim() || 'Bajo pedido',
          cantidad: '1',
          precio: Number(preRaw).toFixed(2),
          precioGtqCatalogo: null,
          precioEditadoManual: true
        });
        pNomPers.value = ''; pPrePers.value = ''; detPers.open = false; syncPers();
        renderPartidas();
      }, 'secundario btn-compacto');
      for (const inp of inputsPers) {
        inp.addEventListener('keydown', e => {
          if (e.key === 'Enter') { e.preventDefault(); btnAddPers.click(); }
        });
      }
      boxPers.append(btnAddPers);
      detPers.append(boxPers);

      bloqueMaq.append(buscarMaq, listaCat, detPers, listaSel);
      caja.append(bloqueMaq);
      renderCatalogo();

      // Anticipo inicial opcional (vinculado en vivo con el resumen financiero)
      anticipo = this.campo(caja, 'anticipo', 'Anticipo inicial (Q, opcional)', 'number', 0);
      Object.assign(anticipo, { min: 0, step: '0.01' });
      anticipo.addEventListener('input', recalcular);
      medioAnt = this.campo(caja, 'medio_anticipo', 'Método del anticipo', 'select', METODOS_PAGO[0], METODOS_PAGO.map(x => [x, x]));
      refAnt = this.campo(caja, 'referencia_anticipo', 'Referencia del anticipo', 'text', '');
      refAnt.maxLength = 200;
      boAnt = this.campo(caja, 'banco_origen', 'Banco origen', 'text', '');
      bdAnt = this.campo(caja, 'banco_destino', 'Banco destino (FitGear)', 'text', '');
      const cond = this.campo(caja, 'condiciones', 'Condiciones comerciales / acuerdos', 'textarea', '');
      cond.maxLength = 5000; cond.rows = 2; cond.closest('label').classList.add('ancho-completo');

      resumenBox.classList.add('ancho-completo');
      caja.append(resumenBox);
      renderPartidas();

      const lblPdf = this.elemento('label', 'check-label ancho-completo');
      const chkPdf = this.elemento('input'); chkPdf.type = 'checkbox'; chkPdf.checked = true;
      lblPdf.append(chkPdf, document.createTextNode(' Emitir y descargar recibo PDF inicial (v1) al confirmar'));
      caja.append(lblPdf);

      return () => {
        const cid = Number(selCli.value);
        if (!cid) { enfocarCampo(selCli); throw new Error('Selecciona un cliente registrado válido.'); }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaCompra.value)) { enfocarCampo(fechaCompra); throw new Error('Indica una fecha de compra válida.'); }
        if (divisa.value === 'USD' && !esTasaValida(tipoCambio.value)) {
          enfocarCampo(tipoCambio);
          throw new Error('Indica un tipo de cambio válido (GTQ por USD) para una venta en USD.');
        }
        if (!partidas.length) { enfocarCampo(buscarMaq); throw new Error('Agrega al menos una máquina a la compra.'); }
        if (partidas.length > 20) throw new Error('Máximo veinte equipos por venta directa.');
        for (const it of partidas) {
          const cantRaw = String(it.cantidad ?? '').trim();
          const cant = Number(cantRaw);
          const maxCant = it.stockMax || 999;
          if (!/^\d{1,3}$/.test(cantRaw) || cant < 1 || cant > maxCant) {
            enfocarCampo(it._inCant);
            throw new Error(it.stockMax
              ? `Cantidad inválida para «${it.nombre}» (disponibles en stock: ${it.stockMax}).`
              : `Indica una cantidad entera entre 1 y 999 para «${it.nombre}».`);
          }
          if (!esImporteValido(it.precio)) {
            enfocarCampo(it._inPrecio);
            throw new Error(`Completa un precio unitario válido en ${divisa.value} para «${it.nombre}».`);
          }
        }
        const totCent = totalCentavos();
        const rawAnt = String(anticipo.value ?? '').trim() || '0';
        if (!/^\d{1,10}(\.\d{1,2})?$/.test(rawAnt)) {
          enfocarCampo(anticipo);
          throw new Error('El anticipo inicial debe ser un importe positivo con hasta dos decimales.');
        }
        const antVal = Number(rawAnt);
        const antCent = Math.round(antVal * 100);
        if (!Number.isFinite(antVal) || antCent < 0 || antCent > totCent) {
          enfocarCampo(anticipo);
          throw new Error('El anticipo inicial no puede ser negativo ni superar el total de compra.');
        }
        const base = {
          cliente_id: cid,
          cliente_nit: nit.value.trim(),
          fecha_compra: fechaCompra.value,
          fecha_pago_acordada: fechaAcordada.value || null,
          moneda: divisa.value,
          tipo_cambio: divisa.value === 'USD' ? tipoCambio.value.trim() : null,
          condiciones: cond.value.trim(),
          anticipo: (antCent / 100).toFixed(2),
          medio_anticipo: antCent > 0 ? medioAnt.value : '',
          referencia_anticipo: antCent > 0 ? refAnt.value.trim() : '',
          banco_origen: antCent > 0 ? boAnt.value.trim() : '',
          banco_destino: antCent > 0 ? bdAnt.value.trim() : '',
          items: partidas.map(it => ({
            producto_id: it.producto_id,
            nombre: it.nombre,
            marca: it.marca,
            cantidad: Number(it.cantidad),
            precio: Number(it.precio).toFixed(2)
          }))
        };
        const huella = JSON.stringify(base);
        if (ultimaHuella !== huella) { clave = crypto.randomUUID(); ultimaHuella = huella; }
        return { ...base, clave, emitirRecibo: chkPdf.checked };
      };
    }, datos => this.onComercial('venta-directa', datos), { clase: 'drawer-modal ancho-medio', etiqueta: 'VENTA DIRECTA', textoGuardar: 'Confirmar venta directa' });
  }

  formAgregarMaquinariaVenta(venta, res) {
    let clave = crypto.randomUUID();
    let ultimaHuella = null;
    const partidas = [];
    const tcVenta = venta.tipo_cambio || venta.finanzas?.tipo_cambio || null;
    const esImporteValido = v => /^\d{1,10}(\.\d{1,2})?$/.test(String(v ?? '').trim()) && Number(v) > 0;

    this.formulario(`Agregar maquinaria · ${res.folio}`, (caja, form) => {
      form.noValidate = true;
      form.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target?.tagName === 'INPUT' && !e.target.closest?.('.form-item-personalizado')) {
          e.preventDefault();
        }
      });
      const enfocarCampo = campo => {
        if (!campo) return;
        const det = campo.closest?.('details');
        if (det) det.open = true;
        campo.classList?.add('campo-error');
        campo.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        campo.focus?.();
        const limpiar = () => campo.classList?.remove('campo-error');
        campo.addEventListener?.('input', limpiar, { once: true });
        campo.addEventListener?.('change', limpiar, { once: true });
      };

      caja.append(this.elemento('p', 'ancho-completo ayuda', `Total actual: ${moneda(res.total, res.moneda)} · Abonos conservados: ${moneda(res.abonado, res.moneda)}. Solo se descontará stock de las nuevas máquinas agregadas; los recibos anteriores permanecerán intactos.`));
      if (res.moneda === 'USD') {
        caja.append(this.elemento('p', 'alerta-comercial ancho-completo', tcVenta
          ? `Esta compra está en USD (tipo de cambio Q ${tcVenta} / USD). Al agregar equipos del catálogo, su precio en quetzales se convertirá automáticamente a USD.`
          : 'Esta compra está en USD sin tipo de cambio guardado. Al agregar equipos del catálogo deberás ingresar el precio en USD manualmente (no se copiarán precios en quetzales).'));
      }

      const motivo = this.campo(caja, 'motivo', 'Motivo o detalle de la ampliación *', 'text', 'Cliente agregó maquinaria adicional a la compra');
      motivo.required = true; motivo.maxLength = 1000;
      motivo.closest('label').classList.add('ancho-completo');

      const bloque = this.elemento('div', 'ancho-completo panel-nuevo-cliente');
      const buscar = this.elemento('input'); buscar.type = 'search'; buscar.placeholder = 'Buscar máquina del catálogo por nombre, marca, músculo o serie…';
      const listaCat = this.elemento('div', 'catalogo-selector-lista');
      const listaSel = this.elemento('div', 'partidas-venta-directa');
      const resumenBox = this.elemento('div', 'resumen-financiero');
      resumenBox.setAttribute('aria-live', 'polite');

      const recalcular = () => {
        resumenBox.replaceChildren();
        const extraCent = partidas.reduce((s, it) => {
          const p = Number(it.precio);
          const c = Number(it.cantidad);
          if (!Number.isFinite(p) || p <= 0 || !Number.isFinite(c) || c <= 0) return s;
          return s + Math.round(p * 100) * Math.trunc(c);
        }, 0);
        const extra = extraCent / 100;
        const nuevoTotal = Math.round((res.total + extra) * 100) / 100;
        const nuevoSaldo = Math.max(0, Math.round((nuevoTotal - res.abonado) * 100) / 100);
        const p1 = this.elemento('p'); p1.append(this.elemento('span', '', 'Monto agregado'), this.elemento('span', 'tabular', `+${moneda(extra, res.moneda)}`));
        const p2 = this.elemento('p'); p2.append(this.elemento('span', '', 'Nuevo total de compra'), this.elemento('span', 'tabular', moneda(nuevoTotal, res.moneda)));
        const st = this.elemento('strong'); st.append(this.elemento('span', '', 'Nuevo saldo pendiente'), this.elemento('span', 'tabular', moneda(nuevoSaldo, res.moneda)));
        resumenBox.append(p1, p2, st);
        const faltan = partidas.filter(it => !esImporteValido(it.precio)).length;
        if (faltan > 0) {
          resumenBox.append(this.elemento('p', 'texto-error', `${faltan} equipo(s) sin precio válido en ${res.moneda}.`));
        }
      };

      const renderPartidas = () => {
        listaSel.replaceChildren();
        if (!partidas.length) listaSel.append(this.elemento('p', 'ayuda', 'Selecciona las máquinas adicionales a incorporar.'));
        partidas.forEach((it, idx) => {
          const fila = this.elemento('div', 'partida-cotizacion');
          const refGtq = res.moneda === 'USD' && it.precioGtqCatalogo != null
            ? ` · Ref. catálogo: ${moneda(it.precioGtqCatalogo, 'GTQ')}${tcVenta ? ` (TC Q ${tcVenta}/USD)` : ' · ingresa precio en USD'}`
            : '';
          const pNom = this.elemento('p');
          pNom.append(
            this.elemento('strong', '', it.nombre),
            this.elemento('span', 'ayuda', `${it.marca ? ` · ${it.marca}` : ''}${refGtq}`)
          );
          const inCant = this.campo(fila, `ac_${idx}`, 'Cantidad', 'number', it.cantidad);
          Object.assign(inCant, { min: 1, max: it.stockMax || 999, step: 1 });
          inCant.oninput = () => { it.cantidad = inCant.value; recalcular(); };
          const inPrecio = this.campo(fila, `ap_${idx}`, `Precio (${res.moneda === 'USD' ? 'USD' : 'Q'})`, 'number', it.precio);
          Object.assign(inPrecio, { min: '0.01', step: '0.01', placeholder: res.moneda === 'USD' ? 'Precio en USD' : 'Precio en Q' });
          inPrecio.oninput = () => { it.precio = inPrecio.value.trim(); recalcular(); };
          it._inCant = inCant;
          it._inPrecio = inPrecio;
          fila.prepend(pNom);
          fila.append(this.boton('Quitar', () => { partidas.splice(idx, 1); renderPartidas(); }, 'secundario btn-compacto'));
          listaSel.append(fila);
        });
        recalcular();
      };

      const renderCatalogo = () => {
        listaCat.replaceChildren();
        const palabras = normalizarBusqueda(buscar.value).split(' ').filter(Boolean);
        const disponiblesTodos = (this.productos || [])
          .filter(p => Number(p.existencias) > 0 && (!palabras.length || (() => {
            const contenido = textoBusquedaProducto(p);
            return palabras.every(pal => contenido.includes(pal));
          })()))
          .slice()
          .sort((a, b) => prioridadCatalogo(a) - prioridadCatalogo(b));
        const disponibles = disponiblesTodos.slice(0, 18);
        if (!disponibles.length) {
          listaCat.append(this.elemento('p', 'ayuda', 'No se encontraron máquinas con existencias para esa búsqueda.'));
          return;
        }
        for (const p of disponibles) {
          const item = this.elemento('div', 'catalogo-selector-item');
          const info = this.elemento('div', 'catalogo-selector-info');
          const pv = precioProducto(p);
          info.append(this.elemento('strong', '', p.nombre), this.elemento('span', 'ayuda', `${p.marca} · ${p.existencias} disp. · ${pv != null ? moneda(pv) : 'Precio a definir'}`));
          item.append(info, this.boton('+ Agregar', () => {
            const ya = partidas.find(x => x.producto_id != null && String(x.producto_id) === String(p.id));
            if (ya) {
              ya.cantidad = String(Math.min(Number(p.existencias), Math.max(1, Number(ya.cantidad) || 0) + 1));
            } else {
              const precioConvertido = precioCatalogoEnMoneda(pv, res.moneda, tcVenta);
              partidas.push({
                producto_id: p.id,
                nombre: p.nombre,
                marca: p.marca,
                cantidad: '1',
                precio: precioConvertido,
                precioGtqCatalogo: pv != null ? Number(pv) : null,
                stockMax: Number(p.existencias)
              });
            }
            renderPartidas();
          }, 'secundario btn-compacto'));
          listaCat.append(item);
        }
      };
      buscar.oninput = renderCatalogo;

      const detPers = this.elemento('details', 'filtros-adicionales');
      detPers.append(this.elemento('summary', '', '+ Agregar equipo bajo pedido (concepto personalizado)'));
      const boxPers = this.elemento('div', 'form-item-personalizado');
      const pNomPers = this.campo(boxPers, 'apers_nom', 'Nombre del equipo adicional', 'text', ''); pNomPers.maxLength = 160;
      const pMarPers = this.campo(boxPers, 'apers_mar', 'Marca', 'text', 'Bajo pedido'); pMarPers.maxLength = 100;
      const pPrePers = this.campo(boxPers, 'apers_pre', `Precio unitario (${res.moneda === 'USD' ? 'USD' : 'Q'})`, 'number', ''); Object.assign(pPrePers, { min: '0.01', step: '0.01' });
      const inputsPers = [pNomPers, pMarPers, pPrePers];
      const syncPers = () => { for (const inp of inputsPers) inp.disabled = !detPers.open; };
      detPers.addEventListener('toggle', syncPers);
      syncPers();

      const btnAddPers = this.boton('Agregar a la ampliación', () => {
        const nom = pNomPers.value.trim();
        const preRaw = pPrePers.value.trim();
        if (!nom) { this.notificar('Indica el nombre del equipo adicional.', true); enfocarCampo(pNomPers); return; }
        if (!esImporteValido(preRaw)) { this.notificar('Indica un precio válido mayor a cero (hasta dos decimales).', true); enfocarCampo(pPrePers); return; }
        partidas.push({
          producto_id: null,
          nombre: nom,
          marca: pMarPers.value.trim() || 'Bajo pedido',
          cantidad: '1',
          precio: Number(preRaw).toFixed(2),
          precioGtqCatalogo: null
        });
        pNomPers.value = ''; pPrePers.value = ''; detPers.open = false; syncPers();
        renderPartidas();
      }, 'secundario btn-compacto');
      for (const inp of inputsPers) {
        inp.addEventListener('keydown', e => {
          if (e.key === 'Enter') { e.preventDefault(); btnAddPers.click(); }
        });
      }
      boxPers.append(btnAddPers);
      detPers.append(boxPers);

      bloque.append(buscar, listaCat, detPers, listaSel, resumenBox);
      caja.append(bloque);
      renderCatalogo();
      renderPartidas();

      const lblPdf = this.elemento('label', 'check-label ancho-completo');
      const chkPdf = this.elemento('input'); chkPdf.type = 'checkbox'; chkPdf.checked = true;
      lblPdf.append(chkPdf, document.createTextNode(' Emitir y descargar nueva versión del recibo PDF tras ampliar'));
      caja.append(lblPdf);

      return () => {
        const mot = motivo.value.trim();
        if (mot.length < 3 || mot.length > 1000) { enfocarCampo(motivo); throw new Error('Indica el motivo de la ampliación (entre 3 y 1000 caracteres).'); }
        if (!partidas.length) { enfocarCampo(buscar); throw new Error('Agrega al menos un equipo adicional.'); }
        if (partidas.length > 20) throw new Error('Máximo veinte equipos adicionales por ampliación.');
        for (const it of partidas) {
          const cantRaw = String(it.cantidad ?? '').trim();
          const cant = Number(cantRaw);
          const maxCant = it.stockMax || 999;
          if (!/^\d{1,3}$/.test(cantRaw) || cant < 1 || cant > maxCant) {
            enfocarCampo(it._inCant);
            throw new Error(it.stockMax
              ? `Cantidad inválida para «${it.nombre}» (disponibles en stock: ${it.stockMax}).`
              : `Indica una cantidad entera entre 1 y 999 para «${it.nombre}».`);
          }
          if (!esImporteValido(it.precio)) {
            enfocarCampo(it._inPrecio);
            throw new Error(`Completa un precio válido en ${res.moneda} para «${it.nombre}».`);
          }
        }
        const base = {
          venta_id: venta.id,
          motivo: mot,
          items: partidas.map(it => ({
            producto_id: it.producto_id, nombre: it.nombre, marca: it.marca,
            cantidad: Number(it.cantidad), precio: Number(it.precio).toFixed(2)
          }))
        };
        const huella = JSON.stringify(base);
        if (ultimaHuella !== huella) { clave = crypto.randomUUID(); ultimaHuella = huella; }
        return { ...base, clave, emitirRecibo: chkPdf.checked };
      };
    }, datos => this.onComercial('agregar-items-venta', datos), { clase: 'drawer-modal ancho-medio', etiqueta: 'AMPLIAR COMPRA', textoGuardar: 'Guardar ampliación' });
  }

  abrirExpedienteVenta(ventaId, existente = null) {
    const v = (this.comercial?.ventas || []).find(x => String(x.id) === String(ventaId));
    if (!v) return;
    const pagosTodos = this.comercial?.pagos || [];
    const res = resumenFinancieroVenta(v, pagosTodos);
    const recibos = (this.comercial?.venta_recibos || [])
      .filter(r => String(r.venta_id) === String(v.id))
      .slice()
      .sort((a, b) => (Number(b.version || 0) - Number(a.version || 0)) || (Number(b.id || 0) - Number(a.id || 0)));
    const mods = (this.comercial?.venta_modificaciones || []).filter(m => String(m.venta_id) === String(v.id));
    const cli = this.cliente(v.cliente_id);
    const cliDatos = { ...(cli || {}), ...(v.cliente_datos || {}) };

    const modal = existente
      ? { contenido: existente }
      : this.abrirDialogo(`${res.folio} · ${cliDatos.nombre || 'Cliente'}`, { clase: 'drawer-modal ancho-medio', etiqueta: 'EXPEDIENTE DE COMPRA' });
    const { contenido } = modal;
    if (modal.dialogo) modal.dialogo.dataset.expedienteVenta = String(v.id);
    contenido.replaceChildren();

    const badgeFinClase = { liquidado: 'b-ok', pago_parcial: 'b-res', pendiente_pago: 'b-pend' };
    const badgeEntClase = { entregada: 'b-ok', entrega_parcial: 'b-dorado', pendiente: 'b-rev', en_preparacion: 'b-rev', enviada: 'b-dorado' };
    const bloques = this.elemento('div', 'expediente-bloques');

    // === BLOQUE 1: INFORMACIÓN DEL CLIENTE ===
    const b1 = this.elemento('section', 'expediente-bloque');
    const c1 = this.elemento('div', 'expediente-bloque-cabeza');
    c1.append(this.elemento('h3', '', '1. Información del cliente'));
    if (cli) {
      c1.append(this.boton('Ver ficha CRM', () => this.fichaCliente(cli), 'secundario btn-compacto'));
    }
    b1.append(c1, this.metadatos([
      ['Cliente', cliDatos.nombre || '—'],
      ['Empresa / gimnasio', cliDatos.empresa || '—'],
      ['Teléfono', cliDatos.telefono || '—'],
      ['Correo', cliDatos.correo || '—'],
      ['NIT', v.cliente_nit || cliDatos.nit || '—'],
      ['Fecha de compra', v.fecha_compra || fecha(v.creado_en)],
      ['Origen', v.cotizacion_id ? `Cotización #${v.cotizacion_id}` : 'Venta directa']
    ], 'datos-ficha'));
    bloques.append(b1);

    // === BLOQUE 2: MAQUINARIA COMPRADA ===
    const b2 = this.elemento('section', 'expediente-bloque');
    const c2 = this.elemento('div', 'expediente-bloque-cabeza');
    c2.append(
      this.elemento('h3', '', `2. Maquinaria comprada (${(v.items || []).length})`),
      this.boton('+ Agregar maquinaria', () => this.formAgregarMaquinariaVenta(v, res), 'secundario btn-compacto')
    );
    b2.append(c2);

    const tablaMaqWrap = this.elemento('div', 'tabla-pagos-wrap');
    const tablaMaq = this.elemento('table', 'tabla-pagos tabla-responsiva');
    const thMaq = this.elemento('thead');
    const trHM = this.elemento('tr');
    for (const h of ['Cant.', 'Maquinaria', 'Precio unitario', 'Subtotal']) trHM.append(this.elemento('th', '', h));
    thMaq.append(trHM);
    const tbMaq = this.elemento('tbody');
    for (const it of v.items || []) {
      const tr = this.elemento('tr');
      const tdCant = this.elemento('td', 'tabular', String(it.cantidad || 1));
      tdCant.dataset.label = 'Cantidad';
      const tdNom = this.elemento('td', 'celda-principal');
      tdNom.dataset.label = 'Maquinaria';
      tdNom.append(this.elemento('strong', '', it.nombre || 'Equipo'));
      if (it.marca) tdNom.append(this.elemento('span', 'sub-dato', it.marca));
      const unit = it.precio == null ? null : Number(it.precio);
      const sub = unit == null ? null : Number(it.cantidad || 1) * unit;
      const tdUnit = this.elemento('td', 'tabular', unit == null ? '—' : moneda(unit, res.moneda));
      tdUnit.dataset.label = 'Unitario';
      const tdSub = this.elemento('td', 'tabular', sub == null ? '—' : moneda(sub, res.moneda));
      tdSub.dataset.label = 'Subtotal';
      tr.append(tdCant, tdNom, tdUnit, tdSub);
      tbMaq.append(tr);
    }
    tablaMaq.append(thMaq, tbMaq);
    tablaMaqWrap.append(tablaMaq);
    b2.append(tablaMaqWrap);

    if (mods.length) {
      const boxMod = this.elemento('div', 'historial-bloque');
      boxMod.append(this.elemento('strong', '', `Ampliaciones registradas (${mods.length})`));
      for (const m of mods) {
        boxMod.append(this.elemento('p', 'ayuda', `${fecha(m.fecha)} · +${moneda(m.monto_agregado, res.moneda)} (Total ${moneda(m.total_anterior, res.moneda)} → ${moneda(m.total_nuevo, res.moneda)}) · ${m.motivo}`));
      }
      b2.append(boxMod);
    }
    bloques.append(b2);

    // === BLOQUE 3: RESUMEN FINANCIERO Y ENTREGA ===
    const b3 = this.elemento('section', 'expediente-bloque');
    const c3 = this.elemento('div', 'expediente-bloque-cabeza');
    const b3Badges = this.elemento('span', 'summary-badges');
    b3Badges.append(
      this.insignia(res.estado_financiero_texto, badgeFinClase[res.estado_financiero] || 'b-rev'),
      this.insignia(res.estado_entrega_texto, badgeEntClase[v.estado_entrega] || 'b-rev')
    );
    if (res.pago_acordado_estado === 'vencido') b3Badges.append(this.insignia(`Pago vencido (${v.fecha_pago_acordada})`, 'b-pend'));
    else if (res.pago_acordado_estado === 'proximo') b3Badges.append(this.insignia(`Pago próximo (${v.fecha_pago_acordada})`, 'b-res'));
    c3.append(this.elemento('h3', '', '3. Resumen financiero'), b3Badges);

    const met = this.elemento('div', 'expediente-metricas');
    for (const [et, val, cls] of [
      ['Total de compra', moneda(res.total, res.moneda), ''],
      [`Total abonado (${res.porcentaje}%)`, moneda(res.abonado, res.moneda), 'texto-exito'],
      ['Saldo pendiente', moneda(res.saldo, res.moneda), res.saldo > 0 ? 'texto-dorado' : 'texto-exito']
    ]) {
      const box = this.elemento('div', 'expediente-metrica');
      box.append(this.elemento('span', '', et), this.elemento('strong', `tabular ${cls}`.trim(), val));
      met.append(box);
    }
    const progPago = this.elemento('progress', 'barra-progreso-mini');
    progPago.max = Math.max(res.total || 1, 1);
    progPago.value = Math.min(res.abonado, progPago.max);

    const filaEntrega = this.elemento('div', 'entrega-control');
    const opcionesEntrega = [
      ['pendiente', 'Pendiente de entrega'],
      ['entrega_parcial', 'Entrega parcial'],
      ['entregada', 'Entregado']
    ];
    if (v.estado_entrega && !opcionesEntrega.some(([k]) => k === v.estado_entrega)) {
      opcionesEntrega.push([v.estado_entrega, ESTADOS_ENTREGA_VENTA[v.estado_entrega] || v.estado_entrega]);
    }
    const selEntrega = this.campo(filaEntrega, `ent_${v.id}`, 'Estado de entrega (independiente)', 'select', v.estado_entrega || 'pendiente', opcionesEntrega);
    const inFechaAcord = this.campo(filaEntrega, `fac_${v.id}`, 'Fecha acordada de pago (opcional)', 'date', v.fecha_pago_acordada || '');
    filaEntrega.append(this.boton('Guardar', () => this.onComercial('entrega', { id: v.id, estado: selEntrega.value, fecha_pago_acordada: inFechaAcord.value }), 'secundario btn-compacto'));

    b3.append(c3, met, progPago, filaEntrega);
    if (v.condiciones) b3.append(this.elemento('p', 'ayuda', `Condiciones: ${v.condiciones}`));
    bloques.append(b3);

    // === BLOQUE 4: HISTORIAL DE ABONOS ===
    const b4 = this.elemento('section', 'expediente-bloque');
    const c4 = this.elemento('div', 'expediente-bloque-cabeza');
    c4.append(this.elemento('h3', '', `4. Historial de abonos (${res.abonos_validos} válidos${res.historial.length > res.abonos_validos ? ` · ${res.historial.length - res.abonos_validos} anulados` : ''})`));
    if (res.saldo > 0) {
      c4.append(this.boton('+ Registrar abono', () => this.formAbono(v, res), 'btn-dorado btn-compacto'));
    }
    b4.append(c4);

    if (!res.historial.length) {
      b4.append(this.elemento('p', 'ayuda', 'Sin abonos registrados aún. Usa «+ Registrar abono» para anotar el primer depósito.'));
    } else {
      const tablaWrap = this.elemento('div', 'tabla-pagos-wrap');
      const tabla = this.elemento('table', 'tabla-pagos tabla-responsiva');
      const thead = this.elemento('thead');
      const trH = this.elemento('tr');
      for (const h of ['#', 'Fecha', 'Método / Banco', 'Referencia', 'Abono', 'Saldo resultante', 'Acciones']) {
        trH.append(this.elemento('th', '', h));
      }
      thead.append(trH);
      const tbody = this.elemento('tbody');
      for (const p of res.historial) {
        const tr = this.elemento('tr', p.anulado ? 'pago-anulado' : '');
        const tdOrd = this.elemento('td', '', p.anulado ? 'Anul.' : `#${p.orden}`);
        tdOrd.dataset.label = 'Pago';
        const tdFec = this.elemento('td', '', fecha(p.fecha));
        tdFec.dataset.label = 'Fecha';
        tr.append(tdOrd, tdFec);
        const tdMet = this.elemento('td');
        tdMet.dataset.label = 'Método';
        const bancos = [p.banco_origen, p.banco_destino].filter(Boolean).join(' → ');
        tdMet.append(this.elemento('strong', '', p.medio || 'Pago'));
        if (bancos) tdMet.append(this.elemento('span', 'sub-dato', bancos));
        if (p.observaciones) tdMet.append(this.elemento('span', 'sub-dato', p.observaciones));
        if (p.anulado) tdMet.append(this.elemento('span', 'sub-dato texto-error', `Anulado: ${p.motivo_anulacion || 'Sin motivo'}`));

        const tdRef = this.elemento('td');
        tdRef.dataset.label = 'Referencia';
        tdRef.append(this.elemento('span', '', p.referencia || '—'));
        if (p.comprobante_path) {
          tdRef.append(this.boton('Ver comprobante', () => this.onComercial('ver-comprobante', { ruta: p.comprobante_path }), 'enlace-admin btn-link-mini'));
        }

        const tdMonto = this.elemento('td', 'tabular', moneda(p.monto, res.moneda));
        tdMonto.dataset.label = 'Abono';
        const tdSaldo = this.elemento('td', 'tabular', `${moneda(p.saldo_anterior, res.moneda)} → ${moneda(p.saldo_posterior, res.moneda)}`);
        tdSaldo.dataset.label = 'Saldo';
        const tdAcc = this.elemento('td', 'acciones-pago celda-acciones');
        tdAcc.dataset.label = 'Acciones';
        if (!p.anulado) {
          tdAcc.append(
            this.boton('Recibo #', () => this.onComercial('emitir-recibo', { ventaId: v.id, tipo: 'individual', pagoId: p.id }), 'secundario btn-compacto'),
            this.boton('Anular', () => this.formAnularAbono(p, res), 'peligro btn-compacto')
          );
        } else {
          tdAcc.append(this.insignia('Anulado', 'b-vend'));
        }
        tr.append(tdMet, tdRef, tdMonto, tdSaldo, tdAcc);
        tbody.append(tr);
      }
      tabla.append(thead, tbody);
      tablaWrap.append(tabla);
      b4.append(tablaWrap);
    }
    bloques.append(b4);

    // === BLOQUE 5: RECIBOS EMITIDOS ===
    const b5 = this.elemento('section', 'expediente-bloque');
    const c5 = this.elemento('div', 'expediente-bloque-cabeza');
    c5.append(
      this.elemento('h3', '', `5. Recibos emitidos (${recibos.length})`),
      this.boton('Emitir nueva versión PDF', () => this.onComercial('emitir-recibo', { ventaId: v.id, tipo: 'acumulativo' }), 'btn-acento-dorado btn-compacto')
    );
    b5.append(c5);
    if (!recibos.length) {
      b5.append(this.elemento('p', 'ayuda', 'Aún no se ha generado un PDF archivado. Pulsa «Emitir nueva versión PDF» para crear v1.'));
    } else {
      const listaRec = this.elemento('div', 'lista-recibos-ver');
      for (const r of recibos) {
        const filaR = this.elemento('div', 'recibo-ver-fila');
        const infoR = this.elemento('div');
        infoR.append(
          this.elemento('strong', '', `${r.folio} · ${r.tipo === 'individual' ? 'Recibo individual' : `Acumulativo v${r.version}`}`),
          this.elemento('span', 'sub-dato', `${fecha(r.creado_en)} · Abono ${moneda(r.monto_abono, r.moneda || res.moneda)} · Saldo ${moneda(r.saldo_pendiente, r.moneda || res.moneda)}`)
        );
        filaR.append(
          infoR,
          this.boton('Descargar PDF', () => this.onComercial('descargar-recibo', { id: r.id, folio: r.folio }), 'btn-acento-dorado btn-compacto')
        );
        listaRec.append(filaR);
      }
      b5.append(listaRec);
    }
    b5.append(this.elemento('p', 'ayuda', 'Descargar o reemitir un recibo conserva el historial intacto y nunca registra un abono nuevo.'));
    bloques.append(b5);

    contenido.append(bloques);
  }

  renderVentas(lista, ventas) {
    lista.replaceChildren();
    const principal = lista.id === 'lista-ventas';
    const pagosTodos = this.comercial?.pagos || [];
    const recibosTodos = this.comercial?.venta_recibos || [];

    const enriquecidas = ventas.map(v => {
      const res = resumenFinancieroVenta(v, pagosTodos);
      const recibos = recibosTodos
        .filter(r => String(r.venta_id) === String(v.id))
        .slice()
        .sort((a, b) => (Number(b.version || 0) - Number(a.version || 0)) || (Number(b.id || 0) - Number(a.id || 0)));
      return { v, res, recibos };
    });

    if (principal) {
      const cxc = resumenCuentasPorCobrar(ventas, pagosTodos);
      const setTxt = (id, t) => { const el = document.querySelector(`#${id}`); if (el) el.textContent = t; };
      setTxt('ventas-total-saldo', formatoTotalesMoneda(cxc.saldo));
      setTxt('ventas-total-cobrado', formatoTotalesMoneda(cxc.cobrado));
      setTxt('ventas-liquidadas', String(cxc.liquidadas));

      const conteos = { '': enriquecidas.length, pendiente_pago: 0, pago_parcial: 0, pagada: 0, por_entregar: 0 };
      for (const { v, res } of enriquecidas) {
        if (res.estado_financiero === 'pendiente_pago') conteos.pendiente_pago++;
        else if (res.estado_financiero === 'pago_parcial') conteos.pago_parcial++;
        else if (res.estado_financiero === 'liquidado') conteos.pagada++;
        if (v.estado_entrega !== 'entregada') conteos.por_entregar++;
      }
      for (const b of document.querySelectorAll('[data-chip-venta]')) {
        const k = b.dataset.chipVenta;
        const base = b.dataset.baseLabel || (b.dataset.baseLabel = b.textContent.replace(/\s*\(\d+\)$/, ''));
        const n = conteos[k] ?? 0;
        b.textContent = n ? `${base} (${n})` : base;
      }
    }

    const q = principal ? (document.querySelector('#buscar-venta')?.value || '').trim().toLocaleLowerCase('es') : '';
    const chip = principal ? this.chipVentas : '';
    const visibles = enriquecidas.filter(({ v, res }) => {
      const cli = this.cliente(v.cliente_id);
      const texto = [v.id, res.folio, cli?.nombre, cli?.empresa, v.cliente_datos?.nombre, ...(v.items || []).map(i => `${i.nombre} ${i.marca || ''}`)].join(' ').toLocaleLowerCase('es');
      const okQ = !q || texto.includes(q);
      const okChip =
        !chip ||
        (chip === 'pendiente_pago' && res.estado_financiero === 'pendiente_pago') ||
        (chip === 'pago_parcial' && res.estado_financiero === 'pago_parcial') ||
        (chip === 'pagada' && res.estado_financiero === 'liquidado') ||
        (chip === 'por_entregar' && v.estado_entrega !== 'entregada');
      return okQ && okChip;
    });

    if (!visibles.length) {
      lista.append(this.elemento('p', 'ayuda', ventas.length ? 'No hay recibos ni ventas que coincidan con estos filtros.' : 'No hay ventas ni recibos registrados.'));
      return;
    }

    const badgeFinClase = { liquidado: 'b-ok', pago_parcial: 'b-res', pendiente_pago: 'b-pend' };

    const btnPdfRapido = (v, recibos) => {
      const ultimoAcum = recibos.find(r => r.tipo !== 'individual') || recibos[0];
      if (ultimoAcum) {
        const etiqueta = ultimoAcum.tipo === 'individual' ? 'PDF' : `PDF v${ultimoAcum.version}`;
        return this.boton(etiqueta, () => this.onComercial('descargar-recibo', { id: ultimoAcum.id, folio: ultimoAcum.folio }), 'btn-acento-dorado btn-compacto');
      }
      return this.boton('Emitir PDF', () => this.onComercial('emitir-recibo', { ventaId: v.id, tipo: 'acumulativo' }), 'btn-acento-dorado btn-compacto');
    };

    // Vista compacta dentro de la Ficha de Cliente
    if (!principal) {
      for (const { v, res, recibos } of visibles) {
        const fila = this.elemento('article', 'fila-producto');
        const info = this.elemento('div', 'informacion-registro');
        const tit = this.elemento('div', 'atencion-titulo');
        tit.append(
          this.elemento('span', 'folio-recibo', res.folio),
          this.insignia(res.estado_financiero_texto, badgeFinClase[res.estado_financiero] || 'b-rev')
        );
        info.append(
          tit,
          this.elemento('p', 'marca-registro tabular', `Total ${moneda(res.total, res.moneda)} · Abonado ${moneda(res.abonado, res.moneda)} (${res.porcentaje}%) · Saldo ${moneda(res.saldo, res.moneda)}`)
        );
        const acc = this.elemento('div', 'acciones');
        if (res.saldo > 0) acc.append(this.boton('+ Abono', () => this.formAbono(v, res), 'btn-dorado btn-compacto'));
        acc.append(
          this.boton('Expediente', () => this.abrirExpedienteVenta(v.id), 'secundario btn-compacto'),
          btnPdfRapido(v, recibos)
        );
        fila.append(info, acc);
        lista.append(fila);
      }
      return;
    }

    // Vista principal Light Studio: tabla clara en escritorio y tarjetas táctiles en móvil
    const wrap = this.elemento('div', 'tabla-wrap');
    const tabla = this.elemento('table', 'tabla-admin tabla-responsiva');
    const thead = this.elemento('thead');
    const trHead = this.elemento('tr');
    for (const h of ['Cliente', 'Recibo', 'Total compra', 'Abonado', 'Saldo pendiente', 'Último abono', 'Estado', 'Acciones']) {
      trHead.append(this.elemento('th', '', h));
    }
    thead.append(trHead);
    const tbody = this.elemento('tbody');

    for (const { v, res, recibos } of visibles) {
      const cliNombre = v.cliente_datos?.nombre || this.cliente(v.cliente_id)?.nombre || 'Cliente';
      const cliEmpresa = v.cliente_datos?.empresa || this.cliente(v.cliente_id)?.empresa || '';
      const tr = this.elemento('tr');

      const tdCli = this.elemento('td', 'celda-principal');
      tdCli.dataset.label = 'Cliente';
      tdCli.append(this.elemento('strong', 'nombre-registro', cliNombre));
      if (cliEmpresa) tdCli.append(this.elemento('span', 'sub-dato', cliEmpresa));

      const tdRec = this.elemento('td');
      tdRec.dataset.label = 'Recibo';
      tdRec.append(
        this.elemento('span', 'folio-recibo', res.folio),
        this.elemento('span', 'sub-dato', v.fecha_compra || fecha(v.creado_en))
      );

      const tdTotal = this.elemento('td', 'tabular', moneda(res.total, res.moneda));
      tdTotal.dataset.label = 'Total compra';

      const tdAbon = this.elemento('td');
      tdAbon.dataset.label = 'Abonado';
      const cajaProg = this.elemento('div', 'celda-progreso');
      const lblAb = this.elemento('span', 'tabular', `${moneda(res.abonado, res.moneda)} (${res.porcentaje}%)`);
      const prog = this.elemento('progress', 'barra-progreso-mini');
      prog.max = Math.max(res.total || 1, 1);
      prog.value = Math.min(res.abonado, prog.max);
      cajaProg.append(lblAb, prog);
      tdAbon.append(cajaProg);

      const tdSaldo = this.elemento('td', `tabular ${res.saldo > 0 ? 'texto-dorado' : 'texto-exito'}`);
      tdSaldo.dataset.label = 'Saldo pendiente';
      tdSaldo.append(this.elemento('strong', '', moneda(res.saldo, res.moneda)));

      const tdUlt = this.elemento('td');
      tdUlt.dataset.label = 'Último abono';
      if (res.ultimo_pago) {
        tdUlt.append(
          this.elemento('span', '', fecha(res.ultimo_pago.fecha)),
          this.elemento('span', 'sub-dato tabular', moneda(res.ultimo_pago.monto, res.moneda))
        );
      } else {
        tdUlt.append(this.elemento('span', 'sub-dato', 'Sin abonos'));
      }

      const tdEst = this.elemento('td');
      tdEst.dataset.label = 'Estado';
      tdEst.append(this.insignia(res.estado_financiero_texto, badgeFinClase[res.estado_financiero] || 'b-rev'));
      if (res.pago_acordado_estado === 'vencido') {
        tdEst.append(this.elemento('span', 'sub-dato texto-error', `Acordado: ${v.fecha_pago_acordada}`));
      } else {
        tdEst.append(this.elemento('span', 'sub-dato', res.estado_entrega_texto));
      }

      const tdAcc = this.elemento('td', 'celda-acciones');
      tdAcc.dataset.label = 'Acciones';
      const acc = this.elemento('div', 'acciones-tabla-recibos');
      if (res.saldo > 0) {
        acc.append(this.boton('+ Abono', () => this.formAbono(v, res), 'btn-dorado btn-compacto'));
      }
      acc.append(
        this.boton('Expediente', () => this.abrirExpedienteVenta(v.id), 'secundario btn-compacto'),
        btnPdfRapido(v, recibos)
      );
      tdAcc.append(acc);

      tr.append(tdCli, tdRec, tdTotal, tdAbon, tdSaldo, tdUlt, tdEst, tdAcc);
      tbody.append(tr);
    }

    tabla.append(thead, tbody);
    wrap.append(tabla);
    lista.append(wrap);
  }
}
