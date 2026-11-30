import { act, renderHook } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { SesionContext, type ValorSesion } from '../features/sesion/contexto';
import { ProblemaApi } from './problema';
import type { TipoOperacionStock } from './operacionesStock';
import { useOperacionStock } from './useOperacionStock';

function sesion(id: number) {
  const valor: ValorSesion = {
    estado: 'activa', vencida: false, avisoVencimiento: false,
    usuario: { id, nombreCompleto: 'Compras', nombreUsuario: 'compras', roles: ['COMPRAS'], debeCambiarContrasena: false },
    ingresar: vi.fn(), salir: vi.fn(), seguirTrabajando: vi.fn(),
  };
  return function Proveedor({ children }: PropsWithChildren) {
    return <SesionContext.Provider value={valor}>{children}</SesionContext.Provider>;
  };
}

beforeEach(() => localStorage.clear());

function diferida<T>() {
  let resolve!: (valor: T) => void;
  let reject!: (motivo: unknown) => void;
  const promise = new Promise<T>((resolver, rechazar) => { resolve = resolver; reject = rechazar; });
  return { promise, resolve, reject };
}

it('aísla la recuperación por persona, recurso y tipo, y vuelve a emitir una clave para una operación nueva', async () => {
  const solicitar = vi.fn<(pedido: { cantidad: number }, clave: string, usuarioId: number) => Promise<string>>()
    .mockRejectedValueOnce(ProblemaApi.sinConexion())
    .mockResolvedValue('confirmada');
  const mostrar = (usuario: number, tipo: TipoOperacionStock, recurso: string) =>
    renderHook(() => useOperacionStock(tipo, recurso, solicitar), { wrapper: sesion(usuario) });
  const primero = mostrar(1, 'rotura', '5/8');
  await act(async () => {
    await expect(primero.result.current.iniciar({ cantidad: 1 })).rejects.toMatchObject({ codigo: 'SIN_CONEXION' });
  });
  primero.unmount();
  expect(mostrar(2, 'rotura', '5/8').result.current.pendiente).toBe(false);
  expect(mostrar(1, 'rotura', '5/9').result.current.pendiente).toBe(false);
  expect(mostrar(1, 'recuento', '5/8').result.current.pendiente).toBe(false);

  const reabierto = mostrar(1, 'rotura', '5/8');
  expect(reabierto.result.current.pendiente).toBe(true);
  await act(async () => {
    await expect(reabierto.result.current.iniciar({ cantidad: 2 })).rejects.toMatchObject({ codigo: 'OPERACION_CAMBIO' });
    await expect(reabierto.result.current.recuperar()).resolves.toEqual({ respuesta: 'confirmada', pedido: { cantidad: 1 } });
  });
  expect(solicitar.mock.calls[1]).toEqual(solicitar.mock.calls[0]);
  expect(reabierto.result.current.pendiente).toBe(false);
  await act(async () => { await reabierto.result.current.iniciar({ cantidad: 1 }); });
  expect(solicitar.mock.calls[2][1]).not.toBe(solicitar.mock.calls[0][1]);
});

it('permite corregir un pedido nuevo rechazado por validación y conserva un reintento previamente incierto', async () => {
  const validacion = new ProblemaApi(400, 'DATOS_INVALIDOS', 'Datos inválidos', 'Corregí la cantidad.');
  const solicitar = vi.fn<(pedido: { cantidad: number }, clave: string) => Promise<void>>()
    .mockRejectedValueOnce(validacion)
    .mockRejectedValueOnce(new ProblemaApi(409, 'OPERACION_CANCELADA', 'Cancelada', 'Cancelada'))
    .mockRejectedValueOnce(ProblemaApi.sinConexion())
    .mockRejectedValueOnce(validacion);
  const { result } = renderHook(() => useOperacionStock('rotura', '5/8', solicitar), { wrapper: sesion(1) });
  await act(async () => {
    await expect(result.current.iniciar({ cantidad: -1 })).rejects.toBe(validacion);
  });
  expect(result.current.pendiente).toBe(false);
  await act(async () => {
    await expect(result.current.iniciar({ cantidad: 1 })).rejects.toMatchObject({ codigo: 'SIN_CONEXION' });
    await expect(result.current.recuperar()).rejects.toBe(validacion);
  });
  expect(result.current.pendiente).toBe(true);
  expect(solicitar.mock.calls[1]).toEqual([...solicitar.mock.calls[0], true]);
  expect(solicitar.mock.calls[2]).toEqual(solicitar.mock.calls[3]);
});


it('un 422 anterior no libera la clave mientras otro montaje pueda confirmar el mismo envío', async () => {
  const primera = diferida<string>();
  const segunda = diferida<string>();
  const solicitar = vi.fn<(pedido: { cantidad: number }, clave: string) => Promise<string>>()
    .mockReturnValueOnce(primera.promise)
    .mockReturnValueOnce(segunda.promise)
    .mockResolvedValue('confirmada');
  const montar = () => renderHook(() => useOperacionStock('rotura', '1/2', solicitar), { wrapper: sesion(1) });
  const a = montar();
  let envio!: Promise<unknown>;
  await act(async () => {
    envio = a.result.current.iniciar({ cantidad: 1 }).catch((e: unknown) => e);
    await vi.waitFor(() => expect(solicitar).toHaveBeenCalledTimes(1));
  });
  a.unmount();
  const b = montar();
  let reintento!: Promise<unknown>;
  await act(async () => {
    reintento = b.result.current.recuperar().catch((e: unknown) => e);
    await vi.waitFor(() => expect(solicitar).toHaveBeenCalledTimes(2));
    primera.reject(new ProblemaApi(422, 'STOCK_INSUFICIENTE', 'Sin stock', 'Falta stock.'));
    expect(await envio).toMatchObject({ codigo: 'STOCK_INSUFICIENTE' });
  });
  expect(b.result.current.pendiente).toBe(true);
  await act(async () => {
    segunda.reject(ProblemaApi.sinConexion());
    expect(await reintento).toMatchObject({ codigo: 'SIN_CONEXION' });
    await expect(b.result.current.iniciar({ cantidad: 1 })).rejects.toMatchObject({ codigo: 'OPERACION_CAMBIO' });
    await expect(b.result.current.recuperar()).resolves.toMatchObject({ respuesta: 'confirmada' });
  });
  expect(solicitar.mock.calls).toHaveLength(3);
  expect(solicitar.mock.calls[1]).toEqual(solicitar.mock.calls[0]);
  expect(solicitar.mock.calls[2]).toEqual(solicitar.mock.calls[0]);
  expect(b.result.current.pendiente).toBe(false);
});

it('una respuesta fuera de orden no borra la clave de la operación siguiente', async () => {
  const anterior = diferida<string>();
  const nueva = diferida<string>();
  const solicitar = vi.fn<(pedido: number, clave: string) => Promise<string>>()
    .mockReturnValueOnce(anterior.promise)
    .mockResolvedValueOnce('recuperada')
    .mockReturnValueOnce(nueva.promise);
  const montar = () => renderHook(() => useOperacionStock('recuento', '1/2', solicitar), { wrapper: sesion(1) });
  const a = montar();
  let viejo!: Promise<unknown>;
  await act(async () => {
    viejo = a.result.current.iniciar(3).catch((e: unknown) => e);
    await vi.waitFor(() => expect(solicitar).toHaveBeenCalledTimes(1));
  });
  const b = montar();
  let siguiente!: Promise<unknown>;
  await act(async () => {
    await b.result.current.recuperar();
    siguiente = b.result.current.iniciar(5);
    await vi.waitFor(() => expect(solicitar).toHaveBeenCalledTimes(3));
    anterior.reject(new ProblemaApi(422, 'MOTIVO_INVALIDO', 'Motivo inválido', 'Revisá el motivo.'));
    await viejo;
  });
  expect(b.result.current.pendiente).toBe(true);
  expect(solicitar.mock.calls[2][1]).not.toBe(solicitar.mock.calls[0][1]);
  await act(async () => { nueva.resolve('confirmada'); await siguiente; });
  expect(b.result.current.pendiente).toBe(false);
});

it('recupera un pendiente de la versión anterior con su clave original', async () => {
  localStorage.setItem('vastio:stock:v1:[1,"rotura","1/2"]', JSON.stringify({ clave: 'anterior', pedido: 2 }));
  const solicitar = vi.fn<(pedido: number, clave: string) => Promise<string>>().mockResolvedValue('confirmada');
  const { result } = renderHook(() => useOperacionStock('rotura', '1/2', solicitar), { wrapper: sesion(1) });
  await act(async () => { await result.current.recuperar(); });
  expect(solicitar).toHaveBeenCalledWith(2, 'anterior', 1);
  expect(result.current.pendiente).toBe(false);
});

it('conserva la clave si falla el sellado de un rechazo y la libera al recibir la cancelación', async () => {
  const rechazo = new ProblemaApi(400, 'DATOS_INVALIDOS', 'Datos inválidos', 'Corregí la cantidad.');
  const cancelacion = new ProblemaApi(409, 'OPERACION_CANCELADA', 'Cancelada', 'Cancelada');
  const solicitar = vi.fn<(pedido: number, clave: string, usuarioId: number, resolver?: boolean) => Promise<string>>()
    .mockRejectedValueOnce(rechazo)
    .mockRejectedValueOnce(ProblemaApi.sinConexion())
    .mockRejectedValueOnce(cancelacion);
  const { result } = renderHook(() => useOperacionStock('rotura', '1/2', solicitar), { wrapper: sesion(1) });
  await act(async () => {
    await expect(result.current.iniciar(600000000)).rejects.toBe(rechazo);
    await expect(result.current.iniciar(1)).rejects.toMatchObject({ codigo: 'OPERACION_CAMBIO' });
  });
  expect(result.current.pendiente).toBe(true);
  expect(solicitar.mock.calls[1]).toEqual([...solicitar.mock.calls[0], true]);
  await act(async () => {
    await expect(result.current.recuperar()).rejects.toBe(cancelacion);
  });
  expect(result.current.pendiente).toBe(false);
});
