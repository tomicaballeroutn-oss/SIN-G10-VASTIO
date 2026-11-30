import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { configure } from '@testing-library/dom';

// La primera navegación carga rutas lazy; en un arranque frío puede superar el segundo por defecto.
configure({ asyncUtilTimeout: 5000 });

// jsdom no implementa Web Locks. Serializa las secciones críticas por nombre, como el navegador.
const locks = new Map<string, Promise<unknown>>();
Object.defineProperty(navigator, 'locks', {
  configurable: true,
  value: {
    async request<T>(nombre: string, accion: () => T): Promise<T> {
      const anterior = locks.get(nombre) ?? Promise.resolve();
      const actual = anterior.then(accion, accion);
      locks.set(nombre, actual);
      try {
        return await actual;
      } finally {
        if (locks.get(nombre) === actual) locks.delete(nombre);
      }
    },
  },
});

afterEach(() => {
  cleanup();
});
