package ar.edu.utn.vastio.bebida.api;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.function.Supplier;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import ar.edu.utn.vastio.bebida.aplicacion.OperacionStockCancelada;
import ar.edu.utn.vastio.comun.errores.ProblemaException;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.cfg.DateTimeFeature;

/** El registro de la clave, los movimientos y la respuesta se confirman juntos. */
@Component
class OperacionStockIdempotente {

    private final JdbcTemplate jdbc;
    private final ObjectMapper json;

    OperacionStockIdempotente(JdbcTemplate jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    @Transactional
    public <R> R ejecutar(String alcance, long usuarioId, String clave, Object pedido, Class<R> tipo, Supplier<R> operacion) {
        return ejecutar(alcance, usuarioId, clave, pedido, tipo, operacion, () -> {});
    }

    @Transactional
    public <R> R ejecutar(String alcance, long usuarioId, String clave, Object pedido, Class<R> tipo,
            Supplier<R> operacion, Runnable autorizarRecuperacion) {
        validarClave(clave);
        String huella = huella(pedido);
        if (insertar(alcance, usuarioId, clave, huella, false) == 0) {
            autorizarRecuperacion.run();
            return recuperar(alcance, usuarioId, clave, tipo, huella);
        }
        R respuesta = operacion.get();
        jdbc.update("""
                UPDATE operacion_stock_idempotente SET respuesta = ?
                WHERE alcance = ? AND usuario_id = ? AND clave = ?
                """, json.writeValueAsString(respuesta), alcance, usuarioId, clave);
        return respuesta;
    }

    @Transactional(noRollbackFor = OperacionStockCancelada.class)
    public <R> R resolver(String alcance, long usuarioId, String clave, Class<R> tipo, Runnable autorizar) {
        validarClave(clave);
        // La unicidad espera al commit o rollback de cualquier ejecución concurrente de esta identidad.
        int nuevo = insertar(alcance, usuarioId, clave, "0".repeat(64), true);
        autorizar.run();
        if (nuevo != 0) throw new OperacionStockCancelada();
        return recuperar(alcance, usuarioId, clave, tipo, null);
    }

    private int insertar(String alcance, long usuarioId, String clave, String huella, boolean cancelada) {
        return jdbc.update("""
                INSERT INTO operacion_stock_idempotente (alcance, usuario_id, clave, huella, cancelada)
                VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
                """, alcance, usuarioId, clave, huella, cancelada);
    }

    private <R> R recuperar(String alcance, long usuarioId, String clave, Class<R> tipo, String huella) {
        return jdbc.queryForObject("""
                SELECT huella, respuesta, cancelada FROM operacion_stock_idempotente
                WHERE alcance = ? AND usuario_id = ? AND clave = ?
                """, (rs, fila) -> {
                    if (rs.getBoolean("cancelada")) throw new OperacionStockCancelada();
                    if (huella != null && !huella.equals(rs.getString("huella"))) {
                        throw ProblemaException.conflicto("CLAVE_REUTILIZADA",
                                "Esta confirmación corresponde a otra carga. Recuperá la operación anterior.");
                    }
                    return json.readerFor(tipo).without(DateTimeFeature.ADJUST_DATES_TO_CONTEXT_TIME_ZONE)
                            .readValue(rs.getString("respuesta"));
                }, alcance, usuarioId, clave);
    }

    private void validarClave(String clave) {
        if (clave == null || !clave.matches("[A-Za-z0-9_-]{1,100}")) {
            throw ProblemaException.reglaDeNegocio("CLAVE_INVALIDA", "Volvé a abrir el formulario antes de registrar.");
        }
    }

    private String huella(Object pedido) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(json.writeValueAsBytes(pedido)));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException(ex);
        }
    }
}
