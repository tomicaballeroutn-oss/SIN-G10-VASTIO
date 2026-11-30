import { useCallback, useRef, useSyncExternalStore } from 'react';
import { useSesion } from '../features/sesion/contexto';
import { enviarOperacionStock, leerPendiente, suscribirStock, type TipoOperacionStock } from './operacionesStock';
import { ProblemaApi } from './problema';

export function useOperacionStock<P, R>(tipo: TipoOperacionStock, recurso: string, solicitar: (pedido: P, clave: string, usuarioId: number, resolver?: boolean) => Promise<R>) {
  const usuarioId = useSesion().usuario?.id;
  const leer = useCallback(() => usuarioId === undefined ? null : leerPendiente([usuarioId, tipo, recurso]),
    [usuarioId, tipo, recurso]);
  const pendiente = useSyncExternalStore(suscribirStock, leer) !== null;
  const enCurso = useRef(false);

  async function ejecutar(nueva?: { pedido: P }) {
    if (usuarioId === undefined) {
      throw new ProblemaApi(401, 'SESION_CAMBIO', 'Cambió la sesión', 'Volvé a ingresar para continuar.');
    }
    if (enCurso.current) {
      throw new ProblemaApi(0, 'OPERACION_EN_CURSO', 'Operación de stock', 'El intento sigue en curso.');
    }
    enCurso.current = true;
    try {
      return await enviarOperacionStock([usuarioId, tipo, recurso], solicitar, nueva);
    } finally {
      enCurso.current = false;
    }
  }

  return { pendiente, iniciar: (pedido: P) => ejecutar({ pedido }), recuperar: () => ejecutar() };
}
