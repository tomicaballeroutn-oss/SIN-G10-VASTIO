import { rutaStock } from './operacionesStock';
import { api, type Rol } from './cliente';
import type { UbicacionResumen, EventoDeBarra } from './entregas';
import type { RenglonIngreso } from './ingresos';
import type { EstadoOrden } from './ordenes';

export const ROLES_PREPARACION: Rol[] = ['DIRECCION', 'COORDINACION', 'ADMINISTRACION', 'COMPRAS'];
export interface Preparacion {
  id: number;
  eventoId: number;
  barra: UbicacionResumen;
  origen: UbicacionResumen;
  destino: UbicacionResumen;
  usuario: { id: number; nombre: string };
  fechaHora: string;
  renglones: RenglonIngreso[];
  avisoCompromisos: string | null;
}
/** La orden de preparación vigente, como referencia (no se precarga): lo que dice retirar de cada bebida, en botellas. */
export interface OrdenDeReferencia {
  estado: EstadoOrden;
  renglones: { bebidaId: number; nombre: string; presentacion: string; unidad: string; unidadesPorBulto: number; aRetirar: number }[];
}
export interface StockPreparacion {
  fisico: number;
  comprometido: number;
  disponible: number;
}

export interface PantallaPreparacion {
  evento: EventoDeBarra;
  madre: UbicacionResumen | null;
  circuitos: { barra: UbicacionResumen; abastecimiento: UbicacionResumen; requierePreparacion: boolean }[];
  historial: Preparacion[];
  orden: OrdenDeReferencia | null;
  stock: Record<number, StockPreparacion>;
}
export interface SolicitudPreparacion {
  barraId: number;
  destinoId: number;
  renglones: { bebidaId: number; cantidad: number }[];
}
export const preparaciones = {
  consultar: (id: number) => api<PantallaPreparacion>(`/eventos/${id}/preparaciones`),
  registrar: (id: number, clave: string, cuerpo: SolicitudPreparacion, usuarioId?: number, resolver = false) => api<Preparacion>(rutaStock(`/eventos/${id}/preparaciones`, resolver), {
    metodo: 'POST', cuerpo: resolver ? undefined : cuerpo, cabeceras: { 'Idempotency-Key': clave }, usuarioId,
  }),
};
