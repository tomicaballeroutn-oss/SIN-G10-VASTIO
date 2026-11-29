package ar.edu.utn.vastio.bebida.aplicacion;

import java.math.BigDecimal;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

import org.springframework.stereotype.Component;

import ar.edu.utn.vastio.bebida.dominio.EstadoOrden;
import ar.edu.utn.vastio.bebida.infraestructura.MovimientoStockRepository;
import ar.edu.utn.vastio.bebida.infraestructura.OrdenPreparacionRepository;

@Component
class CompromisosStock {

    private final OrdenPreparacionRepository ordenes;
    private final MovimientoStockRepository movimientos;

    CompromisosStock(OrdenPreparacionRepository ordenes, MovimientoStockRepository movimientos) {
        this.ordenes = ordenes;
        this.movimientos = movimientos;
    }

    record Situacion(Map<Long, BigDecimal> comprometido, Map<Long, BigDecimal> retiradoPropio) {
    }

    Situacion consultar(short origenId, long eventoId) {
        var confirmadas = ordenes.compromisos(origenId, EstadoOrden.CONFIRMADA, eventoId);
        Set<Long> eventos = new HashSet<>();
        eventos.add(eventoId);
        confirmadas.forEach(o -> eventos.add(o.getEventoId()));

        Map<Long, Map<Long, BigDecimal>> retirados = new HashMap<>();
        for (var retiro : movimientos.retiradoDelDeposito(origenId, eventos)) {
            retirados.computeIfAbsent(retiro.getEventoId(), id -> new HashMap<>())
                    .put(retiro.getBebidaId(), retiro.getCantidad().max(BigDecimal.ZERO));
        }

        Map<Long, BigDecimal> comprometido = new HashMap<>();
        for (var orden : confirmadas) {
            var retirado = retirados.getOrDefault(orden.getEventoId(), Map.of());
            for (var renglon : orden.getRenglones()) {
                long bebidaId = renglon.getBebida().getId();
                BigDecimal pendiente = renglon.getCantidadARetirar()
                        .subtract(retirado.getOrDefault(bebidaId, BigDecimal.ZERO)).max(BigDecimal.ZERO);
                comprometido.merge(bebidaId, pendiente, BigDecimal::add);
            }
        }
        return new Situacion(comprometido, retirados.getOrDefault(eventoId, Map.of()));
    }
}
