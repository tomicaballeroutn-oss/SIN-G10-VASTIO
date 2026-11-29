# Vastio · Corrección 69

## Diagnóstico inicial

- `SugerenciaOrden` calcula en botellas. Usa el consumo por asistente, la asistencia prevista, el margen configurado y el redondeo hacia arriba a bultos completos. Conserva la prioridad entre histórico del mismo tipo, proporciones configuradas e histórico general. La generación y la confirmación ya guardaban la planificación sin asientos de stock.
- La orden pasa de **Sugerida** o **Modificada** a **Confirmada**. La reapertura la deja **Modificada**. El ciclo del evento la lleva a **Descartada** al cancelar y a **Cerrada** al cerrar. La consulta anterior sumaba órdenes vigentes de los próximos 15 días, incluidos borradores. La suma tampoco descontaba lo retirado ni filtraba por depósito de origen.
- La preparación efectiva traspasaba del depósito madre al de transición. La barra podía registrar salidas directas o desde transición. `MovimientoService` ya concentraba el historial y las existencias por ubicación y bebida en una transacción. Preparaciones, retiros, devoluciones desde transición y mermas podían dejar saldos negativos. El bloqueo por ubicación ya coordinaba los escritores. Preparación tenía clave idempotente, y el cierre de entrega impedía una segunda devolución.
- Dirección, Coordinación y Compras gestionan órdenes. Administración también las consulta y puede registrar preparaciones. Barra mantiene su circuito operativo con acceso acotado a la información de saldos. Los errores de retiro para ese perfil mantienen el mensaje general.
- El repositorio tenía suites Maven, Vitest y Playwright. Se revisaron las pruebas de órdenes, preparaciones, operación de barra, devoluciones, recuento, inventario inicial y concurrencia.

## Reglas y cambios implementados

| Regla | Comportamiento |
| --- | --- |
| RN-01 | Generar y ajustar una orden permite solicitar más que las existencias. Cálculo en botellas con redondeo a bulto completo. |
| RN-02 | La orden muestra solicitado, pendiente, stock físico, comprometido, disponible y faltante. Confirmar admite faltantes. Solo cuentan los pendientes de otras órdenes confirmadas del mismo depósito. La reapertura y cancelación liberan el compromiso. Preparaciones y retiros directos lo reducen. Las devoluciones al depósito cuentan en el neto del evento. |
| RN-03 | En cada preparación se vuelve a comprobar el stock físico tras adquirir los bloqueos. El error 422 reúne los productos, existencias, cantidades solicitadas y faltantes. Si el traspaso es viable y afecta compromisos de otros eventos, se registra con un aviso visible y auditado. |
| RN-04 | El descuento condicional en PostgreSQL exige saldo suficiente para todas las salidas netas. Las entradas y salidas, sus cabeceras y sus asientos se confirman juntos. Preparación, retiro, recuento, rotura y carga inicial usan `Idempotency-Key`. La devolución se protege con el cierre de la entrega. |
| RN-05 | El bloqueo se aplica a todas las salidas nuevas. La excepción por permiso, motivo y auditoría queda pendiente de definición de negocio. |

La pantalla de orden consulta los saldos al abrir la confirmación. La pantalla de preparación presenta los saldos por bebida, conserva la carga ante un rechazo y actualiza existencias e historial tras el registro. Usa los componentes de Vastio para tablas, avisos y diálogos.

La migración `V22__integridad_salidas_stock.sql` agrega el aviso a la cabecera de preparación y una tabla de idempotencia para guardar la huella y el resultado de cada operación. Las preparaciones previas conservan su historial. Los saldos negativos históricos se pueden conciliar por recuento o con ingresos. Las escrituras de mantenimiento directo quedan fuera del protocolo de la aplicación.

## Riesgos y decisiones

- Las integraciones que llamen a retiro, recuento, rotura o carga inicial deben enviar `Idempotency-Key`. El despliegue requiere actualizar los clientes junto con el backend.
- El stock comprometido es informativo durante el retiro. Al confirmar, los compromisos pueden superar el stock disponible. En preparación, el backend distingue esa situación de un saldo físico insuficiente.
- El bloqueo por ubicación serializa los escritores. Operaciones grandes en el mismo depósito pueden tener que esperar hasta el commit. Las cantidades mostradas son una consulta que puede cambiar antes de actuar.


## Verificación del backend

- Maven ejecutó **69 pruebas unitarias** sin fallas. Los seis casos de cálculo cubren el margen, valores exactos, fracciones que pasan al siguiente bulto, presentaciones unitarias y ausencia de asistentes.
- La primera regresión completa de integración enumeró **1.001 casos**. Aprobó 991, detectó nueve fallas o errores y omitió el ensayo optativo de respaldo de proveedores que ya existía. Los nueve casos se corrigieron y aprobaron en las ejecuciones posteriores. El caso de consumo con varias barras pasó en la regresión de Bebidas y los demás en la última ejecución focalizada, que terminó con **101 pruebas aprobadas**.
- Las pruebas de órdenes confirmaron con y sin faltantes, verificaron la ausencia de asientos en planificación y comprobaron cómo se libera o recalcula el compromiso al reabrir, modificar o cancelar.
- La integración con PostgreSQL cubrió saldo cero, retiro completo, faltantes de varios productos, cantidades inválidas, reintentos y preservación del horario original, auditoría de movimientos y rollback. La prueba de concurrencia verificó la espera efectiva mediante `pg_blocking_pids` y comprobó que solo uno de dos eventos pudo retirar el último stock.
- Flyway aplicó V22 en PostgreSQL 17.11. La prueba de esquema verificó las 43 tablas, las columnas de idempotencia y la columna opcional de avisos en las preparaciones.

## Verificación del frontend

- Vitest aprobó **692 pruebas en 71 archivos** en Node 24.22.3. Se ejecutó en un contenedor descartable, con un límite de 20 segundos por caso para evitar los timeouts observados en Windows durante la ejecución simultánea de las suites. Una ejecución focalizada en Windows aprobó **77 casos en 5 archivos**.
- ESLint y el build de producción completaron correctamente.

## Verificación de punta a punta

Playwright aprobó **4 casos** en Chrome, en escritorio y móvil emulado, contra Vastio y PostgreSQL de demostración. Los escenarios verificaron que confirmar con faltantes conserva el saldo físico, un retiro imposible deja existencias e historial intactos, y la corrección de cantidades permite recuperar una respuesta perdida con un único descuento y un único registro.

Las capturas se guardaron en `frontend/test-results/`. Los archivos `faltante-orden-*.png` muestran la confirmación habilitada con faltantes, `faltante-preparacion-*.png` muestran el error bloqueante y `preparacion-*.png` muestran el historial después del registro. El ajuste de zona horaria del reintento de retiros a barra se comprobó mediante la prueba de integración de la API.

## Veredicto de merge

**Apta para merge** sobre la base `db58c8d` de `main`, verificada al cierre. La corrección queda en la rama independiente `fix/69-validacion-orden-preparacion-stock`. El despliegue requiere la migración V22 y clientes que envíen la clave de idempotencia en las operaciones indicadas.

## Archivos modificados

- `backend/src/main/java/ar/edu/utn/vastio/bebida/api/AjusteController.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/api/EntregaController.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/api/InventarioInicialController.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/api/OperacionStockIdempotente.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/api/OrdenDto.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/api/OrdenPreparacionController.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/api/PreparacionController.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/api/PreparacionDto.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/aplicacion/AjusteService.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/aplicacion/CompromisosStock.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/aplicacion/EntregaService.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/aplicacion/MovimientoService.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/aplicacion/OrdenPreparacionService.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/aplicacion/PreparacionService.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/dominio/PreparacionEvento.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/infraestructura/MovimientoStockRepository.java`
- `backend/src/main/java/ar/edu/utn/vastio/bebida/infraestructura/OrdenPreparacionRepository.java`
- `backend/src/main/resources/db/migration/V22__integridad_salidas_stock.sql`
- `backend/src/test/java/ar/edu/utn/vastio/MigracionesIT.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/api/AjusteIT.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/api/CierreIT.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/api/ConsultaConsumoIT.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/api/DevolucionIT.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/api/DevolucionSaldoNegativoIT.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/api/InventarioInicialIT.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/api/MovimientosIT.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/api/OrdenPreparacionIT.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/api/PreparacionIT.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/api/RecuentoSinSaldoIT.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/api/SalidaBarraIT.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/aplicacion/AjusteServiceTest.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/aplicacion/PreparacionConcurrenciaIT.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/aplicacion/RecuentoSinSaldoTest.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/aplicacion/SalidaBarraConcurrenciaIT.java`
- `backend/src/test/java/ar/edu/utn/vastio/bebida/aplicacion/SugerenciaOrdenTest.java`
- `docs/operacion/concurrencia-stock.md`
- `docs/operacion/correccion-69.md`
- `frontend/e2e/preparacion-evento.spec.ts`
- `frontend/src/api/ajustes.ts`
- `frontend/src/api/entregas.ts`
- `frontend/src/api/inventarioInicial.ts`
- `frontend/src/api/ordenes.ts`
- `frontend/src/api/preparaciones.ts`
- `frontend/src/api/useOperacionStock.ts`
- `frontend/src/features/bebidas/AjusteStock.test.tsx`
- `frontend/src/features/bebidas/DialogosAjuste.tsx`
- `frontend/src/features/bebidas/PaginaBarra.tsx`
- `frontend/src/features/bebidas/SeccionCargaInicial.tsx`
- `frontend/src/features/eventos/PestanaPreparacion.test.tsx`
- `frontend/src/features/eventos/PestanaPreparacion.tsx`
- `frontend/src/features/ordenes/PestanaOrden.test.tsx`
- `frontend/src/features/ordenes/PestanaOrden.tsx`
