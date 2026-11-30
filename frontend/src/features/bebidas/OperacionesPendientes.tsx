import { useCallback, useState, useSyncExternalStore } from 'react';
import { ajustes } from '../../api/ajustes';
import { entregas, type DatosRetiro } from '../../api/entregas';
import { inventarioInicial, type RenglonCarga } from '../../api/inventarioInicial';
import { ambitosPendientes, enviarOperacionStock, leerClavePendiente, suscribirStock, type AmbitoStock } from '../../api/operacionesStock';
import { preparaciones, ROLES_PREPARACION, type SolicitudPreparacion } from '../../api/preparaciones';
import { ProblemaApi } from '../../api/problema';
import { useEnvio } from '../../api/useDatos';
import { Alert, Button } from '../../ds';
import { useSesion } from '../sesion/contexto';

const NOMBRES = {
  recuento: 'Recuento',
  rotura: 'Rotura',
  retiro: 'Retiro',
  'carga-inicial': 'Carga inicial',
  preparacion: 'Preparación',
};

function descripcion([, tipo, recurso]: AmbitoStock) {
  const [primero, segundo] = recurso.split('/');
  switch (tipo) {
    case 'retiro': return 'evento ' + primero + ', barra ' + segundo;
    case 'preparacion': return 'evento ' + primero;
    case 'carga-inicial': return 'ubicación ' + primero;
    default: return 'ubicación ' + primero + ', bebida ' + segundo;
  }
}

async function recuperar(ambito: AmbitoStock, resolverClave?: string) {
  const resolver = resolverClave !== undefined;
  const [, tipo, recurso] = ambito;
  const [primero, segundo] = recurso.split('/').map(Number);
  try {
    const resultado = await enviarOperacionStock<unknown, string | null>(ambito, async (pedido, clave, usuarioId) => {
      switch (tipo) {
        case 'rotura':
          await ajustes.rotura(pedido as Parameters<typeof ajustes.rotura>[0], clave, usuarioId, resolver);
          return null;
        case 'recuento':
          await ajustes.recuento(pedido as Parameters<typeof ajustes.recuento>[0], clave, usuarioId, resolver);
          return null;
        case 'carga-inicial':
          await inventarioInicial.guardar(primero, pedido as RenglonCarga[], clave, usuarioId, resolver);
          return null;
        case 'retiro':
          return (await entregas.retirar(primero, segundo, pedido as DatosRetiro, clave, usuarioId, resolver)).avisoCompromisos ?? null;
        case 'preparacion':
          return (await preparaciones.registrar(primero, clave, pedido as SolicitudPreparacion, usuarioId, resolver)).avisoCompromisos;
      }
    }, undefined, resolverClave);
    return { aviso: resultado.respuesta, cancelado: false };
  } catch (error) {
    if (error instanceof ProblemaApi && error.status === 409 && error.codigo === 'OPERACION_CANCELADA') {
      return { aviso: null, cancelado: true };
    }
    throw error;
  }
}

export function OperacionesPendientes() {
  const { usuario, vencida } = useSesion();
  const id = usuario?.id;
  const leer = useCallback(() => id === undefined ? '[]' : ambitosPendientes(id), [id]);
  const ambitos = JSON.parse(useSyncExternalStore(suscribirStock, leer)) as AmbitoStock[];
  const pendientes = ambitos.filter(([, tipo]) => usuario?.roles.some((rol) =>
    tipo === 'retiro' ? ['DIRECCION', 'COORDINACION', 'COMPRAS', 'BARRA'].includes(rol) : ROLES_PREPARACION.includes(rol)));
  const [resultado, setResultado] = useState<{ usuarioId: number; aviso: string | null; cancelado: boolean }>();
  const { enviar, error, guardando, limpiarError } = useEnvio();

  async function confirmar(ambito: AmbitoStock, resolverClave?: string) {
    setResultado(undefined);
    const confirmado = await enviar(() => recuperar(ambito, resolverClave));
    if (confirmado) setResultado({ usuarioId: ambito[0], ...confirmado });
  }

  const confirmado = resultado && resultado.usuarioId === id;
  if (pendientes.length === 0 && !confirmado) return null;
  return (
    <div className="app__pendientes">
      {confirmado && <Alert tone="success">{resultado.cancelado ? 'Intento cancelado. Ya podés corregir los datos y registrar de nuevo.' : 'Operación de stock recuperada.'}</Alert>}
      {confirmado && resultado.aviso && <Alert tone="warning">{resultado.aviso}</Alert>}
      {pendientes.length > 0 && (
        <details onToggle={(evento) => { if (!evento.currentTarget.open) limpiarError(); }}>
          <summary>Operaciones de stock pendientes ({pendientes.length})</summary>
          {error && <Alert tone="danger">{error.message}</Alert>}
          <ul>
            {pendientes.map((ambito) => {
              const clave = leerClavePendiente(ambito);
              return (
                <li key={JSON.stringify(ambito)}>
                  <span>{NOMBRES[ambito[1]]} · {descripcion(ambito)}</span>
                  <Button size="sm" variant="outline" disabled={vencida || guardando}
                    onClick={() => void confirmar(ambito)}>
                    Recuperar<span className="v-sr"> {NOMBRES[ambito[1]].toLowerCase()} de {descripcion(ambito)}</span>
                  </Button>
                  <Button size="sm" variant="outline" disabled={vencida || guardando || !clave}
                    onClick={() => { if (clave) void confirmar(ambito, clave); }}>
                    Cancelar si sigue pendiente<span className="v-sr"> {NOMBRES[ambito[1]].toLowerCase()} de {descripcion(ambito)}</span>
                  </Button>
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </div>
  );
}
