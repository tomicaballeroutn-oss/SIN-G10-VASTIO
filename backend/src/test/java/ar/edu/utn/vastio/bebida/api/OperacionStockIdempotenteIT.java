package ar.edu.utn.vastio.bebida.api;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeoutException;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;

import ar.edu.utn.vastio.Personas;
import ar.edu.utn.vastio.PruebaDeIntegracion;
import ar.edu.utn.vastio.bebida.aplicacion.OperacionStockCancelada;
import ar.edu.utn.vastio.usuarios.dominio.RolCodigo;

@PruebaDeIntegracion
class OperacionStockIdempotenteIT {

    @Autowired OperacionStockIdempotente idempotencia;
    @Autowired Personas personas;
    @Autowired JdbcTemplate jdbc;

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void resolverEsperaALaTransaccionYRespetaSuResultado(boolean confirma) throws Exception {
        long usuario = personas.de(RolCodigo.COMPRAS).getId();
        String clave = UUID.randomUUID().toString();
        String efecto = UUID.randomUUID().toString();
        var pedido = Map.of("cantidad", 1);
        var enEjecucion = new CountDownLatch(1);
        var enResolucion = new CountDownLatch(1);
        var liberar = new CountDownLatch(1);
        try (var hilos = Executors.newVirtualThreadPerTaskExecutor()) {
            var ejecucion = hilos.submit(() -> idempotencia.ejecutar("rotura", usuario, clave, false,
                    pedido, String.class, () -> {
                        jdbc.update("""
                                INSERT INTO operacion_stock_idempotente (alcance, usuario_id, clave, huella, respuesta)
                                VALUES ('efecto-prueba', ?, ?, repeat('0', 64), '"comprobante"')
                                """, usuario, efecto);
                        enEjecucion.countDown();
                        esperar(liberar);
                        if (!confirma) throw new IllegalStateException("Falla transaccional simulada");
                        return "comprobante";
                    }));
            try {
                esperar(enEjecucion);
                var resolucion = hilos.submit(() -> {
                    enResolucion.countDown();
                    try {
                        return idempotencia.ejecutar("rotura", usuario, clave, true, pedido, String.class,
                                () -> { throw new AssertionError("Resolver no debe ejecutar"); });
                    } catch (OperacionStockCancelada ex) {
                        return ex.getCodigo();
                    }
                });
                esperar(enResolucion);
                assertThatThrownBy(() -> resolucion.get(250, java.util.concurrent.TimeUnit.MILLISECONDS))
                        .isInstanceOf(TimeoutException.class);
                liberar.countDown();
                if (confirma) {
                    assertThat(ejecucion.get(5, SECONDS)).isEqualTo("comprobante");
                    assertThat(resolucion.get(5, SECONDS)).isEqualTo("comprobante");
                } else {
                    assertThatThrownBy(() -> ejecucion.get(5, SECONDS))
                            .hasRootCauseMessage("Falla transaccional simulada");
                    assertThat(resolucion.get(5, SECONDS)).isEqualTo("OPERACION_CANCELADA");
                    assertThatThrownBy(() -> idempotencia.ejecutar("rotura", usuario, clave, false, pedido,
                            String.class, () -> { throw new AssertionError("La clave quedó cancelada"); }))
                            .isInstanceOf(OperacionStockCancelada.class);
                }
                assertThat(jdbc.queryForObject("""
                        SELECT count(*) FROM operacion_stock_idempotente
                        WHERE alcance = 'efecto-prueba' AND usuario_id = ? AND clave = ?
                        """, Integer.class, usuario, efecto)).isEqualTo(confirma ? 1 : 0);
            } finally {
                liberar.countDown();
            }
        } finally {
            jdbc.update("DELETE FROM operacion_stock_idempotente WHERE usuario_id = ? AND clave IN (?, ?)",
                    usuario, clave, efecto);
        }
    }

    private static void esperar(CountDownLatch barrera) {
        try {
            assertThat(barrera.await(10, SECONDS)).isTrue();
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(ex);
        }
    }
}
