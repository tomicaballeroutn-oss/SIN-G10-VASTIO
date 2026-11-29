import { act, renderHook } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { SesionContext, type ValorSesion } from '../features/sesion/contexto';
import { ProblemaApi } from './problema';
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

it('aísla la recuperación por persona, recurso y tipo, y vuelve a emitir una clave para una operación nueva', async () => {
  const solicitar = vi.fn<(pedido: { cantidad: number }, clave: string, usuarioId: number) => Promise<string>>()
    .mockRejectedValueOnce(ProblemaApi.sinConexion())
    .mockResolvedValue('confirmada');
  const mostrar = (usuario: number, tipo: string, recurso: string) =>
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
  expect(solicitar.mock.calls[1]).toEqual(solicitar.mock.calls[2]);
});
