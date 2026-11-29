import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';

const nombreUsuario = process.env.E2E_USUARIO ?? 'direccion';
const contrasena = process.env.E2E_CONTRASENA;
test.skip(process.env.E2E_PREPARACION_AISLADO !== '1' || !contrasena, 'Requiere una base de prueba desechable y la cuenta de Dirección.');
test.setTimeout(90_000);

async function preparar(request: APIRequestContext, info: TestInfo, ubicacionId: number, inicial: number) {
  const sesion = await request.post('/api/v1/auth/login', { data: { nombreUsuario, contrasena } });
  expect(sesion.ok()).toBeTruthy();
  const headers = { Authorization: 'Bearer ' + (await sesion.json()).tokenAcceso };
  const nombre = 'ZZ Merma B2 ' + info.project.name + ' ' + randomUUID().slice(0, 8);
  const alta = await request.post('/api/v1/bebidas', {
    headers, data: { nombre, presentacion: '750 ml', tipoId: 3, unidadId: 1, unidadesPorBulto: 6 },
  });
  expect(alta.status()).toBe(201);
  const bebidaId = (await alta.json()).id as number;

  async function recuento(cantidadContada: number) {
    const respuesta = await request.post('/api/v1/ajustes/recuento', {
      headers: { ...headers, 'Idempotency-Key': randomUUID() },
      data: { ubicacionId, bebidaId, cantidadContada, motivoId: 12 },
    });
    expect(respuesta.status()).toBe(200);
  }

  async function saldo() {
    const consulta = await request.get('/api/v1/stock?ubicacionId=' + ubicacionId, { headers });
    expect(consulta.ok()).toBeTruthy();
    const datos = await consulta.json() as { renglones: { bebida: { id: number }; cantidad: number }[] };
    return datos.renglones.find((r) => r.bebida.id === bebidaId)?.cantidad ?? 0;
  }

  async function abrir(page: Page) {
    await page.goto('/existencias');
    await page.getByRole('combobox', { name: 'Ubicación' }).selectOption(String(ubicacionId));
    const fila = page.getByRole('listitem').filter({ hasText: nombre });
    await fila.getByRole('button', { name: 'Declarar rotura' }).click();
    return page.getByRole('dialog', { name: 'Declarar rotura' });
  }

  await recuento(inicial);
  expect(await saldo()).toBe(inicial);
  return { nombre, recuento, saldo, abrir };
}

async function ingresar(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Usuario', { exact: true }).fill(nombreUsuario);
  await page.getByLabel('Contraseña', { exact: true }).fill(contrasena!);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
}

const RUTA = '**/api/v1/ajustes/rotura';

test('un rechazo de una pestaña no libera la clave del reintento de la otra', async ({ page, context, request }, info) => {
  const { abrir, recuento, saldo, nombre } = await preparar(request, info, 1, 10);
  await ingresar(page);
  const primero = await abrir(page);
  // Otro recuento deja en cero el saldo entre la apertura del diálogo y el primer envío.
  await recuento(0);
  const rechazo = Promise.withResolvers<void>();
  const devolverRechazo = Promise.withResolvers<void>();
  const capturados: { clave: string; cuerpo: string | null }[] = [];
  await page.route(RUTA, async (ruta) => {
    capturados.push({ clave: ruta.request().headers()['idempotency-key'], cuerpo: ruta.request().postData() });
    const respuesta = await ruta.fetch();
    expect(respuesta.status()).toBe(422);
    rechazo.resolve();
    await devolverRechazo.promise;
    await ruta.fulfill({ response: respuesta });
  });
  await primero.getByRole('button', { name: 'Sumar 1' }).last().click();
  await primero.getByRole('button', { name: 'Declarar rotura' }).click();
  await rechazo.promise;
  const otra = await context.newPage();
  const segundo = await abrir(otra);
  const pendiente = Promise.withResolvers<void>();
  const tramitar = Promise.withResolvers<void>();
  await otra.route(RUTA, async (ruta) => {
    capturados.push({ clave: ruta.request().headers()['idempotency-key'], cuerpo: ruta.request().postData() });
    if (capturados.length > 2) return ruta.continue();
    pendiente.resolve();
    await tramitar.promise;
    const respuesta = await ruta.fetch();
    expect(respuesta.status()).toBe(200);
    await ruta.abort('failed');
  });

  await segundo.getByRole('button', { name: 'Recuperar rotura', exact: true }).click();
  await pendiente.promise;
  devolverRechazo.resolve();
  await expect(primero.getByText(/Stock insuficiente/)).toBeVisible();
  await recuento(10);
  tramitar.resolve();
  await expect(segundo.getByText(/No pudimos comunicarnos/)).toBeVisible();
  expect(await saldo()).toBe(9);

  await segundo.getByRole('button', { name: 'Recuperar rotura', exact: true }).click();
  await expect(otra.getByText('Rotura de ' + nombre + ' 750 ml registrada', { exact: false })).toBeVisible();
  expect(capturados).toHaveLength(3);
  expect(capturados[1]).toEqual(capturados[0]);
  expect(capturados[2]).toEqual(capturados[0]);
  expect(await saldo()).toBe(9);
});

test('una merma en curso se recupera sin fila de existencias al cerrar la pestaña con saldo cero', async ({ page, context, request }, info) => {
  const { abrir, saldo, nombre } = await preparar(request, info, 2, 1);
  await ingresar(page);
  const dialogo = await abrir(page);
  const confirmado = Promise.withResolvers<void>();
  let clave = '';
  let cuerpo: string | null = null;
  await page.route(RUTA, async (ruta) => {
    clave = ruta.request().headers()['idempotency-key'];
    cuerpo = ruta.request().postData();
    expect((await ruta.fetch()).status()).toBe(200);
    confirmado.resolve();
    await new Promise<void>((resolver) => page.once('close', () => resolver()));
  });
  await dialogo.getByRole('button', { name: 'Sumar 1' }).last().click();
  await dialogo.getByRole('button', { name: 'Declarar rotura' }).click();
  await confirmado.promise;
  expect(await saldo()).toBe(0);
  const reabierta = await context.newPage();
  await page.close();
  await reabierta.goto('/existencias');
  const ubicacion = reabierta.getByRole('combobox', { name: 'Ubicación' });
  await Promise.all([
    reabierta.waitForResponse((r) => r.url().includes('/stock?ubicacionId=2')),
    ubicacion.selectOption('2'),
  ]);
  await expect(reabierta.getByRole('listitem').filter({ hasText: nombre })).toHaveCount(0);
  const respuesta = reabierta.waitForResponse((r) => r.url().includes('/api/v1/ajustes/rotura') && r.request().method() === 'POST');
  await reabierta.getByText('Operaciones de stock pendientes (1)', { exact: true }).click();
  await reabierta.getByRole('button', { name: /^Recuperar rotura de ubicación 2/ }).click();
  const recuperada = await respuesta;
  expect(recuperada.status()).toBe(200);
  expect(recuperada.request().headers()['idempotency-key']).toBe(clave);
  expect(recuperada.request().postData()).toBe(cuerpo);
  await expect(reabierta.getByText('Operación de stock recuperada.')).toBeVisible();
  expect(await saldo()).toBe(0);
});
