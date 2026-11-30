ALTER TABLE preparacion_evento
    DROP CONSTRAINT uq_preparacion_clave,
    ADD CONSTRAINT uq_preparacion_clave UNIQUE (evento_id, usuario_id, clave);
