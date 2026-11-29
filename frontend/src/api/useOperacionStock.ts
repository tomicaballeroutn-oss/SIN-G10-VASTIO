import { useCallback, useRef, useSyncExternalStore } from 'react';
import { useSesion } from '../features/sesion/contexto';
import { ProblemaApi } from './problema';

interface Pendiente<P> {
  clave: string;
  pedido: P;
}

const CAMBIO = 'vastio:operacion-stock';
// Solo rechazos de negocio posteriores a la consulta de la clave en el servidor.
const RECHAZOS = new Set([
  'MOTIVO_INVALIDO', 'FALTA_DETALLE', 'UBICACION_INACTIVA', 'UBICACION_INEXISTENTE', 'STOCK_INSUFICIENTE',
  'CARGA_INICIAL_CERRADA', 'BEBIDA_REPETIDA_EN_CARGA', 'BEBIDA_INEXISTENTE', 'BEBIDA_DADA_DE_BAJA',
  'ESTADO_NO_PERMITE', 'CIRCUITO_CAMBIADO', 'BARRA_INVALIDA', 'DESTINO_INVALIDO',
  'SIN_DEPOSITO_MADRE', 'NO_REQUIERE_PREPARACION', 'ENTREGA_CERRADA', 'ENTREGA_ABIERTA_EN_LA_BARRA',
  'SIN_RETIRO_DIRECTO', 'RETIRO_VACIO', 'BEBIDA_REPETIDA_EN_RETIRO', 'STOCK_ATRIBUIDO_A_OTRO_EVENTO',
]);

function suscribir(cambio: () => void) {
  window.addEventListener('storage', cambio);
  window.addEventListener(CAMBIO, cambio);
  return () => {
    window.removeEventListener('storage', cambio);
    window.removeEventListener(CAMBIO, cambio);
  };
}

function claveSegura() {
  try {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    throw new ProblemaApi(0, 'CLAVE_NO_DISPONIBLE', 'Operación de stock',
      'No pudimos preparar una confirmación segura. Volvé a intentarlo desde un navegador actualizado.');
  }
}

function sinAlmacenamiento() {
  return new ProblemaApi(0, 'OPERACION_NO_DISPONIBLE', 'Operación de stock',
    'No pudimos guardar el intento en el navegador. Revisá el almacenamiento del sitio.');
}

export function useOperacionStock<P, R>(tipo: string, recurso: string, solicitar: (pedido: P, clave: string, usuarioId: number) => Promise<R>) {
  const { usuario } = useSesion();
  const llave = usuario ? 'vastio:stock:v1:' + JSON.stringify([usuario.id, tipo, recurso]) : null;
  const leer = useCallback(() => {
    try {
      return llave ? localStorage.getItem(llave) : null;
    } catch {
      return null;
    }
  }, [llave]);
  const pendiente = useSyncExternalStore(suscribir, leer) !== null;
  const enCurso = useRef(new Set<string>());

  async function ejecutar(crear: (() => P) | null) {
    if (!llave || !usuario) throw sinAlmacenamiento();
    if (enCurso.current.has(llave)) {
      throw new ProblemaApi(0, 'OPERACION_EN_CURSO', 'Operación de stock', 'El intento sigue en curso.');
    }
    enCurso.current.add(llave);
    try {
      return await enviar(llave, usuario.id, crear);
    } finally {
      enCurso.current.delete(llave);
    }
  }

  async function enviar(llaveActiva: string, usuarioId: number, crear: (() => P) | null) {
    const bajoBloqueo = <T,>(fn: () => T): Promise<T> =>
      navigator.locks ? navigator.locks.request(llaveActiva, fn) : Promise.resolve(fn());
    const operacion = await bajoBloqueo(() => {
      try {
        const previo = localStorage.getItem(llaveActiva);
        if (previo === null && crear) {
          const nueva = JSON.stringify({ clave: claveSegura(), pedido: crear() });
          localStorage.setItem(llaveActiva, nueva);
          window.dispatchEvent(new Event(CAMBIO));
          return nueva;
        }
        if (previo !== null && !crear) return previo;
      } catch (error) {
        if (error instanceof ProblemaApi) throw error;
        throw sinAlmacenamiento();
      }
      throw new ProblemaApi(0, 'OPERACION_CAMBIO', 'Operación de stock',
        'El estado del intento cambió. Revisá la pantalla antes de continuar.');
    });

    const { clave, pedido } = JSON.parse(operacion) as Pendiente<P>;
    async function limpiar() {
      await bajoBloqueo(() => {
        if (localStorage.getItem(llaveActiva) !== operacion) return;
        localStorage.removeItem(llaveActiva);
        window.dispatchEvent(new Event(CAMBIO));
      });
    }
    let respuesta: R;
    try {
      respuesta = await solicitar(pedido, clave, usuarioId);
    } catch (error) {
      if (error instanceof ProblemaApi) {
        const validacionInicial = crear !== null && error.status === 400 && error.codigo === 'DATOS_INVALIDOS';
        const rechazoDeNegocio = RECHAZOS.has(error.codigo) && !(tipo === 'retiro' && error.codigo.startsWith('UBICACION_'));
        if (validacionInicial || rechazoDeNegocio) await limpiar();
      }
      throw error;
    }
    await limpiar();
    return { respuesta, pedido };
  }

  return { pendiente, iniciar: (pedido: P) => ejecutar(() => pedido), recuperar: () => ejecutar(null) };
}
