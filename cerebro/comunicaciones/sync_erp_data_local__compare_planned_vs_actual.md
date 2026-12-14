---
source: sync_erp_data_local
target: compare_planned_vs_actual
event: ERP_SALES_PERIOD_CLOSED
rule: rule-conn-001
---

# Cierre ERP → comparación plan vs real

Contrato recibido del equipo de conexión y registrado en upstream/feature/filter.
La tool federada lee `GET /api/v1/events/subscriptions/compare_planned_vs_actual?since_seq=<cursor>`.
El `topic` de la regla es una referencia del catálogo; el transporte real es el bus de eventos.

El bloque `data` contiene `module: sales`, `periodStart`, `periodEnd`, `period` (inicio_fin),
`plantId`, `actual`, `unit`, `documentos`, `unidades`, `devuelto`, `erpType`.
El total `actual` se usa como viene; no se vuelve a restar `devuelto`.
La organización y la meta deben venir de configuración real del dueño de la tool,
con meta por planta y periodo y unidad coincidente. No hay metas predeterminadas.

La capa de transporte de `src/services/toolConsumer.js` adapta este bloque al evaluador
existente sin cambiar el formato de las llamadas manuales. Conserva el payload original
en el bus y sus IDs en `source`; publica `PRODUCTION_VARIANCE_DETECTED` con correlación
y causación del evento de entrada. La categoría del sobre es `productivity` (IES);
`erp` sigue siendo la categoría del catálogo de la tool.

Sin meta de ventas, la tool publica el valor real con `status: sin_meta`,
`deviationPercent: null` y `details.planned: null`, como define `docs/ERP_CENTRAL.md`
de upstream. No requiere inventar una organización para publicar ese hecho.
Un dato ERP inválido se conserva en `rejected`, se registra y permite avanzar el
cursor según el runbook. Una meta configurada inválida conserva el cursor anterior.
El productor ERP local de esta rama no implementa todavía el cierre de ventas de upstream;
la integración productiva depende del productor desplegado por el equipo de conexión.

## Bitácora de la comunicación
- [2026-12-14] (codex) CPA exige `metadata.organization_id` en los cierres de ventas y manda a cuarentena las entradas sin organización o con una discrepancia.
- [2026-10-31] (codex) Sin meta mantiene el contrato que permite organizacion pendiente sin inventarla. Se impide que ese estado oculte fechas/configuracion invalidas; valores numericos mal tipados se rechazan. No cambia el esquema ni se reproducen entradas historicas.

- [2026-10-13] (codex) Resuelto registro de ambas URLs en core. Activación 38506459810: consumidores Railway activos, ready 200, inicio en últimos cursores sin replay histórico. QA 38506668863 fue consumida por los servicios desplegados: registro visible, salida 201 y cadena verificada. No acredita datos empresariales reales ni reinicio del volumen.

- [2026-10-13] (codex) Despliegue 38505386798 pasó para ambas tools. QA 38505647432 publicó entrada ERP marcada y salida propia `sin_meta` con HTTP 201; cadena y reinicio aislado verificados. Compare ya registrado `up` en core, track pendiente. Servicios permanecen pausados hasta coordinación; QA no acredita polling/volumen Railway activo.

- [2026-10-13] (codex) Runbook: acepta cantidades ERP numéricas en string y fecha simple; deduplica periodo y actualiza el mismo registro al cambiar el cierre. Entrada inválida queda durable en `rejected` y avanza cursor; configuración inválida/reintento retiene el cursor. Backoff creciente hasta 300 s. Pruebas de reinicio y ACK perdido pasan en Node 22.

- [2026-10-13] (codex) Registrada rule-conn-001 y consumo de cierre ERP. Agregado adaptador de ventas y consumidor federado con cursor durable, publicación idempotente y bloqueo explícito ante datos insuficientes.
- [2026-10-13] (codex) Desplegado consumidor aislado en cpa.orcalabs.mx con SSO abierto y volumen persistente. Permanece pausado: clave central devuelve 401 y falta meta/organización real. Sin publicaciones productivas; registro y delegación del core pendientes. Evidencia y pasos de activación en docs/CHECKLIST_COMPARE_TRACK.md.
- [2026-10-13] (codex) Corregida divergencia con upstream: la ausencia de meta en un cierre ERP válido publica el real con `sin_meta` y desviación null; ya no bloquea la suscripción. Conserva correlación, causación, cursor e idempotencia. Metas/datos inválidos siguen deteniendo el lote.
- [2026-10-13] (codex) Corrección desplegada en run 38483520741. Aplicada la clave ya validada del usuario (era distinta de la configurada); ambas suscripciones responden 200 desde Railway. Consumo pausado hasta coordinación del registro central; sin publicaciones reales.
