import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('recupera una merma después de perder la respuesta, cerrar y recargar', async ({ page, request }, testInfo) => {
  const contrasena = process.env.E2E_CONTRASENA;
  test.skip(process.env.E2E_PREPARACION_AISLADO !== '1' || !contrasena, 'Requiere una base de prueba desechable y la cuenta de Dirección.');
  const nombreUsuario = process.env.E2E_USUARIO ?? 'direccion';
  const sesion = await request.post('/api/v1/auth/login', { data: { nombreUsuario, contrasena } });
  expect(sesion.ok()).toBeTruthy();
  const headers = { Authorization: 'Bearer ' + (await sesion.json()).tokenAcceso };
  const nombre = 'Merma recuperable ' + testInfo.project.name + ' ' + randomUUID().slice(0, 8);
  const alta = await request.post('/api/v1/bebidas', {
    headers, data: { nombre, presentacion: '750 ml', tipoId: 3, unidadId: 1, unidadesPorBulto: 6 },
  });
  expect(alta.status()).toBe(201);
  const bebidaId = (await alta.json()).id as number;
  const recuento = await request.post('/api/v1/ajustes/recuento', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: { ubicacionId: 1, bebidaId, cantidadContada: 10, motivoId: 12 },
  });
  expect(recuento.status()).toBe(200);
  async function saldo() {
    const consulta = await request.get('/api/v1/stock?ubicacionId=1', { headers });
    expect(consulta.ok()).toBeTruthy();
    const datos = await consulta.json() as { renglones: { bebida: { id: number }; cantidad: number }[] };
    return datos.renglones.find((r) => r.bebida.id === bebidaId)?.cantidad;
  }
  expect(await saldo()).toBe(10);

  async function ingresar(usuario: string, clave: string) {
    await page.goto('/login');
    await page.getByLabel('Usuario', { exact: true }).fill(usuario);
    await page.getByLabel('Contraseña', { exact: true }).fill(clave);
    await page.getByRole('button', { name: 'Ingresar' }).click();
    await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  }
  async function salir() {
    const cerrar = page.getByRole('button', { name: 'Cerrar sesión', exact: true });
    if (!(await cerrar.isVisible())) await page.getByRole('button', { name: 'Más', exact: true }).click();
    await cerrar.click();
    await page.waitForURL((url) => url.pathname.endsWith('/login'));
  }
  await ingresar(nombreUsuario, contrasena!);
  await page.goto('/existencias');
  async function abrir() {
    await page.getByRole('combobox', { name: 'Ubicación' }).selectOption('1');
    const accion = page.getByRole('button', { name: 'Declarar rotura' });
    const fila = page.getByRole('listitem').filter({ hasText: nombre }).filter({ has: accion });
    await fila.getByRole('button', { name: 'Declarar rotura' }).click();
    return page.getByRole('dialog', { name: 'Declarar rotura' });
  }

  const peticiones: { clave: string; cuerpo: string | null }[] = [];
  await page.route('**/api/v1/ajustes/rotura', async (ruta) => {
    const pedido = ruta.request();
    peticiones.push({ clave: pedido.headers()['idempotency-key'], cuerpo: pedido.postData() });
    if (peticiones.length > 1) return ruta.continue();
    const registrada = await ruta.fetch();
    expect(registrada.status()).toBe(200);
    await ruta.abort('failed');
  });

  const dialogo = await abrir();
  await dialogo.getByRole('button', { name: 'Sumar 1' }).last().click();
  await dialogo.getByLabel('Detalle').fill('Una botella rota');
  await dialogo.getByRole('button', { name: 'Declarar rotura' }).click();
  await expect(dialogo.getByText(/No pudimos comunicarnos/)).toBeVisible();
  expect(await saldo()).toBe(9);
  await dialogo.getByRole('button', { name: 'Cancelar' }).click();
  if (process.env.E2E_DEMO_CONTRASENA && nombreUsuario !== 'nicolas.herrera') {
    await salir();
    await ingresar('nicolas.herrera', process.env.E2E_DEMO_CONTRASENA);
    await page.goto('/existencias');
    const otraCuenta = await abrir();
    await expect(otraCuenta.getByRole('button', { name: 'Recuperar rotura' })).toHaveCount(0);
    await expect(page.getByText(/Operaciones de stock pendientes/)).toHaveCount(0);
    await otraCuenta.getByRole('button', { name: 'Cancelar' }).click();
    await salir();
    await ingresar(nombreUsuario, contrasena!);
    await page.goto('/existencias');
  }
  await page.reload();
  const reabierto = await abrir();
  await reabierto.getByRole('button', { name: 'Recuperar rotura' }).click();
  await expect(page.getByText('Rotura de ' + nombre + ' 750 ml registrada', { exact: false })).toBeVisible();

  expect(peticiones).toHaveLength(2);
  expect(peticiones[0].clave).toMatch(/^[a-f0-9]{32}$/);
  expect(peticiones[1]).toEqual(peticiones[0]);
  expect(await saldo()).toBe(9);
});
