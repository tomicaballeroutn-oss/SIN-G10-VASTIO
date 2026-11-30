import { randomUUID } from 'node:crypto';
import { chromium, expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';

const nombreUsuario = process.env.E2E_USUARIO ?? 'direccion';
const contrasena = process.env.E2E_CONTRASENA;
test.skip(process.env.E2E_PREPARACION_AISLADO !== '1' || !contrasena, 'Requiere una base de prueba desechable y la cuenta de Dirección.');
test.setTimeout(90_000);

async function preparar(request: APIRequestContext, info: TestInfo, ubicacionId: number, inicial: number) {
  const sesion = await request.post('/api/v1/auth/login', { data: { nombreUsuario, contrasena } });
  expect(sesion.ok()).toBeTruthy();
  const { tokenAcceso, usuario } = await sesion.json();
  const headers = { Authorization: 'Bearer ' + tokenAcceso };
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
  return { nombre, recuento, saldo, abrir, bebidaId, usuarioId: usuario.id as number };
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


test('un envío abandonado y rechazado se cancela antes de registrar una merma corregida', async ({ page, context, request }, info) => {
  const { abrir, saldo, bebidaId, usuarioId } = await preparar(request, info, 1, 10);
  await ingresar(page);
  const ambito = [usuarioId, 'rotura', '1/' + bebidaId];
  const llave = 'vastio:stock:v1:' + JSON.stringify(ambito);
  const cuerpo = { ubicacionId: 1, bebidaId, cantidad: 1, motivoId: 12 };
  await page.evaluate(({ ambito, cuerpo }) => {
    const modulo = '/src/api/operacionesStock.ts';
    void import(modulo).then(({ enviarOperacionStock }) =>
      enviarOperacionStock(ambito, () => new Promise(() => {}), { pedido: cuerpo }));
  }, { ambito, cuerpo });
  await page.waitForFunction((llave) => localStorage.getItem(llave), llave);
  const clave = await page.evaluate((llave) => JSON.parse(localStorage.getItem(llave)!).clave as string, llave);
  await page.close();

  const otra = await context.newPage();
  await otra.goto('/existencias');
  await otra.getByText('Operaciones de stock pendientes (1)', { exact: true }).click();
  for (let i = 0; i < 2; i++) {
    const rechazo = otra.waitForResponse((r) => r.url().endsWith('/ajustes/rotura'));
    await otra.getByRole('button', { name: /^Recuperar rotura de ubicación 1/ }).click();
    expect(await (await rechazo).json()).toMatchObject({ codigo: 'MOTIVO_INVALIDO' });
  }

  const cancelacion = otra.waitForResponse((r) => r.url().endsWith('/ajustes/rotura/resolucion'));
  await otra.getByRole('button', { name: /^Cancelar si sigue pendiente rotura de ubicación 1/ }).click();
  const terminal = await cancelacion;
  expect(terminal.request().headers()['idempotency-key']).toBe(clave);
  expect(await terminal.json()).toMatchObject({ codigo: 'OPERACION_CANCELADA' });
  await expect(otra.getByText(/Intento cancelado/)).toBeVisible();
  const tardia = await otra.evaluate(async ({ clave, cuerpo, url, autorizacion }) => {
    const respuesta = await fetch(url, {
      method: 'POST', headers: { Authorization: autorizacion, 'Content-Type': 'application/json', 'Idempotency-Key': clave },
      body: JSON.stringify(cuerpo),
    });
    return { status: respuesta.status, datos: await respuesta.json() };
  }, { clave, cuerpo, url: terminal.url().replace(/\/resolucion$/, ''), autorizacion: (await terminal.request().allHeaders()).authorization });
  expect(tardia).toMatchObject({ status: 409, datos: { codigo: 'OPERACION_CANCELADA' } });
  expect(await saldo()).toBe(10);

  const corregida = await abrir(otra);
  await corregida.getByRole('button', { name: 'Sumar 1' }).last().click();
  const nueva = otra.waitForResponse((r) => r.url().endsWith('/ajustes/rotura'));
  await corregida.getByRole('button', { name: 'Declarar rotura' }).click();
  const respuesta = await nueva;
  expect(respuesta.status()).toBe(200);
  expect(respuesta.request().headers()['idempotency-key']).not.toBe(clave);
  expect(await saldo()).toBe(9);
});

test('cancelar devuelve el comprobante si otra pestaña ya confirmó la misma clave', async ({ page, context, request }, info) => {
  const { abrir, saldo } = await preparar(request, info, 1, 10);
  await ingresar(page);
  const dialogo = await abrir(page);
  const confirmada = Promise.withResolvers<void>();
  const devolver = Promise.withResolvers<void>();
  await page.route(RUTA, async (ruta) => {
    const respuesta = await ruta.fetch();
    expect(respuesta.status()).toBe(200);
    confirmada.resolve();
    await devolver.promise;
    await ruta.fulfill({ response: respuesta });
  });
  await dialogo.getByRole('button', { name: 'Sumar 1' }).last().click();
  await dialogo.getByRole('button', { name: 'Declarar rotura' }).click();
  await confirmada.promise;
  try {
    const otra = await context.newPage();
    await otra.goto('/existencias');
    await otra.getByText('Operaciones de stock pendientes (1)', { exact: true }).click();
    const resolver = otra.waitForResponse((r) => r.url().endsWith('/ajustes/rotura/resolucion'));
    await otra.getByRole('button', { name: /^Cancelar si sigue pendiente rotura de ubicación 1/ }).click();
    expect(await (await resolver).json()).toMatchObject({ saldo: 9 });
    await expect(otra.getByText('Operación de stock recuperada.')).toBeVisible();
    expect(await saldo()).toBe(9);
  } finally {
    devolver.resolve();
  }
});


test('cancela una cantidad fuera de rango después de reiniciar Chrome y corrige con un solo descuento', async ({ request, baseURL }, info) => {
  const { abrir, saldo } = await preparar(request, info, 1, 10);
  const perfil = info.outputPath('perfil-chrome');
  const iniciar = () => chromium.launchPersistentContext(perfil, { channel: 'chrome', baseURL });
  let contexto = await iniciar();
  try {
    let pagina = contexto.pages()[0];
    await ingresar(pagina);
    const dialogo = await abrir(pagina);
    await dialogo.locator('input[inputmode="numeric"]').first().fill('100000000');
    const interceptada = Promise.withResolvers<{ clave: string; cuerpo: Record<string, unknown> }>();
    await pagina.route(RUTA, async (ruta) => {
      const clave = ruta.request().headers()['idempotency-key'];
      const cuerpo = ruta.request().postDataJSON();
      await ruta.abort('failed');
      interceptada.resolve({ clave, cuerpo });
    }, { times: 1 });
    await dialogo.getByRole('button', { name: 'Declarar rotura', exact: true }).click();
    const { clave, cuerpo } = await interceptada.promise;
    expect(cuerpo.cantidad).toBe(600000000);
    expect(await saldo()).toBe(10);
    await contexto.close();

    contexto = await iniciar();
    pagina = contexto.pages()[0];
    await pagina.goto('/existencias');
    await pagina.getByText('Operaciones de stock pendientes (1)', { exact: true }).click();
    const rechazo = pagina.waitForResponse((r) => r.url().endsWith('/ajustes/rotura'));
    await pagina.getByRole('button', { name: /^Recuperar rotura de ubicación 1/ }).click();
    expect(await (await rechazo).json()).toMatchObject({ codigo: 'DATOS_INVALIDOS' });

    const respuesta = pagina.waitForResponse((r) => r.url().endsWith('/ajustes/rotura/resolucion'));
    await pagina.getByRole('button', { name: /^Cancelar si sigue pendiente rotura de ubicación 1/ }).click();
    const cancelacion = await respuesta;
    expect(cancelacion.request().headers()['idempotency-key']).toBe(clave);
    expect(cancelacion.request().postData()).toBeNull();
    expect(await cancelacion.json()).toMatchObject({ codigo: 'OPERACION_CANCELADA' });
    await expect(pagina.getByText(/Intento cancelado/)).toBeVisible();

    const headers = { Authorization: (await cancelacion.request().allHeaders()).authorization, 'Idempotency-Key': clave };
    expect((await request.post('/api/v1/ajustes/rotura', { headers, data: cuerpo })).status()).toBe(400);
    // Una solicitud que pasa la validación tampoco puede utilizar la clave sellada.
    const tardiaValida = await request.post('/api/v1/ajustes/rotura', { headers, data: { ...cuerpo, cantidad: 1 } });
    expect(await tardiaValida.json()).toMatchObject({ codigo: 'OPERACION_CANCELADA' });
    expect(await saldo()).toBe(10);

    const corregida = await abrir(pagina);
    await corregida.getByRole('button', { name: 'Sumar 1' }).last().click();
    const confirmado = pagina.waitForResponse((r) => r.url().endsWith('/ajustes/rotura'));
    await corregida.getByRole('button', { name: 'Declarar rotura', exact: true }).click();
    const nueva = await confirmado;
    expect(nueva.status()).toBe(200);
    expect(nueva.request().headers()['idempotency-key']).not.toBe(clave);
    expect(await saldo()).toBe(9);
  } finally {
    await contexto.close();
  }
});
