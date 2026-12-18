# Vista previa de CPA y TPP

En **Deploy ORCA tools to Railway**, elige la rama de migración, `mode: plan-iac` y `tool: all` para revisar ambas tools. Cada job usa el token de su tool o el token de proyecto que ya usa el workflow. Las configuraciones están en `cpa/railway.ts` y `tpp/railway.ts`, con una parte por servicio.

El job lee el volumen montado de la tool y lo pasa al archivo IaC con su nombre, región, capacidad y ruta actuales. El plan temporal se elimina en el runner. El job exige que cualquier diferencia sea un ajuste previsto de build o arranque de esa tool y falla si cambia su volumen, su colocación o cualquier otro servicio.

Si el servicio tiene una ruta de Config as Code guardada, Railway bloquea la vista previa IaC hasta que se retire esa ruta en el servicio. Esta rama conserva los TOML y no cambia el flujo de despliegue existente.
