package ar.edu.utn.vastio.bebida.aplicacion;

import java.math.BigDecimal;
import java.util.Objects;
import java.util.stream.Stream;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import ar.edu.utn.vastio.bebida.dominio.Bebida;
import ar.edu.utn.vastio.bebida.dominio.MovimientoStock;
import ar.edu.utn.vastio.bebida.dominio.Ubicacion;
import ar.edu.utn.vastio.bebida.infraestructura.MovimientoStockRepository;
import ar.edu.utn.vastio.comun.errores.ProblemaException;

/**
 * Único camino para mover mercadería: inserta el asiento y actualiza el saldo de origen y destino en la misma
 * transacción que quien lo llama (ingreso, carga inicial, ajuste, preparación, entrega y devolución).
 * Toda salida neta valida el saldo después de adquirir el bloqueo de la ubicación.
 */
@Service
@Transactional(propagation = Propagation.MANDATORY)
public class MovimientoService {

    private final MovimientoStockRepository movimientos;

    public MovimientoService(MovimientoStockRepository movimientos) {
        this.movimientos = movimientos;
    }

    /**
     * Saldos después del movimiento, en botellas: null donde el movimiento no tiene origen o destino.
     */
    public record Resultado(MovimientoStock movimiento, BigDecimal saldoOrigen, BigDecimal saldoDestino) {
    }

    public Resultado registrar(MovimientoStock movimiento) {
        // Misma ancla que el recuento y la carga inicial, antes de insertar el asiento o actualizar saldos.
        // Si un movimiento usa dos ubicaciones, siempre las toma por id ascendente.
        Stream.of(movimiento.getOrigen(), movimiento.getDestino()).filter(Objects::nonNull)
                .map(Ubicacion::getId).distinct().sorted().forEach(movimientos::bloquearUbicacion);
        Ubicacion origen = movimiento.getOrigen();
        Ubicacion destino = movimiento.getDestino();
        if (origen != null && destino != null && origen.getId().equals(destino.getId())) {
            BigDecimal saldo = saldo(origen, movimiento.getBebida().getId());
            return new Resultado(movimientos.save(movimiento), saldo, saldo);
        }
        long bebida = movimiento.getBebida().getId();
        BigDecimal saldoOrigen = origen == null ? null
                : movimientos.descontarDelSaldo(origen.getId(), bebida, movimiento.getCantidad())
                        .orElseThrow(() -> stockInsuficiente(origen,
                                faltante(movimiento.getBebida(), saldo(origen, bebida), movimiento.getCantidad())));
        MovimientoStock guardado = movimientos.save(movimiento);
        BigDecimal saldoDestino = destino == null ? null
                : movimientos.sumarAlSaldo(destino.getId(), bebida, movimiento.getCantidad());
        return new Resultado(guardado, saldoOrigen, saldoDestino);
    }

    BigDecimal saldo(Ubicacion ubicacion, long bebidaId) {
        return movimientos.saldoDe(ubicacion.getId(), bebidaId).orElse(BigDecimal.ZERO);
    }

    static String faltante(Bebida bebida, BigDecimal saldo, BigDecimal solicitado) {
        return "%s (existente %s, solicitado %s, faltan %s botellas)".formatted(
                bebida.descripcion(), cantidad(saldo), cantidad(solicitado), cantidad(solicitado.subtract(saldo)));
    }

    static String cantidad(BigDecimal cantidad) {
        return cantidad.stripTrailingZeros().toPlainString();
    }

    static ProblemaException stockInsuficiente(Ubicacion origen, String faltantes) {
        return ProblemaException.reglaDeNegocio("STOCK_INSUFICIENTE",
                "Stock insuficiente en %s. %s. Ajustá las cantidades o registrá un ingreso antes de reintentar."
                        .formatted(origen.getNombre(), faltantes));
    }
}
