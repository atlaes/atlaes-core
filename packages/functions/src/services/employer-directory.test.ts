import { describe, expect, it } from 'vitest';
import {
  indexEmployers,
  MAX_SUGGESTIONS,
  searchEmployers,
} from './employer-directory';

const entry = (
  name: string,
  cityHint: string | null = null,
  aliases: string[] = []
) => ({
  id: name,
  name,
  cityHint,
  aliases,
});

const index = indexEmployers([
  entry('SAP SE'),
  entry('BÜHLER ALZENAU GmbH', 'Alzenau'),
  entry('Deutsche Gesellschaft für Internationale Zusammenarbeit (GIZ)', null, [
    'GIZ',
  ]),
  entry('BWPost', null, ['BW post']),
  entry('Charité – Universitätsmedizin Berlin', 'Berlin', ['Charité Berlin']),
  entry('Technische Universität München', 'München'),
  entry('Universität Leipzig', 'Leipzig'),
  entry('Asklepiosklinik Lich GmbH', 'Lich'),
  entry('Amazon Logistik Potsdam GmbH', 'Potsdam'),
  entry('Straßenbau Muster GmbH'),
]);
const find = (q: string) => searchEmployers(index, q).map((e) => e.name);

describe('employer suggestions', () => {
  it('needs two characters', () => {
    expect(find('s')).toEqual([]);
    expect(find(' - ')).toEqual([]);
    expect(find('sa')).toEqual(['SAP SE']);
  });

  it.each(['bühler', 'buhler', 'BUEHLER', 'bu\u0308hler'])(
    'finds umlauts however they are typed: %s',
    (q) => expect(find(q)).toEqual(['BÜHLER ALZENAU GmbH'])
  );

  it('reads ß as ss and ignores accents', () => {
    expect(find('strassenbau')).toEqual(['Straßenbau Muster GmbH']);
    expect(find('charite')).toEqual(['Charité – Universitätsmedizin Berlin']);
  });

  it('finds other names and different spacing', () => {
    expect(find('giz')[0]).toMatch(/Zusammenarbeit/);
    expect(find('BW Post')).toEqual(['BWPost']);
    expect(find('bwpost')).toEqual(['BWPost']);
  });

  it('puts names that start with the text first', () => {
    expect(find('universität')).toEqual([
      'Universität Leipzig',
      'Charité – Universitätsmedizin Berlin',
      'Technische Universität München',
    ]);
  });

  it('needs every word, in any order, city included', () => {
    expect(find('muenchen universität')).toEqual([
      'Technische Universität München',
    ]);
    expect(find('amazon berlin')).toEqual([]);
  });

  it('treats typed symbols as plain text and finds nothing for unknown names', () => {
    expect(find('.*')).toEqual([]);
    expect(find('%%')).toEqual([]);
    expect(find('Some Unlisted Firm')).toEqual([]);
  });

  it('returns a short list without the other names', () => {
    const many = indexEmployers(
      Array.from({ length: 30 }, (_, i) => entry(`Muster ${i}`, null, ['x']))
    );
    const hits = searchEmployers(many, 'muster');
    expect(hits).toHaveLength(MAX_SUGGESTIONS);
    expect(Object.keys(hits[0]).sort()).toEqual(['city', 'id', 'name']);
  });
});

describe('typing errors', () => {
  it.each([
    ['postdam', 'Amazon Logistik Potsdam GmbH'], // two letters swapped
    ['potsdamm', 'Amazon Logistik Potsdam GmbH'], // one too many
    ['asklepiosklink', 'Asklepiosklinik Lich GmbH'], // one missing
    ['amazom potsdam', 'Amazon Logistik Potsdam GmbH'], // one wrong
    ['charitee', 'Charité – Universitätsmedizin Berlin'],
    ['technishe univercität', 'Technische Universität München'],
  ])('suggests the employer in spite of them: %s', (q, name) =>
    expect(find(q)).toEqual([name])
  );

  it('does not take short or other words for one', () => {
    expect(find('sab')).toEqual([]);
    expect(find('winsen')).toEqual([]);
    expect(find('amazon winsen')).toEqual([]);
  });

  it('keeps similar employers apart and puts the exact one first', () => {
    const two = indexEmployers([entry('Meier GmbH'), entry('Meyer GmbH')]);
    const names = (q: string) => searchEmployers(two, q).map((e) => e.name);
    expect(names('meyer')).toEqual(['Meyer GmbH', 'Meier GmbH']);
    expect(names('meier')).toEqual(['Meier GmbH', 'Meyer GmbH']);
  });

  it('leaves out close names when the text is already found', () => {
    const many = indexEmployers(
      ['Meier A', 'Meier B', 'Meier C', 'Meyer'].map((n) => entry(n))
    );
    expect(searchEmployers(many, 'meier').map((e) => e.name)).toEqual([
      'Meier A',
      'Meier B',
      'Meier C',
    ]);
  });
});
