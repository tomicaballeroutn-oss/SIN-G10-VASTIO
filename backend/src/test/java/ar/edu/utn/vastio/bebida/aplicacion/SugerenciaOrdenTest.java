package ar.edu.utn.vastio.bebida.aplicacion;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.math.BigDecimal;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import ar.edu.utn.vastio.bebida.dominio.Bebida;

class SugerenciaOrdenTest {
    @ParameterizedTest
    @CsvSource({"0.1,100,10,6,12", "0.06,100,0,6,6", "0.0601,100,0,6,12",
            "0.053,100,10,1,6", "0.1,0,10,6,0", "0.1,,10,6,0"})
    void redondeaElConsumoConMargenAEnvasesCompletos(String tasa, Integer asistentes, short margen, short bulto, int esperado) {
        Bebida bebida = mock(Bebida.class);
        when(bebida.getUnidadesPorBulto()).thenReturn(bulto);
        assertThat(SugerenciaOrden.cajasCompletas(bebida, new BigDecimal(tasa), asistentes, margen))
                .isEqualByComparingTo(BigDecimal.valueOf(esperado));
    }
}
