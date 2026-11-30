import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Motivo } from '../../api/catalogos';
import { _reiniciarCliente } from '../../api/cliente';
import type { Existencias, UbicacionConsultable } from '../../api/stock';
import { backendFalso, json, montar, pedidos, problema, sesionDe, type Pedido } from '../../test/backendFalso';

const FERNET = { id: 1, nombre: 'Fernet Branca', presentacion: '750 ml', tipo: 'Destilado', unidad: 'Caja', unidadesPorBulto: 6, activo: true };
const UBICACIONES: UbicacionConsultable[] = [{ ubicacion: { id: 4, nombre: 'Barra Santa Bárbara', tipo: 'BARRA' } }];
const EXISTENCIAS: Existencias = { ubicacion: { id: 4, nombre: 'Barra Santa Bárbara' }, renglones: [{ bebida: FERNET, cantidad: 10, estado: 'OK' }] };
const MOTIVOS: Motivo[] = [
  { id: 1, ambito: 'CANCELACION', nombre: 'Desistimiento del cliente', activo: true },
  { id: 10, ambito: 'AJUSTE', nombre: 'Error de carga', activo: true },
  { id: 11, ambito: 'AJUSTE', nombre: 'Rotura', activo: true },
  { id: 12, ambito: 'AJUSTE', nombre: 'Recuento físico', activo: true },
  { id: 13, ambito: 'AJUSTE', nombre: 'Otro', activo: true },
];

function backend({ metodo, ruta, cuerpo }: Pedido) {
  if (ruta === '/stock/ubicaciones') return json(200, UBICACIONES);
  if (ruta === '/stock?ubicacionId=4') return json(200, EXISTENCIAS);
  if (ruta === '/stock') return json(200, { ubicacion: null, renglones: EXISTENCIAS.renglones });
  if (ruta === '/motivos') return json(200, MOTIVOS);
  if (metodo === 'POST' && ruta === '/ajustes/recuento') {
    const { cantidadContada } = cuerpo as { cantidadContada: number };
    return json(200, { registrado: cantidadContada !== 10, movimientoId: 1, tipo: 'AJUSTE', saldoAnterior: 10, saldo: cantidadContada, diferencia: cantidadContada - 10, avisoSaldoNegativo: false });
  }
  if (ruta === '/ajustes/rotura/resolucion') return problema(409, 'OPERACION_CANCELADA', 'Intento cancelado.');
  if (metodo === 'POST' && ruta === '/ajustes/rotura') {
    const { cantidad } = cuerpo as { cantidad: number };
    if (cantidad > 10) return problema(422, 'STOCK_INSUFICIENTE', 'Stock insuficiente. Ajustá las cantidades o registrá un ingreso.');
    return json(200, { registrado: true, movimientoId: 2, tipo: 'MERMA', saldoAnterior: 10, saldo: 10 - cantidad, diferencia: -cantidad, avisoSaldoNegativo: 10 - cantidad < 0 });
  }
  return undefined;
}

beforeEach(() => {
  localStorage.clear();
  _reiniciarCliente();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function abrir(persona: ReturnType<typeof userEvent.setup>, accion: string) {
  const tarjeta = (await screen.findByText('Fernet Branca')).closest('li') as HTMLElement;
  await persona.click(within(tarjeta).getByRole('button', { name: accion }));
  return screen.findByRole('dialog', { name: accion });
}

describe('UI-38 · ajuste de stock', () => {
  it('el recuento muestra la diferencia antes de registrarla', async () => {
    const fetchMock = backendFalso(sesionDe(['COMPRAS']), backend);
    const persona = userEvent.setup();
    montar('/existencias');

    const dialogo = await abrir(persona, 'Registrar recuento');
    expect(within(dialogo).getByText('1 caja y 4 botellas')).toBeInTheDocument();
    expect(within(dialogo).getByText('Coincide con el saldo: no hay nada para registrar.')).toBeInTheDocument();
    expect(within(dialogo).getByLabelText('Motivo')).toHaveValue('12');
    expect(within(within(dialogo).getByLabelText('Motivo')).queryByRole('option', { name: 'Desistimiento del cliente' })).not.toBeInTheDocument();
    await persona.click(within(dialogo).getAllByRole('button', { name: 'Sumar 1' })[0]);
    expect(within(dialogo).getByText('Se registra un ajuste de +1 caja.')).toBeInTheDocument();
    await persona.click(within(dialogo).getByRole('button', { name: 'Registrar recuento' }));

    expect(await screen.findByText('Recuento de Fernet Branca 750 ml registrado: ajuste de +1 caja en Barra Santa Bárbara.')).toBeInTheDocument();
    expect(pedidos(fetchMock).find((p) => p.ruta === '/ajustes/recuento')?.cuerpo).toEqual({
      ubicacionId: 4, bebidaId: 1, cantidadContada: 16, motivoId: 12, detalle: '',
    });
  });

  it('un recuento igual al saldo no registra nada y lo dice', async () => {
    backendFalso(sesionDe(['ADMINISTRACION']), backend);
    const persona = userEvent.setup();
    montar('/existencias');

    const dialogo = await abrir(persona, 'Registrar recuento');
    await persona.click(within(dialogo).getByRole('button', { name: 'Registrar recuento' }));
    expect(await screen.findByText('El recuento de Fernet Branca 750 ml coincide con el saldo: no hay nada para registrar.')).toBeInTheDocument();
  });

  it('una rotura superior al saldo mantiene el formulario abierto con el error', async () => {
    const fetchMock = backendFalso(sesionDe(['COMPRAS']), backend);
    const persona = userEvent.setup();
    montar('/existencias');

    const dialogo = await abrir(persona, 'Declarar rotura');
    expect(within(dialogo).getByLabelText('Motivo')).toHaveValue('Rotura');
    expect(within(dialogo).getByLabelText('Motivo')).toHaveAttribute('readonly');
    expect(within(dialogo).queryByRole('combobox', { name: 'Motivo' })).not.toBeInTheDocument();
    await persona.click(within(dialogo).getByRole('button', { name: 'Declarar rotura' }));
    expect(within(dialogo).getByText('Cargá cuántas botellas se rompieron.')).toBeInTheDocument();
    await persona.click(within(dialogo).getAllByRole('button', { name: 'Sumar 1' })[0]);
    await persona.click(within(dialogo).getAllByRole('button', { name: 'Sumar 1' })[0]);
    await persona.type(within(dialogo).getByRole('textbox', { name: /Detalle/ }), 'Se cayó un cajón');
    await persona.click(within(dialogo).getByRole('button', { name: 'Declarar rotura' }));

    expect(await screen.findByText(/Stock insuficiente. Ajustá las cantidades/)).toBeInTheDocument();
    expect(pedidos(fetchMock).find((p) => p.ruta === '/ajustes/rotura')?.cuerpo).toEqual({
      ubicacionId: 4, bebidaId: 1, cantidad: 12, motivoId: 11, detalle: 'Se cayó un cajón',
    });
  });

  it('la rotura usa el id actual del catálogo sin depender del id inicial', async () => {
    const fetchMock = backendFalso(sesionDe(['COMPRAS']), (p) => p.ruta === '/motivos'
      ? json(200, MOTIVOS.map((m) => m.id === 11 ? { ...m, id: 80 } : m)) : backend(p));
    const persona = userEvent.setup();
    montar('/existencias');
    const dialogo = await abrir(persona, 'Declarar rotura');
    await persona.click(within(dialogo).getAllByRole('button', { name: 'Sumar 1' })[0]);
    await persona.click(within(dialogo).getByRole('button', { name: 'Declarar rotura' }));
    expect(pedidos(fetchMock).find((p) => p.ruta === '/ajustes/rotura')?.cuerpo).toMatchObject({ motivoId: 80 });
  });

  it('recupera una rotura confirmada con respuesta perdida después de cerrar el diálogo', async () => {
    let saldo = 10;
    const respuestas = new Map<string, object>();
    const fetchMock = backendFalso(sesionDe(['COMPRAS']), (p) => {
      if (p.ruta !== '/ajustes/rotura') return backend(p);
      const init = fetchMock.mock.calls.at(-1)?.[1];
      const clave = new Headers(init?.headers).get('Idempotency-Key')!;
      const previa = respuestas.get(clave);
      if (previa) return json(200, previa);
      const { cantidad } = p.cuerpo as { cantidad: number };
      const saldoAnterior = saldo;
      saldo -= cantidad;
      respuestas.set(clave, { registrado: true, tipo: 'MERMA', saldoAnterior, saldo, diferencia: -cantidad });
      throw new TypeError('Respuesta perdida');
    });
    const persona = userEvent.setup();
    montar('/existencias');
    const dialogo = await abrir(persona, 'Declarar rotura');
    await persona.click(within(dialogo).getAllByRole('button', { name: 'Sumar 1' })[1]);
    await persona.type(within(dialogo).getByRole('textbox', { name: /Detalle/ }), 'Una botella');
    await persona.click(within(dialogo).getByRole('button', { name: 'Declarar rotura' }));
    await within(dialogo).findByText(/No pudimos comunicarnos/);
    expect(saldo).toBe(9);
    await persona.click(within(dialogo).getByRole('button', { name: 'Cancelar' }));
    const reabierto = await abrir(persona, 'Declarar rotura');
    await persona.click(within(reabierto).getByRole('button', { name: 'Recuperar rotura' }));
    await screen.findByText(/Rotura de Fernet Branca 750 ml registrada/);

    const intentos = fetchMock.mock.calls.filter(([ruta]) => ruta.endsWith('/ajustes/rotura'));
    expect(intentos).toHaveLength(2);
    expect(intentos[0][1]?.body).toBe(intentos[1][1]?.body);
    expect(respuestas.size).toBe(1);
    expect(saldo).toBe(9);
  });

  it.each(['ausente', 'inactivo', 'renombrado', 'otro ámbito'])('no declara rotura si el motivo está %s', async (caso) => {
    const motivos = MOTIVOS.filter((m) => caso !== 'ausente' || m.id !== 11).map((m) => m.id !== 11 ? m : {
      ...m,
      activo: caso !== 'inactivo',
      nombre: caso === 'renombrado' ? 'Motivo renombrado' : m.nombre,
      ambito: caso === 'otro ámbito' ? 'CANCELACION' as const : m.ambito,
    });
    const fetchMock = backendFalso(sesionDe(['COMPRAS']), (p) => p.ruta === '/motivos' ? json(200, motivos) : backend(p));
    const persona = userEvent.setup();
    montar('/existencias');
    const dialogo = await abrir(persona, 'Declarar rotura');
    expect(within(dialogo).getByText(/No está disponible el motivo «Rotura»/)).toBeInTheDocument();
    const declarar = within(dialogo).getByRole('button', { name: 'Declarar rotura' });
    expect(declarar).toBeDisabled();
    await persona.click(declarar);
    expect(pedidos(fetchMock).some((p) => p.ruta === '/ajustes/rotura')).toBe(false);
  });

  it.each([10, 11, 13])('el recuento conserva la selección del motivo %s', async (motivoId) => {
    const fetchMock = backendFalso(sesionDe(['COMPRAS']), backend);
    const persona = userEvent.setup();
    montar('/existencias');
    const dialogo = await abrir(persona, 'Registrar recuento');
    await persona.selectOptions(within(dialogo).getByRole('combobox', { name: 'Motivo' }), String(motivoId));
    if (motivoId === 13) expect(within(dialogo).getByText('Con «Otro», contá qué pasó.')).toBeInTheDocument();
    await persona.type(within(dialogo).getByRole('textbox', { name: /Detalle/ }), 'Detalle del recuento');
    await persona.click(within(dialogo).getAllByRole('button', { name: 'Sumar 1' })[0]);
    await persona.click(within(dialogo).getByRole('button', { name: 'Registrar recuento' }));
    expect(pedidos(fetchMock).find((p) => p.ruta === '/ajustes/recuento')?.cuerpo).toMatchObject({ motivoId, detalle: 'Detalle del recuento' });
  });

  it('en el total del complejo no hay ajustes, porque hace falta una ubicación', async () => {
    backendFalso(sesionDe(['COMPRAS']), backend);
    const persona = userEvent.setup();
    montar('/existencias');

    await screen.findByText('Fernet Branca');
    await persona.selectOptions(screen.getByLabelText('Ubicación'), 'todas');
    await screen.findByText('Fernet Branca');
    expect(screen.queryByRole('button', { name: 'Registrar recuento' })).not.toBeInTheDocument();
  });

  it('el aviso de saldo negativo lleva a Existencias', async () => {
    const aviso = { id: 40, tipo: 'ALERTA_STOCK', mensaje: 'Saldo negativo de Gin Bombay 750 ml en Barra Avril: falta registrar un movimiento.', eventoId: null, fechaHora: '2026-10-08T02:15:00-03:00', leida: false };
    backendFalso(sesionDe(['COMPRAS']), (p) => {
      if (p.ruta === '/notificaciones/sin-leer') return json(200, { cantidad: 1 });
      if (p.ruta.startsWith('/notificaciones?')) return json(200, { notificaciones: [aviso], pagina: 0, hayMas: false, sinLeer: 1 });
      if (p.metodo === 'POST' && p.ruta === '/notificaciones/40/lectura') return new Response(null, { status: 204 });
      return backend(p);
    });
    const persona = userEvent.setup();
    const router = montar('/notificaciones');

    await persona.click(await screen.findByRole('button', { name: /Saldo negativo de Gin Bombay/ }));
    expect(router.state.location.pathname).toBe('/existencias');
  });
});
