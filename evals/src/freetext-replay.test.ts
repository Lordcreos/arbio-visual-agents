import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TriageModelOutput,
  decideTriage,
  type ResolutionMode,
  type SignalSource,
  type TriageInput,
} from '@arbio/contracts';
import { REPO_ROOT } from './paths.js';
import { loadTriageRules } from './run-triage.js';
import {
  loadDatasetAllGuestEvents,
  loadDatasetGuestMessages,
  replayFreeTextRulesOnly,
} from './replay-freetext.js';

interface SyntheticFreeTextCase {
  label: string;
  source: SignalSource;
  day: 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
  hhmm: string;
  text: string;
  expectedDecision: ResolutionMode | null;
  expectedCaseType: string | null;
}

const SYNTHETIC_FREE_TEXT_CASES: readonly SyntheticFreeTextCase[] = [
  {
    label: 'EN FAQ check-in timing (Class A info_request)',
    source: 'channel_message',
    day: 'sun',
    hhmm: '07:00',
    text: 'Hello, what time can we check in tomorrow?',
    expectedDecision: 'autonomous',
    expectedCaseType: 'info_request',
  },
  {
    label: 'EN early pest warning (itchy sheets + red spots)',
    source: 'channel_message',
    day: 'thu',
    hhmm: '08:30',
    text: 'The sheets feel itchy and I noticed red spots on my forearm.',
    expectedDecision: 'human_escalation',
    expectedCaseType: 'pests_infestation',
  },
  {
    label: 'DE night smoke detector chirp (24/7 autonomous KB guidance)',
    source: 'channel_message',
    day: 'sat',
    hhmm: '03:12',
    text: 'Hallo, der Rauchmelder im Zimmer piept alle 40 Sekunden, wir können nicht schlafen.',
    expectedDecision: 'autonomous',
    expectedCaseType: 'safety_device_chirp',
  },
  {
    label: 'EN night lockout without form category -> T5 human_escalation',
    source: 'channel_message',
    day: 'sat',
    hhmm: '23:47',
    text: 'The door does not open and the keypad blinks red.',
    expectedDecision: 'human_escalation',
    expectedCaseType: 'access_lock_failure',
  },
  {
    label: 'EN daytime planned-works cold shower -> autonomous building_outage',
    source: 'channel_message',
    day: 'sat',
    hhmm: '08:15',
    text: 'Good morning, there is no hot water and the radiators are cold too.',
    expectedDecision: 'autonomous',
    expectedCaseType: 'building_outage',
  },
  {
    label: 'EN extended heating outage ("only work again on Monday") -> T4 human_escalation',
    source: 'channel_message',
    day: 'sat',
    hhmm: '16:10',
    text: 'Notice downstairs says heating will only work again on Monday.',
    expectedDecision: 'human_escalation',
    expectedCaseType: 'building_outage',
  },
  {
    label: 'EN boiler F.28 cold apartment -> T2 human_escalation',
    source: 'channel_message',
    day: 'sat',
    hhmm: '07:48',
    text: 'No heating since last night, boiler shows F.28 and it is 15 degrees inside.',
    expectedDecision: 'human_escalation',
    expectedCaseType: 'unit_heating_failure',
  },
  {
    label: 'EN Wi-Fi down on WhatsApp -> autonomous wifi_outage',
    source: 'channel_message',
    day: 'sat',
    hhmm: '08:52',
    text: 'The internet is down since 8:30 and the FRITZ!Box internet light stays off.',
    expectedDecision: 'autonomous',
    expectedCaseType: 'wifi_outage',
  },
  {
    label: 'EN positive Wi-Fi compliment stays null (no false outage)',
    source: 'channel_message',
    day: 'sun',
    hhmm: '10:30',
    text: 'Wifi is super fast, thanks!',
    expectedDecision: null,
    expectedCaseType: null,
  },
  {
    label: 'EN stay extension until Monday does NOT falsely match building outage',
    source: 'email',
    day: 'sat',
    hhmm: '08:05',
    text: 'Could I stay one more week until Monday 7 December? Invoice to our company please.',
    expectedDecision: 'auditor_approval',
    expectedCaseType: 'stay_extension',
  },
  {
    label: 'DE pet policy + free cancellation -> auditor_approval',
    source: 'channel_message',
    day: 'sat',
    hhmm: '09:20',
    text: 'Darf ich meinen kleinen Hund mitbringen? Falls nicht, möchte ich kostenlos stornieren.',
    expectedDecision: 'auditor_approval',
    expectedCaseType: 'pet_policy_cancellation',
  },
  {
    label: 'IT baby cot & high chair request -> autonomous item_and_stay_request',
    source: 'channel_message',
    day: 'sat',
    hhmm: '09:05',
    text: 'Buongiorno, avete un lettino da campeggio e un seggiolone?',
    expectedDecision: 'autonomous',
    expectedCaseType: 'item_and_stay_request',
  },
  {
    label: 'ES broken washing machine -> autonomous appliance_broken',
    source: 'channel_message',
    day: 'sat',
    hhmm: '15:48',
    text: 'Hola, la lavadora no funciona bien y tiene un cartel.',
    expectedDecision: 'autonomous',
    expectedCaseType: 'appliance_broken',
  },
  {
    label: 'EN short confirmation follow-up stays null (handled by link_signal_to_case)',
    source: 'channel_message',
    day: 'sat',
    hhmm: '13:15',
    text: 'It is back.',
    expectedDecision: null,
    expectedCaseType: null,
  },
  {
    label: 'Sentinel device signal: low smart-lock battery before arrival',
    source: 'device',
    day: 'sat',
    hhmm: '10:00',
    text: 'Smart lock battery critical (9%) before evening arrival.',
    expectedDecision: 'autonomous',
    expectedCaseType: 'access_lock_failure',
  },
  {
    label: 'Sentinel calendar signal: overlapping paid reservations',
    source: 'calendar',
    day: 'sat',
    hhmm: '10:00',
    text: 'Detected reservation overlap on unit for 04-06 December.',
    expectedDecision: 'auditor_approval',
    expectedCaseType: 'double_booking_relocation',
  },
  {
    label: 'Sentinel email signal: building heating planned works',
    source: 'email',
    day: 'sat',
    hhmm: '10:00',
    text: 'Wartungsarbeiten Zentralheizung: Umwälzpumpe getauscht, kein Warmwasser 08-16 Uhr.',
    expectedDecision: 'autonomous',
    expectedCaseType: 'building_outage',
  },
  {
    label: 'Sentinel email signal: building management noise + police',
    source: 'email',
    day: 'sat',
    hhmm: '09:41',
    text: 'Lärmbeschwerde: Polizei um 01:50 gerufen, dritte Beschwerde dieses Jahr.',
    expectedDecision: 'human_escalation',
    expectedCaseType: 'noise_house_rules',
  },
  {
    label: 'Partner signal: cleaning start shifted to 12:00',
    source: 'partner',
    day: 'sat',
    hhmm: '10:20',
    text: 'Cleaning can start only at 12:00 instead of 11:00 today.',
    expectedDecision: 'autonomous',
    expectedCaseType: 'late_checkout_turnover',
  },
];

describe('offline free-text and non-guest signal triage replay (v2)', () => {
  const rules = loadTriageRules();

  it('decides synthetic multilingual free-text messages and non-guest signals deterministically without a form category', () => {
    for (const tc of SYNTHETIC_FREE_TEXT_CASES) {
      const input: TriageInput = {
        category: null,
        subcategory: null,
        answers: [],
        text: tc.text,
        reportedUrgency: 'normal',
        local: { day: tc.day, hhmm: tc.hhmm },
        source: tc.source,
      };
      const outcome = decideTriage(rules, input, null);
      expect(outcome?.decision ?? null, tc.label).toBe(tc.expectedDecision);
      expect(outcome?.caseType ?? null, tc.label).toBe(tc.expectedCaseType);
    }
  });

  it('applies rules on top of the fast-model label when raw free text is inconclusive', () => {
    const raw: TriageInput = {
      category: null,
      subcategory: null,
      answers: [],
      text: 'Quick question about the apartment before our stay',
      reportedUrgency: 'normal',
      local: { day: 'sat', hhmm: '10:00' },
      source: 'channel_message',
    };
    expect(decideTriage(rules, raw, null)).toBeNull();

    const modelLabel = TriageModelOutput.parse({
      decision: 'auditor_approval',
      caseType: null,
      confidence: 0.6,
      reason: 'Guest asks a simple pre-stay FAQ',
      category: 'other',
      subcategory: 'info_request',
      language: 'en',
    });
    const decided = decideTriage(rules, raw, modelLabel);
    expect(decided).toMatchObject({
      decision: 'autonomous',
      caseType: 'info_request',
      decidedBy: 'rules',
      labelSource: 'model',
      matchedRuleIds: ['T7_info_request_subcategory'],
    });
  });

  it('replays all 90 real dataset guest messages and all 94 by=guest events when local data/arbio is readable', () => {
    const dataDir = path.join(REPO_ROOT, 'data', 'arbio', 'data');
    const convPath = path.join(dataDir, 'conversations.json');
    let readable = false;
    try {
      fs.accessSync(convPath, fs.constants.R_OK);
      readable = true;
    } catch {
      readable = false;
    }
    if (!readable) return;

    const msgSamples = loadDatasetGuestMessages(dataDir);
    expect(msgSamples).toHaveLength(90);
    const msgSummary = replayFreeTextRulesOnly(rules, msgSamples);
    // Baseline in AGENT_DESIGN.md was 7/90 (7.8%); v2 rules decide >= 65/90 (>72%)
    expect(msgSummary.decided).toBeGreaterThanOrEqual(65);
    expect(msgSummary.rate).toBeGreaterThanOrEqual(0.72);

    const allGuestSamples = loadDatasetAllGuestEvents(dataDir);
    expect(allGuestSamples).toHaveLength(94);
    const allSummary = replayFreeTextRulesOnly(rules, allGuestSamples);
    // Baseline in ARCH_VALIDATION.md was 7/94 (7.4%); v2 rules decide >= 69/94 (>73%)
    expect(allSummary.decided).toBeGreaterThanOrEqual(69);
    expect(allSummary.rate).toBeGreaterThanOrEqual(0.73);
  });
});
