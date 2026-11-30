import { rutaStock } from './operacionesStock';
import { api } from './cliente';

/** Id de V2 (ámbito Ajuste): preselección del recuento, si sigue activo. */
export const MOTIVO_RECUENTO = 12;

export interface DatosAjuste {
  ubicacionId: number;
  bebidaId: number;
  motivoId: number;
  detalle: string;
}

/** Cantidades en botellas. `registrado` false si el recuento coincidió con el saldo. */
export interface ResultadoAjuste {
  registrado: boolean;
  movimientoId: number | null;
  tipo: 'AJUSTE' | 'MERMA' | null;
  saldoAnterior: number;
  saldo: number;
  diferencia: number;
  /** Campo de compatibilidad. Las salidas sin saldo se rechazan. */
  avisoSaldoNegativo: boolean;
}

export const ajustes = {
  recuento: (datos: DatosAjuste & { cantidadContada: number }, clave: string, usuarioId?: number, resolver = false) => api<ResultadoAjuste>(rutaStock('/ajustes/recuento', resolver), { metodo: 'POST', cuerpo: resolver ? undefined : datos, cabeceras: { 'Idempotency-Key': clave }, usuarioId }),
  rotura: (datos: DatosAjuste & { cantidad: number }, clave: string, usuarioId?: number, resolver = false) => api<ResultadoAjuste>(rutaStock('/ajustes/rotura', resolver), { metodo: 'POST', cuerpo: resolver ? undefined : datos, cabeceras: { 'Idempotency-Key': clave }, usuarioId }),
};
