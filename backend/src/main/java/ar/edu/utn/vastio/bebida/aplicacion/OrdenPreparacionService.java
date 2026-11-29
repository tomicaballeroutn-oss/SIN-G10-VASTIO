package ar.edu.utn.vastio.bebida.aplicacion;

import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.function.Function;
import java.util.stream.Collectors;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import ar.edu.utn.vastio.agenda.aplicacion.ConsultaEventoService;
import ar.edu.utn.vastio.agenda.aplicacion.ConsultaEventoService.EventoParaOrden;
import ar.edu.utn.vastio.bebida.dominio.Bebida;
import ar.edu.utn.vastio.bebida.dominio.DetalleOrden;
import ar.edu.utn.vastio.bebida.dominio.EstadoOrden;
import ar.edu.utn.vastio.bebida.dominio.OrdenPreparacion;
import ar.edu.utn.vastio.bebida.dominio.TipoUbicacion;
import ar.edu.utn.vastio.bebida.dominio.Ubicacion;
import ar.edu.utn.vastio.bebida.infraestructura.BebidaRepository;
import ar.edu.utn.vastio.bebida.infraestructura.OrdenPreparacionRepository;
import ar.edu.utn.vastio.bebida.infraestructura.MovimientoStockRepository;
import ar.edu.utn.vastio.bebida.infraestructura.UbicacionRepository;
import ar.edu.utn.vastio.comun.errores.ProblemaException;
import ar.edu.utn.vastio.comun.seguridad.UsuarioActual;
import ar.edu.utn.vastio.notificaciones.aplicacion.NotificacionService;
import ar.edu.utn.vastio.notificaciones.dominio.TipoNotificacion;
import ar.edu.utn.vastio.usuarios.dominio.RolCodigo;

/**
 * Generar y ajustar la orden de preparación (UI-35, docs/sprints/sprint-4.md, decisiones 11 a 25). Se genera sola al confirmar
 * el evento y, si no tiene una vigente, a mano con el evento Confirmado o En curso. Una por evento, con los totales de
 * todas sus barras, desde el depósito madre. Compras la ajusta, la confirma y, si algo cambia, la reabre. La cancelación
 * la descarta; el cierre la cierra. Compras, Coordinación y Dirección la gestionan; Administración la consulta (la
 * autorización por perfil está en el controller).
 */
@Service
@Transactional(readOnly = true)
public class OrdenPreparacionService {

    private final OrdenPreparacionRepository ordenes;
    private final ConsultaEventoService eventos;
    private final SugerenciaOrden sugerencias;
    private final UbicacionRepository ubicaciones;
    private final NotificacionService notificaciones;
    private final BebidaRepository bebidas;
    private final CompromisosStock compromisos;
    private final MovimientoStockRepository movimientos;

    public OrdenPreparacionService(OrdenPreparacionRepository ordenes, ConsultaEventoService eventos,
            SugerenciaOrden sugerencias, UbicacionRepository ubicaciones, NotificacionService notificaciones,
            BebidaRepository bebidas, CompromisosStock compromisos, MovimientoStockRepository movimientos) {
        this.compromisos = compromisos;
        this.movimientos = movimientos;
        this.bebidas = bebidas;
        this.ordenes = ordenes;
        this.eventos = eventos;
        this.sugerencias = sugerencias;
        this.ubicaciones = ubicaciones;
        this.notificaciones = notificaciones;
    }

    /** Disponible y faltante se calculan sobre lo pendiente del evento, en botellas. */
    public record Renglon(DetalleOrden detalle, BigDecimal fisico, BigDecimal comprometido, BigDecimal disponible,
            BigDecimal pendiente, BigDecimal faltante) {
    }

    /**
     * @param orden la vigente o, si no hay, la última (cerrada o descartada); null si el evento nunca tuvo.
     * @param renglones vacío si no hay orden.
     */
    public record Consulta(EventoParaOrden evento, OrdenPreparacion orden, List<Renglon> renglones) {

        /** Los asistentes cambiaron desde que se calculó la sugerencia (decisión 19). */
        public boolean asistentesCambiaron() {
            return orden != null && orden.isVigente() && !Objects.equals(orden.getAsistentesBase(), evento.asistentesPrevistos());
        }
    }

    /** Un evento Confirmado o En curso y su orden vigente (null si no tiene), para la lista de órdenes. */
    public record Resumen(EventoParaOrden evento, OrdenPreparacion orden) {
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Consulta consultar(long eventoId) {
        EventoParaOrden evento = eventos.paraOrden(eventoId);
        Optional<OrdenPreparacion> orden = ordenes.vigente(eventoId).or(() -> ordenes.findFirstByEventoIdOrderByIdDesc(eventoId));
        if (orden.isEmpty()) {
            return new Consulta(evento, null, List.of());
        }
        OrdenPreparacion actual = orden.get();
        short origenId = actual.getOrigen().getId();
        var situacion = compromisos.consultar(origenId, eventoId);
        var saldos = bebidas.saldosDe(origenId).stream().collect(Collectors.toMap(
                BebidaRepository.SaldoBebida::getBebidaId, BebidaRepository.SaldoBebida::getCantidad));
        return new Consulta(evento, actual, actual.getRenglones().stream().map(r -> {
            long bebidaId = r.getBebida().getId();
            BigDecimal fisico = saldos.getOrDefault(bebidaId, BigDecimal.ZERO);
            BigDecimal comprometido = situacion.comprometido().getOrDefault(bebidaId, BigDecimal.ZERO);
            BigDecimal disponible = fisico.subtract(comprometido).max(BigDecimal.ZERO);
            BigDecimal pendiente = actual.isVigente() ? r.getCantidadARetirar()
                    .subtract(situacion.retiradoPropio().getOrDefault(bebidaId, BigDecimal.ZERO)).max(BigDecimal.ZERO) : BigDecimal.ZERO;
            return new Renglon(r, fisico, comprometido, disponible, pendiente, pendiente.subtract(disponible).max(BigDecimal.ZERO));
        }).toList());
    }

    /** Los eventos Confirmados y En curso, del más próximo al más lejano, con su orden vigente. */
    public List<Resumen> listado() {
        List<EventoParaOrden> lista = eventos.paraOrdenes();
        Map<Long, OrdenPreparacion> porEvento = ordenes.vigentes(lista.stream().map(e -> e.evento().eventoId()).toList())
                .stream().collect(Collectors.toMap(OrdenPreparacion::getEventoId, Function.identity()));
        return lista.stream().map(e -> new Resumen(e, porEvento.get(e.evento().eventoId()))).toList();
    }

    /**
     * Generar orden a mano: el evento Confirmado o En curso sin orden vigente.
     *
     * @throws ProblemaException 409 ORDEN_EXISTENTE; 422 si el estado no lo permite o no hay depósito madre.
     */
    @Transactional
    public OrdenPreparacion generar(long eventoId, UsuarioActual quien) {
        EventoParaOrden evento = eventos.paraOrden(eventoId);
        if (!ConsultaEventoService.CON_ORDEN.contains(evento.evento().estado())) {
            throw ProblemaException.reglaDeNegocio("ESTADO_NO_PERMITE", "El evento está en %s: la orden se genera con el evento confirmado o en curso."
                    .formatted(evento.evento().nombreDelEstado()));
        }
        if (ordenes.vigente(eventoId).isPresent()) {
            throw ProblemaException.conflicto("ORDEN_EXISTENTE", "El evento ya tiene su orden de preparación. Volvé a abrirla.");
        }
        Ubicacion madre = madre().orElseThrow(() -> ProblemaException.reglaDeNegocio("SIN_DEPOSITO_MADRE",
                "No hay un depósito madre activo: configuralo en Ubicaciones de stock antes de generar la orden."));
        return crear(evento, madre, quien.id());
    }

    /** Al confirmar el evento (decisión 11). Si ya tiene una vigente o no hay depósito madre, no hace nada. */
    @Transactional
    public void generarAlConfirmar(long eventoId) {
        if (ordenes.vigente(eventoId).isPresent()) {
            return;
        }
        madre().ifPresent(madre -> crear(eventos.paraOrden(eventoId), madre, null));
    }

    /**
     * Recalcular sugerencia (decisión 19): mientras no esté confirmada. Pisa lo ajustado.
     *
     * @param version la de la orden que se veía: si otra persona la cambió en el medio, 409.
     */
    @Transactional
    public OrdenPreparacion recalcular(long eventoId, int version, UsuarioActual quien) {
        EventoParaOrden evento = eventos.paraOrden(eventoId);
        OrdenPreparacion orden = editable(eventoId, version, evento, "recalcular");
        var sugerencia = sugerencias.calcular(evento.tipoEventoId(), evento.asistentesPrevistos());
        movimientos.bloquearUbicacion(orden.getOrigen().getId());
        orden.recalcular(sugerencia, quien.id(), OffsetDateTime.now());
        return ordenes.saveAndFlush(orden);
    }

    /**
     * Ajustar orden (decisión 23): botellas enteras a retirar por bebida. Una bebida nueva tiene que estar activa.
     *
     * @param retirar por id de bebida; las que no vienen no cambian.
     */
    @Transactional
    public OrdenPreparacion ajustar(long eventoId, int version, Map<Long, BigDecimal> retirar, UsuarioActual quien) {
        EventoParaOrden evento = eventos.paraOrden(eventoId);
        OrdenPreparacion orden = editable(eventoId, version, evento, "ajustar");
        Map<Long, Bebida> enLaOrden = new HashMap<>();
        orden.getRenglones().forEach(r -> enLaOrden.put(r.getBebida().getId(), r.getBebida()));
        Map<Bebida, BigDecimal> cantidades = new LinkedHashMap<>();
        retirar.forEach((bebidaId, cantidad) -> cantidades.put(enLaOrden.containsKey(bebidaId) ? enLaOrden.get(bebidaId)
                : bebidas.findById(bebidaId).filter(Bebida::isActivo).orElseThrow(() -> ProblemaException.reglaDeNegocio(
                        "BEBIDA_INVALIDA", "Una de las bebidas no existe o está dada de baja. Volvé a elegirla.")), cantidad));
        movimientos.bloquearUbicacion(orden.getOrigen().getId());
        orden.ajustar(cantidades, quien.id(), OffsetDateTime.now());
        return ordenes.saveAndFlush(orden);
    }

    /** Confirmar orden (decisión 24): Sugerida o Modificada, con el evento Confirmado o En curso. */
    @Transactional
    public OrdenPreparacion confirmar(long eventoId, int version, UsuarioActual quien) {
        EventoParaOrden evento = eventos.paraOrden(eventoId);
        OrdenPreparacion orden = editable(eventoId, version, evento, "confirmar");
        movimientos.bloquearUbicacion(orden.getOrigen().getId());
        orden.confirmar(quien.id(), OffsetDateTime.now());
        return ordenes.saveAndFlush(orden);
    }

    /** Reabrir orden (decisión 24): la confirmada vuelve a Modificada, con el evento Confirmado o En curso. */
    @Transactional
    public OrdenPreparacion reabrir(long eventoId, int version, UsuarioActual quien) {
        EventoParaOrden evento = eventos.paraOrden(eventoId);
        if (!ConsultaEventoService.CON_ORDEN.contains(evento.evento().estado())) {
            throw ProblemaException.reglaDeNegocio("ESTADO_NO_PERMITE", "El evento está en %s: no se puede reabrir la orden."
                    .formatted(evento.evento().nombreDelEstado()));
        }
        OrdenPreparacion orden = vigente(eventoId, version);
        if (orden.getEstado() != EstadoOrden.CONFIRMADA) {
            throw ProblemaException.reglaDeNegocio("ORDEN_NO_CONFIRMADA", "La orden no está confirmada: se puede ajustar directamente.");
        }
        movimientos.bloquearUbicacion(orden.getOrigen().getId());
        orden.reabrir(quien.id(), OffsetDateTime.now());
        return ordenes.saveAndFlush(orden);
    }

    /** La orden confirmada del evento, si tiene: la salida a barra se vincula a ella (decisión 25). */
    public Optional<OrdenPreparacion> confirmada(long eventoId) {
        return ordenes.vigente(eventoId).filter(o -> o.getEstado() == EstadoOrden.CONFIRMADA);
    }

    /** Al cancelar el evento: la orden vigente queda Descartada (docs/negocio/maquina-de-estados.md). */
    @Transactional
    public void descartarAlCancelar(long eventoId) {
        ordenes.vigente(eventoId).ifPresent(orden -> {
            movimientos.bloquearUbicacion(orden.getOrigen().getId());
            orden.descartar();
        });
    }

    /**
     * La orden vigente, Sugerida o Modificada, de un evento Confirmado o En curso, en la versión que se veía.
     *
     * @param operacion para el mensaje: «recalcular», «ajustar».
     */
    OrdenPreparacion editable(long eventoId, int version, EventoParaOrden evento, String operacion) {
        if (!ConsultaEventoService.CON_ORDEN.contains(evento.evento().estado())) {
            throw ProblemaException.reglaDeNegocio("ESTADO_NO_PERMITE", "El evento está en %s: no se puede %s la orden."
                    .formatted(evento.evento().nombreDelEstado(), operacion));
        }
        OrdenPreparacion orden = vigente(eventoId, version);
        if (!EstadoOrden.EDITABLES.contains(orden.getEstado())) {
            throw ProblemaException.reglaDeNegocio("ORDEN_CONFIRMADA",
                    "La orden está confirmada: reabrila para %s.".formatted(operacion));
        }
        return orden;
    }

    /** La orden vigente en la versión que se veía. */
    OrdenPreparacion vigente(long eventoId, int version) {
        OrdenPreparacion orden = ordenes.vigente(eventoId).orElseThrow(() -> ProblemaException.noEncontrado("SIN_ORDEN",
                "El evento no tiene una orden de preparación vigente."));
        if (orden.getVersion() != version) {
            throw ProblemaException.conflicto("ORDEN_MODIFICADA",
                    "Otra persona cambió la orden mientras la mirabas. Volvé a abrirla para ver los cambios.");
        }
        return orden;
    }

    private OrdenPreparacion crear(EventoParaOrden evento, Ubicacion madre, Long usuarioId) {
        var sugerencia = sugerencias.calcular(evento.tipoEventoId(), evento.asistentesPrevistos());
        movimientos.bloquearUbicacion(madre.getId());
        OrdenPreparacion orden = ordenes.save(OrdenPreparacion.generar(evento.evento().eventoId(), madre, usuarioId,
                sugerencia, OffsetDateTime.now()));
        notificaciones.notificar(evento.evento().eventoId(), TipoNotificacion.ORDEN_PREPARACION,
                recortar("Orden de preparación sugerida: %s (%s)".formatted(evento.evento().nombre(), evento.evento().codigo())),
                usuarioId, List.of(RolCodigo.COMPRAS));
        return orden;
    }

    private Optional<Ubicacion> madre() {
        return ubicaciones.findFirstByTipoAndActivoTrue(TipoUbicacion.DEPOSITO);
    }

    /** {@code notificacion.mensaje} es varchar(255). */
    private static String recortar(String mensaje) {
        return mensaje.length() <= 255 ? mensaje : mensaje.substring(0, 254) + "…";
    }
}
