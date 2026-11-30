package ar.edu.utn.vastio.bebida.aplicacion;

import org.springframework.http.HttpStatus;

import ar.edu.utn.vastio.comun.errores.ProblemaException;

/** La clave quedó cerrada en la base y ya no puede mover stock. */
public final class OperacionStockCancelada extends ProblemaException {

    public OperacionStockCancelada() {
        super(HttpStatus.CONFLICT, "OPERACION_CANCELADA", "Operación cancelada",
                "El intento quedó cancelado. Podés corregir los datos y registrar una operación nueva.");
    }
}
