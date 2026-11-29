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
| RN-02 | La orden muestra solicitado, pendiente, stock físico, comprometido, disponible y faltante. Confirmar admite faltantes. Cuentan los pendientes de otras órdenes vigentes del mismo depósito, desde hoy hasta dentro de 15 días inclusive. Reabrir conserva el compromiso, editarlo lo recalcula y cancelar lo libera. Preparaciones y retiros directos lo reducen. Las devoluciones al depósito cuentan en el neto del evento. |
| RN-03 | En cada preparación se vuelve a comprobar el stock físico tras adquirir los bloqueos. El error 422 reúne los productos, existencias, cantidades solicitadas y faltantes. Si la preparación o el retiro directo es viable y afecta compromisos de otros eventos, se registra con un aviso y se informa a Compras. |
| RN-04 | El descuento condicional en PostgreSQL exige saldo suficiente para todas las salidas netas. Las entradas y salidas, sus cabeceras y sus asientos se confirman juntos. Preparación, retiro, recuento, rotura y carga inicial usan `Idempotency-Key`. La devolución se protege con el cierre de la entrega. |
| RN-05 | El bloqueo se aplica a todas las salidas nuevas. La excepción por permiso, motivo y auditoría queda pendiente de definición de negocio. |

La pantalla de orden consulta los saldos al abrir la confirmación. La pantalla de preparación presenta los saldos por bebida, conserva la carga ante un rechazo y actualiza existencias e historial tras el registro. Usa los componentes de Vastio para tablas, avisos y diálogos.

La migración `V22__integridad_salidas_stock.sql` agrega el aviso a la cabecera de preparación y una tabla de idempotencia para guardar la huella y el resultado de cada operación. Las preparaciones previas conservan su historial. Los saldos negativos históricos se pueden conciliar por recuento o con ingresos. Las escrituras de mantenimiento directo quedan fuera del protocolo de la aplicación.

## Contrato HTTP y despliegue coordinado

| Endpoint | Consumidor web del repositorio | Cliente anterior en main |
| --- | --- | --- |
| POST /eventos/{eventoId}/entregas/{barraId}/retiros | PaginaBarra y api/entregas.ts | Enviaba sin clave. |
| POST /ajustes/recuento | DialogoRecuento y api/ajustes.ts | Enviaba sin clave. |
| POST /ajustes/rotura | DialogoRotura y api/ajustes.ts | Enviaba sin clave. |
| PUT /inventario-inicial/{ubicacionId} | SeccionCargaInicial y api/inventarioInicial.ts | Enviaba sin clave. |
| POST /eventos/{eventoId}/preparaciones | PestanaPreparacion y api/preparaciones.ts | Ya enviaba una clave que vivía en el formulario. |

Las cinco rutas requieren Idempotency-Key. Las primeras cuatro responden HTTP 400 ante un pedido del cliente anterior. El repositorio contiene pruebas de integración y Playwright que consumen estos endpoints. La búsqueda de rutas y llamadas no identificó otro cliente de producción dentro del repositorio. La verificación de clientes externos depende del inventario del entorno de despliegue.

1. Acordar una pausa de escrituras de stock y resolver los intentos pendientes de la versión anterior antes del corte. Coordinar con las integraciones registradas para que guarden la clave y la carga original mientras el resultado sea incierto y generen otra clave para una operación nueva.
2. Respaldar la base según la guía de despliegue. Preparar las imágenes de frontend y backend del mismo commit.
3. Actualizar ambos servicios en la misma ventana mediante el Compose del entorno. Verificar Flyway V22 y probar las cinco rutas, incluido un reintento con la misma clave y carga.
4. Pedir a los operadores recargar o reabrir la PWA antes de reanudar las escrituras. Caddy exige revalidar el index y el service worker. Los pedidos del cliente anterior fallan con HTTP 400 sin descontar stock.
5. Reabrir la operación al validar los clientes participantes. Si falla el despliegue, mantener la pausa hasta disponer de un par cliente-servidor compatible que conserve el contrato idempotente.

[Guía de despliegue](despliegue.md) · [Configuración de Caddy](../../deploy/Caddyfile)

## Matriz de trazabilidad sobre d3e74c7

| ID | Causa raíz | Solución aplicada | Archivos modificados | Regresión y evidencia verificable | Resultado y estado |
| --- | --- | --- | --- | --- | --- |
| B1 | El reintento recuperaba la respuesta antes del control de jornada y salón. | Autorizar el retiro antes de responder desde el registro idempotente. El acceso a la devolución pendiente conserva su propia regla. Los demás endpoints aplican los perfiles vigentes del controlador. | EntregaController.java, EntregaService.java, OperacionStockIdempotente.java, SalidaBarraIT.java | SalidaBarraIT.laRecuperacionDelRetiroRespetaLaJornadaActual verifica la pérdida de acceso y la conservación del saldo. | Verificado. HTTP 403 tras perder el acceso y saldo sin un segundo descuento. |
| B2 | Las claves vivían en memoria y se perdían al desmontar el formulario. | Guardar antes de enviar por persona, recurso y tipo. Recuperar la carga original con la misma clave. Conservar la identidad del intento al renovar el token. | useOperacionStock.ts, cliente.ts, ajustes.ts, entregas.ts, inventarioInicial.ts, preparaciones.ts, DialogosAjuste.tsx, PaginaBarra.tsx, SeccionCargaInicial.tsx, PestanaPreparacion.tsx, AjusteStock.test.tsx, useOperacionStock.test.tsx, cliente.test.ts, PestanaPreparacion.test.tsx y merma-idempotente.spec.ts | merma-idempotente.spec.ts comprueba cierre y recarga con la misma clave y cuerpo. Los tests de cliente, ajustes, preparación y del hook cubren cambio de cuenta, aislamiento y rechazos. | Verificado. Saldo 10 → 9 → 9, misma clave y cuerpo, y aislamiento entre cuentas, recursos y operaciones. |
| B3 | La devolución usaba el saldo agregado de la transición. | Derivar la atribución del historial por evento y bebida. Bajo el bloqueo, exigir pertenencia al evento y saldo físico libre de atribuciones ajenas. El retiro desde transición también protege las atribuciones ajenas. | EntregaService.java, MovimientoStockRepository.java, DevolucionIT.java, DevolucionSaldoNegativoIT.java, PreparacionConcurrenciaIT.java | DevolucionSaldoNegativoIT comprueba rollback y que B conserva sus seis botellas. PreparacionConcurrenciaIT comprueba la espera efectiva de la devolución mientras B prepara. | Verificado. Devolución ajena rechazada con HTTP 422, rollback de la entrega y seis botellas de B conservadas. |
| B4 | El retiro directo verificaba el físico sin medir el impacto sobre compromisos. | Compartir el cálculo de preparación y retiro directo. Coordinar las escrituras de órdenes y el retiro con el bloqueo del depósito. Emitir un aviso y notificar a Compras en la misma transacción. | CompromisosStock.java, EntregaService.java, EntregaDto.java, OrdenPreparacionService.java, PreparacionService.java, SalidaBarraIT.java, PreparacionConcurrenciaIT.java, entregas.ts, PaginaBarra.tsx | SalidaBarraIT verifica 12 físicas, 10 comprometidas, retiro de 4, saldo 8 y un aviso de 2 botellas tras reintentar. PreparacionConcurrenciaIT verifica que un ajuste concurrente de la orden se tome en cuenta. | Verificado. Saldo 8 y un aviso a Compras por 2 botellas, incluso al repetir la clave. |
| NB1 | Se reutilizaba la tasa redondeada del informe de consumo. | Aplicar asistencia, margen y redondeo al bulto a partir del numerador y denominador originales. | SugerenciaOrden.java, OrdenPreparacionIT.java | OrdenPreparacionIT.conservaLaPrecisionHistoricaHastaElRedondeoAlBulto verifica 201 botellas, 2.009 asistentes históricos, 60 previstos, margen 0 y caja de seis. | Verificado. La sugerencia resultante es de 12 botellas. |
| NB2 | Las consultas de físico y compromisos podían ver commits distintos. | Consultar desde una instantánea de PostgreSQL con REPEATABLE READ y solo lectura. | OrdenPreparacionService.java, PreparacionService.java, DisponibilidadConsistenteIT.java | DisponibilidadConsistenteIT confirma una preparación en otra conexión entre lecturas de ambas pantallas. | Verificado. El físico y el compromiso cambian juntos en ambas consultas. El disponible permanece en 6. |
| NB3 | Cuatro llamadas del frontend anterior salían sin clave. | Actualizar los clientes del repositorio y documentar el despliegue coordinado. | ajustes.ts, entregas.ts, inventarioInicial.ts, preparaciones.ts, SalidaBarraIT.java y este informe | SalidaBarraIT verifica HTTP 400 y ausencia de movimientos en las cuatro rutas. El pedido anterior de merma obtuvo HTTP 200 en V21 y HTTP 400 en V22. | Verificado en el repositorio. Las cuatro rutas rechazan al cliente anterior sin mutaciones y el despliegue requiere coordinar versiones. |
| NB4 | Se sumaban órdenes confirmadas sin límite de fecha. | Contabilizar pendientes de órdenes Sugeridas, Modificadas y Confirmadas del mismo depósito, desde hoy hasta hoy + 15 inclusive, y descontar los retiros netos. | CompromisosStock.java, OrdenPreparacionRepository.java, OrdenDto.java, OrdenPreparacionController.java, OrdenPreparacionIT.java, PreparacionIT.java, PestanaOrden.tsx y concurrencia-stock.md | OrdenPreparacionIT cubre ayer, hoy, +15, +16, confirmación, reapertura, edición y cancelación. PreparacionIT verifica la reducción del pendiente tras un retiro físico. | Verificado. Hoy y +15 se incluyen, ayer y +16 se excluyen. Reabrir conserva el pendiente, editarlo lo actualiza y cancelar lo libera. |

Los retiros históricos de existencias generales previos a una preparación no reducen atribuciones futuras. Las existencias previas sin preparación quedan como stock general para retiros compatibles con las atribuciones vigentes. El cierre y la cancelación liberan la atribución del evento. El recuento sigue disponible para conciliar el saldo físico.

En recuento, rotura, inventario inicial y preparación, los permisos de acceso se comprueban en el controlador antes de llegar al registro idempotente. Sus políticas actuales aplican por perfil y cubren el recurso completo. En retiro, además del perfil, la regla contextual comprueba la barra del salón del evento y la jornada para el perfil Barra.

La recuperación web usa el almacenamiento local del sitio y requiere la misma cuenta, navegador y origen. En el contexto HTTPS del despliegue, Web Locks coordina el registro de intentos entre pestañas compatibles. Borrar los datos del sitio también borra los intentos guardados allí.

## Reproducción sobre el commit auditado

Se ejecutaron siete casos de regresión de backend sobre una copia aislada de d3e74c7 con PostgreSQL. Los siete fallaron en la condición esperada, sin errores de infraestructura. El retiro recuperó una respuesta de una jornada anterior, la devolución tomó stock ajeno, faltó el aviso de retiro directo, se sugirieron 6 botellas en lugar de 12, el borrador aportó 0 en lugar de 18 al compromiso y ambas consultas mezclaron el físico de 6 con el compromiso anterior. La auditoría de navegador había observado 10 → 9 → 8 al cerrar y volver a declarar la merma.

## Verificación del backend

La suite completa de Maven `verify` aprobó 69 pruebas unitarias y 1.010 de integración con PostgreSQL 17.11 mediante Testcontainers. Incluyó la restauración optativa de proveedores. El resultado fue 0 fallas, 0 errores y 0 omisiones. Las pruebas con conexiones independientes comprobaron la espera efectiva mediante `pg_blocking_pids`, la idempotencia y el rollback.

## Verificación del frontend

En Node 24.22.3, ESLint y el build de producción finalizaron correctamente. Vitest ejecutó la suite completa con 696 pruebas aprobadas en 72 archivos.

## Verificación con Playwright

Pasaron seis pruebas en Chrome contra el JAR de la rama y PostgreSQL real, tres en escritorio y tres en móvil emulado. Además del flujo de preparación y la confirmación con faltantes, la prueba de merma observó 10 → 9 → 9 tras perder la respuesta, cerrar el diálogo y recargar. Los dos envíos tuvieron la misma clave y el mismo cuerpo.

## Verificación de migración y conservación de datos

Se aplicó Flyway V22 sobre la misma base en PostgreSQL 17 que había arrancado con main y V21. El conteo y las huellas coincidieron en las cinco tablas antes y después, excluida de la huella la columna nueva de preparación.

| Tabla | Filas conservadas | Huella MD5 del contenido |
| --- | ---: | --- |
| detalle_orden_preparacion | 254 | 6e30dd13303f20c30d8cae046c08ab9a |
| movimiento_stock | 372 | 2b17f0e23b0e968e87bb221f6ec1b1e5 |
| orden_preparacion | 32 | faacb08c811d775e5f3b68884d425b0b |
| preparacion_evento | 1 | 8e0a815c96ee1e644c58d90ff3cc7cce |
| stock_ubicacion | 20 | eace6f49c3281b3fa7fbda7fd1c7d0fe |

La base conservó una merma histórica con saldo −4. Con V22 la ruta rechazó el pedido anterior con HTTP 400 y una salida sin saldo con HTTP 422. Un recuento llevó −4 a 0 y el reintento recuperó el mismo asiento. Dos recuentos concurrentes con la misma clave devolvieron el mismo resultado. La migración V22 queda intacta.

## Integración con main

El `main` remoto comprobado es `db58c8d06486e1d07e452bd8d429c03e6035b902`. Es ancestro de la rama `fix/69-validacion-orden-preparacion-stock`. La simulación con `git merge-tree --write-tree` produce el mismo árbol de la rama verificada, sin conflictos. El commit se registra localmente en esa rama.

**Veredicto. APTO CON OBSERVACIONES NO BLOQUEANTES.** La actualización requiere coordinar frontend y backend, y cotejar las integraciones externas registradas en el entorno de despliegue.
