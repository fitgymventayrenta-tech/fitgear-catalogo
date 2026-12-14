// Vista local con PostgreSQL real aislado en /private/tmp. No escribe en Supabase.
import http from 'node:http';
import path from 'node:path';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { supabaseConfig } from '../js/supabase.js';

const raiz = fileURLToPath(new URL('../', import.meta.url));
const puerto = Number(process.env.FITGEAR_LOCAL_PORT || 8000);
const origen = `http://127.0.0.1:${puerto}`;
const base = 'fitgear_preview_local';
const pg = ['-h', '/private/tmp', '-p', '55439', '-d', base, '-v', 'ON_ERROR_STOP=1', '-qAt'];
const claveLocal = process.env.FITGEAR_LOCAL_PASSWORD || randomUUID();
const sesiones = new Map();
const adminLocal = '00000000-0000-4000-8000-000000000099';
const literal = s => `'${String(s).replaceAll("'", "''")}'`;
const sql = s => execFileSync('psql', pg, { input: s, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 }).trim();

try {
  execFileSync('pg_isready', ['-h', '/private/tmp', '-p', '55439'], { stdio: 'ignore' });
} catch {
  const directorio = '/private/tmp/fitgear-preview-postgres';
  try { await stat(path.join(directorio, 'PG_VERSION')); }
  catch { execFileSync('initdb', ['-D', directorio, '-A', 'trust', '--no-locale'], { stdio: 'ignore' }); }
  execFileSync('pg_ctl', ['-D', directorio, '-l', `${directorio}.log`, '-o', '-k /private/tmp -p 55439 -h 127.0.0.1', 'start'], { stdio: 'ignore' });
}

try {
  execFileSync('psql', [...pg, '-c', 'SELECT 1'], { stdio: 'ignore' });
} catch {
  execFileSync('createdb', ['-h', '/private/tmp', '-p', '55439', base]);
  execFileSync('psql', [...pg, '-f', path.join(raiz, 'tests/db.fixture.sql')], { stdio: ['ignore', 'ignore', 'pipe'] });
}
execFileSync('psql', [...pg, '-f', path.join(raiz, 'supabase/esquema_fitgear.sql')], { stdio: ['ignore', 'ignore', 'pipe'] });

const productos = [];
for (let offset = 0; ; offset += 1000) {
  const res = await fetch(`${supabaseConfig.url}/rest/v1/productos?select=*&publicado=eq.true&order=id.asc&limit=1000&offset=${offset}`, {
    headers: { apikey: supabaseConfig.key }
  });
  if (!res.ok) throw new Error('No se pudo leer el catálogo publicado.');
  const pagina = await res.json();
  productos.push(...pagina);
  if (pagina.length < 1000) break;
}

const columnas = JSON.parse(sql("SELECT json_agg(column_name) FROM information_schema.columns WHERE table_schema='public' AND table_name='productos';"));
const campos = columnas.map(x => `"${x}"`).join(',');
const actualizar = columnas.filter(x => x !== 'id').map(x => `"${x}"=EXCLUDED."${x}"`).join(',');
sql(`BEGIN; SET LOCAL session_replication_role=replica; INSERT INTO public.productos(${campos}) OVERRIDING SYSTEM VALUE SELECT ${campos} FROM jsonb_populate_recordset(NULL::public.productos,${literal(JSON.stringify(productos))}::jsonb) ON CONFLICT(id) DO UPDATE SET ${actualizar}; COMMIT;`);
sql("SELECT setval(pg_get_serial_sequence('public.productos','id'),coalesce((SELECT max(id) FROM public.productos),1),true);");
sql(`INSERT INTO auth.users VALUES(${literal(adminLocal)}) ON CONFLICT DO NOTHING; INSERT INTO public.administradores(user_id) VALUES(${literal(adminLocal)}) ON CONFLICT DO NOTHING;`);

const rpc = {
  previsualizar_cotizacion: ['p_datos'], archivar_cotizacion_pdf: ['p_id', 'p_pdf'], es_admin: [],
  solicitar_cotizacion: ['p_datos', 'p_clave'], guardar_cotizacion: ['p_datos'], cambiar_cotizacion: ['p_id', 'p_estado'],
  registrar_solicitud_comercial: ['p_datos'], registrar_solicitud_interna: ['p_cliente', 'p_datos'],
  guardar_seguimiento: ['p_datos'], completar_seguimiento: ['p_id'], confirmar_venta: ['p_cotizacion', 'p_anticipo'],
  registrar_venta_directa: ['p_datos'], registrar_pago: ['p_venta', 'p_monto', 'p_medio', 'p_referencia'],
  registrar_abono: ['p_datos'], anular_abono: ['p_pago_id', 'p_motivo'],
  agregar_items_venta: ['p_datos'], archivar_recibo_pdf: ['p_datos']
};
const tipos = {
  p_pdf: 'text', p_datos: 'jsonb', p_clave: 'uuid', p_id: 'bigint', p_estado: 'text',
  p_cliente: 'bigint', p_cotizacion: 'bigint', p_anticipo: 'numeric', p_venta: 'bigint',
  p_monto: 'numeric', p_medio: 'text', p_referencia: 'text', p_pago_id: 'bigint', p_motivo: 'text'
};
const tablas = new Set([
  'productos', 'clientes', 'solicitudes', 'solicitud_productos', 'seguimientos', 'cotizaciones',
  'ventas', 'pagos', 'venta_recibos', 'venta_modificaciones',
  'clientes_fuentes', 'cotizacion_eventos', 'cotizacion_documentos', 'auditoria_operaciones'
]);
const dirComprobantes = '/private/tmp/fitgear-local-comprobantes';
const dirMaquinas = '/private/tmp/fitgear-local-maquinas';
await mkdir(dirComprobantes, { recursive: true });
await mkdir(dirMaquinas, { recursive: true });

const enviar = (res, estado, datos) => {
  res.writeHead(estado, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(datos));
};

const ejecutar = (consulta, usuario) => {
  const q = consulta.startsWith('WITH guardado AS')
    ? consulta.replace('SELECT * FROM guardado', "SELECT coalesce(jsonb_agg(guardado), '[]'::jsonb) FROM guardado")
    : `SELECT coalesce(jsonb_agg(r), '[]'::jsonb) FROM (${consulta}) r`;
  const r = sql(`BEGIN; SET LOCAL ROLE ${usuario ? 'authenticated' : 'anon'}; SET LOCAL request.jwt.claim.sub=${literal(usuario || '')}; ${q}; COMMIT;`);
  return r ? JSON.parse(r) : [];
};

const servidor = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origen);
    if (!['127.0.0.1', 'localhost'].includes((req.headers.host || '').split(':')[0])) return enviar(res, 403, { message: 'Solo acceso local' });
    if (req.headers.origin && ![origen, `http://localhost:${puerto}`].includes(req.headers.origin)) return enviar(res, 403, { message: 'Origen no autorizado' });

    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    const usuario = sesiones.get(token);

    if (url.pathname.startsWith('/__local/storage/v1/object/comprobantes/')) {
      if (!usuario) return enviar(res, 401, { message: 'Acceso ADMIN requerido para comprobantes privados' });
      const rel = decodeURIComponent(url.pathname.slice('/__local/storage/v1/object/comprobantes/'.length));
      if (!/^venta-[0-9]+\/[a-zA-Z0-9._-]+$/.test(rel) || rel.includes('..')) return enviar(res, 400, { message: 'Ruta de comprobante inválida' });
      const destino = path.join(dirComprobantes, rel);
      if (req.method === 'POST') {
        const chunks = [];
        let total = 0;
        for await (const ch of req) {
          total += ch.length;
          if (total > 8 * 1024 * 1024) return enviar(res, 413, { message: 'Comprobante demasiado grande (máx. 8 MB)' });
          chunks.push(ch);
        }
        await mkdir(path.dirname(destino), { recursive: true });
        await writeFile(destino, Buffer.concat(chunks));
        return enviar(res, 200, { Key: `comprobantes/${rel}` });
      }
      if (req.method === 'GET') {
        const bin = await readFile(destino);
        const ext = path.extname(destino).toLowerCase();
        const mime = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.end(bin);
      }
      if (req.method === 'DELETE') {
        try { await unlink(destino); } catch {}
        return enviar(res, 200, { ok: true });
      }
      return enviar(res, 405, { message: 'Método no admitido' });
    }

    if (url.pathname.startsWith('/__local/storage/v1/object/public/maquinas/')) {
      const rel = decodeURIComponent(url.pathname.slice('/__local/storage/v1/object/public/maquinas/'.length));
      if (!/^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp|gif|avif)$/.test(rel)) return enviar(res, 400, { message: 'Ruta de imagen inválida' });
      const bin = await readFile(path.join(dirMaquinas, rel));
      const ext = path.extname(rel).toLowerCase();
      const mime = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif' }[ext] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(bin);
    }

    if (url.pathname.startsWith('/__local/storage/v1/object/maquinas/')) {
      if (!usuario) return enviar(res, 401, { message: 'Acceso ADMIN requerido para gestionar imágenes' });
      const rel = decodeURIComponent(url.pathname.slice('/__local/storage/v1/object/maquinas/'.length));
      if (!/^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp|gif|avif)$/.test(rel)) return enviar(res, 400, { message: 'Ruta de imagen inválida' });
      const destino = path.join(dirMaquinas, rel);
      if (req.method === 'POST') {
        const chunks = []; let total = 0;
        for await (const ch of req) {
          total += ch.length;
          if (total > 5 * 1024 * 1024) return enviar(res, 413, { message: 'Imagen demasiado grande (máx. 5 MB)' });
          chunks.push(ch);
        }
        await writeFile(destino, Buffer.concat(chunks));
        return enviar(res, 200, { Key: `maquinas/${rel}` });
      }
      if (req.method === 'DELETE') {
        try { await unlink(destino); } catch {}
        return enviar(res, 200, { ok: true });
      }
      return enviar(res, 405, { message: 'Método no admitido' });
    }

    let cuerpo = '';
    for await (const parte of req) {
      cuerpo += parte;
      if (cuerpo.length > 7500000) return enviar(res, 413, { message: 'Solicitud demasiado grande' });
    }
    const datos = cuerpo ? JSON.parse(cuerpo) : {};

    if (url.pathname.startsWith('/__local/auth/v1/')) {
      if (url.pathname.endsWith('/logout')) { sesiones.delete(token); res.writeHead(204); return res.end(); }
      if (!url.pathname.endsWith('/token') || req.method !== 'POST') return enviar(res, 404, {});
      let uid;
      if (datos.email === 'local@fitgear.test' && datos.password === claveLocal) {
        uid = adminLocal;
      } else {
        const auth = await fetch(`${supabaseConfig.url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: supabaseConfig.key, 'Content-Type': 'application/json' }, body: JSON.stringify(datos) });
        if (!auth.ok) return enviar(res, 401, { message: 'Credenciales incorrectas' });
        const sesion = await auth.json();
        const ok = await fetch(`${supabaseConfig.url}/rest/v1/rpc/es_admin`, { method: 'POST', headers: { apikey: supabaseConfig.key, Authorization: `Bearer ${sesion.access_token}`, 'Content-Type': 'application/json' }, body: '{}' });
        if (!ok.ok || (await ok.json()) !== true) return enviar(res, 403, { message: 'Acceso ADMIN requerido' });
        uid = sesion.user.id;
        if (!/^[0-9a-f-]{36}$/i.test(uid)) throw new Error('Identidad inválida');
        sql(`INSERT INTO auth.users VALUES(${literal(uid)}) ON CONFLICT DO NOTHING; INSERT INTO public.administradores(user_id) VALUES(${literal(uid)}) ON CONFLICT DO NOTHING;`);
        await fetch(`${supabaseConfig.url}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: supabaseConfig.key, Authorization: `Bearer ${sesion.access_token}` } });
      }
      const acceso = randomUUID();
      sesiones.set(acceso, uid);
      return enviar(res, 200, { access_token: acceso, expires_in: 3600 });
    }

    if (url.pathname.startsWith('/__local/rest/v1/')) {
      const ruta = url.pathname.slice('/__local/rest/v1/'.length);
      if (token && !usuario) return enviar(res, 401, { message: 'Sesión local vencida' });
      if (ruta.startsWith('rpc/')) {
        const fn = ruta.slice(4);
        if (!(fn in rpc) || req.method !== 'POST') return enviar(res, 404, {});
        const args = rpc[fn].map(k => (datos[k] === undefined || datos[k] === null ? `NULL::${tipos[k]}` : `${literal(tipos[k] === 'jsonb' ? JSON.stringify(datos[k]) : datos[k])}::${tipos[k]}`));
        const filas = ejecutar(`SELECT public.${fn}(${args.join(',')}) AS resultado`, usuario);
        return enviar(res, 200, filas[0]?.resultado);
      }
      if (!tablas.has(ruta)) return enviar(res, 404, {});
      const conds = [];
      for (const [k, v] of url.searchParams) {
        if (['select', 'order', 'limit', 'offset'].includes(k)) continue;
        if (!/^[a-z_]+$/.test(k) || !v.startsWith('eq.')) return enviar(res, 400, { message: 'Filtro no admitido' });
        conds.push(`t."${k}"::text=${literal(v.slice(3))}`);
      }
      const donde = conds.length ? ` WHERE ${conds.join(' AND ')}` : '';
      if (req.method === 'GET') {
        const limite = Math.min(Number(url.searchParams.get('limit') || 1000), 1000);
        const offset = Number(url.searchParams.get('offset') || 0);
        if (!Number.isSafeInteger(limite) || limite < 0 || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Paginación inválida');
        const sel = ruta === 'solicitudes' ? "t.*,coalesce((SELECT json_agg(sp) FROM public.solicitud_productos sp WHERE sp.solicitud_id=t.id),'[]'::json) AS solicitud_productos" : 't.*';
        const ord = ruta === 'cotizacion_documentos' ? 't.cotizacion_id' : ruta === 'auditoria_operaciones' ? 't.fecha DESC' : ruta === 'productos' ? 't.id' : 't.id DESC';
        return enviar(res, 200, ejecutar(`SELECT ${sel} FROM public.${ruta} t${donde} ORDER BY ${ord} LIMIT ${limite} OFFSET ${offset}`, usuario));
      }
      if (!usuario) return enviar(res, 403, { message: 'Acceso ADMIN requerido' });
      if (req.method === 'DELETE' && ruta === 'productos' && donde) {
        return enviar(res, 200, ejecutar(`WITH guardado AS (DELETE FROM public.productos t${donde} RETURNING t.*) SELECT * FROM guardado`, usuario));
      }
      if (!['clientes', 'solicitudes', 'productos', 'ventas'].includes(ruta) || !['POST', 'PATCH'].includes(req.method)) return enviar(res, 405, { message: 'Operación no disponible en esta vista local' });
      const cols = JSON.parse(sql(`SELECT json_agg(column_name) FROM information_schema.columns WHERE table_schema='public' AND table_name=${literal(ruta)};`));
      const claves = Object.keys(datos);
      if (claves.some(k => k === 'id' || !cols.includes(k))) throw new Error('Campo no admitido');
      const reg = `jsonb_populate_record(NULL::public.${ruta},${literal(JSON.stringify(datos))}::jsonb)`;
      const q = req.method === 'PATCH'
        ? `UPDATE public.${ruta} t SET ${claves.map(k => `"${k}"=(SELECT "${k}" FROM ${reg})`).join(',')}${donde} RETURNING t.*`
        : `INSERT INTO public.${ruta}(${claves.map(k => `"${k}"`).join(',')}) SELECT ${claves.map(k => `"${k}"`).join(',')} FROM ${reg} RETURNING *`;
      return enviar(res, 200, ejecutar(`WITH guardado AS (${q}) SELECT * FROM guardado`, usuario));
    }

    if (url.pathname === '/js/supabase.js') {
      const fuente = (await readFile(path.join(raiz, 'js/supabase.js'), 'utf8'))
        .replace(/const SUPABASE_URL = [^;]+;/, "const SUPABASE_URL = location.origin + '/__local';")
        .replace(/const SUPABASE_PUBLISHABLE_KEY = [^;]+;/, "const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_vista_local';");
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fuente);
    }

    const nombre = decodeURIComponent(url.pathname);
    if (nombre === '/admin') {
      res.writeHead(302, { Location: '/admin/' });
      return res.end();
    }
    let archivo = path.resolve(raiz, `.${nombre}`);
    if (!(archivo === raiz.slice(0, -1) || archivo.startsWith(raiz)) || nombre.split('/').some(x => x.startsWith('.') && x !== '')) {
      return enviar(res, 404, {});
    }
    if (!['/', '/index.html', '/admin/', '/admin/index.html', '/admin/vista-catalogo.html', '/Logo Fit Gear.png'].includes(nombre) && !/^\/(js|css|admin)\/[^/]+\.(js|css)$/.test(nombre)) {
      return enviar(res, 404, {});
    }
    if ((await stat(archivo)).isDirectory()) archivo = path.join(archivo, 'index.html');
    let contenido = await readFile(archivo);
    if (archivo.endsWith('.html')) {
      contenido = Buffer.from(contenido.toString().replace('<body>', '<body><aside style="padding:12px;background:#fff3bf;color:#333;text-align:center">VISTA LOCAL · El catálogo se copia del publicado. Clientes, solicitudes y cotizaciones se guardan solo en esta computadora. No se modifica Supabase.</aside>'));
    }
    res.writeHead(200, {
      'Content-Type': { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png' }[path.extname(archivo)],
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(contenido);
  } catch (error) {
    const detalle = String(error.stderr || error.message).replace(/CONTEXT:[\s\S]*/, '').slice(0, 1200);
    const duplicado = /duplicate key value violates unique constraint|23505/i.test(detalle);
    enviar(res, duplicado ? 409 : 400, { code: duplicado ? '23505' : 'P0001', message: detalle });
  }
});

await new Promise(resolve => servidor.listen(puerto, '127.0.0.1', resolve));
await writeFile('/private/tmp/fitgear-preview-access.json', JSON.stringify({ url: origen, email: 'local@fitgear.test', password: claveLocal }), { mode: 0o600 });
console.log(`Vista local lista: ${origen} · ${productos.length} productos. Acceso local en /private/tmp/fitgear-preview-access.json.`);
