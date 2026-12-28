import type { Audience } from '../audience';
import type { BoardComponentKind, BoardPreset } from '../board';

/**
 * Content of the demo Event "Lichtspoor 2027" (ADR-0015): a fictional trade day. Every name is
 * invented. Pure data: all times are minutes from the start of the demo day; `build.ts` turns
 * them into a complete Event with Shows, Queues, timers and Boards around one moment.
 *
 * `key` is the stable identity of an object inside a demo. Renaming a key gives existing demos a
 * new object on their next restart; changing texts or times does not.
 */
export interface DemoItem {
  readonly key: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly notes?: string;
  readonly tags?: readonly string[];
  /** Planned start and length in minutes; length 0 = a cue without a timer. */
  readonly at: number;
  readonly length: number;
  readonly fixed?: boolean;
  /** What already happened when the demo opens (minutes). Without `end` it is the current item. */
  readonly actual?: { readonly start: number; readonly end?: number };
  /** Relation: starts together with (offset in minutes) an item of the program Queue. */
  readonly follows?: { readonly key: string; readonly offset: number };
}

export interface DemoQueue {
  readonly key: string;
  readonly name: string;
  readonly discipline: string;
  /** Audiences of every item; null = all. */
  readonly visibility: readonly Audience[] | null;
  readonly items: readonly DemoItem[];
}

export interface DemoBoard {
  readonly key: string;
  readonly name: string;
  readonly preset: BoardPreset;
  /** Show Boards: Queue keys (`selected`) or the preset's own source. */
  readonly queues?: readonly string[];
  /** Event Boards: the Room it stands at, or null for the whole Event. */
  readonly room?: string | null;
  readonly components?: readonly { readonly kind: BoardComponentKind; readonly upcoming: number }[];
}

export interface DemoShow {
  readonly key: string;
  readonly title: string;
  /** Key of its Room. */
  readonly room: string;
  /** The first Queue is the Primary (program) Queue. */
  readonly queues: readonly DemoQueue[];
  readonly boards: readonly DemoBoard[];
}

export interface DemoTemplate {
  readonly name: string;
  readonly description: string;
  readonly timeZone: string;
  readonly dayMinutes: number;
  /** How far into the day a demo opens. */
  readonly openAtMinutes: number;
  readonly rooms: readonly {
    readonly key: string;
    readonly name: string;
    readonly description: string;
  }[];
  readonly shows: readonly DemoShow[];
  readonly eventBoards: readonly DemoBoard[];
  /** The Show the Operator tile of the demo page opens. */
  readonly mainShow: string;
}

/** Technical cues are for the crew: never on a public Board. */
const CREW: readonly Audience[] = ['stage', 'production', 'backstage'];

const program = (items: readonly DemoItem[]): DemoQueue => ({
  key: 'program',
  name: 'Programma',
  discipline: 'Program',
  visibility: null,
  items,
});

const speaker: DemoBoard = { key: 'speaker', name: 'Sprekersbord', preset: 'speaker_confidence' };

export const LICHTSPOOR: DemoTemplate = {
  name: 'Lichtspoor 2027',
  description:
    'Fictieve vakdag voor licht, geluid en podiumtechniek. Alle namen zijn verzonnen; alles in deze demo mag je aanpassen.',
  timeZone: 'Europe/Amsterdam',
  dayMinutes: 300,
  openAtMinutes: 72,
  mainShow: 'main',
  rooms: [
    { key: 'grote-zaal', name: 'Grote Zaal', description: 'Hoofdprogramma, 600 stoelen' },
    { key: 'kleine-zaal', name: 'Kleine Zaal', description: 'Korte sessies, 120 stoelen' },
    { key: 'werkplaats', name: 'Werkplaats', description: 'Workshops, maximaal 24 deelnemers' },
    { key: 'foyer', name: 'Foyer', description: 'Ontmoeten, proberen en eten' },
  ],
  shows: [
    {
      key: 'main',
      title: 'Hoofdprogramma',
      room: 'grote-zaal',
      queues: [
        program([
          {
            key: 'inloop',
            title: 'Inloop',
            subtitle: 'Koffie in de foyer',
            at: 0,
            length: 30,
            actual: { start: 0, end: 30 },
          },
          {
            key: 'opening',
            title: 'Opening',
            subtitle: 'Sanne Verhulst',
            at: 30,
            length: 15,
            actual: { start: 30, end: 48 },
          },
          {
            key: 'keynote',
            title: 'Rust op de vloer',
            subtitle: 'Keynote · Daan Okkerse',
            notes: 'Daan loopt graag de zaal in. Volgspot stand-by.',
            tags: ['keynote'],
            at: 45,
            length: 40,
            actual: { start: 48 },
          },
          {
            key: 'panel',
            title: 'Wie belt de zaal?',
            subtitle: 'Panel · vier gasten',
            notes: 'Vier krukken, vier handhelds.',
            at: 85,
            length: 35,
          },
          { key: 'pauze', title: 'Pauze', subtitle: 'Koffie in de foyer', at: 120, length: 30 },
          {
            key: 'talkshow',
            title: 'Achter het doek',
            subtitle: 'Talkshow · Noor Aldahir & Thijs Brandsma',
            notes: 'Livestream: begint op de minuut.',
            tags: ['livestream'],
            at: 150,
            length: 40,
            fixed: true,
          },
          { key: 'lunch', title: 'Lunch', subtitle: 'Foyer', at: 190, length: 50 },
          {
            key: 'prijs',
            title: 'Uitreiking Gouden Schuif',
            subtitle: 'Sanne Verhulst',
            at: 240,
            length: 30,
          },
          { key: 'slot', title: 'Slot', subtitle: 'Sanne Verhulst', at: 270, length: 15 },
        ]),
        {
          key: 'audio',
          name: 'Audio',
          discipline: 'Audio',
          visibility: CREW,
          items: [
            {
              key: 'headset-sanne',
              title: 'Headset Sanne live',
              at: 29,
              length: 0,
              actual: { start: 29, end: 43 },
            },
            {
              key: 'headset-daan',
              title: 'Headset Daan live',
              at: 40,
              length: 0,
              actual: { start: 43 },
              follows: { key: 'keynote', offset: -5 },
            },
            {
              key: 'handhelds-panel',
              title: 'Handhelds panel',
              subtitle: '4 stuks, testen bij de monitortafel',
              at: 80,
              length: 0,
              follows: { key: 'panel', offset: -5 },
            },
            {
              key: 'pauzemuziek',
              title: 'Pauzemuziek',
              at: 120,
              length: 0,
              follows: { key: 'pauze', offset: 0 },
            },
            {
              key: 'headsets-talkshow',
              title: 'Headsets Noor en Thijs live',
              at: 145,
              length: 0,
              follows: { key: 'talkshow', offset: -5 },
            },
            {
              key: 'handheld-prijs',
              title: 'Handheld prijsuitreiking',
              at: 235,
              length: 0,
              follows: { key: 'prijs', offset: -5 },
            },
          ],
        },
        {
          key: 'licht-video',
          name: 'Licht en video',
          discipline: 'Lighting & Video',
          visibility: CREW,
          items: [
            {
              key: 'openingsfilm',
              title: 'Openingsfilm',
              at: 30,
              length: 0,
              actual: { start: 30, end: 47 },
            },
            {
              key: 'slides-keynote',
              title: 'Slides keynote',
              at: 44,
              length: 0,
              actual: { start: 47 },
              follows: { key: 'keynote', offset: -1 },
            },
            {
              key: 'panelstand',
              title: 'Panelstand',
              subtitle: 'Warm front, namen op het scherm',
              at: 84,
              length: 0,
              follows: { key: 'panel', offset: -1 },
            },
            {
              key: 'zaallicht-pauze',
              title: 'Zaallicht op',
              at: 120,
              length: 0,
              follows: { key: 'pauze', offset: 0 },
            },
            {
              key: 'livestream',
              title: 'Livestream klaarzetten',
              at: 140,
              length: 0,
              follows: { key: 'talkshow', offset: -10 },
            },
            {
              key: 'prijsfilm',
              title: 'Film genomineerden',
              at: 240,
              length: 0,
              follows: { key: 'prijs', offset: 0 },
            },
          ],
        },
        {
          key: 'crew',
          name: 'Crew en sprekers',
          discipline: 'Stage',
          visibility: CREW,
          items: [
            {
              key: 'daan-coulisse',
              title: 'Daan naar coulisse rechts',
              at: 35,
              length: 0,
              actual: { start: 37, end: 48 },
            },
            {
              key: 'panel-coulisse',
              title: 'Panelgasten naar coulisse links',
              at: 70,
              length: 0,
              actual: { start: 69 },
              follows: { key: 'panel', offset: -15 },
            },
            {
              key: 'talkshow-tafel',
              title: 'Water en kaartjes talkshow',
              at: 135,
              length: 0,
              follows: { key: 'talkshow', offset: -15 },
            },
            {
              key: 'prijs-klaar',
              title: 'Gouden Schuif klaarzetten',
              at: 230,
              length: 0,
              follows: { key: 'prijs', offset: -10 },
            },
          ],
        },
      ],
      boards: [
        speaker,
        { key: 'foh', name: 'FOH', preset: 'production' },
        {
          key: 'backstage',
          name: 'Backstage',
          preset: 'backstage',
          queues: ['program', 'crew'],
        },
      ],
    },
    {
      key: 'short',
      title: 'Korte sessies',
      room: 'kleine-zaal',
      queues: [
        program([
          {
            key: 'geluid',
            title: 'Goed geluid',
            subtitle: 'Mirthe Kolk',
            at: 30,
            length: 25,
            actual: { start: 30, end: 55 },
          },
          {
            key: 'licht',
            title: 'Zuinig licht',
            subtitle: 'Joris Haverkamp',
            at: 60,
            length: 25,
            actual: { start: 60 },
          },
          {
            key: 'cues',
            title: 'Cue bellen in twee talen',
            subtitle: 'Aylin Demirtas',
            at: 90,
            length: 25,
          },
          {
            key: 'decor',
            title: 'Decor in één bus',
            subtitle: 'Bo Lindeman',
            at: 150,
            length: 25,
          },
          {
            key: 'horen',
            title: 'Horen in de zaal',
            subtitle: 'Ilse Roemer',
            at: 180,
            length: 25,
          },
        ]),
      ],
      boards: [speaker],
    },
    {
      key: 'workshops',
      title: 'Workshops',
      room: 'werkplaats',
      queues: [
        program([
          {
            key: 'rigging',
            title: 'Rigging basics',
            subtitle: 'Workshop · Rik van Elzen',
            at: 30,
            length: 75,
            actual: { start: 30 },
          },
          {
            key: 'zenderplan',
            title: 'Zenderplan',
            subtitle: 'Workshop · Femke Olthof',
            at: 120,
            length: 60,
          },
          {
            key: 'showcaller',
            title: 'Showcaller voor een dag',
            subtitle: 'Workshop · Casper Nijboer',
            at: 210,
            length: 60,
          },
        ]),
      ],
      boards: [speaker],
    },
    {
      key: 'foyer',
      title: 'Foyerprogramma',
      room: 'foyer',
      queues: [
        program([
          {
            key: 'speeddates',
            title: 'Speeddates met makers',
            at: 30,
            length: 45,
            actual: { start: 30 },
          },
          { key: 'mengtafels', title: 'Mengtafels proberen', at: 90, length: 60 },
          {
            key: 'lunchconcert',
            title: 'Lunchconcert',
            subtitle: 'Trio Kwint',
            at: 190,
            length: 50,
          },
          { key: 'borrel', title: 'Borrel', at: 285, length: 15 },
        ]),
      ],
      boards: [speaker],
    },
  ],
  eventBoards: [
    { key: 'room-sign', name: 'Zaalbord Werkplaats', preset: 'room_agenda', room: 'werkplaats' },
    {
      key: 'hall',
      name: 'Centrale hal',
      preset: 'public_agenda',
      room: null,
      // The agenda component has no Room names; "now and next" per column does.
      components: [
        { kind: 'message', upcoming: 3 },
        { kind: 'queue_current_next', upcoming: 2 },
        { kind: 'wall_clock', upcoming: 3 },
      ],
    },
  ],
};
