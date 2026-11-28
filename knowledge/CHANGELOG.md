# CHANGELOG — alcance de los agentes (ops-logic)

Cada cambio en los tipos de caso o en los fixtures (huéspedes y reservas) que atiende el customer service. Fuente: data pack `Namainchick/arbio-bbh-2026@a7b2133` (snapshot del sáb 28.11.2026, 10:00).

## 2.1.0 — 2026-11-28 (Auditoría `ARCH_VALIDATION.md`: limpieza I6 multi-tenant, routing/política/plantillas como datos y replay 90/94)

### Limpieza I6 y generalización multi-organización (`knowledge/`)
- **`knowledge/playbooks/*.yaml` (14 playbooks, 130 pasos — 0 hechos de Arbio)**:
  - Eliminados todos los hechos específicos de Arbio e incidentes S01–S14 (nombres de edificios/unidades como `Lindenhof`, `Kanalblick`, `Hofgarten`, `Stadtbahn`, personas y proveedores como `HV Brandl`, `Sophie Wendt`, `Katharina Gruber`, `Marek Nowak`, `Kowalczyk`, `CleanCrew`, `Sauber & Co`, `Schädlingsfrei`, `Herr Lechner`, `Frau Weiß`, modelos/SSIDs como `FRITZ!Box`, `KB12-5G`, `Vodafone Station`, IDs `rsv-`/`unt-`/`bld-`/`prp-`/`kne-`/`LIN-`/`KAN-`/`HOF-`/`STB-`, números de trabajo/correo e importes en EUR trabajados). Todos los playbooks son ahora procedimientos genéricos reutilizables para cualquier organización y propiedad; los hechos de edificio/unidad/incidente viven exclusivamente en `knowledge/kb/` y en la BD en tiempo de ejecución.
  - Añadidos los metadatos declarativos v2.1 del motor en los 14 playbooks (`serviceKind`, `dispatchPolicy`, `checkRelocation`, `compensationEnabled`) para eliminar `switch (caseType)` en backend.
- **`knowledge/agents/*.md` (7 archivos de rol — 0 hechos de Arbio)**: generalizadas las instrucciones de `concierge.md`, `operations.md`, `compensation.md`, `verifier.md`, `triage.md`, `stays.md` y `sentinel.md` para que el prompt de sistema sea agnóstico a inquilino/ciudad/propiedad.
- **`knowledge/routing.yaml` (v3, 41 reglas)**:
  - Añadidos `defaultQueueRef: "6213096e4461829f8814e3d4"` (cola por defecto de la organización, sin hardcodear IDs en backend), `defaultTimezone: "Europe/Berlin"`, `cityTimezones` (`Berlin`, `Vienna`) y `propertyTimezones` por propiedad externa como datos IANA.
  - Añadida regla final agnóstica de ciudad `default_org_fallback_queue` (`when: {}`) para que cualquier ciudad o propiedad nueva resuelva siempre desde datos.
- **`knowledge/compensation_policy.yaml` (v2, 8 reglas)**:
  - Añadido `maxPercentOfAccommodation` en cada nivel de `tiers[]` (`auto: 20`, `auditor: 50`, `guest_experience: 50`, `senior_finance: 100`).
  - Añadida selección declarativa en cada regla (`priority`, `manualOnly`, `when` con `overnightAffected`, `minDurationHours`, `flags`, `caseTypes`) alineada con `CompensationRuleCondition` / `selectCompensationRule` / `tierCapMinor`.
  - Limpiados los ejemplos trabajados específicos de S04/S05/S09/S12 de `conditions[]`.
- **`knowledge/first_reply_templates.yaml` (v2, 24 plantillas)**:
  - Añadido mapa de datos `emergencyNumbersByCountry` (`DEFAULT`, `DE`, `AT`, `ES`, `IT`, `FR`, `CH`, `GB`, `US` con `general`, `fire`, `medical`, `police`).
  - Reemplazados todos los teléfonos fijos (`112`, `122`, `144`) de las plantillas `human_escalation` y `failsafe` (EN/DE/ES/IT) por el placeholder verificado `{emergencyNumber}`.
- **`knowledge/kb/entries.yaml`**: añadido `validUntil: "2026-11-20T00:00:00+01:00"` en `KAN-41-WASHER-FACILITIES` para filtrado automático por vigencia.

### Validador y replay (`evals/`, `@arbio/evals`)
- **`evals/src/validate-knowledge.ts` y `validate-knowledge.test.ts`**:
  - Añadido guardia **I6** (`FORBIDDEN_TENANT_INCIDENT_PATTERNS`) que falla la validación si cualquier playbook (`knowledge/playbooks/*.yaml`) o rol (`knowledge/agents/*.md`) contiene nombres, propiedades, proveedores, IDs de recurso/KB o importes de incidente de Arbio.
  - Añadidas comprobaciones v2.1 para `routing.yaml` (`defaultQueueRef`, `defaultTimezone`, `cityTimezones`, `propertyTimezones` IANA válidos y regla fallback `when: {}`), `compensation_policy.yaml` (`maxPercentOfAccommodation`, `priority`, `manualOnly`, `when`) y `first_reply_templates.yaml` (`emergencyNumbersByCountry` completo y prohibición de números de emergencia hardcodeados en el texto).
- **`evals/src/replay-freetext.ts` y `freetext-replay.test.ts`**: reporta ambas métricas del dataset real en modo rules-only (`decideTriage(rules, input, null)`):
  - **90 mensajes de texto reales de huéspedes** (48 históricos + 42 `kind=guest_message` futuros): de **7/90 (7,8 %)** a **69/90 (76,7 %)** (históricos 35/48, futuros 34/42; `autonomous=36, auditor_approval=11, human_escalation=22`).
  - **94 eventos totales `by=guest`** (48 históricos + 46 `by=guest` futuros de `ARCH_VALIDATION.md`, que incluyen 4 eventos no-mensaje `phone_call`/`arrival`/`checkout`/`review`): de **7/94 (7,4 %)** a **69/94 (73,4 %)**.

### Campos nuevos requeridos en contratos v2.1 (`packages/contracts/src/knowledge.ts`, sin editar desde este track)
1. **`Routing`**: `defaultQueueRef: z.string().min(1).optional()`, **`defaultTimezone: z.string().min(1).optional()`**, **`cityTimezones: z.record(z.string().min(1), z.string().min(1)).optional()`**, **`propertyTimezones: z.record(z.string().min(1), z.string().min(1)).optional()`**, y relajar `RoutingRule.when.city` de `z.enum(['Berlin', 'Vienna'])` a `z.string().min(1).optional()`.
2. **`CompensationPolicy` / `CompensationRule`**: `tiers[].maxPercentOfAccommodation: z.number().min(0).max(100).optional()`, `rules[].priority: z.number().int().optional()`, `rules[].manualOnly: z.boolean().optional()`, y `rules[].when: CompensationRuleCondition.optional()` (`caseTypes`, `subcategories`, `overnightAffected`, `minDurationHours`, `maxDurationHours`, `channels`, `months`, `flags`).
3. **`FirstReplyTemplates`**: `emergencyNumbersByCountry: z.record(/^(?:[A-Z]{2}|DEFAULT)$/, EmergencyNumbers).optional()` (`general`, `fire?`, `medical?`, `police?`, `gas?`) y placeholder verificado `{emergencyNumber}`.
4. **`Playbook`**: metadatos declarativos `serviceKind`, `dispatchPolicy`, `checkRelocation`, `compensationEnabled`.

---

## 2.0.0 — 2026-11-28 (WP-O2/O3 v2: PRD §27, contratos v2, SLA 60 s / 5 min, 7 agentes y replay texto libre)

### Conocimiento (`knowledge/`)
- **`knowledge/cases.yaml` (v2, 19 tipos de caso)**:
  - Añadido el tipo reservado **`info_request`** (`RESERVED_CASE_TYPES.minimal`, categoría `other.info_request`, `resolutionMode: autonomous`, `handlingClass: A_closed`, `playbookId: info_request`): cubre el tipo de mensaje más frecuente en los datos (FAQs de check-in, equipaje, aeropuerto, normas de visitas, disponibilidad de equipamiento) y el único 100 % cerrable en ~1 min con hechos `trusted`.
  - Añadido **`handlingClass`** (`A_closed` | `B_handled_fix_pending` | `C_needs_person`) en los 19 casos según la tabla de viabilidad de `docs/AGENT_DESIGN.md` §6.3 y §7 (1 `A_closed`, 9 `B_handled_fix_pending`, 9 `C_needs_person`).
  - Reasignados los 5 casos autónomos que usaban `human_handoff_generic` a sus playbooks propios (`late_checkout_turnover`, `item_and_stay_request`, `appliance_broken`, `parking_request`, `safety_device_chirp`).
- **`knowledge/guest_catalog.yaml`**: añadida la subcategoría `other.info_request` (con 1 pregunta `info_topic`, ≤ 3 preguntas) para enlazar `info_request` al catálogo guiado.
- **`knowledge/first_reply_templates.yaml` (NUEVO, esquema `FirstReplyTemplates`)**: 24 plantillas deterministas honestas (`fallbackLanguage: en`), cubriendo los 5 tipos (`autonomous`, `auditor_approval`, `human_escalation`, `failsafe`, `handling_missed`) en los 4 idiomas de los huéspedes en los datos (**EN, DE, ES, IT**) más plantillas específicas para `info_request`. Solo usan placeholders verificados (`{guestFirstName}`, `{caseReference}`, `{nextUpdateBy}`), sin promesas de técnico, hora, código ni importe.
- **`knowledge/playbooks/*.yaml` (14 playbooks, 130 pasos con `kind`, `budgetMs`, `onTimeout` y `parallelGroup`)**:
  - **6 playbooks nuevos**: `info_request.yaml`, `late_checkout_turnover.yaml`, `item_and_stay_request.yaml`, `appliance_broken.yaml`, `parking_request.yaml`, `safety_device_chirp.yaml`. Ningún caso autónomo cae ya en `human_handoff_generic`.
  - **8 playbooks existentes actualizados a v2**: `access_lock_failure.yaml`, `cleaning_on_arrival.yaml`, `compensation_followup.yaml`, `double_booking_relocation.yaml`, `heating_unit_boiler.yaml`, `hot_water_building_outage.yaml`, `human_handoff_generic.yaml` (reducido solo a los 6 casos no autónomos sin playbook dedicado) y `wifi_outage.yaml`.
  - Retirados los pasos `delegate_task` del Concierge (la orquestación pasa al motor determinista); añadidas ramas paralelas (`ops_and_comp`, `ops_stays_comp`, `stays_and_ops`, `ops_and_stays`, `stays_and_comp`), temporizadores `set_followup_timer`, uso del agente `stays` (`check_availability`, `get_turnover_window`), y presupuestos por paso verificados ≤ `AGENT_RUN_LIMITS[agent]` y camino crítico autónomo ≤ 300 s (`HANDLING_DEADLINE_MS`; máximo real 109 s en `hot_water_building_outage`).
- **`knowledge/agents/*.md` (7 archivos de rol alineados con `AGENT_IDS`)**:
  - **Nuevos**: `agents/triage.md` (etiquetado en ≤ 20 s, enlace a caso abierto, `FollowUpEffect`, `escalateOnly`), `agents/stays.md` (calendario, turnover de 216 min, orden de realojo HWW-10, HWW-1..4), `agents/sentinel.md` (3 detectores mínimos + recomendados, precedencia de hechos, solo emite señales).
  - **Actualizados a v2**: `agents/concierge.md` (única voz ante el huésped, sin orquestación, relojes 20 s / 45 s / 60 s / 5 min, guardia AC35), `agents/operations.md`, `agents/compensation.md`, `agents/verifier.md` (puerta `target.type = handling`, fuera del camino de primera respuesta).
- **`knowledge/triage.yaml` (v2, 72 reglas)**:
  - Reglas por `sources` para señales no-huésped (`device`, `calendar`, `email`, `partner`, `system_timer`).
  - Reglas sobre texto libre sin categoría de formulario (Airbnb/Booking.com/WhatsApp/email) en EN/DE/IT/ES (+ palabras FR `moisissure`, `punaises`), incluyendo palabras clave que faltaban (`itchy`, `red spots`, `bites`, `brown bugs`, `f.28`/`f28`, `only work again on monday`), regla nocturna de bloqueo (`23:00-07:00`) y de corte de edificio nocturno sin exigir categoría, y fallbacks por categoría para etiquetas del modelo rápido (`decideTriage`).
  - Documentado el protocolo de seguimiento (`link_signal_to_case`, `FollowUpEffect`, `requiresRetriage` solo en `new_fact`/`aggravation`, `escalateOnly`).
  - **Impacto medido en replay rules-only sobre los 90 mensajes reales del dataset (`decideTriage(rules, input, null)`)**: de **7/90 (7,8 %)** (históricos 3/48, futuros 4/42) a **69/90 (76,7 %)** (históricos 35/48, futuros 34/42; `autonomous=36, auditor_approval=11, human_escalation=22`); los 21/90 restantes son seguimientos/confirmaciones/saludos dependientes de contexto que corresponden al enlazado de seguimiento.
- **`knowledge/routing.yaml` (v2, 40 reglas)** y **`knowledge/kb/entries.yaml`**: añadidas reglas de enrutado para `info_request` y por `sources` (`device`, `calendar`, `email`, `partner`, `system_timer`); añadidos `validFrom`/`validUntil`/`supersedes` en las entradas críticas del KB (`LIN-PLANNED-WORKS-20261128`, `KAN-12-WIFI-CURRENT`, `KAN-12-WIFI-OLD`, `KAN-DOOR-CODE`, `KAN-41-WASHER`).

### Validador y evaluaciones (`evals/`, `@arbio/evals`)
- **`evals/src/validate-knowledge.ts`**: añadidas comprobaciones v2 — casos reservados (`RESERVED_CASE_TYPES.minimal`), `handlingClass` obligatorio, ningún caso autónomo usando `human_handoff_generic`, `budgetMs`/`kind`/`onTimeout` por paso ≤ `AGENT_RUN_LIMITS[agent]` y camino crítico autónomo ≤ `HANDLING_DEADLINE_MS`, completitud de `first_reply_templates.yaml` en EN/DE/ES/IT × 5 tipos + higiene de placeholders y promesas prohibidas, presencia de los 7 `knowledge/agents/<id>.md`, y consistencia SLA en `evals/scenarios/*.yaml`.
- **`evals/scenarios/S01..S14.yaml`** y **`evals/src/run-triage.ts`**: añadidos `expected.handlingClass`, `firstReplyMaxMs: 60000`, `handledMaxMs: 300000`, y `proactive: true` + `signal` en S02/S08/S10; `run-triage.ts` usa `decideTriage` y verifica presupuestos y `handlingClass` manteniendo **14/14** en verde.
- **`evals/src/replay-freetext.ts`** (`pnpm --filter @arbio/evals run replay-freetext`) y **`evals/src/freetext-replay.test.ts`**: replay offline de texto libre y señales no-huésped (fixtures sintéticos multilingües sin copiar datos crudos + replay opcional sobre los 90 mensajes locales si `data/arbio/` es legible), pruebas de etiqueta de modelo y pruebas negativas del validador en `validate-knowledge.test.ts` (18/18 tests Vitest en verde).

### Huecos de contrato detectados (sin editar `packages/contracts/`)
1. **`TriageCondition` / `TriageInput` (`knowledge.ts`, `triage-rules.ts`)**: siguen faltando predicados estructurados sobre hechos verificados (`boiler_scope`, `planned_works_active`, `has_child_in_party`, `compensation_over_l1`) y sobre `signal.payload` (p. ej. `batteryPercent < 20`), de modo que las reglas sobre señales `device`/`calendar` dependen aún de palabras clave en `text`.
2. **`FirstReplyTemplates` (`knowledge.ts`)**: el `superRefine` del esquema solo valida `fallbackLanguage` (`en`); la completitud por idioma (`en`/`de`/`es`/`it`) y el control de placeholders permitidos se han validado en `@arbio/evals`.
3. **`PlaybookStep` / `Playbook` (`knowledge.ts`)**: `budgetMs`, `kind` y `onTimeout` siguen siendo opcionales y sin validación de tope contra `AGENT_RUN_LIMITS` / `HANDLING_DEADLINE_MS` en el contrato (se comprueba en `@arbio/evals`).
4. **`KbCatalog` (`knowledge.ts`)**: falta exportar el envoltorio `{ version, entries: KbEntry[] }` compartido entre seed y validador.
5. **`EvalScenario` (`knowledge.ts`)**: siguen faltando `reportedUrgency`, `local` (`{ day, hhmm }`) y `expected.ruleId` opcionales para escenarios con ventana horaria determinista.
6. **`ArbioFixtures` (`property.ts`)**: todavía no expone baterías de cerraduras, ventanas de códigos ni eventos de puerta para los detectores de Sentinel (`lock_battery_low_before_arrival`).
7. **`CompensationPolicy` / `CompensationRule` (`knowledge.ts`)**: siguen faltando `maxPctOfStay`, `kind: 'refund'`, base por noche afectada y L3 sin tope (`maxAmountMinor: null`).

---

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
