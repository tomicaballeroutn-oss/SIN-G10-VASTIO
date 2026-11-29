ALTER TABLE preparacion_evento ADD COLUMN aviso_compromisos text;

CREATE TABLE operacion_stock_idempotente (
    alcance varchar(100) NOT NULL,
    usuario_id bigint NOT NULL REFERENCES usuario(usuario_id),
    clave varchar(100) NOT NULL,
    huella char(64) NOT NULL,
    respuesta text,
    PRIMARY KEY (alcance, usuario_id, clave)
);
