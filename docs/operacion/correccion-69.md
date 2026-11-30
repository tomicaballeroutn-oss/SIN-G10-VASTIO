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
| B2 | La clave se perdía al desmontar el formulario. La persistencia inicial no registraba otros envíos en curso y dependía de que el recurso siguiera visible. | Persistir los envíos aún inciertos por cuenta, tipo y recurso. Reutilizar la misma clave y carga en cualquier recuperación. Mostrar los pendientes en un panel independiente. | operacionesStock.ts, useOperacionStock.ts, OperacionesPendientes.tsx, Layout.tsx y las pruebas de regresión indicadas abajo. | Vitest cubre respuestas fuera de orden e identidad. Playwright cruza dos pestañas, cierra y recarga, cambia de cuenta y recupera una bebida ausente de Existencias. | Verificado. Concurrencia 10 → 9 y merma en barra 1 → 0 con recuperación y un solo descuento. |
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

En Node 24.22.3, ESLint y el build de producción finalizaron correctamente. Vitest ejecutó la suite completa con 699 pruebas aprobadas en 72 archivos después de resolver B2.

## Verificación con Playwright

En la primera resolución pasaron seis pruebas en Chrome contra el JAR de la rama y PostgreSQL real, tres en escritorio y tres en móvil emulado. Además del flujo de preparación y la confirmación con faltantes, la prueba de merma observó 10 → 9 → 9 tras perder la respuesta, cerrar el diálogo y recargar. Los dos envíos tuvieron la misma clave y el mismo cuerpo.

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



## Resolución definitiva de B2

La segunda auditoría dejó B2 abierto sobre `8a3534e683537cedac715762f0123828b1a9d14e`. En la reproducción concurrente, la primera respuesta 422 borraba el pendiente, aunque el segundo envío todavía podía confirmar. Después de perder la respuesta de una merma confirmada, otro envío obtenía una clave nueva y el saldo terminaba en 8. En barra, una merma que dejaba el saldo en cero sacaba la bebida de Existencias y ocultaba su botón de recuperación.

### Protocolo de recuperación

- El registro local conserva la clave y el cuerpo, acotados por cuenta, tipo y recurso. Cada envío se anota de forma persistente antes de salir. Web Locks serializa las lecturas y escrituras del registro entre pestañas.
- Un rechazo conocido descarta únicamente ese envío. El registro se puede retirar por rechazo cuando se descartaron todos los envíos. Una respuesta perdida, un cierre de pestaña y un reintento con permisos insuficientes conservan la incertidumbre. Un éxito confirma la clave y permite cerrar el registro. Las respuestas tardías solo pueden actualizar el registro de su propia clave.
- El backend conserva el contrato existente. Un rechazo de negocio puede volver a evaluarse con la misma clave, por ejemplo tras reponer stock. Registrar cada rechazo como terminal en el servidor cambiaría ese comportamiento. La clave persistente permite recuperar una confirmación aunque ya no haya una pestaña con el envío original.
- El panel **Operaciones de stock pendientes** está en las pantallas con sesión. Permite recuperar recuento, rotura, retiro, carga inicial y preparación sin depender del listado de existencias. La interfaz filtra por cuenta y perfil. Cada ruta aplica sus permisos vigentes y recibe el recurso, cuerpo y clave originales.
- Los registros del formato anterior se leen como potencialmente enviados. La versión necesita almacenamiento local y Web Locks en un contexto compatible. Si el navegador no puede garantizar la coordinación, el cliente conserva el pendiente y evita un envío sin registro. El proceso de despliegue requiere recargar las pestañas de la versión anterior.
- Si una respuesta permanece desconocida y el servidor sigue rechazando la recuperación por cambios de permisos, configuración o saldo, el intento puede seguir pendiente. Esto evita reemplazar una identidad que podría corresponder a un commit ya efectuado. Borrar los datos del sitio elimina el registro local.

| Zona | Archivos |
| --- | --- |
| Registro y consumidores | operacionesStock.ts y useOperacionStock.ts. Recuento, rotura, retiro, carga inicial y preparación usan el protocolo compartido. |
| Acceso independiente | OperacionesPendientes.tsx, Layout.tsx y layout.css. |
| Regresión | useOperacionStock.test.tsx, PestanaPreparacion.test.tsx, setup.ts, merma-concurrente.spec.ts y merma-idempotente.spec.ts. |

### Evidencias anteriores y posteriores

La auditoría anterior confirmó en Chrome y PostgreSQL el doble descuento con dos pestañas y el pendiente sin acceso al pasar de una botella a cero en barra. Las regresiones cubren el rechazo superpuesto, el orden inverso de las respuestas, la pérdida de confirmación, el cierre de la pestaña, la recarga, el cambio de cuenta y una nueva operación legítima con clave distinta. La verificación de backend conserva los mismos fuentes y migraciones de `8a3534e`.

El pase focalizado final aprobó diez pruebas con Chrome y PostgreSQL 17.11, cinco en escritorio y cinco en móvil emulado. La carrera produjo 9 botellas a partir de 10 y la merma en barra se recuperó con saldo 0 y la misma clave. Una prueba adicional hizo dos mermas nuevas legítimas de una y dos botellas, con dos claves y dos asientos. Su saldo fue 10 → 9 → 7.

El SHA exacto del commit que contiene esta resolución se obtiene con `git log -1 --format=%H -- docs/operacion/correccion-69.md`.

## Comparación de las 32 fallas de Playwright

Se ejecutó el Playwright de cada rama contra sus propios servicios. Ambos circuitos restauraron el mismo respaldo V21, cargaron el mismo fixture de consumo y usaron Chrome, los mismos perfiles, los mismos tamaños y un trabajador por proceso. Cada una de las 32 fallas de la segunda auditoría se reprodujo en el main remoto db58c8d con la misma causa. Las filas con dos tamaños cuentan como dos ejecuciones.

| Caso en e2e | Proyectos | Evidencia coincidente en main | Clasificación |
| --- | --- | --- | --- |
| bloqueos.spec.ts 5 · bloqueos: conflicto, registro con responsable, agenda y desbloqueo con API simulada | Escritorio, Teléfono | Formato de fecha visible | Preexistente |
| consulta-consumo.spec.ts 9 · Administración consulta desde la ficha y el detalle coincide con el backend | Escritorio, Teléfono | Contraseña ambigua | Preexistente |
| estadisticas-consumo.spec.ts 17 · consulta real, filtros, ceros, período inválido y tablas adaptables | Escritorio, Teléfono | Contraseña ambigua | Preexistente |
| estadisticas-consumo.spec.ts 60 · error de red permite reintentar contra el backend real | Escritorio, Teléfono | Contraseña ambigua | Preexistente |
| estadisticas-consumo.spec.ts 73 · la vendedora no accede por enlace directo | Escritorio, Teléfono | Contraseña ambigua | Preexistente |
| fechas-estadisticas.spec.ts 8 · una fecha incompleta se rechaza y una fecha vacía intencional permite consultar | Escritorio, Teléfono | Fecha transmitida en consulta | Preexistente |
| fechas-estadisticas.spec.ts 8 · una fecha imposible se rechaza y una fecha vacía intencional permite consultar | Escritorio, Teléfono | Fecha transmitida en consulta | Preexistente |
| login.spec.ts 8 · login incorrecto muestra el aviso y no entra | Escritorio, Teléfono | Contraseña ambigua | Preexistente |
| login.spec.ts 20 · Dirección inicia sesión, ve su menú, sigue con sesión al recargar y cierra sesión | Escritorio, Teléfono | Contraseña ambigua | Preexistente |
| objetivo-sprint-1.spec.ts 38 · dos vendedoras van por la misma fecha: entra una sola y la seña la deja firme | Escritorio, Teléfono | Contraseña ambigua | Preexistente |
| objetivo-sprint-2.spec.ts 42 · un evento señado llega a Confirmado con su legajo y Compras se entera | Escritorio, Teléfono | Contraseña ambigua | Preexistente |
| objetivo-sprint-3-operacion.spec.ts 63 · la noche del evento: en curso, salida y retiro, devolución, realizado, cierre y remanente en la barra | Escritorio | Contraseña ambigua | Preexistente |
| objetivo-sprint-3.spec.ts 26 · una bebida nueva entra al depósito, se ve en Existencias y se corrige con un recuento | Escritorio, Teléfono | Contraseña ambigua | Preexistente |
| proveedores-eliminados.spec.ts 6 · catálogo e inventario funcionan sin pantalla ni solicitudes de proveedores | Escritorio, Teléfono | Contraseña ambigua | Preexistente |
| reporte-ocupacion.spec.ts 14 · reporte, filtros e impresión con API simulada para DIRECCION | Escritorio, Teléfono | Selector Salón ausente | Preexistente |
| reporte-ocupacion.spec.ts 14 · reporte, filtros e impresión con API simulada para COORDINACION | Escritorio, Teléfono | Selector Salón ausente | Preexistente |
| filtros.spec.ts 57 · Agenda resalta sin ocultar ocupación ni ampliar el detalle ajeno | Teléfono | Leyenda móvil Disponible | Preexistente |

En main se registraron 59 aprobadas, 34 fallidas y una omisión prevista. A las 32 anteriores se agregaron los dos casos de la versión anterior de preparación manual, también por el selector ambiguo de contraseña. La primera corrida de la rama detectó además una colisión de directorios de artefactos de Playwright y un nombre accesible que impedía al test seleccionar el botón nuevo. La corrida definitiva usa directorios de resultados separados e incluye el nombre accesible corregido.

La suite general definitiva de la rama ejecutó 102 casos. Terminó con 69 aprobados, las mismas 32 fallas de la tabla y la omisión prevista de la operación del Sprint 3 en móvil. El cotejo por archivo, caso, proyecto y causa no encontró fallas nuevas respecto de las reproducidas en main. Los casos de la corrección y el pase focalizado aprobaron.

**Veredicto — APTO CON OBSERVACIONES NO BLOQUEANTES.** B2 quedó verificado con stock real y las siete correcciones anteriores se conservaron. Las fallas preexistentes de Playwright quedan documentadas por separado. Para desplegar, se mantiene el corte coordinado de clientes y la recarga de las pestañas que aún estén en la versión anterior.

## Cierre de B2.1 para solicitudes abandonadas

La tercera auditoría reprodujo el bloqueo en `d2fa245024e3ec5d69dd5367a5cd4fb9204fb92b`. El navegador escribió el intento y se cerró antes de enviar el HTTP. Los tres reintentos devolvieron `422 MOTIVO_INVALIDO`. Cada respuesta descartó su propio envío y el registro conservó la incertidumbre del envío abandonado, por lo que una carga corregida quedó bloqueada.

### Resolución persistente

El panel **Operaciones de stock pendientes** ofrece **Recuperar** y **Cancelar si sigue pendiente**. La segunda acción envía la clave, el recurso y el cuerpo originales a la ruta de escritura con el sufijo `/resolucion`, usando el mismo método HTTP. La recuperación conserva la ruta original. El panel sigue disponible cuando la bebida desaparece de Existencias.

| Resultado | Tratamiento |
| --- | --- |
| Confirmado | El servidor devuelve el comprobante original y el navegador retira el pendiente de esa clave. |
| Incierto | Un cierre, una respuesta perdida o un rechazo individual con otro envío incierto conserva el pendiente. Se puede reintentar o resolver. |
| Rechazado | El error de validación o de negocio se informa para el envío correspondiente. El cliente permite corregir directamente cuando quedaron descartados todos los envíos que registró. Con incertidumbre restante, la acción de resolución permite cerrar la clave. |
| Cancelado | Una resolución que gana la carrera persiste la cancelación. Devuelve `409 OPERACION_CANCELADA`, incluso si la respuesta se pierde y se vuelve a resolver. Una ejecución posterior de la misma clave y carga recibe el mismo código y no mueve existencias. |

En retiro, recuento, rotura y carga inicial, ejecución y resolución usan la misma restricción única de PostgreSQL por alcance, usuario y clave. La inserción que compite espera al final de la transacción que tomó la clave. Si esa transacción confirma, se devuelve el comprobante. Si revierte, la resolución puede registrar la cancelación. En preparación, la identidad histórica es por evento y clave. Se mantiene ese alcance y se usa el bloqueo del evento para serializar el registro de la preparación y su cancelación. La comprobación del contenido sigue vigente en los cinco casos.

Flyway V23 agrega el estado de cancelación con valor inicial falso para las filas V22 y una tabla para las claves de preparación canceladas. La cancelación de una clave y los comprobantes se conservan entre reinicios. El retiro comprueba también la autorización contextual vigente. En los otros casos la resolución conserva el mismo permiso HTTP que el alta. La interfaz mantiene la separación por cuenta. Una cuenta que perdió acceso necesita recuperar su autorización para resolver ese pendiente.

El despliegue requiere completar la actualización del backend y Flyway V23 antes de habilitar las rutas de resolución. Retirar de servicio previamente las instancias anteriores y recargar las pestañas. Las rutas anteriores de registro y `Idempotency-Key` mantienen su contrato. Usar un contexto seguro y un navegador compatible con Web Locks. La interfaz distingue HTTPS, falta de Web Locks y error de almacenamiento.

| Zona | Archivos |
| --- | --- |
| Resolución y transacciones | `OperacionStockIdempotente.java`, `OperacionStockCancelada.java`, `PreparacionService.java` y `V23__cancelacion_operaciones_stock.sql`. |
| Contrato HTTP | `AjusteController.java`, `EntregaController.java`, `InventarioInicialController.java` y `PreparacionController.java`. |
| Cliente | `operacionesStock.ts`, `ajustes.ts`, `entregas.ts`, `inventarioInicial.ts`, `preparaciones.ts` y `OperacionesPendientes.tsx`. |
| Regresión | `AjusteIT.java`, `OperacionStockIdempotenteIT.java`, `MigracionesIT.java` y `merma-concurrente.spec.ts`. |

### Verificación de cierre

- Chrome y PostgreSQL 17.11 reprodujeron el cierre antes del HTTP, el reinicio completo del navegador y los tres rechazos con `MOTIVO_INVALIDO`. La resolución devolvió `OPERACION_CANCELADA` para la solicitud original y para un envío tardío. La operación corregida usó una clave nueva y dejó el stock en 9.
- Al perder la respuesta de una operación que confirmó, se reiniciaron el backend y Chrome. La resolución devolvió el mismo comprobante con saldo 9. Dos mermas legítimas posteriores obtuvieron asientos distintos, con saldos 8 y 7. Se verificaron mensajes distintos al simular la ausencia de Web Locks y de un contexto seguro en Chrome.

- Se terminó otra instancia del backend mientras la solicitud de Chrome esperaba un bloqueo de fila, observado en `pg_stat_activity`. PostgreSQL revirtió la clave y dejó el stock en 7. Después de reiniciar el backend, el mismo pendiente confirmó una vez y dejó el saldo en 6.
- Flyway aplicó V22 y V23 a una copia V21 con datos y también aplicó V23 por separado a una base que ya había registrado una rotura bajo V22. Se verificó que la ruta normal y la de resolución devolvieran el mismo comprobante y que el saldo siguiera en 9. Un backend V22 respondió 404 a la ruta de resolución.
- Los cinco consumidores rechazaron las ejecuciones tardías con `OPERACION_CANCELADA`. La cuenta de Barra fuera de jornada recibió 403 al intentar resolver un retiro. La prueba transaccional de PostgreSQL verificó las dos ramas de la carrera entre ejecución y resolución.
- Playwright focalizado aprobó 14 casos en Chrome. Los casos con respuestas superpuestas y el producto agotado mantuvieron los saldos de 9 y 0, respectivamente.

- En Chrome con HTTP fuera de loopback, el cliente bloqueó el envío con el mensaje de HTTPS. En un contexto seguro con Web Locks deshabilitado mostró el mensaje de compatibilidad. Cerrar una pestaña liberó el bloqueo.
- La regresión general de Playwright ejecutó 106 casos. Aprobó 73, omitió el caso móvil previsto y reprodujo los mismos 32 casos fallidos que la comparación anterior con `main`. El caso de jornada falló primero porque la copia tenía el evento de muestra del día anterior. Al repetir con ese evento fechado el día de la prueba se reprodujo la misma ambigüedad del selector de contraseña que en `main`. El resto coincidió por caso, proyecto y motivo.

- Vitest aprobó los 699 casos en 72 archivos en el pase en serie. La corrida concurrente había agotado el límite fijo de un caso de Ayuda. ESLint y el build de producción finalizaron correctamente.

- Maven verify completó 69 pruebas unitarias y 1013 pruebas de integración sin errores ni omisiones. Se repitió la suite completa después de ajustar la prueba de esquema que todavía esperaba V22.
- La simulación de integración tomó como base el `main` remoto `db58c8d06486e1d07e452bd8d429c03e6035b902`. El árbol resultante coincidió con el del commit de cierre.

**Veredicto de cierre. APTO CON OBSERVACIONES NO BLOQUEANTES.** B2.1 queda resuelto para intentos abandonados y B2.2 conserva la recuperación con saldo cero. Las observaciones corresponden a las fallas preexistentes de Playwright y a las condiciones de despliegue ya documentadas.

## Resolución de claves con cargas inválidas

La cuarta auditoría reprodujo el bloqueo con el formulario de rotura. Al ingresar 100.000.000 de cajas, el navegador guardó un intento por 600.000.000 de botellas. Al perderse el envío, tanto el reintento como la resolución recibían `400 DATOS_INVALIDOS`. La validación del DTO ocurría antes de que PostgreSQL pudiera sellar la clave.

Retiro, recuento, rotura, carga inicial y preparación tienen ahora manejadores de resolución propios. El cliente envía el mismo método y recurso, la sesión vigente e `Idempotency-Key`. La resolución prescinde del cuerpo HTTP. Las rutas de ejecución conservan la deserialización, `@Valid`, las reglas de negocio y la comprobación de huella para reintentar un movimiento confirmado.

La resolución usa la misma clave única de PostgreSQL que la ejecución. Si encuentra una confirmación, devuelve el comprobante original. Si gana la carrera, sella la clave sin producir movimientos. Un reintento válido sobre una clave sellada recibe `409 OPERACION_CANCELADA`. Una solicitud tardía con datos inválidos puede recibir un error de validación previo y tampoco produce movimientos. La autorización contextual del retiro se mantiene en la misma transacción.

En preparación se conserva la unicidad histórica del comprobante por evento y clave, con el mismo bloqueo de evento para ejecución y resolución. Una cuenta autorizada solo puede recuperar su propio comprobante por la ruta de resolución. Las nuevas cancelaciones de preparación quedan en el registro idempotente por evento, cuenta y clave. También se siguen respetando las cancelaciones por evento que la versión anterior guardó en V23. V22 y V23 conservan sus archivos originales y no se requiere otra migración.

El cliente retira el pendiente después de recibir el comprobante o `OPERACION_CANCELADA`. Cuando todos los envíos observados de un intento recibieron un rechazo conocido, solicita el cierre al servidor para permitir la corrección desde el formulario. Si esa resolución falla, el pendiente sigue disponible en el panel.

Completar el recambio de instancias del backend antes de habilitar el frontend actualizado. Las instancias anteriores esperan un cuerpo al resolver y usan el registro anterior de cancelaciones de preparación. El requisito de HTTPS y Web Locks se mantiene.

### Evidencia de verificación

- Chrome reprodujo la carga de 100.000.000 de cajas en el formulario real, interrumpió el envío y reinició el navegador. La ejecución posterior devolvió 400, la resolución sin cuerpo selló la clave y los envíos tardíos dejaron el stock intacto. Una merma corregida con otra clave dejó el saldo en 9 tras un único descuento.
- Se ejecutaron 27 casos HTTP con transacciones separadas en PostgreSQL, usando la misma clave en cada rechazo y su resolución. Cubrieron las cinco rutas, campos ausentes, cantidades fuera de rango, JSON malformado, tipos incompatibles, referencias inexistentes y longitud del detalle. Cada clave quedó cancelada de forma persistente y rechazó un envío tardío válido.
- Las pruebas concurrentes observaron el bloqueo de las dos solicitudes en PostgreSQL. Se verificó que la confirmación ganadora devuelve el mismo comprobante y que la cancelación ganadora bloquea el movimiento. Al detener el backend durante una transacción se verificó rollback de la clave y del saldo. El reinicio conservó las cancelaciones de las cinco rutas. Una cuenta de Barra fuera de jornada recibió 403.
- El pase focalizado de Playwright aprobó 16 casos con Chrome en escritorio y móvil emulado, incluida la recuperación de una merma con saldo cero. Vitest aprobó los 700 casos en serie. ESLint y el build de producción completaron correctamente.
- Maven verify aprobó 69 pruebas unitarias y 1036 de integración, incluidos 22 casos parametrizados de resolución. Se preservó un comprobante emitido bajo V22 tras aplicar V23.
- La simulación de integración contra main remoto `db58c8d06486e1d07e452bd8d429c03e6035b902` produjo el mismo árbol del commit.

**Veredicto. APTO CON OBSERVACIONES NO BLOQUEANTES.** La resolución de cargas inválidas cierra B2.1 y conserva B2.2. Se mantiene la condición de despliegue coordinado descrita arriba.

### Identidad de preparación entre cuentas

Ejecución y resolución usan evento, cuenta autenticada y clave. V24 alinea la restricción de unicidad con ese alcance y conserva los comprobantes existentes. Las cancelaciones históricas de V23 por evento siguen vigentes. Desplegar V24 con todas las instancias del backend actualizadas.
