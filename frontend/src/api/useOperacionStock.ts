import { useRef } from 'react';
import { ProblemaApi } from './problema';

/** Conserva la clave si hay que reenviar el mismo formulario tras perder la respuesta. */
export function useOperacionStock() {
  const claves = useRef(new Map<string, string>());

  return async <P, R>(pedido: P, enviar: (pedido: P, clave: string) => Promise<R>): Promise<R> => {
    const contenido = JSON.stringify(pedido);
    let clave = claves.current.get(contenido);
    if (!clave) {
      const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
      clave = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      claves.current.set(contenido, clave);
    }
    try {
      const respuesta = await enviar(pedido, clave);
      claves.current.delete(contenido);
      return respuesta;
    } catch (error) {
      if (error instanceof ProblemaApi && (error.status === 400 || error.status === 422)) {
        claves.current.delete(contenido);
      }
      throw error;
    }
  };
}
