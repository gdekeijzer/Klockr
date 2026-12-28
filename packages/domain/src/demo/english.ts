import type { DemoTemplate } from './lichtspoor';

/**
 * The texts of the demo Event in English, by their Dutch original. Structure, keys, times and
 * names of people come from the Dutch template, so both languages are always the same show.
 */
export const ENGLISH: Readonly<Record<string, string>> = {
  'Fictieve vakdag voor licht, geluid en podiumtechniek. Alle namen zijn verzonnen; alles in deze demo mag je aanpassen.':
    'Fictional trade day for lighting, sound and stage technology. All names are invented; change anything you like in this demo.',
  // Rooms
  'Grote Zaal': 'Main Hall',
  'Hoofdprogramma, 600 stoelen': 'Main programme, 600 seats',
  'Kleine Zaal': 'Studio',
  'Korte sessies, 120 stoelen': 'Short sessions, 120 seats',
  Werkplaats: 'Workshop Room',
  'Workshops, maximaal 24 deelnemers': 'Workshops, 24 participants at most',
  'Ontmoeten, proberen en eten': 'Meet, try things and eat',
  // Shows, Queues and Boards
  Hoofdprogramma: 'Main programme',
  'Korte sessies': 'Short sessions',
  Foyerprogramma: 'Foyer programme',
  Programma: 'Programme',
  'Licht en video': 'Lighting and video',
  'Crew en sprekers': 'Crew and speakers',
  Sprekersbord: 'Speaker Board',
  'Zaalbord Werkplaats': 'Room sign Workshop Room',
  'Centrale hal': 'Entrance hall',
  // Main programme
  Inloop: 'Doors open',
  'Koffie in de foyer': 'Coffee in the foyer',
  'Rust op de vloer': 'Calm on the floor',
  'Daan loopt graag de zaal in. Volgspot stand-by.':
    'Daan likes to walk into the audience. Follow spot on standby.',
  'Wie belt de zaal?': 'Who calls the show?',
  'Panel · vier gasten': 'Panel · four guests',
  'Vier krukken, vier handhelds.': 'Four stools, four handhelds.',
  Pauze: 'Break',
  'Achter het doek': 'Behind the curtain',
  'Talkshow · Noor Aldahir & Thijs Brandsma': 'Talk show · Noor Aldahir & Thijs Brandsma',
  'Livestream: begint op de minuut.': 'Live stream: starts on the minute.',
  'Uitreiking Gouden Schuif': 'Golden Fader Award',
  Slot: 'Closing',
  // Audio
  'Headset Sanne live': 'Headset Sanne live',
  'Headset Daan live': 'Headset Daan live',
  'Handhelds panel': 'Handhelds panel',
  '4 stuks, testen bij de monitortafel': '4 pieces, test at the monitor desk',
  Pauzemuziek: 'Break music',
  'Headsets Noor en Thijs live': 'Headsets Noor and Thijs live',
  'Handheld prijsuitreiking': 'Handheld award',
  // Lighting and video
  Openingsfilm: 'Opening film',
  Panelstand: 'Panel look',
  'Warm front, namen op het scherm': 'Warm front, names on screen',
  'Zaallicht op': 'House lights up',
  'Livestream klaarzetten': 'Prepare live stream',
  'Film genomineerden': 'Nominees film',
  // Crew
  'Daan naar coulisse rechts': 'Daan to wings, stage right',
  'Panelgasten naar coulisse links': 'Panel guests to wings, stage left',
  'Water en kaartjes talkshow': 'Water and cue cards talk show',
  'Gouden Schuif klaarzetten': 'Prepare Golden Fader',
  // Short sessions
  'Goed geluid': 'Good sound',
  'Zuinig licht': 'Lighting that saves power',
  'Cue bellen in twee talen': 'Calling cues in two languages',
  'Decor in één bus': 'A set in one van',
  'Horen in de zaal': 'Hearing in the room',
  // Workshops
  Zenderplan: 'Frequency plan',
  'Showcaller voor een dag': 'Show caller for a day',
  // Foyer
  'Speeddates met makers': 'Speed dates with makers',
  'Mengtafels proberen': 'Try the mixing desks',
  Lunchconcert: 'Lunch concert',
  Borrel: 'Drinks',
};

const en = (text: string): string => ENGLISH[text] ?? text;

export const inEnglish = (t: DemoTemplate): DemoTemplate => ({
  ...t,
  description: en(t.description),
  rooms: t.rooms.map((r) => ({ ...r, name: en(r.name), description: en(r.description) })),
  shows: t.shows.map((s) => ({
    ...s,
    title: en(s.title),
    queues: s.queues.map((q) => ({
      ...q,
      name: en(q.name),
      items: q.items.map((i) => ({
        ...i,
        title: en(i.title),
        ...(i.subtitle === undefined ? {} : { subtitle: en(i.subtitle) }),
        ...(i.notes === undefined ? {} : { notes: en(i.notes) }),
      })),
    })),
    boards: s.boards.map((b) => ({ ...b, name: en(b.name) })),
  })),
  eventBoards: t.eventBoards.map((b) => ({ ...b, name: en(b.name) })),
});
