# Vista previa de CPA y TPP

En **Deploy ORCA tools to Railway**, elige la rama de migración, `mode: plan-iac` y `tool: all` para revisar ambas tools. Cada job usa el token de su tool o el token de proyecto que ya usa el workflow. Las configuraciones están en `cpa/railway.ts` y `tpp/railway.ts`, con una parte por servicio.

El job lee el volumen montado de la tool y lo pasa al archivo IaC con su nombre, región, capacidad y ruta actuales. El plan temporal se elimina en el runner. El job exige que cualquier diferencia sea un ajuste previsto de build o arranque de esa tool y falla si cambia su volumen, su colocación o cualquier otro servicio.

Si el servicio tiene una ruta de Config as Code guardada, Railway bloquea la vista previa IaC hasta que se retire esa ruta en el servicio. Los despliegues de CPA y TPP usan la configuración IaC aplicada en Railway y excluyen del archivo de carga el `railway.toml` de la plataforma mediante una regla de `.railwayignore` en el runner.

## Aplicación manual

En `GuillermoMottu/IsoTools`, desde `codex/railway-iac-cpa-tpp`, selecciona `mode: apply-iac`, `tool: all` y confirma con `CPA Y TPP`. El workflow verifica ambos planes antes de aplicar y ejecuta las dos operaciones en serie. Para cada tool genera y valida un plan nuevo, verifica que el entorno esté libre de cambios pendientes o despliegues en curso y aplica ese plan fijado sin confirmación destructiva. Al terminar, comprueba HTTP 200 y la identidad de la tool en su `/health` público.
