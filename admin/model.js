// Modelo administrativo: sesión, autenticación, inventario, Storage y operaciones CRM.

import { crearClienteSupabase, supabaseConfig } from '../js/supabase.js?v=39';
import { validarPreciosProducto } from '../js/comercial.js?v=48';

const ACCIONES_PERMITIDAS = new Set([
  'previsualizar_cotizacion', 'archivar_cotizacion_pdf', 'registrar_solicitud_interna',
  'guardar_seguimiento', 'completar_seguimiento', 'guardar_cotizacion',
  'cambiar_cotizacion', 'confirmar_venta', 'registrar_venta_directa',
  'registrar_pago', 'registrar_abono', 'anular_abono', 'agregar_items_venta', 'archivar_recibo_pdf'
]);

const EXTENSIONES_IMAGEN = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/avif': 'avif'
};

const EXTENSIONES_COMPROBANTE = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf'
};

export class AdminModel {
  constructor(config = supabaseConfig) {
    this.cliente = crearClienteSupabase(config, { estricto: true });
    const { url, key } = this.cliente.obtenerCredenciales();
    this.url = url;
    this.key = key;
    this.token = null;
    this.expira = 0;
  }

  async solicitar(ruta, opciones = {}, autenticado = true) {
    if (autenticado && !this.token) throw new Error('Debes iniciar sesión.');
    return this.cliente.solicitar(ruta, opciones, {
      token: autenticado ? this.token : null,
      onNoAutorizado: autenticado ? () => this.cerrarSesion() : null
    });
  }

  async iniciarSesion(email, password) {
    let datos;
    try {
      datos = await this.solicitar(
        '/auth/v1/token?grant_type=password',
        { method: 'POST', body: JSON.stringify({ email: email.trim(), password }) },
        false
      );
    } catch (error) {
      throw new Error(
        error.respuestaHttp === 429
          ? 'Demasiados intentos. Espera antes de volver a iniciar sesión.'
          : 'No se pudo iniciar sesión. Revisa tus credenciales o inténtalo más tarde.'
      );
    }

    if (!datos.access_token) throw new Error('Supabase no devolvió un token de acceso.');
    this.token = datos.access_token;
    this.expira = Date.now() + (datos.expires_in || 3600) * 1000;

    try {
      if (!(await this.esAdministrador())) throw new Error('Esta cuenta no tiene permisos ADMIN.');
    } catch (error) {
      this.cerrarSesion();
      throw error;
    }

    clearTimeout(this.temporizadorSesion);
    clearTimeout(this.temporizadorAviso);
    const restante = Math.max(0, this.expira - Date.now());
    this.temporizadorSesion = setTimeout(() => this.cerrarSesion(), restante);
    this.temporizadorSesion.unref?.();
    if (restante > 300000) {
      this.temporizadorAviso = setTimeout(() => this.onSesionPorExpirar?.(), restante - 300000);
      this.temporizadorAviso.unref?.();
    }
    return true;
  }

  async esAdministrador() {
    return (await this.solicitar('/rest/v1/rpc/es_admin', { method: 'POST', body: '{}' })) === true;
  }

  comprobarSesion() {
    if (!this.token || Date.now() >= this.expira) {
      this.cerrarSesion();
      throw new Error('La sesión ha expirado. Inicia sesión otra vez.');
    }
  }

  async obtenerProductos() {
    this.comprobarSesion();
    return this.obtenerColeccion('/rest/v1/productos?select=*&order=id.desc');
  }

  async guardarProducto(producto) {
    this.comprobarSesion();
    this.validarProducto(producto);
    const { id, ...datos } = producto;

    const resultado = await this.solicitar(
      id ? `/rest/v1/productos?id=eq.${encodeURIComponent(id)}` : '/rest/v1/productos',
      { method: id ? 'PATCH' : 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(datos) }
    );
    if (!resultado?.length) {
      throw new Error(id ? 'La máquina no existe o no tienes permiso para editarla.' : 'No se pudo confirmar el registro de la máquina.');
    }
    this.confirmarGuardado(resultado[0], datos);
    return resultado;
  }

  confirmarGuardado(registro, datos) {
    const numeros = new Set(['precio', 'precio_especial', 'precio_oferta', 'existencias', 'peso_kg']);
    const opcionales = new Set(['categoria', 'descripcion', 'imagen_url', 'modelo', 'area', 'color', 'dimensiones']);
    for (const campo of ['nombre', 'marca', 'categoria', 'area', 'modelo', 'descripcion', 'color', 'peso_kg', 'dimensiones', 'precio', 'precio_especial', 'precio_oferta', 'existencias', 'estado', 'preventa', 'oferta', 'publicado', 'imagen_url', 'imagenes']) {
      if (!(campo in datos)) continue;
      let esperado = datos[campo], actual = registro[campo];
      if (numeros.has(campo)) { esperado = esperado == null ? null : Number(esperado); actual = actual == null ? null : Number(actual); }
      else if (opcionales.has(campo)) { esperado = esperado ?? ''; actual = actual ?? ''; }
      if (JSON.stringify(esperado) !== JSON.stringify(actual)) {
        const error = new Error(`El servidor no conservó el cambio en «${campo}». No se confirmó el guardado; revisa ese dato antes de cerrar la edición.`);
        error.datosGuardados = true;
        throw error;
      }
    }
  }

  async comprobarPublicacion(id) {
    const filas = await this.solicitar(`/rest/v1/productos?id=eq.${encodeURIComponent(id)}&publicado=eq.true&select=id,nombre,precio,existencias,imagen_url`, {}, false);
    if (!filas?.length) throw new Error('El catálogo público aún no puede leer esta máquina. Revisa su publicación y los permisos de lectura.');
    return filas[0];
  }

  async eliminarProducto(id) {
    this.comprobarSesion();
    const resultado = await this.solicitar(`/rest/v1/productos?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: { Prefer: 'return=representation' }
    });
    if (!resultado?.length) throw new Error('La máquina no existe o no tienes permiso para eliminarla.');
    return resultado;
  }

  validarProducto(producto) {
    validarPreciosProducto(producto);
    if (
      !producto.nombre?.trim() || producto.nombre.length > 160 ||
      !producto.marca?.trim() || producto.marca.length > 100 ||
      typeof producto.descripcion !== 'string' || producto.descripcion.length > 5000 ||
      !Number.isSafeInteger(producto.existencias) || producto.existencias < 0 ||
      (producto.precio !== null && (!Number.isFinite(producto.precio) || producto.precio < 0 || producto.precio > 9999999999)) ||
      (producto.peso_kg != null && (!Number.isFinite(producto.peso_kg) || producto.peso_kg < 0 || producto.peso_kg > 99999)) ||
      !['disponible', 'reservada', 'vendida'].includes(producto.estado)
    ) {
      throw new Error('Revisa el nombre, marca, descripción, precio, existencias y estado de la máquina.');
    }
    if (producto.existencias === 0) producto.estado = 'vendida';
    if (producto.existencias > 0 && producto.estado === 'vendida') {
      throw new Error('Para marcar toda la máquina como vendida, establece las existencias en cero. Si vendiste una unidad, reduce las existencias y conserva disponible si quedan unidades.');
    }
  }

  validarImagen(archivo) {
    if (!(archivo.type in EXTENSIONES_IMAGEN)) throw new Error('Formato de imagen no permitido.');
    if (!archivo.size || archivo.size > 5 * 1024 * 1024) throw new Error('La imagen debe pesar menos de 5 MB.');
  }

  async validarContenidoImagen(archivo) {
    this.validarImagen(archivo);
    const b = new Uint8Array(await archivo.slice(0, 32).arrayBuffer());
    const txt = (i, f) => String.fromCharCode(...b.slice(i, f));
    const valido = {
      'image/jpeg': b[0] === 255 && b[1] === 216 && b[2] === 255,
      'image/png': b[0] === 137 && txt(1, 4) === 'PNG' && b[4] === 13 && b[5] === 10 && b[6] === 26 && b[7] === 10,
      'image/webp': txt(0, 4) === 'RIFF' && txt(8, 12) === 'WEBP',
      'image/gif': ['GIF87a', 'GIF89a'].includes(txt(0, 6)),
      'image/avif': txt(4, 8) === 'ftyp' && /avif|avis/.test(txt(8, 32))
    }[archivo.type];
    if (!valido) throw new Error('El contenido del archivo no coincide con el formato de imagen indicado.');
  }

  async subirImagen(archivo) {
    this.comprobarSesion();
    await this.validarContenidoImagen(archivo);
    const ruta = `${crypto.randomUUID()}.${EXTENSIONES_IMAGEN[archivo.type]}`;
    const res = await fetch(`${this.url}/storage/v1/object/maquinas/${ruta}`, {
      method: 'POST',
      headers: { apikey: this.key, Authorization: `Bearer ${this.token}`, 'Content-Type': archivo.type, 'x-upsert': 'false' },
      body: archivo
    });
    if (!res.ok) {
      if (res.status === 401) this.cerrarSesion();
      let msg = 'No se pudo subir la imagen.';
      try { const d = await res.json(); msg = d.message || d.error || msg; } catch {}
      throw new Error(msg);
    }
    return `${this.url}/storage/v1/object/public/maquinas/${ruta}`;
  }

  async eliminarImagen(url) {
    this.comprobarSesion();
    const prefijo = `${this.url}/storage/v1/object/public/maquinas/`;
    if (!url.startsWith(prefijo)) return;
    const ruta = url.slice(prefijo.length);
    if (!/^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp|gif|avif)$/.test(ruta)) throw new Error('Ruta de imagen inválida.');
    const res = await fetch(`${this.url}/storage/v1/object/maquinas/${ruta}`, {
      method: 'DELETE',
      headers: { apikey: this.key, Authorization: `Bearer ${this.token}` }
    });
    if (!res.ok) {
      if (res.status === 401) this.cerrarSesion();
      throw new Error('No se pudo eliminar la imagen sin utilizar.');
    }
  }

  async validarComprobante(archivo) {
    if (!(archivo?.type in EXTENSIONES_COMPROBANTE)) throw new Error('El comprobante debe ser JPG, PNG, WebP o PDF.');
    if (!archivo.size || archivo.size > 8 * 1024 * 1024) throw new Error('El comprobante debe pesar máximo 8 MB.');
    const b = new Uint8Array(await archivo.slice(0, 16).arrayBuffer());
    const txt = (i, f) => String.fromCharCode(...b.slice(i, f));
    const valido = {
      'image/jpeg': b[0] === 255 && b[1] === 216 && b[2] === 255,
      'image/png': b[0] === 137 && txt(1, 4) === 'PNG' && b[4] === 13 && b[5] === 10 && b[6] === 26 && b[7] === 10,
      'image/webp': txt(0, 4) === 'RIFF' && txt(8, 12) === 'WEBP',
      'application/pdf': txt(0, 5) === '%PDF-'
    }[archivo.type];
    if (!valido) throw new Error('El contenido del comprobante no coincide con el formato permitido.');
  }

  async subirComprobante(ventaId, archivo) {
    this.comprobarSesion();
    await this.validarComprobante(archivo);
    const idLimpio = Number(ventaId);
    if (!Number.isSafeInteger(idLimpio) || idLimpio < 1) throw new Error('Compra inválida para adjuntar comprobante.');
    const ruta = `venta-${idLimpio}/${crypto.randomUUID()}.${EXTENSIONES_COMPROBANTE[archivo.type]}`;
    const res = await fetch(`${this.url}/storage/v1/object/comprobantes/${ruta}`, {
      method: 'POST',
      headers: { apikey: this.key, Authorization: `Bearer ${this.token}`, 'Content-Type': archivo.type, 'x-upsert': 'false' },
      body: archivo
    });
    if (!res.ok) {
      if (res.status === 401) this.cerrarSesion();
      let msg = 'No se pudo subir el comprobante privado.';
      try { const d = await res.json(); msg = d.message || d.error || msg; } catch {}
      throw new Error(msg);
    }
    return ruta;
  }

  async descargarComprobante(ruta) {
    this.comprobarSesion();
    if (!/^venta-[0-9]+\/[a-zA-Z0-9._-]+$/.test(String(ruta || '')) || String(ruta).includes('..')) {
      throw new Error('Ruta de comprobante inválida.');
    }
    const res = await fetch(`${this.url}/storage/v1/object/comprobantes/${ruta}`, {
      headers: { apikey: this.key, Authorization: `Bearer ${this.token}` }
    });
    if (!res.ok) {
      if (res.status === 401) this.cerrarSesion();
      throw new Error('No se pudo descargar el comprobante.');
    }
    return { blob: await res.blob(), nombre: ruta.split('/').pop() || 'comprobante' };
  }

  async eliminarComprobante(ruta) {
    this.comprobarSesion();
    if (!/^venta-[0-9]+\/[a-zA-Z0-9._-]+$/.test(String(ruta || '')) || String(ruta).includes('..')) {
      throw new Error('Ruta de comprobante inválida.');
    }
    const res = await fetch(`${this.url}/storage/v1/object/comprobantes/${ruta}`, {
      method: 'DELETE',
      headers: { apikey: this.key, Authorization: `Bearer ${this.token}` }
    });
    if (!res.ok) {
      if (res.status === 401) this.cerrarSesion();
      throw new Error('No se pudo eliminar el comprobante sin utilizar.');
    }
  }

  async obtenerColeccion(ruta) {
    this.comprobarSesion();
    const filas = [], sep = ruta.includes('?') ? '&' : '?';
    for (let offset = 0; ; offset += 1000) {
      const pagina = await this.solicitar(`${ruta}${sep}limit=1000&offset=${offset}`);
      filas.push(...pagina);
      if (pagina.length < 1000) return filas;
    }
  }

  async obtenerTablaComercial(nombre) {
    const rutas = {
      clientes: '/rest/v1/clientes?select=*&order=id.desc',
      solicitudes: '/rest/v1/solicitudes?select=*,solicitud_productos(*)&order=id.desc',
      seguimientos: '/rest/v1/seguimientos?select=*&order=id.desc',
      cotizaciones: '/rest/v1/cotizaciones?select=*&order=id.desc',
      ventas: '/rest/v1/ventas?select=*&order=id.desc',
      pagos: '/rest/v1/pagos?select=*&order=id.desc',
      venta_recibos: '/rest/v1/venta_recibos?select=id,venta_id,pago_id,tipo,version,folio,total_compra,abonos_anteriores,monto_abono,total_acumulado,saldo_pendiente,moneda,creado_en&order=id.desc',
      venta_modificaciones: '/rest/v1/venta_modificaciones?select=*&order=id.desc',
      clientes_fuentes: '/rest/v1/clientes_fuentes?select=*&order=pagina.asc,fila.asc',
      cotizacion_eventos: '/rest/v1/cotizacion_eventos?select=*&order=id.desc'
    };
    if (!(nombre in rutas)) throw new Error('Tabla comercial desconocida.');
    return this.obtenerColeccion(rutas[nombre]);
  }

  async obtenerComercial() {
    const nombres = ['clientes', 'solicitudes', 'seguimientos', 'cotizaciones', 'ventas', 'pagos'];
    const valores = await Promise.all(nombres.map(n => this.obtenerTablaComercial(n)));
    const datos = Object.fromEntries(nombres.map((n, i) => [n, valores[i]]));

    await Promise.all(['clientes_fuentes', 'cotizacion_eventos', 'venta_recibos', 'venta_modificaciones'].map(async clave => {
      try { datos[clave] = await this.obtenerTablaComercial(clave); }
      catch (e) { if (![400, 404].includes(e.respuestaHttp)) throw e; datos[clave] = []; }
    }));
    return datos;
  }

  async obtenerReciboPdf(id) {
    this.comprobarSesion();
    return (await this.solicitar(`/rest/v1/venta_recibos?id=eq.${encodeURIComponent(id)}&select=folio,pdf_base64`))?.[0] || null;
  }

  async obtenerAuditoria(limite = 50) {
    this.comprobarSesion();
    return this.solicitar(`/rest/v1/auditoria_operaciones?select=*&order=fecha.desc&limit=${Math.min(100, Math.max(1, Number(limite) || 50))}`);
  }

  async obtenerCotizacion(id) {
    this.comprobarSesion();
    return (await this.solicitar(`/rest/v1/cotizaciones?id=eq.${encodeURIComponent(id)}&select=*`))?.[0] || null;
  }

  async obtenerDocumentoCotizacion(id) {
    this.comprobarSesion();
    return (await this.solicitar(`/rest/v1/cotizacion_documentos?cotizacion_id=eq.${encodeURIComponent(id)}&select=pdf_base64`))?.[0]?.pdf_base64 || null;
  }

  async guardarCliente(datos) {
    this.comprobarSesion();
    const { id, ...campos } = datos;
    try {
      const filas = await this.solicitar(`/rest/v1/clientes${id ? `?id=eq.${encodeURIComponent(id)}` : ''}`, {
        method: id ? 'PATCH' : 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(campos)
      });
      if (!filas?.length) throw new Error('No se pudo guardar el cliente.');
      return filas[0];
    } catch (error) {
      if (error.respuestaHttp === 409) throw new Error('Ya existe una ficha con ese teléfono. Búscala en el Directorio.');
      throw error;
    }
  }

  async actualizarSolicitud(id, campos) {
    this.comprobarSesion();
    const permitidos = {};
    for (const k of ['estado', 'estado_comercial', 'asesor']) if (k in campos) permitidos[k] = campos[k];
    const filas = await this.solicitar(`/rest/v1/solicitudes?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(permitidos)
    });
    if (!filas?.length) throw new Error('La solicitud no existe o no tienes permiso para actualizarla.');
    return filas[0];
  }

  async accionComercial(nombre, datos) {
    this.comprobarSesion();
    if (!ACCIONES_PERMITIDAS.has(nombre)) throw new Error('Acción inválida.');
    return this.solicitar(`/rest/v1/rpc/${nombre}`, { method: 'POST', body: JSON.stringify(datos) });
  }

  async actualizarEntrega(id, estado_entrega, fecha_pago_acordada = undefined) {
    this.comprobarSesion();
    const cuerpo = { estado_entrega };
    if (fecha_pago_acordada !== undefined) cuerpo.fecha_pago_acordada = fecha_pago_acordada || null;
    const filas = await this.solicitar(`/rest/v1/ventas?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(cuerpo)
    });
    if (!filas?.length) throw new Error('No se pudo actualizar la entrega.');
  }

  async cerrarSesionRemota() {
    const token = this.token;
    this.cerrarSesion();
    if (!token) return;
    const res = await fetch(`${this.url}/auth/v1/logout?scope=local`, {
      method: 'POST',
      headers: { apikey: this.key, Authorization: `Bearer ${token}` }
    });
    if (!res.ok && res.status !== 401) {
      throw new Error('Sesión local cerrada. No se pudo confirmar la revocación remota; vuelve a intentarlo desde Supabase si es necesario.');
    }
  }

  cerrarSesion() {
    const activa = Boolean(this.token);
    clearTimeout(this.temporizadorSesion);
    clearTimeout(this.temporizadorAviso);
    this.token = null;
    this.expira = 0;
    if (activa) this.onSesionCerrada?.();
  }
}
