// The sample show the demo opens with. An original short play, made up for the demo.
const B = (page, row, column, label, delayMs = 0) => ({ page, row, column, delayMs, label });

// Companion buttons the fake Companion knows about (page/row/column). Row 0 lighting (Neo), 1 sound (QLab), 2 video (vMix), 3 mixer (X32), 4 utility.
const BUTTONS = {
  '1/0/1': { name: 'LX 1 House to half', lx: ['1', 'House to half'] },
  '1/0/2': { name: 'LX 2 Stage preset', lx: ['2', 'Stage preset, harbor at dusk'] },
  '1/0/3': { name: 'LX 3 Lamp room glow', lx: ['3', 'Lamp room glow'] },
  '1/0/4': { name: 'LX 4 Lightning chase', lx: ['4', 'Storm, lightning chase'] },
  '1/0/5': { name: 'LX 5 Blackout', lx: ['5', 'Blackout'] },
  '1/0/6': { name: 'LX 6 Morning light', lx: ['6', 'Morning light'] },
  '1/0/7': { name: 'LX 7 Final fade', lx: ['7', 'Final fade to black'] },
  '1/1/1': { name: 'QLab 1 Preshow fade', sx: ['', '2', 'Harbor waves'] },
  '1/1/2': { name: 'QLab 2 Harbor waves', sx: ['Harbor waves and gulls', '3', 'Clockwork ticking'] },
  '1/1/3': { name: 'QLab 3 Clockwork', sx: ['Clockwork ticking', '4', 'Thunder roll'] },
  '1/1/4': { name: 'QLab 4 Thunder', sx: ['Thunder roll', '5', 'Storm builds'] },
  '1/1/5': { name: 'QLab 5 Storm builds', sx: ['Storm builds', '6', 'Intermission music'] },
  '1/1/6': { name: 'QLab 6 Intermission', sx: ['Intermission music', '7', 'Gulls at dawn'] },
  '1/1/7': { name: 'QLab 7 Gulls at dawn', sx: ['Gulls at dawn', '8', 'Curtain call'] },
  '1/1/8': { name: 'QLab 8 Curtain call', sx: ['Curtain call music', '', ''] },
  '1/2/1': { name: 'vMix Harbor at dusk', vx: 'Harbor at dusk' },
  '1/2/2': { name: 'vMix Storm sea', vx: 'Storm sea' },
  '1/2/3': { name: 'vMix Calm sea', vx: 'Calm sea' },
  '1/3/1': { name: 'X32 Mics live', mics: 'live' },
  '1/3/2': { name: 'X32 Mics off', mics: 'off' },
  '1/4/0': { name: 'Preshow reset', reset: true },
};

const CHANNELS = ['Eleanor', 'Tom', 'Marisol', 'Captain Reyes', 'Ensemble L', 'Ensemble R'];

const script = [
  'THE LANTERN KEEPER',
  'A play in two acts. (Sample text written for the CueControl demo.)',
  '',
  'ACT ONE',
  'Scene 1. The harbor at dusk.',
  '(Preshow music. The house lights dim.)',
  '(Waves. Gulls. ELEANOR stands at the edge of the quay, holding an unlit lantern.)',
  'ELEANOR: Forty years my father kept that light. Not one night dark.',
  'TOM: And now it is yours, whether you want it or not.',
  'ELEANOR: I want it. I just do not know if I can carry it.',
  'MARISOL: (entering) The boats are coming in early. Something is wrong with the sky.',
  'Scene 2. The lighthouse stair.',
  '(The stair unit tracks on. ELEANOR climbs.)',
  'ELEANOR: One hundred and twelve steps. He counted every one, every night.',
  '(The lamp room glows. Somewhere above, clockwork ticks.)',
  'TOM: The mechanism still turns. He oiled it the morning he left.',
  '(The great lantern flies in.)',
  'ELEANOR: Then it is time to light it.',
  'Scene 3. The storm.',
  '(Lightning. Thunder rolls across the harbor.)',
  'CAPTAIN REYES: (off) Light! We need the light!',
  'MARISOL: She cannot see the rocks without it!',
  '(The storm builds. ELEANOR strikes the match.)',
  'ELEANOR: Not one night dark.',
  '(Blackout.)',
  'END OF ACT ONE',
  '',
  'ACT TWO',
  'Scene 4. The morning after.',
  '(Morning light. Gulls. The sea is calm.)',
  'CAPTAIN REYES: Every boat came home. Every one.',
  'TOM: (to ELEANOR) Your father would have counted the steps for you.',
  '(The stair unit is struck.)',
  'ELEANOR: I counted them myself.',
  '(She sets the lantern down. Final fade.)',
  'END OF PLAY',
];
const at = (line, word = null) => ({ line, word, snip: script[line].trim().slice(0, 30) });

const cues = [
  { id: 'q1', dept: 'lx', name: 'House to half', scene: 's1', actStart: 'Act 1', anchor: at(5), actions: [B(1, 0, 1, 'LX 1')] },
  { id: 'q2', dept: 'sx', name: 'Preshow music fades', anchor: at(5), actions: [B(1, 1, 1, 'QLab 1')] },
  { id: 'q3', dept: 'lx', name: 'House out, stage preset', followSec: 3, notes: 'Auto-follows into the waves 3 seconds later', anchor: at(6), actions: [B(1, 0, 2, 'LX 2')] },
  { id: 'q4', dept: 'sx', name: 'Harbor waves and gulls, mics live', anchor: at(6), actions: [B(1, 1, 2, 'QLab 2'), B(1, 3, 1, 'X32 mics')] },
  { id: 'q5', dept: 'vx', name: 'Projection: harbor at dusk', anchor: at(6, 1), actions: [B(1, 2, 1, 'vMix')] },
  { id: 'q6', dept: 'spot', name: 'Spot 1 pick up Eleanor DSL', manual: true, notes: 'Hold through her first line', anchor: at(7) },
  { id: 'q7', dept: 'deck', name: 'Stair unit tracks on', scene: 's2', manual: true, notes: 'Two crew on the unit. Lock the brakes before the climb.', anchor: at(12) },
  { id: 'q8', dept: 'lx', name: 'Lamp room glow', anchor: at(14), actions: [B(1, 0, 3, 'LX 3')] },
  { id: 'q9', dept: 'sx', name: 'Clockwork ticking', parent: 'q8', anchor: at(14), actions: [B(1, 1, 3, 'QLab 3', 500)] },
  { id: 'q10', dept: 'fly', name: 'Fly in the great lantern', manual: true, notes: 'Slow, 8 count', anchor: at(16) },
  { id: 'q11', dept: 'lx', name: 'Storm, lightning chase', scene: 's3', anchor: at(19), actions: [B(1, 0, 4, 'LX 4')] },
  { id: 'q12', dept: 'sx', name: 'Thunder roll', parent: 'q11', anchor: at(19), actions: [B(1, 1, 4, 'QLab 4', 250)] },
  { id: 'q13', dept: 'vx', name: 'Projection: storm sea', parent: 'q11', anchor: at(19), actions: [B(1, 2, 2, 'vMix')] },
  { id: 'q14', dept: 'sx', name: 'Storm builds', anchor: at(22), actions: [B(1, 1, 5, 'QLab 5')] },
  { id: 'q15', dept: 'lx', name: 'Blackout, end of Act 1', actEnd: true, anchor: at(24), actions: [B(1, 0, 5, 'LX 5'), B(1, 1, 6, 'QLab 6', 1000), B(1, 3, 2, 'X32 mics off')] },
  { id: 'q16', dept: 'lx', name: 'Morning light', scene: 's4', actStart: 'Act 2', anchor: at(29), actions: [B(1, 0, 6, 'LX 6'), B(1, 3, 1, 'X32 mics')] },
  { id: 'q17', dept: 'sx', name: 'Gulls at dawn', anchor: at(29, 2), actions: [B(1, 1, 7, 'QLab 7')] },
  { id: 'q18', dept: 'vx', name: 'Projection: calm sea', anchor: at(29, 5), actions: [B(1, 2, 3, 'vMix')] },
  { id: 'q19', dept: 'deck', name: 'Strike stair unit', manual: true, anchor: at(32) },
  { id: 'q20', dept: 'lx', name: 'Final fade', actEnd: true, anchor: at(34), actions: [B(1, 0, 7, 'LX 7'), B(1, 1, 8, 'QLab 8', 2000), B(1, 3, 2, 'X32 mics off')] },
].map((c) => ({ notes: '', fadeSec: 0, followSec: null, manual: false, parent: null, actStart: '', actEnd: false, scene: '', actions: [], ...c }));

function sampleShow(name) {
  return {
    version: 2,
    name,
    mode: 'edit',
    departments: [
      { id: 'lx', name: 'Lighting', prefix: 'L' }, { id: 'sx', name: 'Sound', prefix: 'S' }, { id: 'vx', name: 'Video', prefix: 'V' },
      { id: 'fly', name: 'Fly', prefix: 'F' }, { id: 'deck', name: 'Deck', prefix: 'D' }, { id: 'spot', name: 'Spot', prefix: 'SP' },
    ],
    scenes: [
      { id: 's1', act: '1', number: '1', title: 'The harbor at dusk', notes: 'Eleanor, Tom, Marisol' },
      { id: 's2', act: '1', number: '2', title: 'The lighthouse stair', notes: 'Eleanor, Tom' },
      { id: 's3', act: '1', number: '3', title: 'The storm', notes: 'Full company' },
      { id: 's4', act: '2', number: '4', title: 'The morning after', notes: 'Full company' },
    ],
    script: { rev: 1, lines: script },
    cues,
    companion: {
      enabled: true, host: '127.0.0.1', port: 8000, timeoutMs: 1500, pushVariables: true, dryRun: false,
      onBack: [], onReset: [B(1, 4, 0, 'Preshow reset')],
      buttons: Object.entries(BUTTONS).map(([k, b]) => { const [page, row, column] = k.split('/').map(Number); return { page, row, column, name: b.name }; }),
    },
    messages: [
      { name: 'Places', text: 'Places please for the top of the show', dept: '' },
      { name: 'Hold', text: 'Hold please, hold', dept: '' },
      { name: 'Deck standby', text: 'Deck, standby for the stair unit', dept: 'deck' },
    ],
    status: {
      enabled: true, pollMs: 500,
      lighting: { cue: '$(custom:lx_cue)', name: '$(custom:lx_name)', neo: { enabled: false, port: 8002, list: '', v2: true } },
      sound: {
        invertMute: false, effect: '$(qlab:playing)', next: '$(qlab:next_name)', nextNum: '$(qlab:next_number)',
        channels: CHANNELS.map((n, i) => { const ch = String(i + 1).padStart(2, '0'); return { label: String(i + 1), name: n, fader: `$(x32:ch${ch}_fader)`, mute: `$(x32:ch${ch}_mute)` }; }),
      },
      video: { active: '$(vmix:program)', preview: '$(vmix:preview)' },
    },
    position: { current: -1, standby: 0 },
  };
}

module.exports = { sampleShow, BUTTONS, CHANNELS };
