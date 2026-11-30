package ar.edu.utn.vastio.bebida.aplicacion;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

import ar.edu.utn.vastio.Escenario;
import ar.edu.utn.vastio.Personas;
import ar.edu.utn.vastio.PruebaDeIntegracion;
import ar.edu.utn.vastio.usuarios.dominio.RolCodigo;

@PruebaDeIntegracion
@TestPropertySource(properties = "spring.application.name=vastio-disponibilidad-consistente")
@DirtiesContext
class DisponibilidadConsistenteIT {
    @MockitoSpyBean CompromisosStock compromisos;
    @Autowired PreparacionService preparaciones;
    @Autowired OrdenPreparacionService ordenes;
    @Autowired BebidaService bebidas;
    @Autowired Personas personas;
    @Autowired Escenario escenario;
    @Autowired JdbcTemplate jdbc;
    @Autowired Clock reloj;

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void ambasConsultasVenElMismoInstanteAunqueUnaPreparacionConfirmeEntreLasLecturas(boolean consultarOrden) throws Exception {
        String caso = consultarOrden ? "orden" : "preparación";
        LocalDate fecha = LocalDate.now(reloj).plusDays(10);
        var vendedora = personas.de(RolCodigo.VENDEDORA);
        var planner = personas.de(RolCodigo.PLANNER);
        long comprador = personas.de(RolCodigo.COMPRAS).getId();
        String turno = consultarOrden ? "noche" : "mediodia";
        long leido = escenario.evento("avril", fecha, turno, "CONFIRMADO", vendedora, planner, caso);
        long otro = escenario.evento("avril", fecha.plusDays(1), turno, "CONFIRMADO", vendedora, planner, "Otra " + caso);
        long bebida = bebidas.crear(new BebidaService.DatosBebida(caso, "750 ml", (short) 3, (short) 1, (short) 6, null, List.of())).getId();
        short destino = jdbc.queryForObject("INSERT INTO ubicacion(nombre,tipo) VALUES (?,'TRANSICION') RETURNING ubicacion_id",
                Short.class, "Transición " + caso);
        short barra = jdbc.queryForObject("""
                INSERT INTO ubicacion(nombre,tipo,salon_id,ubicacion_abastecimiento_id)
                VALUES (?,'BARRA',1,?) RETURNING ubicacion_id""", Short.class, "Barra " + caso, destino);
        jdbc.update("INSERT INTO stock_ubicacion(ubicacion_id,bebida_id,cantidad,fecha_actualizacion) VALUES (1,?,12,now())", bebida);
        orden(leido, bebida, 6);
        orden(otro, bebida, 6);
        var datos = new PreparacionService.Datos(barra, destino, List.of(new PreparacionService.Renglon(bebida, BigDecimal.valueOf(6))));

        try (var hilos = Executors.newSingleThreadExecutor()) {
            doAnswer(invocacion -> {
                var antes = invocacion.callRealMethod();
                hilos.submit(() -> preparaciones.registrar(otro, "escritura-concurrente", datos, comprador)).get(20, TimeUnit.SECONDS);
                return antes;
            }).doCallRealMethod().when(compromisos).consultar(eq((short) 1), eq(leido));

            var antes = disponibilidad(leido, bebida, consultarOrden);
            assertThat(antes.fisico()).isEqualByComparingTo("12");
            assertThat(antes.comprometido()).isEqualByComparingTo("6");
            assertThat(antes.disponible()).isEqualByComparingTo("6");
        }
        var despues = disponibilidad(leido, bebida, consultarOrden);
        assertThat(despues.fisico()).isEqualByComparingTo("6");
        assertThat(despues.comprometido()).isEqualByComparingTo("0");
        assertThat(despues.disponible()).isEqualByComparingTo("6");
    }

    private void orden(long evento, long bebida, int cantidad) {
        long id = jdbc.queryForObject("""
                INSERT INTO orden_preparacion(evento_id,estado,ubicacion_origen_id,fuente)
                VALUES (?,'CONFIRMADA',1,'SIN_DATOS') RETURNING orden_id""", Long.class, evento);
        jdbc.update("""
                INSERT INTO detalle_orden_preparacion(orden_id,bebida_id,cantidad_sugerida,cantidad_a_retirar)
                VALUES (?,?,?,?)""", id, bebida, cantidad, cantidad);
    }

    private PreparacionService.Stock disponibilidad(long evento, long bebida, boolean consultarOrden) {
        if (!consultarOrden) return preparaciones.pantalla(evento).stock().get(bebida);
        var renglon = ordenes.consultar(evento).renglones().getFirst();
        return new PreparacionService.Stock(renglon.fisico(), renglon.comprometido(), renglon.disponible());
    }
}
