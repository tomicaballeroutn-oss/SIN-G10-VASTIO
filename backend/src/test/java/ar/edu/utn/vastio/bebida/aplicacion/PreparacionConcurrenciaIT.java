package ar.edu.utn.vastio.bebida.aplicacion;

import static org.assertj.core.api.Assertions.*;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.*;
import java.util.concurrent.locks.LockSupport;
import java.util.function.Supplier;
import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import ar.edu.utn.vastio.*;
import ar.edu.utn.vastio.bebida.aplicacion.PreparacionService.*;
import ar.edu.utn.vastio.bebida.aplicacion.BebidaService.DatosBebida;
import ar.edu.utn.vastio.comun.errores.ProblemaException;
import ar.edu.utn.vastio.comun.seguridad.UsuarioActual;
import ar.edu.utn.vastio.usuarios.dominio.RolCodigo;

/** Retiene commits y comprueba con pg_blocking_pids la espera efectiva entre operaciones. */
@PruebaDeIntegracion
@Timeout(60)
class PreparacionConcurrenciaIT {
    @Autowired PreparacionService preparaciones;
    @Autowired BebidaService bebidas;
    @Autowired Personas personas;
    @Autowired Escenario escenario;
    @Autowired JdbcTemplate jdbc;
    @Autowired TransactionTemplate transacciones;
    @Autowired AjusteService ajustes;
    @Autowired EntregaService entregas;
    @Autowired OrdenPreparacionService ordenes;
    @Autowired Clock reloj;
    long evento, otroEvento, bebida, usuario;
    short barra, destino;
    ExecutorService hilos;
    CountDownLatch aplicada, continuar;
    @BeforeEach void datos() {
        hilos=Executors.newFixedThreadPool(2); aplicada=new CountDownLatch(1); continuar=new CountDownLatch(1);
        usuario=personas.usuario("prep."+UUID.randomUUID(),"Preparador concurrente",RolCodigo.COMPRAS).getId();
        personas.de(RolCodigo.ADMINISTRACION);
        bebida=bebidas.crear(new DatosBebida("Preparación concurrente "+UUID.randomUUID(),"750 ml",(short)3,(short)1,(short)6,null,List.of())).getId();
        evento=escenario.evento("avril",LocalDate.of(2036,3,2),"noche","CONFIRMADO",personas.de(RolCodigo.VENDEDORA),personas.de(RolCodigo.PLANNER),"Evento concurrente");
        destino=jdbc.queryForObject("INSERT INTO ubicacion(nombre,tipo,activo) VALUES (?,'TRANSICION',true) RETURNING ubicacion_id",Short.class,"Transición "+UUID.randomUUID());
        barra=jdbc.queryForObject("INSERT INTO ubicacion(nombre,tipo,activo,salon_id,ubicacion_abastecimiento_id) VALUES (?,'BARRA',true,1,?) RETURNING ubicacion_id",Short.class,"Barra "+UUID.randomUUID(),destino);
    }
    Resultado preparar(String clave) { return preparar(evento, clave); }
    Resultado preparar(long eventoId, String clave) { return preparaciones.registrar(eventoId,clave,new Datos(barra,destino,List.of(new Renglon(bebida,BigDecimal.valueOf(6)))),usuario); }
    void stock(int ubicacion, int cantidad) {
        jdbc.update("INSERT INTO stock_ubicacion(ubicacion_id,bebida_id,cantidad,fecha_actualizacion) VALUES (?,?,?,now())",
                ubicacion, bebida, cantidad);
    }
    <T> Future<T> ejecutar(Supplier<T> accion, CompletableFuture<Integer> pid, boolean retener) {
        return hilos.submit(() -> transacciones.execute(t -> {
            jdbc.execute("SET LOCAL statement_timeout='15s'");
            pid.complete(jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class));
            T r=accion.get();
            if(retener) { aplicada.countDown(); esperar(continuar); }
            return r;
        }));
    }
    void esperar(CountDownLatch latch) {
        try { assertThat(latch.await(15,TimeUnit.SECONDS)).isTrue(); }
        catch(InterruptedException e) { Thread.currentThread().interrupt(); throw new IllegalStateException(e); }
    }
    void bloqueado(int a,int b) {
        long fin=System.nanoTime()+TimeUnit.SECONDS.toNanos(10);
        while(System.nanoTime()<fin) {
            if(Boolean.TRUE.equals(jdbc.queryForObject("SELECT ? = ANY(pg_blocking_pids(?))",Boolean.class,a,b))) return;
            LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(20));
        }
        fail("La segunda transacción no esperó a la primera");
    }
    @ParameterizedTest @ValueSource(booleans={false,true})
    void preparacionesSimultaneas(boolean mismaClave) throws Exception {
        stock(1, 6);
        if (!mismaClave) {
            otroEvento = escenario.evento("avril", LocalDate.of(2036,3,3), "noche", "CONFIRMADO",
                    personas.de(RolCodigo.VENDEDORA), personas.de(RolCodigo.PLANNER), "Otro evento concurrente");
        }
        var pidA = new CompletableFuture<Integer>();
        var pidB = new CompletableFuture<Integer>();
        var a = ejecutar(() -> preparar("uno"), pidA, true);
        esperar(aplicada);
        var b = ejecutar(() -> mismaClave ? preparar("uno") : preparar(otroEvento, "dos"), pidB, false);
        bloqueado(pidA.get(10, TimeUnit.SECONDS), pidB.get(10, TimeUnit.SECONDS));
        continuar.countDown();
        assertThat(a.get(20, TimeUnit.SECONDS).repetida()).isFalse();
        if (mismaClave) {
            assertThat(b.get(20, TimeUnit.SECONDS).repetida()).isTrue();
        } else {
            assertThatThrownBy(() -> b.get(20, TimeUnit.SECONDS)).cause().isInstanceOfSatisfying(
                    ProblemaException.class, e -> assertThat(e.getCodigo()).isEqualTo("STOCK_INSUFICIENTE"));
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM preparacion_evento WHERE evento_id IN (?,?)",
                Integer.class, evento, otroEvento)).isOne();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM movimiento_stock WHERE bebida_id=?",
                Integer.class, bebida)).isOne();
        assertThat(jdbc.queryForObject("SELECT cantidad FROM stock_ubicacion WHERE ubicacion_id=? AND bebida_id=?",
                BigDecimal.class, destino, bebida)).isEqualByComparingTo("6");
        assertThat(jdbc.queryForObject("SELECT cantidad FROM stock_ubicacion WHERE ubicacion_id=1 AND bebida_id=?",
                BigDecimal.class, bebida)).isEqualByComparingTo("0");
    }
    @Test void cambioDeEstadoDuranteLaEsperaSeVuelveAValidar() throws Exception {
        var pidA=new CompletableFuture<Integer>(); var pidB=new CompletableFuture<Integer>();
        var a=ejecutar(() -> jdbc.update("UPDATE evento SET estado='REALIZADO' WHERE evento_id=?",evento),pidA,true); esperar(aplicada);
        var b=ejecutar(() -> preparar("uno"),pidB,false);
        bloqueado(pidA.get(10,TimeUnit.SECONDS),pidB.get(10,TimeUnit.SECONDS)); continuar.countDown(); a.get(20,TimeUnit.SECONDS);
        assertThatThrownBy(() -> b.get(20,TimeUnit.SECONDS)).hasCauseInstanceOf(ProblemaException.class);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM preparacion_evento WHERE evento_id=?",Integer.class,evento)).isZero();
    }
    @Test void cambioDeCircuitoDuranteLaEsperaSeVuelveAValidar() throws Exception {
        var pidA=new CompletableFuture<Integer>(); var pidB=new CompletableFuture<Integer>();
        var a=ejecutar(() -> jdbc.update("UPDATE ubicacion SET ubicacion_abastecimiento_id=1 WHERE ubicacion_id=?",barra),pidA,true); esperar(aplicada);
        var b=ejecutar(() -> preparar("uno"),pidB,false);
        bloqueado(pidA.get(10,TimeUnit.SECONDS),pidB.get(10,TimeUnit.SECONDS)); continuar.countDown(); a.get(20,TimeUnit.SECONDS);
        assertThatThrownBy(() -> b.get(20,TimeUnit.SECONDS)).hasCauseInstanceOf(ProblemaException.class);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM movimiento_stock WHERE evento_id=?",Integer.class,evento)).isZero();
    }
    @ParameterizedTest @ValueSource(booleans={false,true})
    void recuentoYPreparacionCompartenElBloqueo(boolean primeroPreparacion) throws Exception {
        if (primeroPreparacion) stock(1, 6);
        Supplier<Object> prep=() -> preparar("uno");
        Supplier<Object> recuento=() -> ajustes.registrarRecuento(new AjusteService.DatosAjuste((short)1,bebida,BigDecimal.TEN,(short)12,null),usuario);
        var pidA=new CompletableFuture<Integer>(); var pidB=new CompletableFuture<Integer>();
        var a=ejecutar(primeroPreparacion?prep:recuento,pidA,true); esperar(aplicada);
        var b=ejecutar(primeroPreparacion?recuento:prep,pidB,false);
        bloqueado(pidA.get(10,TimeUnit.SECONDS),pidB.get(10,TimeUnit.SECONDS)); continuar.countDown();
        a.get(20,TimeUnit.SECONDS); b.get(20,TimeUnit.SECONDS);
        assertThat(jdbc.queryForObject("SELECT cantidad FROM stock_ubicacion WHERE ubicacion_id=1 AND bebida_id=?",BigDecimal.class,bebida)).isEqualByComparingTo(primeroPreparacion?"10":"4");
        assertThat(jdbc.queryForObject("SELECT cantidad FROM stock_ubicacion WHERE ubicacion_id=? AND bebida_id=?",BigDecimal.class,destino,bebida)).isEqualByComparingTo("6");
    }
    @ParameterizedTest @ValueSource(booleans={false,true})
    void retiroYPreparacionConservanLosSaldos(boolean primeroPreparacion) throws Exception {
        stock(1, 6);
        if (!primeroPreparacion) stock(destino, 4);
        jdbc.update("UPDATE evento SET estado='EN_CURSO' WHERE evento_id=?",evento);
        Supplier<Object> prep=() -> preparar("uno");
        Supplier<Object> retiro=() -> entregas.retirar(evento,barra,new EntregaService.DatosRetiro(false,
                List.of(new EntregaService.Renglon(bebida,BigDecimal.valueOf(4)))),
                new ar.edu.utn.vastio.comun.seguridad.UsuarioActual(usuario,java.util.Set.of("COMPRAS")));
        var pidA=new CompletableFuture<Integer>(); var pidB=new CompletableFuture<Integer>();
        var a=ejecutar(primeroPreparacion?prep:retiro,pidA,true); esperar(aplicada);
        var b=ejecutar(primeroPreparacion?retiro:prep,pidB,false);
        bloqueado(pidA.get(10,TimeUnit.SECONDS),pidB.get(10,TimeUnit.SECONDS)); continuar.countDown();
        a.get(20,TimeUnit.SECONDS); b.get(20,TimeUnit.SECONDS);
        assertThat(jdbc.queryForObject("SELECT cantidad FROM stock_ubicacion WHERE ubicacion_id=? AND bebida_id=?",BigDecimal.class,destino,bebida)).isEqualByComparingTo(primeroPreparacion ? "2" : "6");
        assertThat(jdbc.queryForObject("SELECT cantidad FROM stock_ubicacion WHERE ubicacion_id=? AND bebida_id=?",BigDecimal.class,barra,bebida)).isEqualByComparingTo("4");
    }
    @Test void devolucionEsperaLaPreparacionDelOtroEventoYConservaSuAtribucion() throws Exception {
        stock(1, 6);
        stock(destino, 2);
        jdbc.update("UPDATE evento SET estado='EN_CURSO' WHERE evento_id=?", evento);
        otroEvento = escenario.evento("avril", LocalDate.of(2036, 3, 3), "noche", "CONFIRMADO",
                personas.de(RolCodigo.VENDEDORA), personas.de(RolCodigo.PLANNER), "Otro evento en transición");
        var comprador = new UsuarioActual(usuario, java.util.Set.of("COMPRAS"));
        entregas.retirar(evento, barra, new EntregaService.DatosRetiro(false,
                List.of(new EntregaService.Renglon(bebida, BigDecimal.valueOf(2)))), comprador);

        var pidPreparacion = new CompletableFuture<Integer>();
        var pidDevolucion = new CompletableFuture<Integer>();
        var preparacion = ejecutar(() -> preparar(otroEvento, "preparacion-otro"), pidPreparacion, true);
        esperar(aplicada);
        var devolucion = ejecutar(() -> entregas.devolver(evento, barra, new EntregaService.DatosDevolucion(
                List.of(new EntregaService.RenglonDevolucion(bebida, BigDecimal.ONE, BigDecimal.ZERO)),
                List.of(new EntregaService.Renglon(bebida, BigDecimal.ONE))), comprador), pidDevolucion, false);
        bloqueado(pidPreparacion.get(10, TimeUnit.SECONDS), pidDevolucion.get(10, TimeUnit.SECONDS));
        continuar.countDown();
        preparacion.get(20, TimeUnit.SECONDS);
        assertThatThrownBy(() -> devolucion.get(20, TimeUnit.SECONDS)).cause().isInstanceOfSatisfying(
                ProblemaException.class, e -> assertThat(e.getCodigo()).isEqualTo("DEVOLUCION_FUERA_DEL_EVENTO"));
        assertThat(jdbc.queryForObject("SELECT cantidad FROM stock_ubicacion WHERE ubicacion_id=? AND bebida_id=?",
                BigDecimal.class, destino, bebida)).isEqualByComparingTo("6");
        assertThat(jdbc.queryForObject("SELECT cantidad FROM stock_ubicacion WHERE ubicacion_id=? AND bebida_id=?",
                BigDecimal.class, barra, bebida)).isEqualByComparingTo("2");
        assertThat(jdbc.queryForObject("SELECT estado FROM entrega WHERE evento_id=?", String.class, evento)).isEqualTo("ABIERTA");
    }

    @Test void retiroDirectoEsperaElAjusteDeUnaOrdenVigenteYAdvierteConElCompromisoActual() throws Exception {
        stock(1, 12);
        jdbc.update("UPDATE evento SET estado='EN_CURSO' WHERE evento_id=?", evento);
        jdbc.update("UPDATE ubicacion SET permite_retiro_directo=true WHERE ubicacion_id=?", barra);
        otroEvento = escenario.evento("avril", LocalDate.now(reloj).plusDays(11), "noche", "CONFIRMADO",
                personas.de(RolCodigo.VENDEDORA), personas.de(RolCodigo.PLANNER), "Orden que cambia durante el retiro");
        long orden = jdbc.queryForObject("""
                INSERT INTO orden_preparacion(evento_id,estado,ubicacion_origen_id,fuente)
                VALUES (?,'SUGERIDA',1,'SIN_DATOS') RETURNING orden_id""", Long.class, otroEvento);
        jdbc.update("""
                INSERT INTO detalle_orden_preparacion(orden_id,bebida_id,cantidad_sugerida,cantidad_a_retirar)
                VALUES (?,?,6,6)""", orden, bebida);
        int version = jdbc.queryForObject("SELECT version FROM orden_preparacion WHERE orden_id=?", Integer.class, orden);
        var comprador = new UsuarioActual(usuario, java.util.Set.of("COMPRAS"));
        var pidAjuste = new CompletableFuture<Integer>();
        var pidRetiro = new CompletableFuture<Integer>();
        var ajuste = ejecutar(() -> ordenes.ajustar(otroEvento, version, Map.of(bebida, BigDecimal.TEN), comprador), pidAjuste, true);
        esperar(aplicada);
        var retiro = ejecutar(() -> entregas.retirar(evento, barra, new EntregaService.DatosRetiro(true,
                List.of(new EntregaService.Renglon(bebida, BigDecimal.valueOf(4)))), comprador), pidRetiro, false);
        bloqueado(pidAjuste.get(10, TimeUnit.SECONDS), pidRetiro.get(10, TimeUnit.SECONDS));
        continuar.countDown();
        ajuste.get(20, TimeUnit.SECONDS);
        assertThat(retiro.get(20, TimeUnit.SECONDS).avisoCompromisos()).contains("afecta compromisos");
        assertThat(jdbc.queryForObject("SELECT cantidad FROM stock_ubicacion WHERE ubicacion_id=1 AND bebida_id=?",
                BigDecimal.class, bebida)).isEqualByComparingTo("8");
        assertThat(jdbc.queryForObject("SELECT mensaje FROM notificacion WHERE evento_id=? AND tipo='ALERTA_STOCK'", String.class, evento))
                .contains("2 botellas");
    }

    @Test void rollbackIncluyeCabeceraSaldosMovimientosYAlertas() {
        stock(1, 6);
        assertThatThrownBy(() -> transacciones.executeWithoutResult(t -> { preparar("rollback"); throw new IllegalStateException("fallo posterior"); }))
                .hasMessage("fallo posterior");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM preparacion_evento WHERE evento_id=?",Integer.class,evento)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM movimiento_stock WHERE evento_id=?",Integer.class,evento)).isZero();
        assertThat(jdbc.queryForObject("SELECT cantidad FROM stock_ubicacion WHERE bebida_id=?",BigDecimal.class,bebida)).isEqualByComparingTo("6");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM notificacion WHERE usuario_origen_id=?",Integer.class,usuario)).isZero();
        assertThat(preparar("rollback").repetida()).isFalse();
    }
    @AfterEach void limpiar() throws Exception {
        continuar.countDown(); hilos.shutdown(); assertThat(hilos.awaitTermination(25,TimeUnit.SECONDS)).isTrue();
        transacciones.executeWithoutResult(t -> {
            jdbc.execute("SET LOCAL session_replication_role=replica");
            jdbc.update("DELETE FROM notificacion_destinatario WHERE notificacion_id IN (SELECT notificacion_id FROM notificacion WHERE usuario_origen_id=? OR evento_id=?)",usuario,evento);
            jdbc.update("DELETE FROM notificacion WHERE usuario_origen_id=? OR evento_id=?",usuario,evento);
            jdbc.update("DELETE FROM movimiento_stock WHERE evento_id=?",evento);
            jdbc.update("DELETE FROM movimiento_stock WHERE bebida_id=?",bebida);
            jdbc.update("DELETE FROM entrega WHERE evento_id=?",evento);
            jdbc.update("DELETE FROM preparacion_evento WHERE evento_id IN (?,?)",evento,otroEvento);
            jdbc.update("DELETE FROM detalle_orden_preparacion WHERE orden_id IN (SELECT orden_id FROM orden_preparacion WHERE evento_id=?)", otroEvento);
            jdbc.update("DELETE FROM orden_preparacion WHERE evento_id=?", otroEvento);
            jdbc.update("DELETE FROM stock_ubicacion WHERE bebida_id=?",bebida);
            jdbc.update("DELETE FROM bebida WHERE bebida_id=?",bebida);
            jdbc.update("DELETE FROM ubicacion WHERE ubicacion_id IN (?,?)",barra,destino);
            jdbc.update("WITH borrado AS (DELETE FROM evento WHERE evento_id IN (?,?) RETURNING cliente_id,unidad_id), clientes AS (DELETE FROM cliente WHERE cliente_id IN (SELECT cliente_id FROM borrado)) DELETE FROM unidad_comercializable WHERE unidad_id IN (SELECT unidad_id FROM borrado)",evento,otroEvento);
        });
    }
}
