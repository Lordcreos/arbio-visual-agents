# CHANGELOG — alcance de los agentes (ops-logic)

Cada cambio en los tipos de caso o en los fixtures (huéspedes y reservas) que atiende el customer service. Fuente: data pack `Namainchick/arbio-bbh-2026@a7b2133` (snapshot del sáb 28.11.2026, 10:00).

## 1.0.0 — 2026-11-28 (case-strategist)

### Requisito nuevo del dueño: decisión de triaje en ≤ 60 s
- **Añadido**: `knowledge/triage.yaml`, una tabla de precedencia T1–T8: seguridad → salud → legal, policía o terceros → emergencia de edificio sin plan → gasto o realojo → fuera de política o de límite → playbook conocido con todos los datos → ambiguo. Si a los 60 s no hay una decisión segura, la decisión es `human_escalation`. Nunca hay silencio.
- **Añadido**: un bloque `triage` en cada caso de `cases.yaml` con palabras clave EN/DE/IT/ES, la categoría de Guest, el modo por defecto, los disparadores duros y los datos mínimos (solo intake + búsqueda de reserva). Para los casos HOW_WE_WORK está en `how_we_work_triage`.
- **Añadido**: el evento propuesto `triage.decided` (decision, rule_id, latency_ms). Hay que pedirlo al lead para el catálogo de eventos de PRD §10.
- **Añadido**: la primera respuesta honesta del Concierge según el resultado (`first_reply_templates`). No incluye técnico, hora ni importe.
- Los evals comprueban `triage.decision`, `triage.rule_id` y `triage.latency_ms.max ≤ 60000` en las 14 situaciones.

### Casos de uso
| Cambio | Motivo | Evidencia en los datos |
|---|---|---|
| **Quitado de la demo**: `payments.duplicate_charge` (Demo B del PRD §18) | No hay ningún cobro duplicado en el dataset | `reservations.json`: paymentState = paid 77, awaiting_charge 8, partially_refunded 6, refunded 2, pending 1, partially_paid 1. `totalPaid` nunca supera `totalPrice`. Ninguna conversación ni email habla de un doble cobro. |
| **Añadido como Demo B**: S12 (promesa antigua de compensación, piden un 40 % y amenazan con una reseña) | Es una situación real que necesita aprobación humana (L2) y demuestra que "una amenaza de reseña no cambia el importe" | conv `fea2743b` (promesa del 12.11 sin seguimiento), jobs `31370298` y `31360996`, accommodation 484 EUR |
| **Añadido**: S08 como doble reserva (no "reserva nueva sin más") | Expedia 03–06.12 se solapa con Airbnb 04–07.12 en Kanalblick 1.2, las dos pagadas | `rsv-e4c67947410e` y `rsv-35d51096e409` |
| **Añadido**: caso preventivo en S02 (batería de la cerradura) | La batería ya está al 9 % a las 10:00 y el huésped llega a las 23:30 | `smart_locks.json:sml-a8eb8ee4c426.batteryLevel=9` |
| **Reclasificado**: S04 pasa de "reparación de agua caliente" a "corte de edificio con obra planificada" | La causa solo estaba en un email sin leer (HV Brandl, cambio de bomba 08:00–16:00) | `emails.json:9acba215`, `kne-354d3eb61abf` |
| **Añadido**: aviso proactivo del cambio de código de la puerta de Kanalblick el 01.12 | Afecta a S05 (Carlos se queda hasta el 02.12) y a S08 (llegadas desde el 03.12) | `emails.json:809c7b4d` (sin leer); las guías de check-in llevan el código de noviembre |

### Subcategorías de Guest propuestas (cambio de contrato → lo decide el lead)
- `apartment_equipment.mould_damp` (S03), `apartment_equipment.pests` (S11), `booking_times.pets` (S13), `payments.compensation_claim` (S12), `other.item_request` (S14).
- Las reservas **completadas** deben poder elegirse en Guest para reclamar una compensación (S12).

### Fixtures recomendados para el importador (`scripts/import-arbio/`, de Gemini; no lo he tocado)
- Demo A (S04): `rsv-03585cf0370c`, `unt-6afae923ccc8`, el email `9acba215`, `kne-354d3eb61abf` y el contexto del edificio `bld-c4dd6b9eba2c`.
- Demo B (S12): `rsv-4008fed7aa7f`, la conv `fea2743b`, los jobs `31370298` y `31360996`.
- Ensayo: S01 `rsv-3eeb36b503f1`, S09 `rsv-c3c3c18f9dec`, S02 `rsv-198d6c3f0eda` + `sml-a8eb8ee4c426`, S08 (las dos reservas que se solapan).
- **No crear un fixture de cobro duplicado.** Si backend necesita `payment_records`, solo para el reembolso simulado de S12.

### Política
- `compensation_policy.yaml` `demo-comp-2026-11` v1.0.0 está **etiquetada DEMO**. Los límites L1 (≤ 100 EUR y ≤ 20 %) y L2 (≤ 300 EUR y ≤ 50 %) se han calibrado con 3 precedentes del dataset (20 EUR, 15 %, 1 noche). No es la política real de Arbio.
