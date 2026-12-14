// Catálogo público Dark Studio de FitGear: Modelo, Vista, Controlador y vista previa embebida para ADMIN.

import { contactoConfig, crearClienteSupabase, supabaseConfig } from './supabase.js?v=44';
import {
  crearBoton,
  crearElemento,
  disponibilidadProducto,
  fichaMaquina,
  moneda,
  normalizarBusqueda,
  normalizarProducto,
  numeroCotizacion,
  precioProducto,
  preciosProducto,
  prioridadCatalogo,
  telefonoNormalizado,
  textoBusquedaProducto,
  validarSolicitudComercial
} from './comercial.js?v=45';

export class ProductoModel {
  constructor(config = supabaseConfig) {
    this.productos = [];
    this.cliente = crearClienteSupabase(config, { estricto: false });
  }

  async obtenerTodos() {
    this.cliente.obtenerCredenciales();
    let registros;
    try {
      registros = await this.cliente.obtenerPaginado(
        '/rest/v1/productos?select=*&publicado=eq.true&order=creado_en.desc,id.desc'
      );
    } catch {
      throw new Error('No pudimos cargar los equipos. Intenta de nuevo en unos momentos.');
    }
    this.productos = registros.map(normalizarProducto);
    return [...this.productos];
  }

  async enviarSolicitud(datos) {
    validarSolicitudComercial(datos, this.productos);
    try {
      const id = await this.cliente.rpc('registrar_solicitud_comercial', { p_datos: datos });
      if (!id) throw new Error('El servidor no confirmó el registro.');
      return id;
    } catch (error) {
      if (error.respuestaHttp) {
        throw new Error(
          error.codigoSupabase === 'P0001'
            ? error.message
            : 'No pudimos recibir tu solicitud en este momento. Conservamos el formulario para que puedas volver a intentarlo.'
        );
      }
      throw error;
    }
  }

  async solicitarCotizacion(datos, clave) {
    validarSolicitudComercial(datos, this.productos);
    try {
      const documento = await this.cliente.rpc('solicitar_cotizacion', { p_datos: datos, p_clave: clave });
      if (!documento?.numero) throw new Error('No se recibió confirmación del servidor. Reintenta con este formulario.');
      return documento;
    } catch (error) {
      if (error.respuestaHttp) {
        let mensaje = 'No se pudo registrar la cotización. Conservamos los datos para reintentar.';
        if (error.codigoSupabase === 'P0001') mensaje = error.message;
        else if (error.codigoSupabase === 'PGRST202') mensaje = 'La recepción de cotizaciones aún no está habilitada. Contacta a FitGear.';
        throw new Error(mensaje);
      }
      throw error;
    }
  }

  obtenerDisponibles() {
    return this.productos
      .filter(p => p.publicado !== false && p.estado === 'disponible' && Number(p.existencias) > 0)
      .sort((a, b) => prioridadCatalogo(a) - prioridadCatalogo(b));
  }

  obtenerMarcas(lista = this.obtenerDisponibles()) {
    return [...new Set(lista.map(p => p.marca?.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  }

  obtenerDestacados() {
    return this.obtenerDisponibles()
      .filter(p => p.preventa || preciosProducto(p).oferta !== null)
      .sort((a, b) => {
        const fa = a.imagen || a.imagenes?.[0] ? 0 : 1;
        const fb = b.imagen || b.imagenes?.[0] ? 0 : 1;
        if (fa !== fb) return fa - fb;
        const oa = preciosProducto(a).oferta !== null ? 0 : 1;
        const ob = preciosProducto(b).oferta !== null ? 0 : 1;
        return oa - ob;
      });
  }

  obtenerRelacionados(producto, limite = 3) {
    const puntaje = p => {
      let s = 0;
      if (producto.area && p.area && p.area === producto.area) s += 4;
      if (producto.categoria && p.categoria && p.categoria === producto.categoria) s += 3;
      if (producto.marca && p.marca && p.marca === producto.marca) s += 2;
      if (s > 0 && (p.imagen || p.imagenes?.[0])) s += 1;
      return s;
    };
    return this.obtenerDisponibles()
      .filter(p => String(p.id) !== String(producto.id))
      .map(p => ({ p, s: puntaje(p) }))
      .filter(x => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, limite)
      .map(x => x.p);
  }

  filtrar({ busqueda = '', marca = '', categoria = '', disponibilidad = '', comercial = '', precioMinimo = '', precioMaximo = '', orden = 'disponibilidad' } = {}) {
    const palabras = normalizarBusqueda(busqueda).split(' ').filter(Boolean);
    const tieneMin = precioMinimo !== '' && precioMinimo != null;
    const tieneMax = precioMaximo !== '' && precioMaximo != null;
    const min = Number(precioMinimo), max = Number(precioMaximo);

    const resultado = this.productos.filter(p => {
      const contenido = textoBusquedaProducto(p);
      const precio = precioProducto(p);
      const estado = disponibilidadProducto(p).clave;
      return (
        palabras.every(palabra => contenido.includes(palabra)) &&
        (!marca || p.marca === marca) &&
        (!categoria || p.categoria === categoria) &&
        (!disponibilidad || estado === disponibilidad) &&
        (!comercial || (comercial === 'preventa' ? p.preventa : preciosProducto(p).oferta !== null)) &&
        (!tieneMin || (precio !== null && precio >= min)) &&
        (!tieneMax || (precio !== null && precio <= max))
      );
    });

    return resultado.sort((a, b) => {
      if (orden === 'nombre') return a.nombre.localeCompare(b.nombre, 'es');
      if (orden === 'precio-asc' || orden === 'precio-desc') {
        const pa = precioProducto(a), pb = precioProducto(b);
        if (pa === null) return pb === null ? 0 : 1;
        if (pb === null) return -1;
        return orden === 'precio-asc' ? pa - pb : pb - pa;
      }
      return prioridadCatalogo(a) - prioridadCatalogo(b);
    });
  }
}

export class CatalogoView {
  constructor({ soloLectura = false } = {}) {
    this.soloLectura = soloLectura;
    this.lista = document.querySelector('#lista-productos');
    this.contador = document.querySelector('#contador-productos');
    this.mensaje = document.querySelector('#mensaje-vacio');
    this.marcaActiva = '';
    this.seleccion = new Map();
    this.onCantidad = () => {};
    this.onAbrirCotizador = () => {};
    this.obtenerRelacionados = () => [];
    this.toastTimer = null;
  }

  crear(tag, clase = '', texto) { return crearElemento(tag, clase, texto); }
  boton(texto, clase, accion) { return crearBoton(texto, clase, accion); }

  notificarToast(texto) {
    const el = document.querySelector('#toast-catalogo');
    if (!el) return;
    el.textContent = texto;
    el.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
  }

  configurarMarcas(marcas, productos = []) {
    if (this.marcaActiva && !marcas.includes(this.marcaActiva)) {
      this.marcaActiva = '';
    }
    const franja = document.querySelector('#franja-marcas');
    const cont = document.querySelector('#chips-marcas');
    if (!franja || !cont) return;
    cont.replaceChildren();
    franja.hidden = marcas.length === 0;
    if (!marcas.length) return;

    const conteos = new Map();
    for (const p of productos) {
      const m = p.marca?.trim();
      if (m) conteos.set(m, (conteos.get(m) || 0) + 1);
    }

    const todas = this.boton(`Todas (${productos.length})`, 'chip-filtro chip-marca', () => {
      this.marcaActiva = '';
      this.onFiltroCambio?.();
    });
    todas.dataset.chipMarca = '';
    todas.setAttribute('aria-pressed', String(!this.marcaActiva));
    cont.append(todas);

    for (const m of marcas) {
      const n = conteos.get(m) || 0;
      if (!n) continue;
      const b = this.boton(`${m} (${n})`, 'chip-filtro chip-marca', () => {
        this.marcaActiva = this.marcaActiva === m ? '' : m;
        this.onFiltroCambio?.();
      });
      b.dataset.chipMarca = m;
      b.setAttribute('aria-pressed', String(this.marcaActiva === m));
      cont.append(b);
    }
  }

  escucharFiltros(callback) {
    this.onFiltroCambio = callback;
  }

  actualizarIndicadoresMarcas() {
    for (const b of document.querySelectorAll('[data-chip-marca]')) {
      b.setAttribute('aria-pressed', String(this.marcaActiva === b.dataset.chipMarca));
    }
  }

  mostrarCargando() {
    if (this.lista) this.lista.replaceChildren(this.crear('p', 'estado-catalogo', 'Cargando equipos disponibles…'));
    if (this.contador) this.contador.textContent = '';
    if (this.mensaje) this.mensaje.hidden = true;
  }

  mostrarError() {
    if (!this.lista) return;
    const caja = this.crear('div', 'estado-catalogo');
    caja.append(
      this.crear('h3', '', 'No pudimos cargar los equipos'),
      this.crear('p', '', 'Intenta de nuevo para consultar disponibilidad y precios.'),
      this.boton('Volver a intentar', 'boton boton-dorado', () => this.onReintentar?.())
    );
    this.lista.replaceChildren(caja);
    if (this.contador) this.contador.textContent = '';
    if (this.mensaje) this.mensaje.hidden = true;
  }

  mostrarProductos(productos) {
    if (!this.lista) return;
    this.lista.replaceChildren();

    const visibles = (this.marcaActiva
      ? productos.filter(p => (p.marca?.trim() || '') === this.marcaActiva)
      : productos
    ).slice().sort((a, b) => prioridadCatalogo(a) - prioridadCatalogo(b));

    const marcasUnicas = new Set(visibles.map(p => p.marca?.trim() || 'Otras marcas'));

    if (this.contador) {
      if (this.marcaActiva) {
        this.contador.textContent = `${visibles.length} ${visibles.length === 1 ? 'equipo disponible' : 'equipos disponibles'} de ${this.marcaActiva}`;
      } else {
        this.contador.textContent = `${visibles.length} ${visibles.length === 1 ? 'equipo disponible' : 'equipos disponibles'} en ${marcasUnicas.size} ${marcasUnicas.size === 1 ? 'marca' : 'marcas'}`;
      }
    }

    if (this.mensaje) {
      this.mensaje.hidden = visibles.length > 0;
    }

    if (visibles.length) {
      const grid = this.crear('div', 'grid-productos');
      for (const p of visibles) grid.append(this.crearTarjeta(p));

      if (this.marcaActiva) {
        const seccion = this.crear('section', 'grupo-marca');
        seccion.setAttribute('aria-label', this.marcaActiva);

        const cabecera = this.crear('header', 'grupo-marca-cabecera');
        const titulo = this.crear('div', 'grupo-marca-titulo');
        titulo.append(
          this.crear('span', 'grupo-marca-linea'),
          this.crear('h3', '', this.marcaActiva)
        );
        const conteo = this.crear('span', 'grupo-marca-conteo', `${visibles.length} ${visibles.length === 1 ? 'disponible' : 'disponibles'}`);
        cabecera.append(titulo, conteo);

        seccion.append(cabecera, grid);
        this.lista.append(seccion);
      } else {
        this.lista.append(grid);
      }
    }

    this.actualizarIndicadoresMarcas();
  }

  imagen(src, alt, clase = '') {
    const caja = this.crear('div', clase);
    if (src) {
      const img = this.crear('img');
      img.src = src;
      img.alt = alt;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.onerror = () => caja.replaceChildren(this.crear('span', 'imagen-vacia', 'Fotografía no disponible'));
      caja.append(img);
    } else {
      caja.append(this.crear('span', 'imagen-vacia', 'Consulta fotografías del equipo'));
    }
    return caja;
  }

  mostrarPrecios(p, clase) {
    const precios = preciosProducto(p);
    const caja = this.crear('div', `precios-equipo ${clase}`);
    const anterior = precios.oferta !== null
      ? (p.preventa && precios.preventa !== null ? precios.preventa : precios.normal)
      : (p.preventa && precios.normal !== null ? precios.normal : null);

    if (anterior !== null) {
      const lAnt = this.crear('p', 'precio-linea');
      lAnt.append(
        this.crear('span', 'precio-etiqueta', precios.oferta !== null && p.preventa ? 'Preventa:' : 'Normal:'),
        this.crear('del', '', moneda(anterior))
      );
      caja.append(lAnt);
    }

    const lVig = this.crear('p', 'precio-linea precio-vigente');
    const etiquetaVig = precios.oferta !== null
      ? (p.preventa ? 'Oferta preventa:' : 'Oferta:')
      : (p.preventa ? 'Preventa:' : '');
    if (etiquetaVig) lVig.append(this.crear('span', 'precio-etiqueta', etiquetaVig));
    lVig.append(this.crear('strong', '', precios.vigente === null ? 'Precio a consultar' : moneda(precios.vigente)));
    caja.append(lVig);
    return caja;
  }

  crearEtiquetas(p, estado, clase = 'producto-etiquetas') {
    const etiquetas = this.crear('div', clase);
    if (preciosProducto(p).oferta !== null && (estado.clave === 'disponible' || estado.clave === 'preventa')) {
      etiquetas.append(this.crear('span', 'insignia-oferta', 'En oferta'));
    }
    etiquetas.append(this.crear('span', `estado-equipo estado-${estado.clave}`, estado.texto));
    return etiquetas;
  }

  crearEtiquetasFoto(p, estado) {
    return this.crearEtiquetas(p, estado, 'producto-etiquetas-foto');
  }

  crearControlCantidad(p, cantidad, onUpdate) {
    const caja = this.crear('div', 'control-cantidad');
    const menos = this.boton('−', 'boton-step boton-step-menos', () => onUpdate(-1));
    menos.setAttribute('aria-label', `Quitar una unidad de ${p.nombre}`);
    const mas = this.boton('+', 'boton-step boton-step-mas', () => onUpdate(1));
    mas.setAttribute('aria-label', `Agregar otra unidad de ${p.nombre}`);
    const valor = this.crear('span', 'control-cantidad-valor', `${cantidad} en cotización`);
    caja.append(menos, valor, mas);
    return caja;
  }

  crearTarjeta(p) {
    const cantidad = this.seleccion.get(p.id) || 0;
    const tarjeta = this.crear('article', cantidad ? 'tarjeta-producto en-cotizacion' : 'tarjeta-producto');
    const abrir = () => this.mostrarDetalle(p, tarjeta.querySelector('.producto-nombre'));
    const estado = disponibilidadProducto(p);
    const fotos = [...new Set([p.imagen, ...(p.imagenes || [])].filter(Boolean))];

    const imagen = this.boton('', 'producto-imagen', abrir);
    imagen.setAttribute('aria-label', `Ver detalles y fotos de ${p.nombre}`);
    imagen.append(
      this.imagen(fotos[0], p.nombre, 'imagen-interior'),
      this.crearEtiquetasFoto(p, estado),
      this.crear('span', 'foto-indicacion', fotos.length > 1 ? `${fotos.length} fotos` : 'Ver ficha')
    );

    const contenido = this.crear('div', 'producto-contenido');
    const ficha = fichaMaquina(p, p);
    const meta = this.crear('div', 'producto-meta-top');
    meta.append(this.crear('span', 'producto-marca', [ficha.valores.marca, ficha.valores.serie].filter(Boolean).join(' · ')));
    const musculoCat = ficha.valores.grupo_muscular || p.categoria;
    if (musculoCat) meta.append(this.crear('p', 'producto-categoria', musculoCat));
    contenido.append(meta);

    const h3 = this.crear('h3');
    h3.append(this.boton(p.nombre, 'producto-nombre', abrir));
    contenido.append(h3);

    if (p.descripcion) contenido.append(this.crear('p', 'producto-descripcion', p.descripcion));

    const bloquePrecio = this.crear('div', 'producto-precio-bloque');
    bloquePrecio.append(
      this.mostrarPrecios(p, 'producto-precio'),
      this.crear('p', 'producto-disponibilidad', estado.detalle)
    );

    const acciones = this.crear('div', 'producto-acciones');
    if (this.soloLectura) {
      acciones.append(this.boton('Ver fotos y detalles', 'boton boton-contorno-oscuro', abrir));
    } else if (cantidad > 0) {
      acciones.append(this.crearControlCantidad(p, cantidad, delta => this.onCantidad(p.id, delta)));
    } else {
      const agregar = this.boton('+ Agregar a cotización', 'boton boton-principal', () => this.onCantidad(p.id, 1));
      agregar.setAttribute('aria-pressed', 'false');
      acciones.append(agregar);
    }

    bloquePrecio.append(acciones);
    contenido.append(bloquePrecio);
    tarjeta.append(imagen, contenido);
    return tarjeta;
  }

  async compartirEquipo(p) {
    const url = new URL(window.location.href);
    url.searchParams.set('equipo', String(p.id));
    url.hash = 'catalogo';
    const enlace = url.toString();
    const titulo = `${p.nombre} — FitGear Venta y Renta`;
    const texto = `Mira esta máquina en FitGear: ${p.nombre}${p.marca ? ` (${p.marca})` : ''}`;

    try {
      if (navigator.share) {
        await navigator.share({ title: titulo, text: texto, url: enlace });
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(enlace);
        this.notificarToast('Enlace del equipo copiado para compartir');
        return;
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
    this.notificarToast(`Enlace listo: ?equipo=${p.id}`);
  }

  mostrarDetalle(p, origen) {
    const d = this.crear('dialog', 'detalle-dialogo');
    d.setAttribute('aria-label', `Detalles de ${p.nombre}`);
    const cerrar = () => d.close();

    const ficha = fichaMaquina(p, p);
    const cabecera = this.crear('div', 'detalle-cabecera');
    cabecera.append(this.crear('span', 'producto-marca', [ficha.valores.marca, ficha.valores.serie].filter(Boolean).join(' · ')));
    const cabAcc = this.crear('div', 'detalle-cabecera-acciones');
    if (!this.soloLectura) {
      cabAcc.append(this.boton('Compartir', 'boton boton-contorno-oscuro', () => this.compartirEquipo(p)));
    }
    cabAcc.append(this.boton('Cerrar ×', 'boton boton-cerrar-suave', cerrar));
    cabecera.append(cabAcc);

    const grid = this.crear('div', 'detalle-grid');
    const galeria = this.crear('section', 'detalle-galeria');
    const info = this.crear('section', 'detalle-info');

    const fotos = [...new Set([p.imagen, ...(p.imagenes || [])].filter(Boolean))];
    let actual = 0;
    const marco = this.imagen(fotos[0], p.nombre, 'detalle-marco');
    const contadorFoto = fotos.length > 1 ? this.crear('span', 'detalle-contador-foto', `1 / ${fotos.length}`) : null;
    if (contadorFoto) marco.append(contadorFoto);

    const miniaturas = this.crear('div', 'detalle-miniaturas');
    miniaturas.setAttribute('aria-label', 'Fotografías del equipo');

    const seleccionar = i => {
      actual = i;
      const img = marco.querySelector('img');
      if (img) { img.src = fotos[i]; img.alt = `${p.nombre}, foto ${i + 1}`; }
      else {
        marco.replaceChildren(...this.imagen(fotos[i], p.nombre).childNodes);
        if (contadorFoto) marco.append(contadorFoto);
      }
      if (contadorFoto) contadorFoto.textContent = `${i + 1} / ${fotos.length}`;
      [...miniaturas.children].forEach((b, n) => b.setAttribute('aria-pressed', String(n === i)));
    };

    galeria.append(marco);
    if (fotos.length > 1) {
      fotos.forEach((foto, i) => {
        const b = this.boton(`Foto ${i + 1}`, 'miniatura', () => seleccionar(i));
        b.prepend(this.imagen(foto, '', 'miniatura-imagen'));
        b.setAttribute('aria-pressed', String(i === 0));
        miniaturas.append(b);
      });
      galeria.append(miniaturas);
    }
    if (fotos.length) {
      galeria.append(this.boton('Ampliar fotografía', 'enlace-texto', () => {
        const a = this.crear('dialog', 'foto-ampliada');
        a.setAttribute('aria-label', `Fotografía ampliada de ${p.nombre}`);
        a.append(this.boton('Cerrar fotografía ×', 'boton boton-cerrar-suave', () => a.close()), this.imagen(fotos[actual], p.nombre, 'imagen-ampliada'));
        a.onclose = () => a.remove();
        document.body.append(a);
        a.showModal();
      }));
    }

    const estado = disponibilidadProducto(p);
    info.append(this.crearEtiquetas(p, estado));
    info.append(this.crear('h2', '', p.nombre));
    if (ficha.valores.serie) info.append(this.crear('p', 'detalle-modelo', `Serie o línea: ${ficha.valores.serie}`));
    info.append(
      this.mostrarPrecios(p, 'detalle-precio'),
      this.crear('p', '', estado.detalle),
      this.crear('span', 'detalle-pago-nota', 'Opciones de pago: Visacuotas y transferencia bancaria')
    );

    if (p.preventa) {
      info.append(this.crear('p', 'nota-preventa', contactoConfig.condicionesPreventa || 'Consulta con FitGear el plazo de entrega, el anticipo y las condiciones de reserva antes de confirmar.'));
    }

    if (!this.soloLectura) {
      const acciones = this.crear('div', 'detalle-acciones');
      const renderAccionesDetalle = () => {
        acciones.replaceChildren();
        const cant = this.seleccion.get(p.id) || 0;
        if (cant > 0) {
          acciones.append(
            this.crearControlCantidad(p, cant, delta => {
              this.onCantidad(p.id, delta);
              renderAccionesDetalle();
            }),
            this.boton('Ir a mi cotización →', 'boton boton-dorado', () => {
              cerrar();
              this.onAbrirCotizador();
            })
          );
        } else {
          acciones.append(
            this.boton('+ Agregar a cotización', 'boton boton-principal', () => {
              this.onCantidad(p.id, 1);
              renderAccionesDetalle();
            }),
            this.boton('Cotizar ahora', 'boton boton-dorado', () => {
              if (!this.seleccion.has(p.id)) this.onCantidad(p.id, 1);
              cerrar();
              this.onAbrirCotizador();
            })
          );
        }
      };
      renderAccionesDetalle();
      info.append(acciones);
    }

    if (p.descripcion) info.append(this.crear('h3', '', 'Sobre este equipo'), this.crear('p', 'detalle-descripcion', p.descripcion));

    const especificaciones = this.crear('dl', 'detalle-fichas');
    for (const [etiqueta, valor] of [
      ['Músculo o grupo muscular', ficha.valores.grupo_muscular],
      ['Marca', ficha.valores.marca],
      ['Serie o línea de fabricación', ficha.valores.serie],
      ['Categoría', p.categoria], ['Características', p.caracteristicas],
      ['Características técnicas', p.caracteristicas_tecnicas],
      ['Dimensiones', p.dimensiones], ['Peso', p.peso_kg == null ? null : `${p.peso_kg} kg`],
      ['Colores', p.color], ['Materiales', p.materiales], ['Capacidad de carga', p.capacidad_carga]
    ]) {
      if (valor === null || valor === undefined || valor === '') continue;
      const grupo = this.crear('div');
      grupo.append(this.crear('dt', '', etiqueta), this.crear('dd', '', String(valor)));
      especificaciones.append(grupo);
    }
    if (especificaciones.children.length) info.append(this.crear('h3', '', 'Especificaciones técnicas'), especificaciones);
    if (!this.soloLectura) info.append(this.crear('p', 'ayuda', 'Tu solicitud no reserva unidades ni realiza cobros. FitGear confirmará disponibilidad, precio final y condiciones.'));

    grid.append(galeria, info);
    d.append(cabecera, grid);

    // Equipos complementarios (productos relacionados)
    const relacionados = this.obtenerRelacionados(p, 3);
    if (!this.soloLectura && relacionados.length) {
      const secRel = this.crear('section', 'detalle-relacionados');
      secRel.append(this.crear('h3', '', 'Equipos complementarios para tu gimnasio'));
      const gridRel = this.crear('div', 'grid-relacionados');

      for (const r of relacionados) {
        const card = this.crear('div', 'tarjeta-relacionado');
        const abrirRel = () => {
          cerrar();
          this.mostrarDetalle(r, origen);
        };
        const thumb = this.boton('', 'relacionado-thumb', abrirRel);
        thumb.setAttribute('aria-label', `Ver ${r.nombre}`);
        thumb.append(this.imagen(r.imagen || r.imagenes?.[0], r.nombre, 'imagen-interior'));

        const rInfo = this.crear('div', 'relacionado-info');
        const rNombre = this.boton(r.nombre, 'relacionado-nombre', abrirRel);
        const pr = precioProducto(r);
        rInfo.append(rNombre, this.crear('div', 'relacionado-precio', pr === null ? 'Precio a consultar' : moneda(pr)));

        const sumar = this.boton(this.seleccion.has(r.id) ? '✓ En lista' : '+ Sumar', 'boton boton-principal relacionado-sumar', () => {
          this.onCantidad(r.id, 1);
          sumar.textContent = `✓ (${this.seleccion.get(r.id)})`;
        });
        card.append(thumb, rInfo, sumar);
        gridRel.append(card);
      }

      secRel.append(gridRel);
      d.append(secRel);
    }

    d.onclose = () => { d.remove(); if (origen?.isConnected) origen.focus(); };
    d.addEventListener('click', e => { if (e.target === d) cerrar(); });
    document.body.append(d);
    d.showModal();
  }
}

export class CatalogoController {
  constructor(modelo, vista) {
    this.modelo = modelo;
    this.vista = vista;
    this.seleccion = new Map();
    this.enviando = false;
    this.ultimaCarga = 0;
    this.personalizada = false;
    this.pasoActual = 1;
    this.deepLinkPendiente = new URLSearchParams(window.location.search).get('equipo');
  }

  async iniciar() {
    this.vista.mostrarCargando();
    this.vista.obtenerRelacionados = (p, n) => this.modelo.obtenerRelacionados(p, n);
    this.vista.escucharFiltros(() => this.actualizarCatalogo());

    this.vista.onCantidad = (id, delta) => this.modificarCantidad(id, delta);
    this.vista.onAbrirCotizador = () => this.abrirFormulario({ modo: 'catalogo', paso: 1 });
    this.vista.onReintentar = () => this.cargarCatalogo({ forzar: true });

    this.dialogo = document.querySelector('#solicitud-dialogo');
    this.vincularNavegacionYDrawer();
    this.configurarContacto();

    const refrescar = (forzar = false) => {
      if (document.visibilityState === 'hidden') return;
      if (this.dialogo?.open) { this.refrescoPendiente = true; return; }
      if (!forzar && Date.now() - this.ultimaCarga < 3000) return;
      this.cargarCatalogo();
    };

    window.addEventListener('focus', () => refrescar(false));
    document.addEventListener('visibilitychange', () => refrescar(false));
    window.addEventListener('storage', e => { if (e.key === 'fitgear.catalogo.actualizado') refrescar(true); });
    this.dialogo?.addEventListener('close', () => {
      if (this.refrescoPendiente) { this.refrescoPendiente = false; refrescar(true); }
    });

    setInterval(() => refrescar(false), 30000);
    await this.cargarCatalogo({ forzar: true });
  }

  vincularNavegacionYDrawer() {
    const abrirCatalogo = () => this.abrirFormulario({ modo: 'catalogo', paso: 1 });
    const abrirEspecial = (textoInicial = '') => this.abrirFormulario({ modo: 'personalizada', paso: 2, textoInicial });

    document.querySelector('#nav-cotizacion')?.addEventListener('click', abrirCatalogo);
    document.querySelector('#abrir-solicitud')?.addEventListener('click', abrirCatalogo);
    document.querySelector('#solicitud-personalizada')?.addEventListener('click', () => abrirEspecial());

    // Tabs y pasos dentro del Drawer unificado
    document.querySelector('#tab-modo-catalogo')?.addEventListener('click', () => this.cambiarModoDrawer('catalogo'));
    document.querySelector('#tab-modo-especial')?.addEventListener('click', () => this.cambiarModoDrawer('personalizada'));
    document.querySelector('#ir-paso-datos')?.addEventListener('click', () => this.irAPaso(2));
    document.querySelector('#volver-paso-equipos')?.addEventListener('click', () => this.irAPaso(1));
    document.querySelector('#seguir-explorando')?.addEventListener('click', () => this.dialogo.close());
    document.querySelector('#cerrar-formulario')?.addEventListener('click', () => { if (!this.enviando) this.dialogo.close(); });

    const form = document.querySelector('#form-solicitud');
    if (form) {
      form.onsubmit = e => this.enviar(e);
      form.addEventListener('invalid', e => {
        const opcionales = e.target.closest('details');
        if (opcionales) opcionales.open = true;
      }, true);
    }

    this.dialogo?.addEventListener('cancel', e => { if (this.enviando) e.preventDefault(); });
    this.dialogo?.addEventListener('click', e => { if (e.target === this.dialogo && !this.enviando) this.dialogo.close(); });
  }

  modificarCantidad(id, delta) {
    const actual = this.seleccion.get(id) || 0;
    const nueva = actual + delta;
    if (nueva <= 0) {
      this.seleccion.delete(id);
    } else {
      if (!this.seleccion.has(id) && this.seleccion.size >= 20) {
        this.vista.notificarToast('Puedes incluir hasta 20 equipos distintos en una solicitud.');
        return;
      }
      this.seleccion.set(id, Math.min(999, nueva));
      if (actual === 0) this.vista.notificarToast('Equipo agregado a tu cotización');
    }
    this.guardarSeleccion();
    this.actualizarCatalogo();
    if (this.dialogo?.open && !this.personalizada) {
      this.renderEquipos();
      this.actualizarResumen();
    }
  }

  async cargarCatalogo({ forzar = false } = {}) {
    if (this.cargando || (!forzar && this.iniciado && Date.now() - this.ultimaCarga < 3000)) return;
    this.cargando = true;
    if (!this.iniciado) this.vista.mostrarCargando();
    try {
      const antes = JSON.stringify(this.modelo.productos);
      await this.modelo.obtenerTodos();
      this.ultimaCarga = Date.now();
      if (!this.iniciado || antes !== JSON.stringify(this.modelo.productos)) {
        const disponibles = this.modelo.obtenerDisponibles();
        const marcas = this.modelo.obtenerMarcas(disponibles);
        this.vista.configurarMarcas(marcas, disponibles);
        this.restaurarSeleccion();
        this.actualizarCatalogo();
      }
      this.iniciado = true;
      if (this.deepLinkPendiente) {
        const objetivo = this.modelo.obtenerDisponibles().find(p => String(p.id) === String(this.deepLinkPendiente));
        this.deepLinkPendiente = null;
        if (objetivo) this.vista.mostrarDetalle(objetivo);
      }
    } catch {
      if (!this.iniciado) this.vista.mostrarError();
    } finally {
      this.cargando = false;
    }
  }

  configurarContacto() {
    const caja = document.querySelector('#contactos-oficiales');
    const telefono = telefonoNormalizado(contactoConfig.whatsapp);

    if (caja) {
      caja.replaceChildren();
      if (/^[0-9]{8,15}$/.test(telefono) && contactoConfig.telefonoVisible) {
        const a = crearElemento('a', '', `Tel. ${contactoConfig.telefonoVisible}`);
        a.href = `tel:+${telefono}`;
        caja.append(a);
      }
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactoConfig.correo)) {
        const a = crearElemento('a', '', contactoConfig.correo);
        a.href = `mailto:${contactoConfig.correo}`;
        caja.append(a);
      }
    }

    const horario = document.querySelector('#horario-contacto');
    if (horario) {
      horario.hidden = !contactoConfig.horario;
      horario.textContent = contactoConfig.horario;
    }
  }

  guardarSeleccion() {
    try { sessionStorage.setItem('fitgear.cotizacion', JSON.stringify({ fecha: Date.now(), items: [...this.seleccion] })); } catch {}
  }

  restaurarSeleccion() {
    try {
      const datos = JSON.parse(sessionStorage.getItem('fitgear.cotizacion') || 'null');
      if (!datos || Date.now() - datos.fecha > 86400000 || !Array.isArray(datos.items)) return;
      this.seleccion.clear();
      const disponibles = this.modelo.obtenerDisponibles();
      for (const [id, cantidad] of datos.items.slice(0, 20)) {
        const p = disponibles.find(x => String(x.id) === String(id));
        if (p && Number.isInteger(cantidad) && cantidad >= 1 && cantidad <= 999) this.seleccion.set(p.id, cantidad);
      }
    } catch {}
  }

  guardarContactoSesion(datos) {
    try {
      sessionStorage.setItem('fitgear.contacto', JSON.stringify({
        nombre: datos.nombre,
        telefono: datos.telefono,
        correo: datos.correo,
        empresa: datos.empresa
      }));
    } catch {}
  }

  restaurarContactoSesion(form) {
    try {
      const guardado = JSON.parse(sessionStorage.getItem('fitgear.contacto') || 'null');
      if (!guardado || typeof guardado !== 'object') return;
      for (const campo of ['nombre', 'telefono', 'correo', 'empresa']) {
        if (form.elements[campo] && !form.elements[campo].value && guardado[campo]) {
          form.elements[campo].value = guardado[campo];
        }
      }
    } catch {}
  }

  calcularSubtotalSeleccion() {
    let total = 0, pendientes = 0, unidades = 0, tienePreventa = false;
    for (const [id, cantidad] of this.seleccion) {
      const p = this.modelo.productos.find(x => String(x.id) === String(id));
      if (!p) continue;
      unidades += Number(cantidad);
      if (p.preventa) tienePreventa = true;
      const precio = precioProducto(p);
      if (precio === null) pendientes++;
      else total += Math.round(precio * 100) * Number(cantidad);
    }
    return { total: total / 100, pendientes, unidades, tienePreventa };
  }

  actualizarCatalogo() {
    this.vista.seleccion = this.seleccion;
    this.vista.mostrarProductos(this.modelo.obtenerDisponibles());
    this.actualizarSeleccion();
  }

  actualizarSeleccion() {
    const { total, pendientes, unidades } = this.calcularSubtotalSeleccion();
    const cantEl = document.querySelector('#cantidad-seleccion');
    if (cantEl) cantEl.textContent = `${this.seleccion.size} ${this.seleccion.size === 1 ? 'equipo' : 'equipos'} · ${unidades} ${unidades === 1 ? 'unidad' : 'unidades'}`;

    const resumenBarra = document.querySelector('#resumen-barra');
    if (resumenBarra) {
      resumenBarra.textContent = total > 0
        ? `Referencia: ${moneda(total)}${pendientes ? ` (+ ${pendientes} a consultar)` : ''} · Revisión FitGear`
        : 'FitGear confirmará disponibilidad, precios y condiciones';
    }

    const navCont = document.querySelector('#nav-contador');
    if (navCont) {
      const previo = navCont.textContent;
      navCont.textContent = String(unidades);
      if (previo !== String(unidades) && unidades > 0) {
        navCont.classList.remove('pulso');
        void navCont.offsetWidth;
        navCont.classList.add('pulso');
      }
    }

    const tabCont = document.querySelector('#tab-contador');
    if (tabCont) tabCont.textContent = String(unidades);

    const barra = document.querySelector('.barra-interes');
    if (barra) barra.hidden = this.seleccion.size === 0;
    const abrirBtn = document.querySelector('#abrir-solicitud');
    if (abrirBtn) abrirBtn.disabled = this.seleccion.size === 0;
  }

  abrirFormulario({ modo = 'catalogo', paso = 1, textoInicial = '' } = {}) {
    this.claveEnvio = null;
    this.huellaEnvio = null;
    const form = document.querySelector('#form-solicitud');
    form.hidden = false;
    this.restaurarContactoSesion(form);

    const resultado = document.querySelector('#resultado-solicitud');
    resultado.textContent = '';
    resultado.className = '';
    document.querySelector('#acciones-exito').hidden = true;
    document.querySelector('#selector-modo-solicitud').hidden = false;

    if (textoInicial && form.elements.mensaje) {
      form.elements.mensaje.value = textoInicial;
    }

    this.cambiarModoDrawer(modo, paso);
    if (!this.dialogo.open) this.dialogo.showModal();
    this.dialogo.scrollTop = 0;
  }

  cambiarModoDrawer(modo, pasoSolicitado = null) {
    this.personalizada = modo === 'personalizada';
    const form = document.querySelector('#form-solicitud');
    const tabCat = document.querySelector('#tab-modo-catalogo');
    const tabEsp = document.querySelector('#tab-modo-especial');
    const bloqueEspecial = document.querySelector('#campos-maquina-especial');
    const bloqueComentario = document.querySelector('#bloque-comentario');
    const tituloComentario = document.querySelector('#titulo-comentario');
    const etiquetaComentario = document.querySelector('#etiqueta-comentario');
    const campoMensaje = form.elements.mensaje;

    tabCat?.setAttribute('aria-selected', String(!this.personalizada));
    tabEsp?.setAttribute('aria-selected', String(this.personalizada));

    if (bloqueEspecial) bloqueEspecial.hidden = !this.personalizada;
    for (const nombreCampo of ['maquina_especial', 'musculo_especial', 'marca_especial', 'serie_especial']) {
      if (form.elements[nombreCampo]) form.elements[nombreCampo].required = this.personalizada;
    }

    if (campoMensaje) {
      campoMensaje.required = false;
      campoMensaje.placeholder = this.personalizada
        ? 'Ej. Cantidad deseada, color, presupuesto o cualquier detalle adicional (opcional)'
        : 'Ej. Ubicación de entrega, plazo o consulta sobre Visacuotas';
    }
    if (tituloComentario) {
      tituloComentario.textContent = 'Agregar comentario o detalle adicional (opcional)';
    }
    if (etiquetaComentario) {
      etiquetaComentario.textContent = 'Comentario o detalle adicional';
    }
    if (bloqueComentario) {
      bloqueComentario.open = Boolean(campoMensaje?.value.trim());
    }

    document.querySelector('#indicador-pasos').hidden = this.personalizada;
    document.querySelector('#volver-paso-equipos').hidden = this.personalizada;

    if (this.personalizada) {
      this.irAPaso(2);
    } else {
      this.renderEquipos();
      this.actualizarResumen();
      this.irAPaso(pasoSolicitado || 1);
    }
  }

  irAPaso(paso) {
    this.pasoActual = paso;
    const p1 = document.querySelector('#paso-equipos');
    const p2 = document.querySelector('#paso-datos');
    const pill1 = document.querySelector('#paso-pill-1');
    const pill2 = document.querySelector('#paso-pill-2');

    if (this.personalizada) {
      p1.hidden = true;
      p2.hidden = false;
    } else {
      p1.hidden = paso !== 1;
      p2.hidden = paso !== 2;
      pill1?.classList.toggle('activo', paso === 1);
      pill1?.classList.toggle('completado', paso === 2);
      pill2?.classList.toggle('activo', paso === 2);

      const volver = document.querySelector('#volver-paso-equipos');
      if (volver && paso === 2) {
        const { total, unidades } = this.calcularSubtotalSeleccion();
        volver.textContent = total > 0
          ? `← Revisar mis ${unidades} unidades (${moneda(total)} ref.)`
          : `← Revisar mis ${unidades} unidades seleccionadas`;
      }
    }
    this.dialogo.scrollTop = 0;
  }

  renderEquipos() {
    const lista = document.querySelector('#solicitud-maquinas');
    lista.replaceChildren();

    const btnContinuar = document.querySelector('#ir-paso-datos');
    if (btnContinuar) btnContinuar.disabled = this.seleccion.size === 0;

    if (!this.seleccion.size) {
      const vacio = crearElemento('div', 'lista-vacia-drawer');
      vacio.append(
        crearElemento('p', '', 'Aún no has agregado equipos del catálogo. Selecciona uno o varios equipos, o solicita una máquina que no esté listada.'),
        crearBoton('Pedir máquina especial', 'boton boton-contorno-dorado', () => this.cambiarModoDrawer('personalizada'))
      );
      lista.append(vacio);
      return;
    }

    for (const [id, cantidad] of this.seleccion) {
      const p = this.modelo.productos.find(x => String(x.id) === String(id));
      if (!p) continue;

      const fila = crearElemento('article', 'equipo-solicitud');
      const fotoCaja = crearElemento('div', 'equipo-solicitud-foto');
      if (p.imagen || p.imagenes?.[0]) {
        const img = crearElemento('img');
        img.src = p.imagen || p.imagenes[0];
        img.alt = p.nombre;
        fotoCaja.append(img);
      } else {
        fotoCaja.append(crearElemento('span', 'equipo-sin-foto', 'Sin foto'));
      }

      const info = crearElemento('div', 'equipo-solicitud-info');
      const ficha = fichaMaquina(p, p);
      const pr = precioProducto(p);
      info.append(
        crearElemento('strong', '', p.nombre),
        crearElemento('p', '', [ficha.valores.marca, ficha.valores.serie, ficha.valores.grupo_muscular].filter(Boolean).join(' · ')),
        crearElemento('p', 'equipo-solicitud-precio', pr === null ? 'Precio a consultar' : moneda(pr))
      );

      const controles = crearElemento('div', 'equipo-solicitud-controles');
      const stepper = crearElemento('div', 'mini-stepper');
      const menos = crearBoton('−', '', () => this.modificarCantidad(id, -1));
      menos.setAttribute('aria-label', `Disminuir cantidad de ${p.nombre}`);
      const input = crearElemento('input');
      Object.assign(input, { type: 'number', min: 1, max: 999, step: 1, value: cantidad, inputMode: 'numeric' });
      input.setAttribute('aria-label', `Cantidad de ${p.nombre}`);
      input.onchange = () => {
        const v = Math.max(1, Math.min(999, Math.floor(Number(input.value) || 1)));
        this.seleccion.set(id, v);
        input.value = v;
        this.guardarSeleccion();
        this.actualizarCatalogo();
        this.actualizarResumen();
      };
      const mas = crearBoton('+', '', () => this.modificarCantidad(id, 1));
      mas.setAttribute('aria-label', `Aumentar cantidad de ${p.nombre}`);
      stepper.append(menos, input, mas);

      const quitar = crearBoton('×', 'boton-quitar-item', () => {
        this.seleccion.delete(id);
        this.guardarSeleccion();
        this.actualizarCatalogo();
        this.renderEquipos();
        this.actualizarResumen();
      });
      quitar.setAttribute('aria-label', `Quitar ${p.nombre}`);

      controles.append(stepper, quitar);
      fila.append(fotoCaja, info, controles);
      lista.append(fila);
    }
  }

  actualizarResumen() {
    const resumen = document.querySelector('#resumen-precio-solicitud');
    const notaProyecto = document.querySelector('#nota-proyecto-multiple');
    const { total, pendientes, unidades } = this.calcularSubtotalSeleccion();

    if (notaProyecto) notaProyecto.hidden = this.personalizada || unidades < 3;
    resumen.hidden = this.personalizada || !this.seleccion.size;
    if (resumen.hidden) return;

    resumen.textContent = pendientes
      ? `${pendientes} equipo(s) con precio a consultar.${total ? ` Referencia de equipos con precio: ${moneda(total)}.` : ''} FitGear confirmará la cotización formal completa.`
      : `Referencia estimada: ${moneda(total)}. FitGear revisará disponibilidad, descuentos aplicables y condiciones finales.`;
  }

  async enviar(e) {
    e.preventDefault();
    if (this.enviando) return;
    const f = e.currentTarget;
    if (!f.reportValidity()) return;

    const valor = n => (f.elements[n]?.value || '').trim();
    const comentarioUsuario = valor('mensaje');
    const maquinaEsp = valor('maquina_especial');
    const musculoEsp = valor('musculo_especial');
    const marcaEsp = valor('marca_especial');
    const serieEsp = valor('serie_especial');

    if (this.personalizada && (!maquinaEsp || !musculoEsp || !marcaEsp || !serieEsp)) {
      const aviso = document.querySelector('#resultado-solicitud');
      aviso.className = 'error-solicitud';
      aviso.textContent = 'Completa el nombre de la máquina, el músculo o grupo muscular, la marca y la serie o línea de fabricación.';
      const faltante = !maquinaEsp ? 'maquina_especial' : !musculoEsp ? 'musculo_especial' : !marcaEsp ? 'marca_especial' : 'serie_especial';
      f.elements[faltante]?.focus();
      return;
    }

    const mensajeFinal = this.personalizada
      ? [
          `Músculo o grupo muscular: ${musculoEsp}`,
          `Marca: ${marcaEsp}`,
          `Serie o línea: ${serieEsp}`,
          comentarioUsuario
        ].filter(Boolean).join('\n')
      : comentarioUsuario;

    const datos = {
      nombre: valor('nombre'),
      telefono: valor('telefono'),
      correo: valor('correo'),
      empresa: valor('empresa'),
      motivo: 'compra',
      mensaje: mensajeFinal,
      operacion: 'compra',
      website: valor('website'),
      tipo: this.personalizada ? 'personalizada' : 'catalogo',
      productos: this.personalizada ? [] : [...this.seleccion].map(([producto_id, cantidad]) => ({ producto_id, cantidad }))
    };

    if (this.personalizada) {
      datos.personalizada = {
        marca: marcaEsp,
        maquina: maquinaEsp,
        musculo: musculoEsp,
        serie: serieEsp,
        cantidad: 1,
        presupuesto: ''
      };
    }

    const aviso = document.querySelector('#resultado-solicitud');
    const controles = [...this.dialogo.querySelectorAll('button, input, select, textarea, fieldset')];
    const estados = controles.map(c => c.disabled);
    this.enviando = true;
    controles.forEach(c => { c.disabled = true; });
    aviso.className = '';
    aviso.textContent = 'Enviando solicitud a FitGear…';

    try {
      const huella = JSON.stringify(datos);
      if (this.huellaEnvio !== huella) {
        this.claveEnvio = crypto.randomUUID();
        this.huellaEnvio = huella;
      }
      const documento = await this.modelo.solicitarCotizacion(datos, this.claveEnvio);
      const ref = numeroCotizacion(documento);
      this.guardarContactoSesion(datos);

      if (!this.personalizada) {
        this.seleccion.clear();
        this.guardarSeleccion();
        this.actualizarCatalogo();
      }

      for (const n of ['mensaje', 'maquina_especial', 'musculo_especial', 'marca_especial', 'serie_especial']) {
        if (f.elements[n]) f.elements[n].value = '';
      }

      f.hidden = true;
      document.querySelector('#selector-modo-solicitud').hidden = true;
      document.querySelector('#indicador-pasos').hidden = true;
      aviso.className = '';
      aviso.textContent = `Tu solicitud de cotización ha sido enviada correctamente a FitGear. Nuestro equipo revisará los productos, precios y condiciones comerciales para preparar tu cotización formal. Referencia: ${ref}.`;

      const accionesExito = document.querySelector('#acciones-exito');
      if (accionesExito) accionesExito.hidden = false;
      aviso.focus();
    } catch (error) {
      aviso.className = 'error-solicitud';
      aviso.textContent = `No se pudo enviar: ${error.message}`;
    } finally {
      this.enviando = false;
      controles.forEach((c, i) => { c.disabled = estados[i]; });
    }
  }
}

function iniciarVistaPreviaAdmin() {
  const vista = new CatalogoView({ soloLectura: true });
  const lista = document.querySelector('#equipos-previa');
  const busqueda = document.querySelector('#buscar-previa');
  let productos = [], modo = 'previa';

  const renderizar = () => {
    const texto = normalizarBusqueda(busqueda.value);
    const filas = productos
      .map(normalizarProducto)
      .filter(p => normalizarBusqueda([p.nombre, p.marca, p.categoria, p.modelo, p.area].join(' ')).includes(texto))
      .sort((a, b) => prioridadCatalogo(a) - prioridadCatalogo(b));
    lista.replaceChildren();
    document.querySelector('#resumen-previa').textContent = `${filas.length} máquinas${modo === 'publicadas' ? ' publicadas' : ''} · Solo consulta`;
    for (const p of filas) {
      const bloque = vista.crear('div', 'equipo-previa');
      if (modo === 'previa') bloque.append(vista.crear('p', 'marca-publicacion', p.publicado ? 'Publicada' : 'Sin publicar · Solo ADMIN'));
      bloque.append(vista.crearTarjeta(p));
      lista.append(bloque);
    }
    if (!filas.length) {
      lista.append(vista.crear('p', 'estado-catalogo', productos.length ? 'No hay máquinas con esta búsqueda.' : modo === 'publicadas' ? 'Todavía no hay máquinas publicadas.' : 'Todavía no hay máquinas registradas.'));
    }
  };

  busqueda.oninput = renderizar;
  window.addEventListener('message', e => {
    if (e.source !== parent || e.origin !== location.origin || e.data?.tipo !== 'fitgear-vista-catalogo' || !Array.isArray(e.data.productos)) return;
    productos = e.data.productos;
    modo = e.data.modo;
    renderizar();
  });
  if (parent !== window) parent.postMessage({ tipo: 'fitgear-vista-lista' }, location.origin);
}

// Arranque automático según la página que cargue este módulo.
if (typeof document !== 'undefined') {
  if (document.querySelector('#lista-productos')) {
    const controlador = new CatalogoController(new ProductoModel(), new CatalogoView());
    controlador.iniciar();
    const anio = document.querySelector('#anio-actual');
    if (anio) anio.textContent = new Date().getFullYear();
  } else if (document.querySelector('#equipos-previa')) {
    iniciarVistaPreviaAdmin();
  }
}
