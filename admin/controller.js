// Controlador administrativo y arranque de la aplicación ADMIN.

import { AdminModel } from './model.js?v=44';
import { AdminView } from './view.js?v=48';

const LISTAS_COMERCIALES = ['lista-clientes', 'lista-seguimientos', 'lista-cotizaciones', 'lista-ventas', 'lista-solicitudes'];

// Etapa 4 (CRIT-04) activa: public.confirmar_venta(5 args) aplicada y verificada en Supabase.
export const CONFIRMACION_VENTA_ATOMICA_ACTIVA = true;

export function construirPayloadConfirmarVenta(datos, { atomico = CONFIRMACION_VENTA_ATOMICA_ACTIVA } = {}) {
  const anticipoNum = Number(datos?.anticipo || 0);
  if (!Number.isFinite(anticipoNum) || anticipoNum < 0) {
    throw new Error('Anticipo inválido.');
  }
  const anticipoRedondeado = Math.round(anticipoNum * 100) / 100;
  if (!atomico) {
    const usarAbonoDetallado = anticipoRedondeado > 0 && Boolean(datos?.medio);
    return {
      p_cotizacion: datos.cotizacion,
      p_anticipo: usarAbonoDetallado ? 0 : anticipoRedondeado
    };
  }
  return {
    p_cotizacion: datos.cotizacion,
    p_anticipo: anticipoRedondeado,
    p_medio: anticipoRedondeado > 0 ? String(datos?.medio || 'Anticipo').trim() || 'Anticipo' : 'Anticipo',
    p_referencia: anticipoRedondeado > 0 ? String(datos?.referencia || '').trim() : '',
    p_clave: datos?.clave || crypto.randomUUID()
  };
}

export class AdminController {
  constructor(modelo, vista, opciones = {}) {
    this.modelo = modelo;
    this.vista = vista;
    this.productos = [];
    this.guardando = false;
    this.confirmacionAtomica = Boolean(opciones.confirmacionAtomica ?? CONFIRMACION_VENTA_ATOMICA_ACTIVA);
  }

  iniciar() {
    this.vista.mostrarPanel(false);
    this.vista.configurarComercial();
    this.vista.onComercial = (accion, datos) => this.accionComercial(accion, datos);
    this.vista.onAccionRapidaProducto = (producto, cambios) => this.actualizarRapidoProducto(producto, cambios);
    this.vista.onCargarAuditoria = () => this.modelo.obtenerAuditoria(60);

    document.querySelectorAll('[data-seccion]').forEach(b =>
      b.addEventListener('click', () => this.vista.mostrarSeccion(b.dataset.seccion))
    );

    this.vista.onAbrirProducto = async id => {
      try {
        if (!this.productos.length) await this.cargarProductos();
        let producto = this.productos.find(p => String(p.id) === String(id));
        if (!producto) {
          await this.cargarProductos();
          producto = this.productos.find(p => String(p.id) === String(id));
        }
        if (!producto) throw new Error('La máquina ya no existe en el catálogo.');
        this.vista.mostrarSeccion('catalogo');
        this.vista.editar(producto);
      } catch (e) { this.vista.notificar(e.message, true); }
    };

    this.vista.formLogin.addEventListener('submit', e => this.iniciarSesion(e));
    this.vista.formProducto.elements.imagen.addEventListener('change', () => {
      try {
        for (const archivo of this.vista.formProducto.elements.imagen.files) this.modelo.validarImagen(archivo);
        this.vista.previsualizarArchivo();
      } catch (e) {
        this.vista.formProducto.elements.imagen.value = '';
        this.vista.notificar(e.message, true);
      }
    });
    this.vista.formProducto.elements.existencias.addEventListener('input', () => this.vista.sincronizarInventario());
    this.vista.formProducto.addEventListener('submit', e => this.guardarProducto(e));

    document.querySelector('#nuevo-producto').addEventListener('click', () => { if (!this.guardando) this.vista.nuevaMaquina(); });
    document.querySelector('#editor-producto').addEventListener('cancel', e => { e.preventDefault(); if (!this.guardando) this.vista.volverInventario(); });
    for (const id of ['#cerrar-editor', '#cancelar-edicion']) {
      document.querySelector(id).addEventListener('click', () => { if (!this.guardando) this.vista.volverInventario(); });
    }

    document.querySelector('#actualizar-solicitudes').addEventListener('click', async e => {
      const boton = e.currentTarget;
      boton.disabled = true;
      try {
        const res = await Promise.allSettled([this.cargarProductos(), this.cargarSolicitudes()]);
        const err = res.filter(r => r.status === 'rejected');
        this.vista.notificar(err.length ? err.map(r => r.reason.message).join(' ') : 'Datos sincronizados.', err.length > 0);
      } finally { boton.disabled = false; }
    });

    this.modelo.onSesionCerrada = () => this.limpiarAcceso();
    this.modelo.onSesionPorExpirar = () => {
      this.vista.notificar('Tu sesión ADMIN vencerá en menos de 5 minutos. Guarda cualquier cambio pendiente antes de que cierre.', true);
    };
    this.vista.salir.addEventListener('click', async () => {
      if (this.guardando) return;
      try { await this.modelo.cerrarSesionRemota(); this.vista.notificar('Sesión cerrada.'); }
      catch (e) { this.vista.notificar(e.message, true); }
    });
  }

  limpiarAcceso() {
    this.vista.comercial = null;
    this.vista.productos = [];
    this.productos = [];
    document.querySelectorAll('[data-comercial-dialogo]').forEach(d => d.remove());
    for (const id of LISTAS_COMERCIALES) document.querySelector(`#${id}`).replaceChildren();
    const buscador = document.querySelector('#buscador-global');
    if (buscador) buscador.value = '';
    const resGlobales = document.querySelector('#resultados-globales');
    if (resGlobales) { resGlobales.hidden = true; resGlobales.replaceChildren(); }
    this.vista.lista.replaceChildren();
    this.vista.limpiarFormulario();
    this.vista.vistaCatalogo = 'inventario';
    this.vista.actualizarVistaCatalogo();
    const frame = document.querySelector('#vista-cliente-catalogo');
    frame.replaceWith(frame.cloneNode(false));
    this.vista.formLogin.reset();
    this.vista.mostrarPanel(false);
    this.vista.notificar('Sesión cerrada o expirada. Inicia sesión para continuar.');
  }

  async iniciarSesion(e) {
    e.preventDefault();
    const boton = this.vista.formLogin.querySelector('[type=submit]');
    boton.disabled = true;
    this.vista.notificar('Verificando acceso...');
    try {
      await this.modelo.iniciarSesion(document.querySelector('#email').value, document.querySelector('#password').value);
      this.vista.formLogin.reset();
      this.vista.mostrarPanel(true);
      const res = await Promise.allSettled([this.cargarProductos(), this.cargarSolicitudes()]);
      if (!this.modelo.token) return;
      const err = res.filter(r => r.status === 'rejected');
      this.vista.notificar(err.length ? err.map(r => r.reason.message).join(' ') : 'Sesión ADMIN iniciada.', err.length > 0);
    } catch (error) {
      this.vista.notificar(error.message, true);
      if (!this.modelo.token) this.vista.mostrarPanel(false);
    } finally { boton.disabled = false; }
  }

  async actualizarRapidoProducto(producto, cambios) {
    if (this.guardando) return;
    this.guardando = true;
    try {
      const existencias = cambios.existencias ?? Number(producto.existencias ?? 0);
      let estado = cambios.estado ?? producto.estado ?? 'disponible';
      if (existencias === 0) estado = 'vendida';
      else if (estado === 'vendida') estado = 'disponible';

      const payload = {
        id: producto.id,
        nombre: producto.nombre,
        marca: producto.marca,
        categoria: producto.categoria ?? '',
        descripcion: producto.descripcion ?? '',
        precio: producto.precio == null ? null : Number(producto.precio),
        precio_especial: producto.precio_especial == null ? null : Number(producto.precio_especial),
        precio_oferta: producto.precio_oferta == null ? null : Number(producto.precio_oferta),
        oferta: Boolean(producto.oferta),
        preventa: Boolean(producto.preventa),
        existencias,
        estado,
        publicado: cambios.publicado ?? Boolean(producto.publicado)
      };

      await this.modelo.guardarProducto(payload);
      this.notificarCambioCatalogo();
      await this.cargarProductos();
      this.vista.notificar('Equipo actualizado y sincronizado.');
    } finally {
      this.guardando = false;
    }
  }

  async guardarProducto(e) {
    e.preventDefault();
    if (this.guardando) return;
    const { fotos, ...datos } = this.vista.leerFormulario();
    const subidas = [];
    let guardado = false, intentoGuardar = false;
    try {
      datos.publicado = e.submitter?.value !== 'borrador';
      this.modelo.validarProducto(datos);
      datos.moneda = 'GTQ';
      this.guardando = true;
      const controles = [...this.vista.panel.querySelectorAll('button, input, select, textarea')];
      this.controlesPrevios = controles.map(c => [c, c.disabled]);
      controles.forEach(c => { c.disabled = true; });
      this.vista.notificar('Guardando máquina y fotografías...');

      for (const foto of fotos) if (foto.archivo) await this.modelo.validarContenidoImagen(foto.archivo);
      const urls = [];
      for (const foto of fotos) {
        const url = foto.archivo ? await this.modelo.subirImagen(foto.archivo) : foto.url;
        if (foto.archivo) subidas.push(url);
        urls.push(url);
      }
      datos.imagen_url = urls[0] || null;
      datos.imagenes = urls;
      const anterior = datos.id ? this.productos.find(p => String(p.id) === String(datos.id)) : null;
      const urlsPrevias = anterior
        ? [...new Set([anterior.imagen_url, ...(Array.isArray(anterior.imagenes) ? anterior.imagenes : [])].filter(u => typeof u === 'string' && u))]
        : [];
      intentoGuardar = true;
      const registros = await this.modelo.guardarProducto(datos);
      guardado = true;

      // Limpiar de Storage únicamente las fotografías retiradas tras confirmar persistencia
      const retenidas = new Set(urls);
      const removidas = urlsPrevias.filter(u => !retenidas.has(u));
      if (removidas.length && this.modelo.eliminarImagen) {
        await Promise.allSettled(removidas.map(u => this.modelo.eliminarImagen(u)));
      }

      const idGuardado = registros?.[0]?.id || datos.id;
      let problemaPub = null;
      if (datos.publicado && idGuardado && this.modelo.comprobarPublicacion) {
        try { await this.modelo.comprobarPublicacion(idGuardado); }
        catch (err) { problemaPub = err.message; }
      }
      this.notificarCambioCatalogo();
      this.vista.limpiarFormulario();
      try {
        await this.cargarProductos();
        if (problemaPub) this.vista.notificar(`Los cambios se guardaron en ADMIN, pero no se pudo confirmar su lectura pública: ${problemaPub}`, true);
        else this.vista.notificar(datos.publicado ? 'Máquina guardada y publicada. Los cambios ya están disponibles en el catálogo.' : 'Máquina guardada sin publicar. Solo está visible en ADMIN.');
      } catch (err) {
        this.vista.notificar(`La máquina se guardó, pero no se pudo actualizar la lista: ${err.message}`, true);
      }
    } catch (error) {
      if (error.datosGuardados) guardado = true;
      if (!guardado && (!intentoGuardar || error.respuestaHttp)) {
        await Promise.allSettled(subidas.map(url => this.modelo.eliminarImagen(url)));
      }
      this.vista.notificar(error.message, true);
    } finally {
      for (const [c, disabled] of this.controlesPrevios || []) c.disabled = disabled;
      this.controlesPrevios = [];
      this.guardando = false;
    }
  }

  notificarCambioCatalogo() {
    if (typeof window !== 'undefined') {
      try { localStorage.setItem('fitgear.catalogo.actualizado', String(Date.now())); } catch {}
    }
  }

  async cargarProductos() {
    const token = this.modelo.token;
    const productos = await this.modelo.obtenerProductos();
    if (!token || token !== this.modelo.token) return;
    this.productos = productos;
    this.vista.mostrarProductos(this.productos, p => this.vista.editar(p), p => this.eliminarProducto(p));
  }

  async eliminarProducto(producto) {
    if (this.guardando) return;
    const confirmado = this.vista.confirmarAccion
      ? await this.vista.confirmarAccion('Eliminar máquina', `¿Eliminar definitivamente "${producto.nombre}" del inventario? Esta acción no se puede deshacer.`, 'Eliminar máquina')
      : confirm(`¿Eliminar definitivamente "${producto.nombre}"?`);
    if (!confirmado) return;
    try {
      await this.modelo.eliminarProducto(producto.id);
      const fotosHuerfanas = [...new Set([producto.imagen_url, ...(Array.isArray(producto.imagenes) ? producto.imagenes : [])].filter(u => typeof u === 'string' && u))];
      if (fotosHuerfanas.length && this.modelo.eliminarImagen) {
        await Promise.allSettled(fotosHuerfanas.map(u => this.modelo.eliminarImagen(u)));
      }
      this.notificarCambioCatalogo();
      if (String(this.vista.formProducto.elements.id.value) === String(producto.id)) this.vista.limpiarFormulario();
      await this.cargarProductos();
      this.vista.notificar('Máquina eliminada.');
    } catch (e) { this.vista.notificar(e.message, true); }
  }

  async cargarSolicitudes() {
    const token = this.modelo.token;
    try {
      const datos = await this.modelo.obtenerComercial();
      if (!token || token !== this.modelo.token) return;
      this.vista.mostrarComercial(datos);
    } catch (error) {
      if (!token || token !== this.modelo.token) return;
      this.vista.resumirSolicitudes(null);
      for (const id of LISTAS_COMERCIALES) {
        document.querySelector(`#${id}`).textContent = 'No fue posible cargar el módulo comercial. Aplica supabase/esquema_fitgear.sql en Supabase y pulsa «Actualizar».';
      }
      throw error;
    }
  }

  async descargarPDF(id) {
    const pdf = await import(new URL('../js/cotizaciones.js?v=48', import.meta.url));
    const c = await this.modelo.obtenerCotizacion(id);
    if (!c) throw new Error('No se encontró la cotización.');
    pdf.validarDocumento(c);
    let contenido = await this.modelo.obtenerDocumentoCotizacion(id);
    if (!contenido) {
      const [logo, extras] = await Promise.all([
        pdf.cargarLogo(),
        pdf.cargarExtrasPDF(c, this.productos, this.vista.comercial?.clientes)
      ]);
      contenido = await pdf.blobBase64(pdf.crearPDF(c, logo, false, extras));
      await this.modelo.accionComercial('archivar_cotizacion_pdf', { p_id: c.id, p_pdf: contenido });
    }
    pdf.descargarPDFGuardado(c, contenido);
  }

  async emitirReciboPDF({ ventaId, tipo = 'acumulativo', pagoId = null }) {
    const pdf = await import(new URL('../js/cotizaciones.js?v=48', import.meta.url));
    // Refrescar estado real desde BD antes de generar para evitar folios o saldos desactualizados por concurrencia
    await this.recargarTablasComerciales(['ventas', 'pagos', 'venta_recibos', 'venta_modificaciones']);
    const com = this.vista.comercial || {};
    const venta = (com.ventas || []).find(v => String(v.id) === String(ventaId));
    if (!venta) throw new Error('No se encontró el expediente de compra.');
    const pagos = (com.pagos || []).filter(p => String(p.venta_id) === String(ventaId));
    const recibos = (com.venta_recibos || []).filter(r => String(r.venta_id) === String(ventaId));
    const modificaciones = (com.venta_modificaciones || []).filter(m => String(m.venta_id) === String(ventaId));
    const cli = (com.clientes || []).find(c => String(c.id) === String(venta.cliente_id));
    const cot = venta.cotizacion_id ? (com.cotizaciones || []).find(c => String(c.id) === String(venta.cotizacion_id)) : null;

    const marcas = {};
    for (const p of this.productos || []) if (p.marca) marcas[String(p.id)] = p.marca;
    const versionPrevista = tipo === 'acumulativo'
      ? recibos.filter(r => r.tipo === 'acumulativo').reduce((m, r) => Math.max(m, Number(r.version || 0)), 0) + 1
      : recibos.filter(r => r.tipo === 'individual' && String(r.pago_id) === String(pagoId)).reduce((m, r) => Math.max(m, Number(r.version || 0)), 0) + 1;
    const logo = await pdf.cargarLogo();
    const opciones = {
      tipo, pagoId, version: versionPrevista, modificaciones, marcas,
      cliente: cli ? { nombre: cli.nombre, empresa: cli.empresa, telefono: cli.telefono, correo: cli.correo, direccion: cli.ubicacion_original } : undefined,
      cotizacionFolio: cot ? (cot.numero ? `FG-${cot.numero.toUpperCase()}` : `FG-${cot.id}`) : undefined
    };
    const estadoRecibo = pdf.prepararEstadoRecibo(venta, pagos, opciones);
    const blob = pdf.crearReciboPDF(venta, pagos, logo, { ...opciones, folio: estadoRecibo.folio });
    const pdfBase64 = await pdf.blobBase64(blob);

    let folioFinal = estadoRecibo.folio;
    try {
      const archivado = await this.modelo.accionComercial('archivar_recibo_pdf', {
        p_datos: {
          venta_id: venta.id,
          pago_id: pagoId,
          tipo,
          version_esperada: versionPrevista,
          pdf_base64: pdfBase64,
          snapshot: estadoRecibo.snapshot
        }
      });
      if (archivado?.folio) folioFinal = archivado.folio;
      await this.recargarTablasComerciales(['venta_recibos']);
    } catch (err) {
      throw new Error(`No se pudo archivar el recibo: ${err.message}`);
    }
    pdf.descargarBase64Pdf(folioFinal, pdfBase64);
    this.vista.notificar(`Recibo ${folioFinal} emitido y archivado correctamente.`);
  }

  async descargarReciboHistorico(id, folio = 'recibo') {
    const pdf = await import(new URL('../js/cotizaciones.js?v=48', import.meta.url));
    const reg = await this.modelo.obtenerReciboPdf(id);
    if (!reg?.pdf_base64) throw new Error('No se encontró el archivo PDF del recibo seleccionado.');
    pdf.descargarBase64Pdf(reg.folio || folio, reg.pdf_base64);
  }

  async abrirComprobantePrivado(ruta) {
    const { blob, nombre } = await this.modelo.descargarComprobante(ruta);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nombre;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  async recargarTablasComerciales(tablas) {
    if (!this.vista.comercial || !this.modelo.obtenerTablaComercial) {
      await this.cargarSolicitudes();
      return;
    }
    const token = this.modelo.token;
    const pares = await Promise.all(tablas.map(async t => [t, await this.modelo.obtenerTablaComercial(t)]));
    if (!token || token !== this.modelo.token) return;
    const actualizado = { ...this.vista.comercial, ...Object.fromEntries(pares) };
    this.vista.mostrarComercial(actualizado);
  }

  async accionComercial(accion, datos) {
    let resultado;
    let tablasRecargar = null;
    switch (accion) {
      case 'cliente': resultado = await this.modelo.guardarCliente(datos); tablasRecargar = ['clientes']; break;
      case 'solicitud': await this.modelo.actualizarSolicitud(datos.id, datos.campos); tablasRecargar = ['solicitudes']; break;
      case 'solicitud-interna': await this.modelo.accionComercial('registrar_solicitud_interna', { p_cliente: datos.cliente_id, p_datos: datos.solicitud }); tablasRecargar = ['solicitudes', 'clientes']; break;
      case 'seguimiento': await this.modelo.accionComercial('guardar_seguimiento', { p_datos: datos }); tablasRecargar = ['seguimientos']; break;
      case 'completar': await this.modelo.accionComercial('completar_seguimiento', { p_id: datos.id }); tablasRecargar = ['seguimientos']; break;
      case 'previa-cotizacion': return this.modelo.accionComercial('previsualizar_cotizacion', { p_datos: datos });
      case 'pdf-cotizacion': return this.descargarPDF(datos.id);
      case 'cotizacion': {
        const id = await this.modelo.accionComercial('guardar_cotizacion', { p_datos: datos });
        resultado = id;
        tablasRecargar = ['cotizaciones', 'cotizacion_eventos', 'solicitudes'];
        if (datos.aprobar) {
          try { await this.descargarPDF(id); }
          catch (err) {
            await this.recargarTablasComerciales(tablasRecargar);
            throw new Error(`La cotización quedó aprobada. Falta archivar o descargar el PDF: ${err.message}. Puedes reintentar desde su ficha.`);
          }
        }
        break;
      }
      case 'estado-cotizacion': await this.modelo.accionComercial('cambiar_cotizacion', { p_id: datos.id, p_estado: datos.estado }); tablasRecargar = ['cotizaciones', 'cotizacion_eventos']; break;
      case 'pedido': {
        const anticipoNum = Math.round(Number(datos.anticipo || 0) * 100) / 100;
        const payload = construirPayloadConfirmarVenta(datos, { atomico: this.confirmacionAtomica });
        const vid = await this.modelo.accionComercial('confirmar_venta', payload);
        resultado = vid;
        tablasRecargar = ['ventas', 'pagos', 'venta_recibos', 'cotizaciones', 'cotizacion_eventos', 'solicitudes'];
        const usarAbonoDetallado = !this.confirmacionAtomica && anticipoNum > 0 && Boolean(datos.medio);
        if (usarAbonoDetallado) {
          try {
            await this.modelo.accionComercial('registrar_abono', {
              p_datos: {
                venta_id: vid,
                clave: datos.clave || crypto.randomUUID(),
                monto: anticipoNum.toFixed(2),
                medio: datos.medio,
                referencia: datos.referencia || '',
                observaciones: 'Anticipo inicial registrado al confirmar pedido desde cotización.'
              }
            });
          } catch (err) {
            this.notificarCambioCatalogo();
            await Promise.allSettled([this.recargarTablasComerciales(tablasRecargar), this.cargarProductos()]);
            throw new Error(`El pedido #${vid} se confirmó sin anticipo: ${err.message}. Registra el abono desde Ventas y Recibos.`);
          }
        }
        break;
      }
      case 'venta-directa': {
        const { emitirRecibo, ...payload } = datos;
        const vid = await this.modelo.accionComercial('registrar_venta_directa', { p_datos: payload });
        resultado = vid;
        tablasRecargar = ['ventas', 'pagos', 'venta_recibos', 'venta_modificaciones'];
        if (emitirRecibo) {
          this.notificarCambioCatalogo();
          await Promise.allSettled([this.cargarProductos()]);
          try {
            await this.emitirReciboPDF({ ventaId: vid, tipo: 'acumulativo' });
          } catch (err) {
            await Promise.allSettled([this.recargarTablasComerciales(tablasRecargar)]);
            throw new Error(`La venta quedó registrada, pero no se pudo emitir el recibo PDF: ${err.message}. Puedes emitirlo desde Ventas y Recibos.`);
          }
          return resultado;
        }
        break;
      }
      case 'pago': await this.modelo.accionComercial('registrar_pago', { p_venta: datos.venta, p_monto: datos.monto, p_medio: datos.medio, p_referencia: datos.referencia }); tablasRecargar = ['pagos', 'ventas']; break;
      case 'abono': {
        const { archivoComprobante, emitirRecibo, ...payload } = datos;
        let rutaSubida = null;
        if (archivoComprobante) {
          rutaSubida = await this.modelo.subirComprobante(payload.venta_id, archivoComprobante);
          payload.comprobante_path = rutaSubida;
        }
        let pid;
        try {
          pid = await this.modelo.accionComercial('registrar_abono', { p_datos: payload });
        } catch (err) {
          if (rutaSubida && err.respuestaHttp) {
            try { await this.modelo.eliminarComprobante(rutaSubida); } catch {}
          }
          throw err;
        }
        resultado = pid;
        tablasRecargar = ['pagos', 'ventas'];
        if (emitirRecibo) {
          try {
            await this.emitirReciboPDF({ ventaId: payload.venta_id, tipo: 'acumulativo' });
          } catch (err) {
            await Promise.allSettled([this.recargarTablasComerciales(tablasRecargar)]);
            throw new Error(`El abono quedó registrado, pero no se pudo emitir el recibo PDF: ${err.message}. Puedes emitirlo desde el expediente.`);
          }
          return resultado;
        }
        break;
      }
      case 'anular-abono': {
        await this.modelo.accionComercial('anular_abono', { p_pago_id: datos.id, p_motivo: datos.motivo });
        tablasRecargar = ['pagos', 'ventas'];
        break;
      }
      case 'agregar-items-venta': {
        const { emitirRecibo, ...payload } = datos;
        resultado = await this.modelo.accionComercial('agregar_items_venta', { p_datos: payload });
        tablasRecargar = ['ventas', 'venta_modificaciones'];
        if (emitirRecibo) {
          this.notificarCambioCatalogo();
          await Promise.allSettled([this.cargarProductos()]);
          try {
            await this.emitirReciboPDF({ ventaId: payload.venta_id, tipo: 'acumulativo' });
          } catch (err) {
            await Promise.allSettled([this.recargarTablasComerciales(tablasRecargar)]);
            throw new Error(`La maquinaria se agregó a la compra, pero no se pudo emitir el recibo PDF: ${err.message}. Puedes emitirlo desde el expediente.`);
          }
          return resultado;
        }
        break;
      }
      case 'emitir-recibo': return this.emitirReciboPDF(datos);
      case 'descargar-recibo': return this.descargarReciboHistorico(datos.id, datos.folio);
      case 'ver-comprobante': return this.abrirComprobantePrivado(datos.ruta);
      case 'entrega': await this.modelo.actualizarEntrega(datos.id, datos.estado, datos.fecha_pago_acordada); tablasRecargar = ['ventas']; break;
      default: throw new Error('Acción comercial desconocida.');
    }
    const tocaStock = ['pedido', 'venta-directa', 'agregar-items-venta'].includes(accion);
    if (tocaStock) this.notificarCambioCatalogo();
    const tareas = [
      tablasRecargar ? this.recargarTablasComerciales(tablasRecargar) : this.cargarSolicitudes(),
      ...(tocaStock ? [this.cargarProductos()] : [])
    ];
    const err = (await Promise.allSettled(tareas)).filter(r => r.status === 'rejected');
    this.vista.notificar(err.length ? 'La operación se guardó. No se pudo actualizar la vista; pulsa «Actualizar».' : 'Información guardada correctamente.', err.length > 0);
    return resultado;
  }
}

if (typeof document !== 'undefined' && document.querySelector('#form-login')) {
  new AdminController(new AdminModel(), new AdminView()).iniciar();
}
