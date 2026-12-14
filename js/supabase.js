// Configuración centralizada de Supabase, contacto oficial y cliente HTTP/REST/RPC.

const SUPABASE_URL = 'https://yacgwqoderoflleoyjnc.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_H52815mhD1e2l9b6AycLTQ_vNlMo1qL';

export const supabaseConfig = {
  url: SUPABASE_URL.trim().replace(/\/+$/, ''),
  key: SUPABASE_PUBLISHABLE_KEY.trim()
};

export const contactoConfig = {
  nombreEmpresa: 'FitGear Venta y Renta',
  responsable: 'Jorge Mario Arriola',
  whatsapp: '50240150212',
  telefonoVisible: '+502 4015 0212',
  correo: 'fitgymventayrenta@gmail.com',
  horario: '',
  condicionesPreventa: ''
};

export function esOrigenLocalPreview(url) {
  return (
    typeof location !== 'undefined' &&
    ['127.0.0.1', 'localhost'].includes(location.hostname) &&
    url === `${location.origin}/__local`
  );
}

export function validarConfigSupabase(config = {}, { estricto = false } = {}) {
  const url = String(config.url || '').trim().replace(/\/+$/, '');
  const key = String(config.key || '').trim();
  const localValido = esOrigenLocalPreview(url);

  if (estricto) {
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) && !localValido) {
      throw new Error('La Project URL de Supabase es incorrecta. Revisa js/supabase.js.');
    }
    if (!key.startsWith('sb_publishable_') && !key.startsWith('eyJ')) {
      throw new Error('La Publishable key de Supabase no es válida.');
    }
  } else if ((!url.startsWith('https://') && !localValido) || !key || key.includes('PEGA_AQUI')) {
    throw new Error('Configura la URL y la Publishable key de Supabase.');
  }
  return { url, key };
}

export function validarRutaRelativa(ruta) {
  if (
    typeof ruta !== 'string' ||
    !ruta.startsWith('/') ||
    ruta.startsWith('//') ||
    ruta.includes('\\') ||
    /[\r\n]/.test(ruta) ||
    ruta.split('?')[0].split('/').includes('..')
  ) {
    throw new Error('Ruta de solicitud inválida.');
  }
}

export function crearClienteSupabase(config, { estricto = false } = {}) {
  const obtenerCredenciales = () => validarConfigSupabase(config, { estricto });

  async function solicitar(ruta, opciones = {}, { token = null, onNoAutorizado = null } = {}) {
    validarRutaRelativa(ruta);
    const { url, key } = obtenerCredenciales();
    const { timeoutMs = 20000, ...fetchOpciones } = opciones;
    const headers = {
      apikey: key,
      Accept: 'application/json',
      ...(fetchOpciones.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...fetchOpciones.headers
    };

    const controlador = typeof AbortController === 'function' && !fetchOpciones.signal && timeoutMs > 0 ? new AbortController() : null;
    const temporizador = controlador ? setTimeout(() => controlador.abort(), timeoutMs) : null;
    let respuesta;
    try {
      respuesta = await fetch(`${url}${ruta}`, {
        ...fetchOpciones,
        ...(controlador ? { signal: controlador.signal } : {}),
        cache: 'no-store',
        headers
      });
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new Error('La conexión tardó demasiado. Revisa tu internet e intenta nuevamente.');
      }
      throw err;
    } finally {
      if (temporizador) clearTimeout(temporizador);
    }
    if (!respuesta.ok) {
      let detalle = `Error HTTP ${respuesta.status}`;
      let codigo = null;
      try {
        const datos = await respuesta.json();
        codigo = datos.code || null;
        detalle = datos.msg || datos.message || datos.error_description || datos.error || detalle;
      } catch {}
      if (respuesta.status === 401 && token && typeof onNoAutorizado === 'function') onNoAutorizado();
      const error = new Error(detalle);
      error.respuestaHttp = respuesta.status;
      if (codigo) error.codigoSupabase = codigo;
      throw error;
    }

    if (respuesta.status === 204) return null;
    const texto = await respuesta.text();
    return texto ? JSON.parse(texto) : null;
  }

  async function obtenerPaginado(ruta, contexto = {}, limite = 1000) {
    const registros = [];
    const sep = ruta.includes('?') ? '&' : '?';
    for (let offset = 0; ; offset += limite) {
      const pagina = await solicitar(`${ruta}${sep}limit=${limite}&offset=${offset}`, {}, contexto);
      registros.push(...pagina);
      if (pagina.length < limite) return registros;
    }
  }

  const rpc = (nombre, payload, contexto = {}) =>
    solicitar(`/rest/v1/rpc/${nombre}`, { method: 'POST', body: JSON.stringify(payload) }, contexto);

  return { obtenerCredenciales, solicitar, obtenerPaginado, rpc };
}
