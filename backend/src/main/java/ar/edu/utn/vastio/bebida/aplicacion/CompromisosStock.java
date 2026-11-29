package ar.edu.utn.vastio.bebida.aplicacion;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.util.List;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

import org.springframework.stereotype.Component;

import ar.edu.utn.vastio.agenda.aplicacion.ConsultaEventoService;
import ar.edu.utn.vastio.bebida.dominio.Bebida;
import ar.edu.utn.vastio.bebida.dominio.EstadoOrden;
import ar.edu.utn.vastio.bebida.infraestructura.MovimientoStockRepository;
import ar.edu.utn.vastio.bebida.infraestructura.OrdenPreparacionRepository;

@Component
class CompromisosStock {

    private final OrdenPreparacionRepository ordenes;
    private final MovimientoStockRepository movimientos;

    private final Clock reloj;

    CompromisosStock(OrdenPreparacionRepository ordenes, MovimientoStockRepository movimientos, Clock reloj) {
        this.reloj = reloj;
        this.ordenes = ordenes;
        this.movimientos = movimientos;
    }

    static void agregarConflicto(List<String> conflictos, Bebida bebida, BigDecimal fisico,
            BigDecimal comprometido, BigDecimal cantidad) {
        BigDecimal disponible = fisico.subtract(comprometido).max(BigDecimal.ZERO);
        if (cantidad.compareTo(disponible) > 0) {
            conflictos.add("%s (%s botellas de otros eventos)".formatted(bebida.descripcion(),
                    MovimientoService.cantidad(cantidad.subtract(disponible))));
        }
    }

    static String resumenAviso(String aviso) {
        return aviso.length() > 255 ? aviso.substring(0, 254) + "…" : aviso;
    }

    record Situacion(Map<Long, BigDecimal> comprometido, Map<Long, BigDecimal> retiradoPropio) {
    }

    Situacion consultar(short origenId, long eventoId) {
        LocalDate hoy = LocalDate.now(reloj);
        var vigentes = ordenes.compromisos(origenId, EstadoOrden.VIGENTES, eventoId,
                ConsultaEventoService.CON_ORDEN, hoy, hoy.plusDays(15));
        Set<Long> eventos = new HashSet<>();
        eventos.add(eventoId);
        vigentes.forEach(o -> eventos.add(o.getEventoId()));

        Map<Long, Map<Long, BigDecimal>> retirados = new HashMap<>();
        for (var retiro : movimientos.retiradoDelDeposito(origenId, eventos)) {
            retirados.computeIfAbsent(retiro.getEventoId(), id -> new HashMap<>())
                    .put(retiro.getBebidaId(), retiro.getCantidad().max(BigDecimal.ZERO));
        }

        Map<Long, BigDecimal> comprometido = new HashMap<>();
        for (var orden : vigentes) {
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
