import { ProblemaApi } from './problema';

export type TipoOperacionStock = 'recuento' | 'rotura' | 'retiro' | 'carga-inicial' | 'preparacion';
export type AmbitoStock = [usuarioId: number, tipo: TipoOperacionStock, recurso: string];

interface Pendiente<P> {
  clave: string;
  pedido: P;
  /** Envíos que todavía podrían haber confirmado. También cuenta un envío interrumpido al cerrar la pestaña. */
  sinResolver: number;
}

const PREFIJO = 'vastio:stock:v1:';
const CAMBIO = 'vastio:operacion-stock';
const TIPOS = new Set<TipoOperacionStock>(['recuento', 'rotura', 'retiro', 'carga-inicial', 'preparacion']);
const RECHAZOS = new Set([
  'MOTIVO_INVALIDO', 'FALTA_DETALLE', 'UBICACION_INACTIVA', 'UBICACION_INEXISTENTE', 'STOCK_INSUFICIENTE',
  'CARGA_INICIAL_CERRADA', 'BEBIDA_REPETIDA_EN_CARGA', 'BEBIDA_INEXISTENTE', 'BEBIDA_DADA_DE_BAJA',
  'ESTADO_NO_PERMITE', 'CIRCUITO_CAMBIADO', 'BARRA_INVALIDA', 'DESTINO_INVALIDO',
  'SIN_DEPOSITO_MADRE', 'NO_REQUIERE_PREPARACION', 'ENTREGA_CERRADA', 'ENTREGA_ABIERTA_EN_LA_BARRA',
  'SIN_RETIRO_DIRECTO', 'RETIRO_VACIO', 'BEBIDA_REPETIDA_EN_RETIRO', 'STOCK_ATRIBUIDO_A_OTRO_EVENTO',
]);

export function rutaStock(ruta: string, resolver: boolean) {
  return resolver ? ruta + '/resolucion' : ruta;
}

export function suscribirStock(cambio: () => void) {
  window.addEventListener('storage', cambio);
  window.addEventListener(CAMBIO, cambio);
  return () => {
    window.removeEventListener('storage', cambio);
    window.removeEventListener(CAMBIO, cambio);
  };
}

function llaveDe(ambito: AmbitoStock) {
  return PREFIJO + JSON.stringify(ambito);
}

export function leerPendiente(ambito: AmbitoStock) {
  try {
    return localStorage.getItem(llaveDe(ambito));
  } catch {
    return null;
  }
}

/** Devuelve ámbitos, sin mostrar el contenido de una operación ni enumerar cuentas ajenas en la interfaz. */
export function ambitosPendientes(usuarioId: number) {
  const ambitos: AmbitoStock[] = [];
  try {
    for (const llave of Object.keys(localStorage)) {
      if (!llave.startsWith(PREFIJO + '[' + usuarioId + ',')) continue;
      const ambito = JSON.parse(llave.slice(PREFIJO.length)) as AmbitoStock;
      if (TIPOS.has(ambito[1]) && /^\d+(\/\d+)?$/.test(ambito[2])) ambitos.push(ambito);
    }
  } catch {
    // Si el navegador impide leer el almacenamiento, tampoco se permite iniciar un envío.
  }
  return JSON.stringify(ambitos);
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
    'No pudimos guardar el intento de forma segura. Revisá el almacenamiento del sitio y usá un navegador actualizado.');
}

function leer<P>(llave: string): Pendiente<P> | null {
  const texto = localStorage.getItem(llave);
  if (texto === null) return null;
  const pendiente = JSON.parse(texto) as Pendiente<P>;
  // Los pendientes guardados por la versión anterior pudieron salir por la red.
  return { ...pendiente, sinResolver: pendiente.sinResolver ?? 1 };
}

export function leerClavePendiente(ambito: AmbitoStock) {
  try {
    return leer<unknown>(llaveDe(ambito))?.clave;
  } catch {
    return undefined;
  }
}

function escribir<P>(llave: string, operacion: Pendiente<P> | null) {
  if (operacion) localStorage.setItem(llave, JSON.stringify(operacion));
  else localStorage.removeItem(llave);
  window.dispatchEvent(new Event(CAMBIO));
}

export async function enviarOperacionStock<P, R>(
  ambito: AmbitoStock,
  solicitar: (pedido: P, clave: string, usuarioId: number, resolver?: boolean) => Promise<R>,
  nueva?: { pedido: P },
  resolverClave?: string,
): Promise<{ respuesta: R; pedido: P }> {
  const [usuarioId, tipo] = ambito;
  const llave = llaveDe(ambito);
  const locks = navigator.locks;
  if (globalThis.isSecureContext === false) {
    throw new ProblemaApi(0, 'CONTEXTO_INSEGURO', 'Operación de stock',
      'Abrí Vastio mediante HTTPS para guardar o recuperar movimientos de stock.');
  }
  if (!locks) {
    throw new ProblemaApi(0, 'WEB_LOCKS_NO_DISPONIBLE', 'Operación de stock',
      'Este navegador no admite Web Locks. Usá una versión actualizada de un navegador compatible.');
  }

  const operacion = await locks.request(llave, () => {
    try {
      const anterior = leer<P>(llave);
      if (resolverClave !== undefined && anterior?.clave === resolverClave) return anterior;
      const siguiente = resolverClave !== undefined ? null : nueva ? anterior === null && { ...nueva, clave: claveSegura(), sinResolver: 1 }
        : anterior && { ...anterior, sinResolver: anterior.sinResolver + 1 };
      if (siguiente) {
        escribir(llave, siguiente);
        return siguiente;
      }
    } catch (error) {
      if (error instanceof ProblemaApi) throw error;
      throw sinAlmacenamiento();
    }
    throw new ProblemaApi(0, 'OPERACION_CAMBIO', 'Operación de stock',
      'El estado del intento cambió. Revisá la pantalla antes de continuar.');
  });

  async function registrarResultado(confirmado: boolean) {
    return locks.request(llave, () => {
      const actual = leer<P>(llave);
      if (actual?.clave !== operacion.clave) return;
      // Un éxito confirma esa clave. Un rechazo descarta únicamente el envío que lo recibió.
      const sinResolver = actual.sinResolver - 1;
      escribir(llave, confirmado ? null : { ...actual, sinResolver });
      return !confirmado && sinResolver === 0;
    });
  }

  let respuesta: R;
  try {
    respuesta = resolverClave === undefined
      ? await solicitar(operacion.pedido, operacion.clave, usuarioId)
      : await solicitar(operacion.pedido, operacion.clave, usuarioId, true);
  } catch (error) {
    if (error instanceof ProblemaApi) {
      if (error.status === 409 && error.codigo === 'OPERACION_CANCELADA') {
        await registrarResultado(true);
        throw error;
      }
      if (resolverClave !== undefined) throw error;
      const validacionInicial = nueva && error.status === 400 && error.codigo === 'DATOS_INVALIDOS';
      const rechazoDeNegocio = RECHAZOS.has(error.codigo) && !(tipo === 'retiro' && error.codigo.startsWith('UBICACION_'));
      if ((validacionInicial || rechazoDeNegocio) && await registrarResultado(false)) {
        // Aun cuando todos los envíos observados fallaron, solo el servidor puede cerrar la clave.
        try {
          const recuperada = await solicitar(operacion.pedido, operacion.clave, usuarioId, true);
          await registrarResultado(true);
          return { respuesta: recuperada, pedido: operacion.pedido };
        } catch (resolucion) {
          if (resolucion instanceof ProblemaApi && resolucion.status === 409 && resolucion.codigo === 'OPERACION_CANCELADA') {
            await registrarResultado(true);
          }
        }
      }
    }
    throw error;
  }
  await registrarResultado(true);
  return { respuesta, pedido: operacion.pedido };
}
