# Aislamiento por empresa en CPA y TPP

CPA y TPP validan la firma, el emisor y el vencimiento del Bearer de Logto. La sesión usa un token de organización con audiencia `urn:logto:organization:<id>`. Ese ID identifica al cliente y, si viene también `organization_id`, ambos deben coincidir. Los tokens con audiencia del recurso API configurado deben incluir `organization_id` y el scope correspondiente. Con un token de organización, la membresía y la suscripción vigente permiten consultar. Las evaluaciones manuales requieren `tool:write`. Ambos servicios comprueban en PostgreSQL la vigencia de `cpa` o `tpp`. El bloqueo de pantalla incluye el enlace a [orcalabs.mx](https://orcalabs.mx).

Los registros del bus y sus evaluaciones se guardan en `tool_organization_records`. La clave es `(organization_id, tool_name, record_id)`. Una organización nueva empieza con historial vacío. Las evaluaciones de escenarios desde la pantalla conservan su comportamiento de cálculo, mientras que el consumidor guarda y publica las entradas del bus. La configuración de negocio queda bajo `organizations.<organization_id>` para que una meta, un plan o un proyecto no se comparta entre empresas. El volumen existente conserva su cursor, sus registros históricos y la cuarentena. La API del cliente solo consulta PostgreSQL. Para recuperar datos históricos, hay que verificar primero su pertenencia en el CORE.

## Preparación del primer despliegue

1. Ejecutar `Deploy ORCA tools to Railway` desde `codex/organizaciones-cpa-tpp` con `mode=configure-organization` y `tool=all`. El workflow configura `OIDC_ISSUER=https://pfwk8f.logto.app/oidc`, `LOGTO_API_RESOURCE=https://orcalabs.mx` y `DATABASE_URL=${{Postgres.DATABASE_URL}}` en los dos servicios de `noble-surprise`. Logto publica las llaves en `https://pfwk8f.logto.app/oidc/jwks`.
2. El comando previo al despliegue usa la conexión privada de Railway, comprueba que puede consultar `subscriptions` y aplica [db/tool-organizations.sql](../db/tool-organizations.sql) de forma idempotente. Reubicar metas y proyectos configurados en el bloque de la organización dueña antes de activar consumidores. Mantener el volumen, el cursor y los identificadores de publicaciones pendientes.
3. Coordinar el corte con la rama `codex/organizaciones-core` basada en el CORE oficial. Preparar `ISOTOOLS_CPA_EVENTS_KEY` e `ISOTOOLS_TPP_EVENTS_KEY` para los consumidores internos de confianza, con los permisos del CORE documentados para ese canal. Mantener las credenciales de clientes ligadas a su propia organización. Los primeros contratos pendientes de validar con servicios externos son `PRODUCT_SPEC_UPDATED` de MPS (`ai-iso`) y `MEASUREMENT_BATCH` de IPQ (`tool-vision-followups`), ambos con CQM como consumidor declarado en el CORE.
4. Desplegar en un ambiente de integración primero. Iniciar sesión con Empresa Dummy (`3751swpd4m1z`) en ambas tools y comprobar el historial vacío. Ingresar un cierre de ventas y un KPI de prueba con identidad de esa organización. Confirmar registros y eventos publicados, consultar desde una segunda organización y probar una suscripción vencida que muestre el enlace de contratación. Ejecutar los casos de Stripe en modo prueba y repetir la tabla de validación antes de la visita del 11 de enero de 2027.

## Configuración a cargo de los administradores

### Logto (`pfwk8f`)

Usar el recurso existente **Orcalabs_SSO** (`https://orcalabs.mx`). Conservar los callbacks de las aplicaciones web (`https://cpa.orcalabs.mx/auth/callback` y `https://tpp.orcalabs.mx/auth/callback`). Para habilitar evaluaciones manuales con el token de organización, el rol de operaciones de esa organización debe conceder `tool:write`.

### PostgreSQL y Railway

1. La referencia privada debe apuntar a la base que usa el CORE. El usuario de la migración requiere permiso para crear la tabla del historial en `public`. En ejecución, las tools consultan `public.subscriptions` y leen o guardan sus registros en `public.tool_organization_records`.
2. Verificar que la consulta siguiente devuelve dos filas con `vigente = true`.

   ```sql
   SELECT tool_name, status, current_period_end,
          status = 'active' AND current_period_end > NOW() AS vigente
   FROM public.subscriptions
   WHERE organization_id = '3751swpd4m1z'
     AND tool_name IN ('cpa', 'tpp')
   ORDER BY tool_name;
   ```

3. En Railway, revisar la configuración en `compare-planned-vs-actual` y `track-project-progress`. Para la licencia se consulta `tool_name = 'cpa'` o `tool_name = 'tpp'`, junto con el ID de organización, el estado `active` y el fin de periodo posterior a `NOW()`.

### CORE y verificación

Revisar [la propuesta del CORE](https://github.com/GuillermoMottu/IsoTools/tree/codex/organizaciones-core) con su administrador. Para la prueba, emitir una llave de eventos ligada a `3751swpd4m1z` con `events:read,events:write`, o usar un Bearer de Logto para el recurso de eventos con ese alcance. Las llaves de los consumidores internos de CPA y TPP se preparan por separado con `events:platform` cuando se aplica el cambio del CORE. El workflow reconoce `ISOTOOLS_CPA_EVENTS_KEY` e `ISOTOOLS_TPP_EVENTS_KEY` en los secretos de GitHub.

Tras la configuración, ejecutar `Deploy ORCA tools to Railway` con `tool=all`, `mode=deploy` y `ref=codex/organizaciones-cpa-tpp`. Comprobar el historial inicial de ambas tools con Empresa Dummy antes de publicar entradas marcadas `metadata.test=true`. En el CORE, consultar ambas cadenas por su `correlation_id` y verificar que `PRODUCTION_VARIANCE_DETECTED` y `PROJECT_AT_RISK` conservan `metadata.organization_id = 3751swpd4m1z`. Confirmar los registros desde CPA y TPP y cotejar con una segunda organización de prueba.

Antes de comprobar el historial vacío, verificar qué organización asigna producción a Microsip. Los dos conectores del CORE declaran por defecto `3751swpd4m1z`, y `ERP_ORGANIZATION_ID` puede reemplazar ese valor. Si Dummy ya tiene registros atribuidos correctamente, documentar el historial inicial y acordar con el responsable una organización de prueba nueva para verificar el caso vacío. Mantener los registros de Dummy.

## Evidencia local del 14 de diciembre de 2026

- `scripts/test_tool_organizations.js` ejercitó OIDC con JWKS y JWT firmados de un proveedor simulado, HTTP real y un PostgreSQL 17 efímero. Dos organizaciones usaron los mismos IDs; la nueva vio el historial vacío antes de su primer evento. CPA y TPP guardaron y publicaron la organización correcta, rechazaron eventos sin organización o con discrepancias y devolvieron 403 tras el vencimiento de la licencia. El cuerpo de evento con un ID de organización ajeno quedó reemplazado por la identidad del sobre.
- El CORE se probó con PostgreSQL real y credenciales sintéticas. El ensayo federado recorrió ERP → CPA → CORE y KPI → TPP → CORE por HTTP, con una salida por herramienta y la misma organización de origen. Las pruebas de facturación simularon checkout pagado, renovación, pago fallido, cancelación y reentrega tardía.
- `api-events.orcalabs.mx` respondió HTTP 200 en salud, mientras `api-central.orcalabs.mx` falló la validación del certificado. El despliegue de ambas tools seguía sirviendo el SHA `b3a2ca2497ddc20f95de0e4d80a001fb752ab649`.
- Las ramas de CPA/TPP y del CORE están publicadas en el fork. En el intento [49430156007](https://github.com/GuillermoMottu/IsoTools/actions/runs/49430156007), ambos despliegues se detuvieron durante la preparación por `missing_logto_tool_resource`. La [inspección previa](https://github.com/GuillermoMottu/IsoTools/actions/runs/49429541189) también detectó que faltaba `TOOL_DATABASE_URL`. Esos nombres corresponden a la revisión del intento. La versión actual admite las convenciones del CORE que se indican arriba. Los accesos de GitHub a `carcamfer/IsoTools` son de lectura.
