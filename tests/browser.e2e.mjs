// Pruebas E2E en navegador real (requiere Chrome y playwright-core) sobre dist/catalogo y dist/admin.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const raiz = fileURLToPath(new URL('../', import.meta.url));
const config = JSON.parse(await readFile(path.join(raiz, 'vercel.json'), 'utf8'));

async function servirSitio(tipo) {
  const carpeta = path.join(raiz, 'dist', tipo);
  const servidor = http.createServer(async (req, res) => {
    try {
      const nombre = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      if (nombre.includes('\0') || nombre.includes('\\') || nombre.split('/').includes('..')) { res.writeHead(400); res.end(); return; }
      let archivo = path.join(carpeta, nombre);
      if (!(archivo === carpeta || archivo.startsWith(carpeta + path.sep))) throw Error('Ruta inválida');
      if ((await stat(archivo)).isDirectory()) archivo = path.join(archivo, 'index.html');
      const contenido = await readFile(archivo);
      for (const regla of config.headers) {
        const ok = regla.source === '/(.*)' || (regla.source === '/' && nombre === '/') || (regla.source === '/(.*).html' && nombre.endsWith('.html')) || (regla.source === '/admin/(.*)' && nombre.startsWith('/admin/'));
        if (ok) for (const h of regla.headers) res.setHeader(h.key, h.value);
      }
      res.setHeader('Content-Type', { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' }[path.extname(archivo)] || 'application/octet-stream');
      res.end(contenido);
    } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('No encontrado'); }
  });
  await new Promise(resolve => servidor.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${servidor.address().port}`, cerrar: () => new Promise(resolve => servidor.close(resolve)) };
}

const { chromium } = await import(process.env.FITGEAR_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.FITGEAR_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const [sitioCatalogo, sitioAdmin] = await Promise.all(['catalogo', 'admin'].map(servirSitio));
const ctx = await browser.newContext();
const xss = '<img src=x onerror="globalThis.fitgearXss=1">';
const img1px = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC0sAAAAASUVORK5CYII=';
const datos = {
  productos: [{ id: 1, nombre: xss, marca: 'Marca QA', publicado: true, precio: 100, existencias: 2, estado: 'disponible', imagen_url: img1px, imagenes: [] }],
  clientes: [{ id: 1, nombre: 'Contacto privado QA', telefono: '55551234', empresa: 'Empresa QA', observaciones: 'Notas QA' }],
  solicitudes: [{ id: 1, cliente_id: 1, nombre: 'Contacto privado QA', telefono: '55551234', correo: '', mensaje: 'Consulta QA', estado: 'pendiente', estado_comercial: 'cotizada', tipo: 'catalogo', operacion: 'compra', origen: 'catalogo_web', creado_en: '2026-10-19T12:00:00Z', solicitud_productos: [{ producto_id: 1, nombre_producto: 'Máquina QA', cantidad: 1 }] }],
  seguimientos: [], cotizaciones: [], ventas: [], pagos: [], clientes_fuentes: [], cotizacion_eventos: []
};

let adminPermitido = true;
await ctx.route('https://*.supabase.co/**', async route => {
  const req = route.request(), u = new URL(req.url());
  let r;
  if (u.pathname === '/auth/v1/token') r = { access_token: `token-${Date.now()}`, expires_in: 3600 };
  else if (u.pathname.endsWith('/es_admin')) r = adminPermitido;
  else if (u.pathname.startsWith('/auth/v1/logout')) { await route.fulfill({ status: 204 }); return; }
  else if (u.pathname.endsWith('/solicitar_cotizacion')) { const b = req.postDataJSON(); r = { id: 1, numero: b.p_clave, estado: 'pendiente' }; }
  else { const tabla = u.pathname.split('/').pop(); r = req.method() === 'PATCH' ? [Object.assign(datos[tabla][0], req.postDataJSON())] : datos[tabla]; }
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(r) });
});

const page = await ctx.newPage();
const errores = [];
page.on('pageerror', e => errores.push(e.message));

try {
  const res = await page.goto(sitioCatalogo.url);
  assert.match(res.headers()['content-security-policy'], /script-src 'self'/);
  await page.locator('.tarjeta-producto').waitFor();
  assert.equal(await page.locator('.producto-nombre').textContent(), xss);
  assert.equal(await page.evaluate(() => globalThis.fitgearXss), undefined);
  for (const privada of ['/admin/', '/supabase/esquema_fitgear.sql', '/js/cotizaciones.js', '/.env']) {
    assert.equal((await ctx.request.get(sitioCatalogo.url + privada)).status(), 404);
  }

  await page.goto(sitioAdmin.url);
  adminPermitido = false;
  await page.locator('#email').fill('qa@example.invalid');
  await page.locator('#password').fill('ficticia');
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await page.locator('#mensaje').getByText(/permisos ADMIN/).waitFor();

  adminPermitido = true;
  await page.locator('#email').fill('qa@example.invalid');
  await page.locator('#password').fill('ficticia');
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await page.locator('#administracion:not([hidden])').waitFor();
  await page.locator('#nav-clientes').click();
  await page.getByText('Contacto privado QA', { exact: true }).waitFor();
  await page.locator('#cerrar-sesion').click();
  await page.locator('#login:not([hidden])').waitFor();
  assert.equal(await page.locator('#lista-clientes').textContent(), '');
  assert.deepEqual(errores, []);
  console.log('E2E navegador OK: catálogo, CSP, XSS, login ADMIN, CRM y logout.');
} finally {
  await browser.close();
  await Promise.all([sitioCatalogo.cerrar(), sitioAdmin.cerrar()]);
}
