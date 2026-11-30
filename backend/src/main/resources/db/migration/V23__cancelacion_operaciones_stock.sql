ALTER TABLE operacion_stock_idempotente
    ADD COLUMN cancelada boolean NOT NULL DEFAULT false;

-- Preparación usa una clave por evento, compartida entre operadores autorizados.
CREATE TABLE preparacion_evento_cancelada (
    evento_id bigint NOT NULL REFERENCES evento(evento_id),
    clave varchar(100) NOT NULL,
    huella char(64) NOT NULL,
    PRIMARY KEY (evento_id, clave)
);
