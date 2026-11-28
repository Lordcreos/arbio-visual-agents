# CHANGELOG — alcance de los agentes (ops-logic)

Cada cambio en los tipos de caso o en los fixtures (huéspedes y reservas) que atiende el customer service. Fuente: data pack `Namainchick/arbio-bbh-2026@a7b2133` (snapshot del sáb 28.11.2026, 10:00).

## 1.1.0 — 2026-11-28 (WP-O2: alineación con `@arbio/contracts` + validador `@arbio/evals`)

### Alineación de contratos (sin pérdida de contenido de v1.0.0)
- **Añadido `knowledge/guest_catalog.yaml`** (`GuestCatalog`): 8 categorías de PRD §23 en orden de visualización, todas las etiquetas como claves i18n (`labelKey`), máximo 3 preguntas por subcategoría, e inclusión de las subcategorías propuestas en v1.0.0 (`mould_damp`, `pests`, `compensation_claim`, `pets`, `item_request`, `double_booking`, `safety_device`, `parking`) como slugs válidos.
- **Categorías normalizadas** a `IntakeCategory`: `booking_times` → `booking_schedule` y `noise_neighbours` → `noise`.
- **Evento normalizado**: `triage.decided` → **`case.triaged`** (y `ticket.created` → `case.created`) en `knowledge/` (`triage.yaml`, `playbooks/*.yaml`, `agents/*.md`, `DEMO.md`) y `evals/`.
- **Catálogo de casos (`knowledge/cases.yaml`, `CaseCatalog`)**: 18 tipos de caso canónicos cubriendo S01–S14, HWW-1..HWW-11 y `duplicate_charge` (`inScope: false`, sustituido en Demo B por S12 `compensation_followup`), conservando señales EN/DE/IT/ES, `requiredData`, riesgos, invariantes `never_claim`, SLAs y precedentes. Distribución S01–S14 intacta: 6 `autonomous`, 4 `auditor_approval`, 4 `human_escalation`.
- **Reglas de triaje (`knowledge/triage.yaml`, `TriageRules`)**: precedencia T1 (seguridad 112/144/122) → T2 (salud/moho/plagas/niño sin calefacción) → T3 (legal/policía/HV/disputa) → T4 (emergencia edificio noche o extensión sin plan) → T5 (gasto/realojo/bloqueo nocturno/petición explícita de humano) → T6 (fuera de política/límite → `auditor_approval`) → T7 (playbooks conocidos → `autonomous`) → T8 (ambiguo con `confidence < minRuleConfidence = 0.65` → llamada rápida de modelo y fail-safe 60 s `human_escalation`).
- **Enrutamiento (`knowledge/routing.yaml`, `Routing`)**: `city` capitalizado (`Berlin` | `Vienna`), `targets[]` con refs de `people.json` / `pointOfContacts`, `doNotContact[]` con prohibición estricta de contacto directo a propietarios, turnos de fin de semana/noche y reglas de idioma (incl. italiano vía Concierge, nunca Nadia Rossi FinOps).
- **Playbooks (`knowledge/playbooks/*.yaml`, `Playbook`) e instrucciones (`knowledge/agents/*.md`)**: cada paso usa exactamente una herramienta permitida en `AGENT_TOOL_PERMISSIONS` (`create_or_reuse_case`, `get_case_context`, `search_knowledge`, `delegate_task`, `request_service` solo `operations`, `escalate_to_human` en `concierge`, `verify_result` en `verifier`, etc.), `openingKey` i18n, `closeConditions` del enum de contrato y sin dígitos de códigos de acceso en crudo.
- **Política de compensación (`knowledge/compensation_policy.yaml`, `CompensationPolicy`)**: id `demo_comp_2026_11`, `version: 1`, `simulation: { simulated: true, kind: commercial_policy, ... }`, importes en céntimos (`minor units`), `autoIssueMaxAmountMinor: 10000`, `refundsRequireApproval: true`, `ignoredFactors` incluyendo `review_threat`, y conservación de precedentes y ejemplos trabajados S04/S05/S09/S12.
- **Base de conocimiento (`knowledge/kb/entries.yaml`, `KbEntry[]`)**: 38 entradas (30 hechos + 8 conflictos explícitos `C-01..C-08`), `status` mapeado a `reliability` (`current` → `trusted`, `outdated` → `stale`, `conflict` → `conflicting`, `unverified` → `unverified`) con enlaces `conflictsWith` verificados y cero secretos/códigos.

### Validador y evaluación offline (`evals/`, `@arbio/evals`)
- **Creado paquete `@arbio/evals`** con `evals/src/validate-knowledge.ts` (`pnpm --filter @arbio/evals run validate`), `evals/src/run-triage.ts` (`pnpm --filter @arbio/evals run triage`), escenarios `evals/scenarios/S01..S14.yaml` (`EvalScenario`) y tests en Vitest (`validate-knowledge.test.ts`, `triage.test.ts`) comprobando 14/14 decisiones offline contra `evaluateTriageRules`.

### Propuestas de cambio de contrato para el lead (sin editar `packages/contracts/`)
1. **`TriageCondition` / `TriageInput` (`knowledge.ts`, `triage-rules.ts`)**: añadir predicados opcionales `facts` verificados en servidor (`boiler_scope`, `planned_works_active`, `has_child_in_party`, `proactive_trigger`, `outside_cancellation_window`, `compensation_over_l1`) para diferenciar T4 vs S04 y disparos proactivos (S02/S08) sin depender solo de intake/keywords.
2. **`AGENT_TOOL_PERMISSIONS` (`tools.ts`)**: valorar conceder `escalate_to_human` y una herramienta de evidencia respaldada por fuente del dataset (p. ej. emails/jobs descubiertos como `9acba215`) al agente `operations`.
3. **`CompensationPolicy` / `CompensationRule` (`knowledge.ts`)**: añadir `maxPctOfStay` opcional en `tiers`, permitir `kind: 'refund'` además de `coupon | discount`, admitir cálculo por unidad (`per_night_affected` / `per_unused_extra_night`), y `maxAmountMinor: null` para L3 sin tope.
4. **`KbCatalog` (`knowledge.ts`)**: exportar envoltorio `{ version, entries: KbEntry[] }` compartido entre seed y validador.
5. **`EvalScenario` (`knowledge.ts`)**: añadir `reportedUrgency`, `local` (`{ day, hhmm }`) y `expected.ruleId` opcionales para pruebas deterministas con ventana horaria.
6. **`TriageRules` / `api.ts`**: añadir claves i18n opcionales `firstReplyKeys` en `TriageRules` y confirmar que `guestReservations` permite seleccionar reservas `completed` para reclamaciones post-estancia (S12).

---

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
